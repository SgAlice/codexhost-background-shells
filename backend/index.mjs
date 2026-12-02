// Background Shells — shared Host backend (single instance, no dependencies).
//
// Claude Code records every Bash call in its transcript
//   <claudeHome>/projects/<cwd-slug>/<sessionId>.jsonl
// When a command is started with `run_in_background` (or is moved to the background after the
// 2-minute timeout) the tool result carries `toolUseResult.backgroundTaskId`, and the live output
// is streamed to  <tmp>/claude-<uid>/<cwd-slug>/<sessionId>/tasks/<taskId>.output.
// Completion arrives later as a `<task-notification>` user message with a status and summary.
//
// This backend tails those transcripts incrementally, checks which output files are still held
// open by a process (lsof / procfs) to decide "running", returns the tail of the output, and can
// stop a shell by signalling the process group that owns its output file.

import { execFile } from "node:child_process";
import { mkdir, open, readdir, readFile, stat, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";

const MAX_LINE_BYTES = 4 * 1024 * 1024; // skip absurdly long transcript lines
const READ_CHUNK = 1024 * 1024;
const DEFAULT_TAIL = 64 * 1024;
const MAX_TAIL = 1024 * 1024;
const GLOBAL_SCAN_TTL_MS = 4000;
const PROC_TTL_MS = 1500;
const THREAD_INDEX_TTL_MS = 30_000;

/** Shells stopped from this plugin: "<sessionId>:<taskId>" -> ISO time. Claude Code reports them
 * as "failed" (signal exit code), so remember them to show "killed" instead. */
const stoppedHere = new Map();

// ---------------------------------------------------------------------------------------------
// Paths

function expandHome(p) {
  if (typeof p !== "string" || !p.trim()) return "";
  const v = p.trim();
  return v === "~" ? os.homedir() : v.startsWith("~/") ? path.join(os.homedir(), v.slice(2)) : v;
}

/** Claude Code turns a cwd into a directory name by replacing every non-alphanumeric char. */
export function cwdSlug(cwd) {
  return String(cwd).replace(/[^a-zA-Z0-9]/g, "-");
}

const isUuidish = (s) => typeof s === "string" && /^[A-Za-z0-9._-]{1,128}$/.test(s);

// ---------------------------------------------------------------------------------------------
// Transcript parsing (incremental)

/** @type {Map<string, FileState>} */
const files = new Map();

/**
 * @typedef {{ size: number, mtimeMs: number, offset: number, carry: Buffer | null,
 *   sessionId: string, cwd: string | null, uses: Map<string, any>, shells: Map<string, any>,
 *   stops: Map<string, string> }} FileState
 */

function newFileState(file) {
  return {
    file,
    size: 0,
    mtimeMs: 0,
    offset: 0,
    carry: null,
    sessionId: path.basename(file, ".jsonl"),
    cwd: null,
    uses: new Map(),
    shells: new Map(),
    stops: new Map(),
    schedules: new Map(), // "cron:<id>" | "wake:<toolUseId>" -> schedule
  };
}

const NOTIFY_RE = /<task-notification>([\s\S]*?)<\/task-notification>/g;
const tag = (body, name) => {
  const m = new RegExp(`<${name}>([\\s\\S]*?)</${name}>`).exec(body);
  return m ? m[1].trim() : null;
};
const OUTPUT_PATH_RE = /Output is being written to:\s*(\S+?\.output)/;

function textOf(content) {
  if (typeof content === "string") return content;
  if (Array.isArray(content))
    return content.map((c) => (typeof c === "string" ? c : (c?.text ?? ""))).join("\n");
  return "";
}

function handleLine(state, line) {
  // Cheap substring filters first: most transcript lines are irrelevant.
  const hasBash = line.includes('"name":"Bash"');
  const hasBg = line.includes('"backgroundTaskId"');
  const hasNotify = line.includes("<task-notification>");
  const hasStop =
    line.includes('"name":"TaskStop"') ||
    line.includes('"name":"KillShell"') ||
    line.includes('"name":"KillBash"');
  const hasSched =
    line.includes('"name":"CronCreate"') ||
    line.includes('"name":"CronDelete"') ||
    line.includes('"name":"ScheduleWakeup"') ||
    line.includes('"nextFireAt"');
  // Possible scheduled-prompt fire: a queued prompt / plain user message while schedules exist.
  const maybeFire =
    state.schedules.size > 0 &&
    (line.startsWith('{"type":"queue-operation"') || line.includes('"type":"queue-operation"') ||
      (line.includes('"type":"user"') && !line.includes('"tool_result"')));
  if (!hasBash && !hasBg && !hasNotify && !hasStop && !hasSched && !maybeFire) return;
  let d;
  try {
    d = JSON.parse(line);
  } catch {
    return;
  }
  if (d.cwd && !state.cwd) state.cwd = d.cwd;
  const ts = typeof d.timestamp === "string" ? d.timestamp : null;

  if (d.type === "assistant" && Array.isArray(d.message?.content)) {
    for (const c of d.message.content) {
      if (c?.type !== "tool_use") continue;
      if (c.name === "Bash" && c.input) {
        state.uses.set(c.id, {
          command: String(c.input.command ?? ""),
          description: c.input.description ? String(c.input.description) : null,
          explicit: Boolean(c.input.run_in_background),
          ts,
          agentId: d.agentId ?? null,
        });
        if (state.uses.size > 5000) state.uses.delete(state.uses.keys().next().value);
      } else if (c.name === "TaskStop" || c.name === "KillShell" || c.name === "KillBash") {
        const id = c.input?.task_id ?? c.input?.shell_id ?? c.input?.id;
        if (id) state.stops.set(String(id), ts);
      } else if (c.name === "CronCreate" && c.input) {
        state.uses.set(c.id, { tool: "CronCreate", input: c.input, ts });
      } else if (c.name === "CronDelete" && c.input?.id) {
        const sc = state.schedules.get(`cron:${c.input.id}`);
        if (sc && !sc.deletedAt) sc.deletedAt = ts;
        else state.uses.set(c.id, { tool: "CronDelete", input: c.input, ts });
      } else if (c.name === "ScheduleWakeup" && c.input) {
        const i = c.input;
        // A stop request ends the self-paced loop: cancel pending wake-ups.
        if (i.stop) {
          for (const sc of state.schedules.values())
            if (sc.kind === "wakeup" && !sc.firedAt.length && !sc.deletedAt) sc.deletedAt = ts;
          continue;
        }
        for (const sc of state.schedules.values())
          if (sc.kind === "wakeup" && !sc.firedAt.length && !sc.deletedAt) sc.deletedAt = ts; // superseded
        const delay = Math.min(3600, Math.max(60, Number(i.delaySeconds) || 60));
        const created = Date.parse(ts ?? "") || Date.now();
        state.schedules.set(`wake:${c.id}`, {
          kind: "wakeup",
          id: c.id,
          prompt: String(i.prompt ?? ""),
          reason: i.reason ? String(i.reason) : null,
          cron: null,
          recurring: false,
          durable: false,
          createdAt: ts,
          nextFireAt: created + delay * 1000,
          delaySeconds: delay,
          firedAt: [],
          deletedAt: null,
        });
      }
    }
  }

  if (d.type === "user" && d.toolUseResult && d.toolUseResult.nextFireAt != null) {
    const content = Array.isArray(d.message?.content) ? d.message.content : [];
    const result = content.find((c) => c?.type === "tool_result");
    const use = result && state.uses.get(result.tool_use_id);
    const r = d.toolUseResult;
    if (r.id && (!use || use.tool === "CronCreate")) {
      const i = use?.input ?? {};
      const recurring = typeof r.recurring === "boolean" ? r.recurring : i.recurring !== false;
      state.schedules.set(`cron:${r.id}`, {
        kind: "cron",
        id: String(r.id),
        prompt: String(i.prompt ?? ""),
        reason: null,
        cron: String(i.cron ?? r.humanSchedule ?? ""),
        humanSchedule: r.humanSchedule ? String(r.humanSchedule) : null,
        recurring,
        durable: typeof r.durable === "boolean" ? r.durable : Boolean(i.durable),
        createdAt: use?.ts ?? ts,
        nextFireAt: Number(r.nextFireAt) || null,
        firedAt: [],
        deletedAt: null,
      });
    }
  }

  if (maybeFire && (d.type === "queue-operation" || d.type === "user")) {
    const text = (d.type === "queue-operation"
      ? (d.operation === "enqueue" ? String(d.content ?? "") : "")
      : textOf(d.message?.content)
    ).trim();
    const at = Date.parse(ts ?? "") || 0;
    if (text && at) {
      for (const sc of state.schedules.values()) {
        if (!sc.prompt || sc.deletedAt) continue;
        if (text !== sc.prompt.trim() && !text.includes(sc.prompt.trim())) continue;
        const created = Date.parse(sc.createdAt ?? "") || 0;
        if (at < created + 5000) continue;
        // The same fire is logged twice (queue-operation + user message): dedupe within 2 min.
        if (sc.firedAt.some((f) => Math.abs(f - at) < 120_000)) continue;
        sc.firedAt.push(at);
      }
    }
  }

  if (hasBg && d.type === "user" && d.toolUseResult && d.toolUseResult.backgroundTaskId) {
    const r = d.toolUseResult;
    const taskId = String(r.backgroundTaskId);
    const content = Array.isArray(d.message?.content) ? d.message.content : [];
    const result = content.find((c) => c?.type === "tool_result");
    const toolUseId = result?.tool_use_id ?? null;
    const use = (toolUseId && state.uses.get(toolUseId)) || {};
    const resultText = textOf(result?.content);
    const outputFile = OUTPUT_PATH_RE.exec(resultText)?.[1] ?? null;
    const prev = state.shells.get(taskId);
    state.shells.set(taskId, {
      ...prev,
      taskId,
      toolUseId,
      command: use.command ?? prev?.command ?? "",
      description: use.description ?? prev?.description ?? null,
      startedAt: use.ts ?? ts,
      backgroundedAt: ts,
      timedOutAfterMs: typeof r.timedOutAfterMs === "number" ? r.timedOutAfterMs : null,
      outputFile: outputFile ?? prev?.outputFile ?? null,
      initialStdout: typeof r.stdout === "string" ? r.stdout.slice(-4096) : "",
      agentId: use.agentId ?? d.agentId ?? null,
    });
  }

  if (hasNotify && (d.type === "user" || d.type === "queue-operation")) {
    const raw = d.type === "user" ? textOf(d.message?.content) : String(d.content ?? "");
    for (const m of raw.matchAll(NOTIFY_RE)) {
      const body = m[1];
      const taskId = tag(body, "task-id");
      if (!taskId) continue;
      const summary = tag(body, "summary");
      const exit = summary ? /exit code (-?\d+)/i.exec(summary) : null;
      const prev = state.shells.get(taskId);
      if (prev?.finishedAt) continue; // queue-operation and user copies are duplicates
      state.shells.set(taskId, {
        taskId,
        command: "",
        description: null,
        startedAt: null,
        ...prev,
        finishedAt: ts,
        notifiedStatus: tag(body, "status"),
        summary,
        exitCode: exit ? Number(exit[1]) : null,
        outputFile: prev?.outputFile ?? tag(body, "output-file"),
      });
    }
  }
}

async function refreshFile(file) {
  let st;
  try {
    st = await stat(file);
  } catch {
    files.delete(file);
    return null;
  }
  let state = files.get(file);
  if (!state || st.size < state.offset) {
    state = newFileState(file);
    files.set(file, state);
  }
  if (st.size === state.offset) {
    state.mtimeMs = st.mtimeMs;
    return state;
  }
  const fh = await open(file, "r");
  try {
    let pos = state.offset;
    while (pos < st.size) {
      const len = Math.min(READ_CHUNK, st.size - pos);
      const buf = Buffer.allocUnsafe(len);
      const { bytesRead } = await fh.read(buf, 0, len, pos);
      if (bytesRead <= 0) break;
      pos += bytesRead;
      let chunk = buf.subarray(0, bytesRead);
      if (state.carry) {
        chunk = Buffer.concat([state.carry, chunk]);
        state.carry = null;
      }
      let start = 0;
      for (;;) {
        const nl = chunk.indexOf(10, start);
        if (nl < 0) break;
        if (nl - start <= MAX_LINE_BYTES) handleLine(state, chunk.toString("utf8", start, nl));
        start = nl + 1;
      }
      const rest = chunk.subarray(start);
      // Keep an incomplete trailing line for the next read (unless it is absurdly large).
      state.carry = rest.length && rest.length <= MAX_LINE_BYTES ? Buffer.from(rest) : null;
    }
    state.offset = pos;
    state.size = st.size;
    state.mtimeMs = st.mtimeMs;
  } finally {
    await fh.close();
  }
  return state;
}

/** A session's main transcript plus any sub-agent transcripts. */
async function sessionFiles(projectDir, sessionId) {
  const out = [path.join(projectDir, `${sessionId}.jsonl`)];
  try {
    const sub = path.join(projectDir, sessionId, "subagents");
    for (const name of await readdir(sub)) if (name.endsWith(".jsonl")) out.push(path.join(sub, name));
  } catch {
    /* no sub-agents */
  }
  return out;
}

// ---------------------------------------------------------------------------------------------
// Process detection

let procCache = { at: 0, key: "", map: new Map() };

function run(cmd, args, timeout = 4000) {
  return new Promise((resolve) => {
    execFile(cmd, args, { timeout, maxBuffer: 8 * 1024 * 1024 }, (error, stdout) =>
      resolve({ error, stdout: String(stdout ?? "") }),
    );
  });
}

/** Map<outputFile(realpath-ish), { pids:number[], pgids:number[], commands:string[] }> */
async function holdersFor(paths) {
  const existing = [];
  for (const p of paths) {
    try {
      await stat(p);
      existing.push(p);
    } catch {
      /* gone */
    }
  }
  const key = existing.slice().sort().join("\n");
  if (key === procCache.key && Date.now() - procCache.at < PROC_TTL_MS) return procCache.map;
  const map = new Map();
  if (existing.length) {
    if (process.platform === "linux") await holdersLinux(existing, map);
    else await holdersLsof(existing, map);
  }
  procCache = { at: Date.now(), key, map };
  return map;
}

async function holdersLsof(existing, map) {
  // -F p g c n : pid, pgid, command, name.  lsof exits 1 when some files aren't open; ignore.
  const { stdout } = await run("lsof", ["-w", "-F", "pgcn", "--", ...existing]);
  let cur = null;
  const want = new Map(existing.map((p) => [normalize(p), p]));
  for (const line of stdout.split("\n")) {
    if (!line) continue;
    const k = line[0];
    const v = line.slice(1);
    if (k === "p") cur = { pid: Number(v), pgid: null, cmd: "" };
    else if (k === "g" && cur) cur.pgid = Number(v);
    else if (k === "c" && cur) cur.cmd = v;
    else if (k === "n" && cur) {
      const orig = want.get(normalize(v));
      if (!orig) continue;
      const e = map.get(orig) ?? { pids: [], pgids: [], commands: [] };
      if (!e.pids.includes(cur.pid)) e.pids.push(cur.pid);
      if (cur.pgid && !e.pgids.includes(cur.pgid)) e.pgids.push(cur.pgid);
      if (cur.cmd && !e.commands.includes(cur.cmd)) e.commands.push(cur.cmd);
      map.set(orig, e);
    }
  }
}

async function holdersLinux(existing, map) {
  const want = new Map(existing.map((p) => [normalize(p), p]));
  let pids = [];
  try {
    pids = (await readdir("/proc")).filter((n) => /^\d+$/.test(n));
  } catch {
    return;
  }
  const { readlink } = await import("node:fs/promises");
  for (const pid of pids) {
    let fds;
    try {
      fds = await readdir(`/proc/${pid}/fd`);
    } catch {
      continue;
    }
    for (const fd of fds) {
      let target;
      try {
        target = await readlink(`/proc/${pid}/fd/${fd}`);
      } catch {
        continue;
      }
      const orig = want.get(normalize(target));
      if (!orig) continue;
      let pgid = null;
      let cmd = "";
      try {
        const s = await readFile(`/proc/${pid}/stat`, "utf8");
        const after = s.slice(s.lastIndexOf(")") + 2).split(" ");
        pgid = Number(after[2]);
        cmd = s.slice(s.indexOf("(") + 1, s.lastIndexOf(")"));
      } catch {
        /* raced */
      }
      const e = map.get(orig) ?? { pids: [], pgids: [], commands: [] };
      if (!e.pids.includes(Number(pid))) e.pids.push(Number(pid));
      if (pgid && !e.pgids.includes(pgid)) e.pgids.push(pgid);
      if (cmd && !e.commands.includes(cmd)) e.commands.push(cmd);
      map.set(orig, e);
    }
  }
}

/** macOS reports /private/tmp for /tmp; compare without that prefix. */
function normalize(p) {
  return String(p).replace(/^\/private(?=\/(?:tmp|var)\/)/, "");
}

// ---------------------------------------------------------------------------------------------
// Thread ↔ native session mapping (codexhost mapping store)

let threadIndex = { at: 0, byNative: new Map() };

async function readThreadRecord(dataRoot, threadId) {
  if (!isUuidish(threadId)) return null;
  try {
    return JSON.parse(await readFile(path.join(dataRoot, "mapping-store", "threads", `${threadId}.json`), "utf8"));
  } catch {
    return null;
  }
}

async function nativeSessionsForThread(dataRoot, threadId) {
  const ids = new Set();
  let cwd = null;
  let title = null;
  const rec = await readThreadRecord(dataRoot, threadId);
  if (rec) {
    cwd = rec.cwd ?? null;
    title = rec.title ?? null;
    const ref = rec.nativeSessionRef;
    if (ref?.harnessId === "claude-code" && ref.nativeSessionId) ids.add(ref.nativeSessionId);
    for (const t of rec.turnMappings ?? []) {
      const n = t?.nativeTurnRef;
      if (n?.harnessId === "claude-code" && n.nativeSessionId) ids.add(n.nativeSessionId);
    }
  }
  try {
    const sup = JSON.parse(
      await readFile(path.join(dataRoot, "mapping-store", "superseded-sessions", "sessions.json"), "utf8"),
    );
    for (const s of sup.sessions ?? [])
      if (s.hostThreadId === threadId && s.harnessId === "claude-code" && s.nativeSessionId) ids.add(s.nativeSessionId);
  } catch {
    /* optional */
  }
  return { ids: [...ids], cwd, title, harnessId: rec?.harnessId ?? null };
}

/** nativeSessionId -> { threadId, title } for labelling the global list. Cached. */
async function buildThreadIndex(dataRoot, wanted) {
  const missing = [...wanted].filter((id) => !threadIndex.byNative.has(id));
  if (!missing.length && Date.now() - threadIndex.at < THREAD_INDEX_TTL_MS * 10) return threadIndex.byNative;
  if (Date.now() - threadIndex.at < THREAD_INDEX_TTL_MS) return threadIndex.byNative;
  const dir = path.join(dataRoot, "mapping-store", "threads");
  const byNative = new Map();
  let names = [];
  try {
    names = await readdir(dir);
  } catch {
    /* none */
  }
  // Sort newest first and stop once every wanted id is resolved.
  const entries = [];
  for (const n of names) {
    if (!n.endsWith(".json")) continue;
    try {
      entries.push({ n, m: (await stat(path.join(dir, n))).mtimeMs });
    } catch {
      /* raced */
    }
  }
  entries.sort((a, b) => b.m - a.m);
  const need = new Set(wanted);
  for (const { n } of entries) {
    if (!need.size) break;
    let rec;
    try {
      rec = JSON.parse(await readFile(path.join(dir, n), "utf8"));
    } catch {
      continue;
    }
    const info = { threadId: rec.hostThreadId ?? n.slice(0, -5), title: rec.title ?? null };
    const ids = new Set();
    if (rec.nativeSessionRef?.nativeSessionId) ids.add(rec.nativeSessionRef.nativeSessionId);
    for (const t of rec.turnMappings ?? []) if (t?.nativeTurnRef?.nativeSessionId) ids.add(t.nativeTurnRef.nativeSessionId);
    for (const id of ids) {
      byNative.set(id, info);
      need.delete(id);
    }
  }
  for (const id of need) byNative.set(id, null);
  threadIndex = { at: Date.now(), byNative };
  return byNative;
}

// ---------------------------------------------------------------------------------------------
// Shell assembly

const UNIT = { s: 1, m: 60, h: 3600, d: 86400 };
const num = String.raw`(\d+(?:\.\d+)?)`;
// The waiting command must be the first command; anything may follow (`&& echo done`, `; say hi`).
const END = String.raw`\s*(?:$|[;&|)\n#])`;
const WAIT_PATTERNS = [
  // sleep 300 / sleep 5m / sleep 1m 30s / (sleep 60; …)
  [new RegExp(String.raw`^\s*(?:\(\s*)?sleep((?:\s+\d+(?:\.\d+)?[smhd]?)+)` + END), (m) =>
    m[1].trim().split(/\s+/).reduce((t, p) => t + parseFloat(p) * UNIT[/[smhd]$/.test(p) ? p.slice(-1) : "s"], 0)],
  // caffeinate -t 300 (other flags allowed)
  [new RegExp(String.raw`^\s*caffeinate\b[^;&|\n]*?\s-t\s*` + num + END), (m) => +m[1]],
  // ping -c 301 -i 1 host  → (count - 1) × interval
  [/^\s*ping\b([^;&|\n]*)/, (m) => {
    const c = /\s-c\s*(\d+)/.exec(m[1]);
    if (!c) return null;
    const i = /\s-i\s*(\d+(?:\.\d+)?)/.exec(m[1]);
    const secs = (Number(c[1]) - 1) * (i ? Number(i[1]) : 1);
    // A short ping to a real host is a network check, not a timer.
    const loopback = /\s(?:localhost|127\.0\.0\.1|::1)\b/.test(m[1]);
    return loopback || secs >= 30 ? secs : null;
  }],
  // perl -e 'select(undef, undef, undef, 300)' / perl -e 'sleep 300' / ruby -e 'sleep 300'
  [new RegExp(String.raw`^\s*perl\s+-e\s*(['"])\s*select\s*\(\s*undef\s*,\s*undef\s*,\s*undef\s*,\s*` + num + String.raw`\s*\)\s*;?\s*\1`), (m) => +m[2]],
  [new RegExp(String.raw`^\s*(?:perl|ruby)\s+-e\s*(['"])\s*sleep\s*\(?\s*` + num + String.raw`\s*\)?\s*;?\s*\1`), (m) => +m[2]],
  // python3 -c 'import time; time.sleep(300)'
  [new RegExp(String.raw`^\s*python3?\s+-c\s*(['"])\s*import time\s*;\s*time\.sleep\(\s*` + num + String.raw`\s*\)\s*;?\s*\1`), (m) => +m[2]],
  // node -e 'setTimeout(() => {}, 300000)'  (milliseconds)
  [new RegExp(String.raw`^\s*node\s+-e\s*(['"])\s*setTimeout\(\s*\(\)\s*=>\s*\{\s*\}\s*,\s*` + num + String.raw`\s*\)\s*;?\s*\1`), (m) => +m[2] / 1000],
  // timeout 300 tail -f /dev/null / timeout 5m cat
  [new RegExp(String.raw`^\s*g?timeout\s+(\d+(?:\.\d+)?)([smhd]?)\s+(?:tail\s+-f\s+/dev/null|cat|sleep\s+infinity|read)\b`), (m) => +m[1] * UNIT[m[2] || "s"]],
];

const DESC_UNITS = [
  [/^(?:s|sec|secs|second|seconds|秒|秒钟|秒間)$/i, 1],
  [/^(?:m|min|mins|minute|minutes|分|分钟|分間)$/i, 60],
  [/^(?:h|hr|hrs|hour|hours|小时|時間)$/i, 3600],
];
function descUnit(u) {
  for (const [re, f] of DESC_UNITS) if (re.test(u)) return f;
  return null;
}

/**
 * Seconds a shell just waits for, or null. Agents use background shells as timers
 * ("sleep 300 && echo done", "caffeinate -t 300", a perl select timeout, …); those are shown with
 * a countdown. Falls back to the agent's description ("Wait 5 minutes", "5分待つ", "等待5分钟")
 * when the command itself is not recognised.
 */
export function waitSeconds(command, description) {
  const cmd = String(command ?? "");
  for (const [re, f] of WAIT_PATTERNS) {
    const m = re.exec(cmd);
    if (!m) continue;
    const v = f(m);
    if (v > 0 && Number.isFinite(v)) return v;
  }
  const d = String(description ?? "").trim();
  let m =
    /^(?:wait|sleep|pause|delay|timer)\b[^,.;:]*?\b(?:for\s+)?(?:about\s+|~\s*)?(\d+(?:\.\d+)?)\s*([a-z]+)\b/i.exec(d) ??
    /^(?:等待|等|计时)\s*(?:约)?\s*(\d+(?:\.\d+)?)\s*(秒钟|秒|分钟|分|小时)/.exec(d) ??
    /^(?:約)?\s*(\d+(?:\.\d+)?)\s*(秒間|秒|分間|分|時間)\s*(?:待|の?タイマー|後)/.exec(d);
  if (m) {
    const f = descUnit(m[2]);
    if (f) return +m[1] * f;
  }
  return null;
}

/** Back-compat helper: seconds of a leading `sleep`, or null. */
export function sleepSeconds(command) {
  const m = WAIT_PATTERNS[0][0].exec(String(command ?? ""));
  return m ? WAIT_PATTERNS[0][1](m) : null;
}

const SIGNALS = { 1: "SIGHUP", 2: "SIGINT", 3: "SIGQUIT", 6: "SIGABRT", 9: "SIGKILL", 13: "SIGPIPE", 14: "SIGALRM", 15: "SIGTERM" };
function signalName(n) {
  return SIGNALS[n] ?? null;
}

function shellKey(sessionId, taskId) {
  return `${sessionId}:${taskId}`;
}

function guessOutputFile(state, taskId) {
  const uid = typeof process.getuid === "function" ? process.getuid() : null;
  if (uid == null || !state.cwd) return null;
  return path.join("/tmp", `claude-${uid}`, cwdSlug(state.cwd), state.sessionId, "tasks", `${taskId}.output`);
}

// ---------------------------------------------------------------------------------------------
// Scheduled prompts (CronCreate / ScheduleWakeup)

const SEVEN_DAYS = 7 * 24 * 3600_000;

function parseCronField(field, min, max) {
  const set = new Set();
  for (const part of String(field).split(",")) {
    const m = /^(\*|\d+(?:-\d+)?)(?:\/(\d+))?$/.exec(part.trim());
    if (!m) return null;
    let lo = min;
    let hi = max;
    if (m[1] !== "*") {
      const [a, b] = m[1].split("-").map(Number);
      lo = a;
      hi = b ?? (m[2] ? max : a);
    }
    const step = m[2] ? Number(m[2]) : 1;
    if (!(step > 0) || lo < min || hi > max || lo > hi) return null;
    for (let v = lo; v <= hi; v += step) set.add(v);
  }
  return set;
}

/** Next local-time match of a 5-field cron expression strictly after `fromMs`, or null. */
export function cronNext(expr, fromMs) {
  const f = String(expr ?? "").trim().split(/\s+/);
  if (f.length !== 5) return null;
  const minute = parseCronField(f[0], 0, 59);
  const hour = parseCronField(f[1], 0, 23);
  const dom = parseCronField(f[2], 1, 31);
  const month = parseCronField(f[3], 1, 12);
  const dowRaw = parseCronField(f[4], 0, 7);
  if (!minute || !hour || !dom || !month || !dowRaw) return null;
  const dow = new Set([...dowRaw].map((v) => (v === 7 ? 0 : v)));
  const domStar = f[2].trim() === "*";
  const dowStar = f[4].trim() === "*";
  const dayOk = (d) => {
    const a = dom.has(d.getDate());
    const b = dow.has(d.getDay());
    if (domStar && dowStar) return true;
    if (domStar) return b;
    if (dowStar) return a;
    return a || b; // classic cron: either restricted day field may match
  };
  const d = new Date(fromMs);
  d.setSeconds(0, 0);
  d.setMinutes(d.getMinutes() + 1);
  const limit = fromMs + 400 * 24 * 3600_000;
  while (d.getTime() <= limit) {
    if (!month.has(d.getMonth() + 1)) {
      d.setMonth(d.getMonth() + 1, 1);
      d.setHours(0, 0, 0, 0);
      continue;
    }
    if (!dayOk(d)) {
      d.setDate(d.getDate() + 1);
      d.setHours(0, 0, 0, 0);
      continue;
    }
    if (!hour.has(d.getHours())) {
      d.setHours(d.getHours() + 1, 0, 0, 0);
      continue;
    }
    if (!minute.has(d.getMinutes())) {
      d.setMinutes(d.getMinutes() + 1, 0, 0);
      continue;
    }
    return d.getTime();
  }
  return null;
}

let aliveCache = { at: 0, ids: null };

/** Session ids of Claude Code processes currently running on this machine (null if unknown). */
async function liveClaudeSessions() {
  if (Date.now() - aliveCache.at < PROC_TTL_MS) return aliveCache.ids;
  let ids = null;
  if (process.platform !== "win32") {
    const { error, stdout } = await run("ps", ["-axww", "-o", "command="]);
    if (!error || stdout) {
      ids = new Set();
      for (const line of stdout.split("\n")) {
        if (!/claude/i.test(line)) continue;
        for (const m of line.matchAll(/--(?:session-id|resume)(?:=|\s+)([A-Za-z0-9._-]+)/g)) ids.add(m[1]);
      }
    }
  }
  aliveCache = { at: Date.now(), ids };
  return ids;
}

function scheduleStatus(sc, alive, now) {
  const created = Date.parse(sc.createdAt ?? "") || now;
  const last = sc.firedAt.length ? Math.max(...sc.firedAt) : null;
  let next = sc.nextFireAt ?? null;
  let expiresAt = null;
  if (sc.deletedAt) return { status: "cancelled", next: null, expiresAt, endedAt: sc.deletedAt };
  if (!sc.recurring) {
    if (last) return { status: "fired", next: null, expiresAt, endedAt: new Date(last).toISOString() };
  } else {
    expiresAt = created + SEVEN_DAYS;
    if (now > expiresAt + 60_000) return { status: "expired", next: null, expiresAt, endedAt: new Date(expiresAt).toISOString() };
    if (!next || next <= now || (last && next <= last)) {
      const n = cronNext(sc.cron, Math.max(now, last ?? 0) - 1);
      next = n && n <= expiresAt ? n : null;
    }
  }
  // Session-only jobs live inside the Claude process; once it is gone they will never fire.
  if (!sc.durable && alive === false)
    return { status: "lost", next: null, expiresAt, endedAt: new Date(next ?? created).toISOString() };
  if (!sc.recurring && next && now > next + 3 * 60_000) return { status: "missed", next, expiresAt, endedAt: null };
  return { status: "scheduled", next, expiresAt, endedAt: null };
}

async function collect(states) {
  const raw = [];
  const schedRaw = [];
  for (const state of states) {
    const mainSession = state.file.includes(`${path.sep}subagents${path.sep}`)
      ? path.basename(path.dirname(path.dirname(state.file)))
      : state.sessionId;
    for (const s of state.shells.values()) {
      if (!s.startedAt && !s.backgroundedAt && !s.finishedAt) continue;
      raw.push({
        ...s,
        sessionId: mainSession,
        cwd: state.cwd,
        outputFile: s.outputFile ?? guessOutputFile(state, s.taskId),
        stopRequestedAt: state.stops.get(s.taskId) ?? null,
      });
    }
    for (const sc of state.schedules.values()) schedRaw.push({ sc, sessionId: mainSession, cwd: state.cwd });
  }
  const pending = raw.filter((s) => !s.finishedAt && s.outputFile).map((s) => s.outputFile);
  const holders = await holdersFor(pending);
  const now = Date.now();
  const out = [];
  for (const s of raw) {
    let status;
    let endedAt = s.finishedAt ?? null;
    let pids = [];
    let outputSize = null;
    let outputMtime = null;
    if (s.outputFile) {
      try {
        const st = await stat(s.outputFile);
        outputSize = st.size;
        outputMtime = st.mtimeMs;
      } catch {
        /* cleaned up */
      }
    }
    if (s.finishedAt) {
      const n = (s.notifiedStatus ?? "").toLowerCase();
      status = n === "completed" || n === "success" ? "completed" : n === "killed" || n === "stopped" ? "killed" : n === "failed" ? "failed" : n || "completed";
      if (status === "failed" && (s.stopRequestedAt || stoppedHere.has(shellKey(s.sessionId, s.taskId)))) status = "killed";
      // Exit codes 129-159 mean "terminated by a signal" (143 = SIGTERM, 137 = SIGKILL, ...):
      // someone stopped the shell; that is not a failure of the command itself.
      if (status === "failed" && s.exitCode > 128 && s.exitCode < 160) status = "killed";
    } else {
      const h = s.outputFile ? holders.get(s.outputFile) : null;
      if (h && h.pids.length) {
        status = "running";
        pids = h.pids;
      } else {
        endedAt = outputMtime ? new Date(outputMtime).toISOString() : (s.backgroundedAt ?? s.startedAt);
        // No notification: Claude Code still appends a trailer to the output file when it reaps the
        // shell — "[killed]" (TaskStop, which sends no notification) or "[exited with code N]".
        const trailer = s.outputFile ? await readTrailer(s.outputFile) : null;
        if (trailer?.killed || s.stopRequestedAt || stoppedHere.has(shellKey(s.sessionId, s.taskId))) {
          status = "killed";
        } else if (trailer && trailer.exitCode != null) {
          s.exitCode = trailer.exitCode;
          status = trailer.exitCode === 0 ? "completed" : trailer.exitCode > 128 && trailer.exitCode < 160 ? "killed" : "failed";
        } else {
          // Nobody holds the output file and nothing was reported: the shell ended while its
          // Claude process wasn't around (host restart, crash, closed session).
          status = "exited";
        }
      }
    }
    const startMs = Date.parse(s.startedAt ?? s.backgroundedAt ?? "") || null;
    const endMs = endedAt ? Date.parse(endedAt) : status === "running" ? now : null;
    const sleepFor = waitSeconds(s.command, s.description);
    const timer = sleepFor && startMs
      ? { seconds: sleepFor, endsAt: new Date(startMs + sleepFor * 1000).toISOString() }
      : null;
    out.push({
      key: shellKey(s.sessionId, s.taskId),
      kind: "shell",
      taskId: s.taskId,
      sessionId: s.sessionId,
      agentId: s.agentId ?? null,
      cwd: s.cwd ?? null,
      command: s.command,
      description: s.description,
      status,
      startedAt: s.startedAt ?? s.backgroundedAt ?? null,
      backgroundedAt: s.backgroundedAt ?? null,
      endedAt,
      runtimeMs: startMs && endMs ? Math.max(0, endMs - startMs) : null,
      timedOutAfterMs: s.timedOutAfterMs ?? null,
      exitCode: s.exitCode ?? null,
      summary: s.summary ?? null,
      pids,
      outputFile: s.outputFile,
      outputSize,
      stopRequested: Boolean(s.stopRequestedAt || stoppedHere.has(shellKey(s.sessionId, s.taskId))),
      timer,
      signal: status === "killed" && s.exitCode > 128 && s.exitCode < 160 ? signalName(s.exitCode - 128) : null,
    });
  }
  if (schedRaw.length) {
    const live = await liveClaudeSessions();
    for (const { sc, sessionId, cwd } of schedRaw) {
      const alive = live ? live.has(sessionId) : null;
      const st = scheduleStatus(sc, alive, now);
      out.push({
        key: `${sessionId}:${sc.kind === "cron" ? "cron" : "wake"}:${sc.id}`,
        kind: sc.kind,
        taskId: sc.id,
        sessionId,
        cwd: cwd ?? null,
        prompt: sc.prompt,
        reason: sc.reason ?? null,
        cron: sc.cron,
        humanSchedule: sc.humanSchedule ?? null,
        recurring: sc.recurring,
        durable: sc.durable,
        delaySeconds: sc.delaySeconds ?? null,
        status: st.status,
        startedAt: sc.createdAt,
        nextFireAt: st.next ? new Date(st.next).toISOString() : null,
        expiresAt: st.expiresAt ? new Date(st.expiresAt).toISOString() : null,
        firedAt: sc.firedAt.map((t) => new Date(t).toISOString()),
        endedAt: st.endedAt,
        sessionAlive: alive,
        runtimeMs: null,
      });
    }
  }
  const active = (x) => (x.status === "running" || x.status === "scheduled" ? 0 : 1);
  out.sort((a, b) => {
    const ra = active(a);
    const rb = active(b);
    if (ra !== rb) return ra - rb;
    return (Date.parse(b.startedAt ?? "") || 0) - (Date.parse(a.startedAt ?? "") || 0);
  });
  return out;
}

// ---------------------------------------------------------------------------------------------
// Output

const TRAILER_RE = /\[(?:(killed)|exited with code (-?\d+))\]\s*$/;

/** Claude Code's end-of-output marker, if present: { killed } or { exitCode }. */
async function readTrailer(file) {
  try {
    const st = await stat(file);
    const len = Math.min(st.size, 256);
    if (!len) return null;
    const fh = await open(file, "r");
    try {
      const buf = Buffer.alloc(len);
      await fh.read(buf, 0, len, st.size - len);
      const m = TRAILER_RE.exec(buf.toString("utf8"));
      if (!m) return null;
      return m[1] ? { killed: true } : { exitCode: Number(m[2]) };
    } finally {
      await fh.close();
    }
  } catch {
    return null;
  }
}

function stripAnsi(s) {
  // CSI, OSC and lone ESC sequences.
  return s
    .replace(/\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)/g, "")
    .replace(/\x1b\[[0-?]*[ -/]*[@-~]/g, "")
    .replace(/\x1b[@-Z\\-_]/g, "");
}

/** Emulate carriage returns (progress bars) and backspaces like a terminal would, roughly. */
export function renderTerminalText(s) {
  const lines = stripAnsi(s).replace(/\r\n/g, "\n").split("\n");
  return lines
    .map((line) => {
      let l = line;
      if (l.includes("\r")) {
        const parts = l.split("\r").filter((p, i, a) => p.length || i === a.length - 1);
        let cur = "";
        for (const p of parts) cur = p + cur.slice(p.length);
        l = cur;
      }
      if (l.includes("\b")) {
        const chars = [];
        for (const ch of l) ch === "\b" ? chars.pop() : chars.push(ch);
        l = chars.join("");
      }
      return l.replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/g, "");
    })
    .join("\n");
}

async function readTail(file, bytes) {
  const st = await stat(file);
  const start = Math.max(0, st.size - bytes);
  const fh = await open(file, "r");
  try {
    const buf = Buffer.alloc(st.size - start);
    const { bytesRead } = await fh.read(buf, 0, buf.length, start);
    let text = buf.subarray(0, bytesRead).toString("utf8");
    if (start > 0) {
      const nl = text.indexOf("\n");
      if (nl >= 0 && nl < 4096) text = text.slice(nl + 1);
    }
    return { size: st.size, truncated: start > 0, text: renderTerminalText(text) };
  } finally {
    await fh.close();
  }
}

// ---------------------------------------------------------------------------------------------
// Backend entry

export async function activate(ctx) {
  const dataRoot = expandHome(process.env.CODEXHOST_DATA_DIR) || path.resolve(ctx.dataDir, "..", "..");
  const stoppedFile = path.join(ctx.dataDir, "stopped.json");
  try {
    for (const [k, v] of Object.entries(JSON.parse(await readFile(stoppedFile, "utf8")))) stoppedHere.set(k, v);
  } catch {
    /* first run */
  }
  async function saveStopped() {
    const entries = [...stoppedHere.entries()].slice(-200);
    try {
      await mkdir(ctx.dataDir, { recursive: true });
      await writeFile(stoppedFile, JSON.stringify(Object.fromEntries(entries)));
    } catch {
      /* best effort */
    }
  }

  async function claudeHome() {
    let fromSettings = "";
    try {
      fromSettings = expandHome((await ctx.readSettings())?.claudeConfigDir);
    } catch {
      /* defaults */
    }
    return fromSettings || expandHome(process.env.CLAUDE_CONFIG_DIR) || path.join(os.homedir(), ".claude");
  }

  async function projectsDir() {
    return path.join(await claudeHome(), "projects");
  }

  /** Locate <projectDir> for a native session id, preferring the cwd slug. */
  async function findProjectDir(root, sessionId, cwd) {
    if (cwd) {
      const guess = path.join(root, cwdSlug(cwd));
      try {
        await stat(path.join(guess, `${sessionId}.jsonl`));
        return guess;
      } catch {
        /* fall back to scanning (long paths are truncated + hashed by Claude Code) */
      }
    }
    let dirs = [];
    try {
      dirs = await readdir(root);
    } catch {
      return null;
    }
    for (const d of dirs) {
      try {
        await stat(path.join(root, d, `${sessionId}.jsonl`));
        return path.join(root, d);
      } catch {
        /* next */
      }
    }
    return null;
  }

  const projectDirCache = new Map();

  async function statesForSessions(sessionIds, cwd) {
    const root = await projectsDir();
    const states = [];
    for (const id of sessionIds) {
      if (!isUuidish(id)) continue;
      let dir = projectDirCache.get(id);
      if (!dir) {
        dir = await findProjectDir(root, id, cwd);
        if (dir) projectDirCache.set(id, dir);
      }
      if (!dir) continue;
      for (const f of await sessionFiles(dir, id)) {
        const s = await refreshFile(f);
        if (s) states.push(s);
      }
    }
    return states;
  }

  let globalCache = { at: 0, hours: 0, states: [] };

  async function statesForRecent(hours) {
    if (globalCache.hours === hours && Date.now() - globalCache.at < GLOBAL_SCAN_TTL_MS) return globalCache.states;
    const root = await projectsDir();
    const since = Date.now() - hours * 3600_000;
    const states = [];
    let dirs = [];
    try {
      dirs = await readdir(root, { withFileTypes: true });
    } catch {
      return states;
    }
    for (const d of dirs) {
      if (!d.isDirectory()) continue;
      const dir = path.join(root, d.name);
      let names = [];
      try {
        names = await readdir(dir);
      } catch {
        continue;
      }
      for (const n of names) {
        if (!n.endsWith(".jsonl")) continue;
        const f = path.join(dir, n);
        let st;
        try {
          st = await stat(f);
        } catch {
          continue;
        }
        const known = files.get(f);
        // Include recently written transcripts, and any transcript that still has unfinished shells.
        const hasOpen = known && [...known.shells.values()].some((s) => !s.finishedAt);
        if (st.mtimeMs < since && !hasOpen) continue;
        const id = n.slice(0, -6);
        projectDirCache.set(id, dir);
        for (const sf of await sessionFiles(dir, id)) {
          const s = await refreshFile(sf);
          if (s) states.push(s);
        }
      }
    }
    globalCache = { at: Date.now(), hours, states };
    return states;
  }

  async function findShell(key) {
    if (typeof key !== "string" || !key.includes(":")) throw new Error("Invalid shell key");
    const sessionId = key.slice(0, key.indexOf(":"));
    if (!isUuidish(sessionId)) throw new Error("Invalid shell key");
    const states = await statesForSessions([sessionId], null);
    const shells = await collect(states);
    const shell = shells.find((s) => s.key === key);
    if (!shell) throw new Error("Shell not found");
    return shell;
  }

  ctx.handle("ping", async () => ({ pid: process.pid, claudeHome: await claudeHome(), dataRoot }));

  /**
   * params: { threadId?: string, cwd?: string, hours?: number }
   *  - threadId: codexhost Thread id (resolved to Claude Code session ids via the mapping store)
   *  - otherwise: every shell from transcripts touched within `hours` (default 24), plus any
   *    still-unfinished shells.
   */
  ctx.handle("shells.list", async (params) => {
    const p = params && typeof params === "object" ? params : {};
    const now = Date.now();
    if (typeof p.threadId === "string" && p.threadId) {
      const { ids, cwd, harnessId } = await nativeSessionsForThread(dataRoot, p.threadId);
      // Fresh web sessions may not be in the mapping store yet; the thread id might itself be a
      // native id (e.g. imported sessions).
      if (!ids.length && isUuidish(p.threadId)) ids.push(p.threadId);
      const states = await statesForSessions(ids, cwd ?? p.cwd ?? null);
      const shells = await collect(states);
      return { now, scope: "thread", harnessId, sessionIds: ids, shells };
    }
    const hours = Math.min(24 * 30, Math.max(1, Number(p.hours) || 24));
    const states = await statesForRecent(hours);
    let shells = await collect(states);
    const since = now - hours * 3600_000;
    shells = shells.filter(
      (s) => s.status === "running" || (Date.parse(s.endedAt ?? s.startedAt ?? "") || 0) >= since,
    );
    const index = await buildThreadIndex(dataRoot, new Set(shells.map((s) => s.sessionId)));
    for (const s of shells) {
      const info = index.get(s.sessionId);
      s.threadId = info?.threadId ?? null;
      s.threadTitle = info?.title ?? null;
    }
    return { now, scope: "all", hours, shells };
  });

  /** params: { key: "<sessionId>:<taskId>", tailBytes?: number } */
  ctx.handle("shells.get", async (params) => {
    const p = params && typeof params === "object" ? params : {};
    const shell = await findShell(p.key);
    const bytes = Math.min(MAX_TAIL, Math.max(1024, Number(p.tailBytes) || DEFAULT_TAIL));
    let output = { size: 0, truncated: false, text: "", missing: true };
    if (shell.outputFile) {
      try {
        output = { ...(await readTail(shell.outputFile, bytes)), missing: false };
      } catch {
        /* file cleaned up by the OS or Claude Code */
      }
    }
    return { now: Date.now(), shell, output };
  });

  /** params: { key, force?: boolean } — signal the process group holding the shell's output. */
  ctx.handle("shells.stop", async (params) => {
    const p = params && typeof params === "object" ? params : {};
    const shell = await findShell(p.key);
    if (shell.status !== "running" || !shell.outputFile) return { ok: false, reason: "not-running" };
    procCache.at = 0; // force a fresh look right before signalling
    const holders = (await holdersFor([shell.outputFile])).get(shell.outputFile);
    if (!holders?.pids.length) return { ok: false, reason: "not-running" };
    const signal = p.force ? "SIGKILL" : "SIGTERM";
    const own = new Set([process.pid, process.ppid]);
    let ownPgid = null;
    try {
      // Never signal our own group.
      ownPgid = Number((await run("ps", ["-o", "pgid=", "-p", String(process.pid)])).stdout.trim()) || null;
    } catch {
      /* ignore */
    }
    const sent = [];
    for (const g of holders.pgids) {
      if (!g || g <= 1 || g === ownPgid) continue;
      try {
        process.kill(-g, signal);
        sent.push(`-${g}`);
      } catch {
        /* already gone */
      }
    }
    if (!sent.length) {
      for (const pid of holders.pids) {
        if (own.has(pid)) continue;
        try {
          process.kill(pid, signal);
          sent.push(String(pid));
        } catch {
          /* already gone */
        }
      }
    }
    procCache.at = 0;
    if (sent.length) {
      stoppedHere.set(shell.key, new Date().toISOString());
      await saveStopped();
    }
    return { ok: sent.length > 0, signal, targets: sent };
  });

  return () => {
    files.clear();
    projectDirCache.clear();
  };
}
