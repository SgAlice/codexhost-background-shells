// Background Shells — list + details browser shared by the Web popover, the page and the widget.
//
//   layout "stack": one pane at a time (list → details), like the CLI's shell dialog.
//   layout "split": list on the left, details on the right (independent page).

import { basename, formatBytes, formatClock, formatDuration, liveRuntime, oneLine } from "./format.mjs";

export function h(tag, attrs = {}, ...children) {
  const el = globalThis.document.createElement(tag);
  for (const [k, v] of Object.entries(attrs ?? {})) {
    if (v == null || v === false) continue;
    if (k === "class") el.className = v;
    else if (k === "text") el.textContent = v;
    else if (k.startsWith("on") && typeof v === "function") el.addEventListener(k.slice(2), v);
    else el.setAttribute(k, v === true ? "" : String(v));
  }
  for (const c of children.flat()) if (c != null && c !== false) el.append(c);
  return el;
}

const LIST_POLL_MS = 2000;
const DETAIL_POLL_MS = 1000;
const TICK_MS = 1000;

/**
 * @param {HTMLElement} host element (inside a shadow root that already adopted CSS)
 * @param {{
 *   invoke: (method: string, params?: any) => Promise<any>,
 *   t: (key: string, vars?: object) => string,
 *   locale?: string,
 *   layout?: "stack" | "split",
 *   params: () => object,                 // params for shells.list
 *   filter?: (shell: any) => boolean,     // client-side filter (e.g. running only)
 *   groupBySession?: boolean,
 *   onClose?: () => void,                 // Esc from the list in stack layout
 *   onList?: (shells: any[]) => void,
 *   signal?: AbortSignal,
 * }} opts
 */
export function createShellBrowser(host, opts) {
  const { invoke, t, locale } = opts;
  const layout = opts.layout ?? "stack";
  const ctrl = new AbortController();
  const signal = ctrl.signal;
  opts.signal?.addEventListener("abort", () => destroy(), { once: true });

  let shells = [];
  let listFetchedAt = Date.now();
  let selected = null; // key
  let detail = null; // { shell, output, fetchedAt }
  let view = layout === "split" ? "both" : "list";
  let listTimer = 0;
  let detailTimer = 0;
  let tickTimer = 0;
  let armedStop = 0;
  let error = null;
  // Detail view refs: rebuilt only when the selection, status or stop-arming changes; otherwise
  // updated in place so scrolling and text selection in the output survive polling.
  let dv = null;

  // ----- skeleton
  const listCount = h("span", { class: "bs-count" });
  const listBody = h("div", { class: "bs-scroll", role: "listbox", tabindex: "0" });
  const listPane = h(
    "section",
    { class: "bs-pane bs-list-pane" },
    h("header", { class: "bs-head" }, h("h2", { text: t("list.title") }), listCount,
      layout === "stack" && opts.onClose ? h("button", { class: "bs-iconbtn", title: t("action.close"), text: "✕", onclick: () => opts.onClose() }) : null),
    listBody,
    layout === "stack" ? h("div", { class: "bs-hint", text: t("list.hint") }) : null,
  );
  const detailPane = h("section", { class: "bs-pane bs-detail-pane" });
  const root = h("div", { class: `bs-browser ${layout}`, tabindex: "-1" }, listPane, detailPane);
  host.append(root);
  renderDetail();
  applyView();

  root.addEventListener("keydown", onKey);

  function applyView() {
    if (layout !== "stack") return;
    listPane.hidden = view !== "list";
    detailPane.hidden = view !== "detail";
  }

  // ----- data
  async function loadList() {
    clearTimeout(listTimer);
    if (signal.aborted) return;
    try {
      const r = await invoke("shells.list", opts.params());
      if (signal.aborted) return;
      shells = (r?.shells ?? []).filter((s) => !opts.filter || opts.filter(s));
      listFetchedAt = Date.now();
      error = null;
      opts.onList?.(shells);
    } catch (e) {
      error = t("error.backend", { msg: e?.message ?? String(e) });
    }
    renderList();
    listTimer = setTimeout(loadList, LIST_POLL_MS);
  }

  async function loadDetail() {
    clearTimeout(detailTimer);
    if (signal.aborted || !selected) return;
    const key = selected;
    try {
      const r = await invoke("shells.get", { key, tailBytes: 128 * 1024 });
      if (signal.aborted || key !== selected) return;
      detail = { ...r, fetchedAt: Date.now() };
    } catch (e) {
      if (key !== selected) return;
      detail = { error: e?.message ?? String(e), fetchedAt: Date.now() };
    }
    renderDetail();
    const running = detail?.shell?.status === "running";
    detailTimer = setTimeout(loadDetail, running ? DETAIL_POLL_MS : DETAIL_POLL_MS * 5);
  }

  function tick() {
    clearTimeout(tickTimer);
    if (signal.aborted) return;
    // Keep running clocks moving between polls.
    for (const el of root.querySelectorAll("[data-runtime-key]")) {
      const s = el.dataset.runtimeKey === detail?.shell?.key && el.dataset.src === "detail"
        ? detail.shell
        : shells.find((x) => x.key === el.dataset.runtimeKey);
      if (s && s.status === "running") {
        const fetched = el.dataset.src === "detail" ? detail.fetchedAt : listFetchedAt;
        el.textContent = formatDuration(liveRuntime(s, fetched));
      }
    }
    for (const el of root.querySelectorAll("[data-countdown]")) el.textContent = countdown(el.dataset.countdown);
    tickTimer = setTimeout(tick, TICK_MS);
  }

  function countdown(iso) {
    const at = Date.parse(iso ?? "");
    if (!at) return "—";
    const ms = at - Date.now();
    if (ms > 1000) return t("sched.in", { d: formatDuration(ms) });
    if (ms > -60_000) return t("sched.now");
    return t("sched.ago", { d: formatDuration(-ms) });
  }

  function isShell(s) {
    return !s.kind || s.kind === "shell";
  }

  function kindLabel(s) {
    if (s.kind === "wakeup") return t("kind.wakeup");
    if (s.kind === "timer") return t("kind.timer");
    return t(s.recurring ? "kind.cron.recurring" : "kind.cron.once");
  }

  function scheduleLine(s) {
    if (s.kind === "wakeup" || s.kind === "timer") return t("sched.wake", { d: formatDuration((s.delaySeconds ?? 0) * 1000) });
    if (s.recurring) return t("sched.every", { cron: s.cron });
    return t("sched.at", { time: formatClock(s.nextFireAt ?? s.firedAt?.[0] ?? s.endedAt, locale) });
  }

  // ----- rendering
  function statusLabel(s) {
    const base = t(`status.${s.status}`);
    if ((s.status === "completed" || s.status === "failed") && s.exitCode != null) return `${base} (exit ${s.exitCode})`;
    if (s.status === "killed" && s.signal) return `${base} (${s.signal})`;
    return base;
  }

  function renderList() {
    const running = shells.filter((s) => s.status === "running" || s.status === "scheduled").length;
    listCount.textContent = shells.length ? `${running}/${shells.length}` : "";
    const scrollTop = listBody.scrollTop;
    listBody.replaceChildren();
    if (error) listBody.append(h("div", { class: "bs-error", text: error }));
    if (!shells.length) {
      if (!error) listBody.append(h("div", { class: "bs-empty", text: t(opts.groupBySession ? "list.emptyAll" : "list.empty") }));
      return;
    }
    let lastGroup = null;
    for (const s of shells) {
      if (opts.groupBySession) {
        const group = s.sessionId;
        if (group !== lastGroup) {
          lastGroup = group;
          const label = s.threadTitle || (s.cwd ? basename(s.cwd) : t("page.unknownSession", { id: s.sessionId.slice(0, 8) }));
          listBody.append(h("div", { class: "bs-group", title: s.cwd ?? "", text: label }));
        }
      }
      if (!isShell(s)) {
        const live = s.status === "scheduled" && s.nextFireAt;
        listBody.append(h(
          "button",
          {
            class: `bs-row${s.key === selected ? " selected" : ""}`,
            role: "option",
            "aria-selected": s.key === selected ? "true" : "false",
            "data-key": s.key,
            title: s.prompt,
            onclick: () => select(s.key, true),
          },
          h("span", { class: `bs-status-dot ${s.status}`, title: statusLabel(s) }),
          h("span", { class: "bs-title", text: oneLine(s.prompt || s.reason || kindLabel(s), 90) }),
          live
            ? h("span", { class: "bs-time", "data-countdown": s.nextFireAt, text: countdown(s.nextFireAt) })
            : h("span", { class: `bs-time bs-status ${s.status}`, text: statusLabel(s) }),
          h("span", { class: "bs-sub", text: `${scheduleLine(s)} · ${kindLabel(s)}` }),
        ));
        continue;
      }
      const row = h(
        "button",
        {
          class: `bs-row${s.key === selected ? " selected" : ""}`,
          role: "option",
          "aria-selected": s.key === selected ? "true" : "false",
          "data-key": s.key,
          title: s.command,
          onclick: () => select(s.key, true),
        },
        h("span", { class: `bs-status-dot ${s.status}`, title: statusLabel(s) }),
        h("span", { class: "bs-title", text: oneLine(s.description || s.command, 90) }),
        s.timer && s.status === "running"
          ? h("span", { class: "bs-time", "data-countdown": s.timer.endsAt, text: countdown(s.timer.endsAt) })
          : h("span", { class: "bs-time", "data-runtime-key": s.key, "data-src": "list", text: formatDuration(liveRuntime(s, listFetchedAt)) }),
        h("span", {
          class: "bs-sub",
          text: s.timer
            ? `${t("sched.timer", { d: formatDuration(s.timer.seconds * 1000) })} · ${t("kind.timer")} · ${s.status === "running" ? t("detail.timerEnds", { time: formatClock(s.timer.endsAt, locale) }) : statusLabel(s)}`
            : s.description ? oneLine(s.command, 160) : `${statusLabel(s)} · ${formatClock(s.startedAt, locale)}`,
        }),
      );
      listBody.append(row);
    }
    listBody.scrollTop = scrollTop;
  }


  function renderDetail() {
    if (!selected) {
      dv = null;
      detailPane.replaceChildren();
      if (layout === "split") detailPane.append(h("div", { class: "bs-placeholder", text: t("page.select") }));
      return;
    }
    const s = detail?.shell ?? shells.find((x) => x.key === selected) ?? null;
    if (s && !isShell(s)) {
      const shape = `${selected}|sched|${s.status}|${s.nextFireAt}|${(s.firedAt ?? []).length}|${s.sessionAlive}`;
      if (!dv || dv.shape !== shape) buildScheduleDetail(s, shape);
      return;
    }
    const shape = `${selected}|${s ? s.status : "none"}|${armedStop ? 1 : 0}|${detail?.error ? 1 : 0}|${s?.stopRequested ? 1 : 0}`;
    if (!dv || dv.shape !== shape) buildDetail(s, shape);
    else updateDetail(s);
  }

  function detailHead(titleKey) {
    return h(
      "header",
      { class: "bs-head" },
      layout === "stack" ? h("button", { class: "bs-iconbtn", title: t("action.back"), text: "←", onclick: back }) : null,
      h("h2", { text: t(titleKey) }),
      layout === "stack" && opts.onClose ? h("button", { class: "bs-iconbtn", title: t("action.close"), text: "✕", onclick: () => opts.onClose() }) : null,
    );
  }

  function buildScheduleDetail(s, shape) {
    detailPane.replaceChildren(detailHead("detail.schedTitle"));
    dv = { key: selected, shape };
    const agent = s.harness === "antigravity" ? "Antigravity" : "Claude";
    const kv = h("dl", { class: "bs-kv" });
    const row = (k, v, cls, vars) => kv.append(h("dt", { text: `${t(k, vars)}:` }), v instanceof Node ? v : h("dd", { class: cls, text: v }));
    row("detail.status", h("dd", {}, h("span", { class: `bs-status ${s.status}`, text: statusLabel(s) })));
    const scopeKey = s.durable ? (s.harness === "antigravity" ? "detail.daemon" : "detail.durable") : "detail.sessionOnly";
    row("detail.type", `${kindLabel(s)} · ${t(scopeKey)}`);
    if (s.kind === "cron") row("detail.schedule", s.humanSchedule && s.humanSchedule !== s.cron ? `${s.cron}  (${s.humanSchedule})` : s.cron);
    else row("detail.schedule", t("sched.wake", { d: formatDuration((s.delaySeconds ?? 0) * 1000) }));
    if (s.nextFireAt && (s.status === "scheduled" || s.status === "missed")) {
      row("detail.nextRun", h("dd", {}, h("span", { text: `${formatClock(s.nextFireAt, locale)}  ` }), h("span", { class: "bs-status scheduled", "data-countdown": s.nextFireAt, text: countdown(s.nextFireAt) })));
    }
    row("detail.fired", s.firedAt?.length ? s.firedAt.map((x) => formatClock(x, locale)).join(", ") : t("detail.never"), s.firedAt?.length ? "" : "muted");
    row("detail.created", formatClock(s.startedAt, locale), "muted");
    if (s.recurring && s.expiresAt) row("detail.expires", formatClock(s.expiresAt, locale), "muted");
    if (s.reason) row("detail.reason", s.reason, "muted");
    if (s.sessionAlive != null) row("detail.process", t(s.sessionAlive ? "detail.alive" : "detail.dead"), "muted", { agent });
    if (s.cwd) row("detail.cwd", s.cwd, "muted");
    row("detail.id", s.taskId, "muted");
    const body = h("div", { class: "bs-detail" }, kv);
    const note = s.status === "lost" ? "note.lost" : s.status === "missed" ? "note.missed" : s.status === "scheduled" ? (s.durable ? "note.durable" : "note.scheduled") : null;
    if (note) body.append(h("div", { class: `bs-note-box ${s.status}`, text: t(note, { agent }) }));
    body.append(h("div", { class: "bs-out-head" }, h("span", { text: `${t("detail.prompt")}:` })));
    body.append(h("pre", { class: "bs-out bs-prompt", tabindex: "0", text: s.prompt || "—" }));
    body.append(h("div", { class: "bs-actions" }, h("button", { class: "bs-btn", text: t("action.copyPrompt"), onclick: (e) => copy(s.prompt, e.currentTarget) })));
    detailPane.append(body);
    if (layout === "stack") detailPane.append(h("div", { class: "bs-hint", text: t("detail.hintNoStop") }));
  }

  function buildDetail(s, shape) {
    const keepScroll = dv && dv.key === selected ? { top: dv.pre?.scrollTop ?? 0, follow: dv.follow } : null;
    detailPane.replaceChildren();
    const head = h(
      "header",
      { class: "bs-head" },
      layout === "stack" ? h("button", { class: "bs-iconbtn", title: t("action.back"), text: "←", onclick: back }) : null,
      h("h2", { text: t("detail.title") }),
      layout === "stack" && opts.onClose ? h("button", { class: "bs-iconbtn", title: t("action.close"), text: "✕", onclick: () => opts.onClose() }) : null,
    );
    detailPane.append(head);
    dv = { key: selected, shape, follow: keepScroll ? keepScroll.follow : true };
    if (!s) {
      detailPane.append(h("div", { class: detail?.error ? "bs-error" : "bs-empty", text: detail?.error ?? "…" }));
      return;
    }
    const running = s.status === "running";
    const kv = h("dl", { class: "bs-kv" });
    const row = (k, v, cls) => {
      const dd = v instanceof Node ? v : h("dd", { class: cls, text: v });
      kv.append(h("dt", { text: `${t(k)}:` }), dd);
      return dd;
    };
    dv.status = h("span", { class: `bs-status ${s.status}`, text: statusLabel(s) });
    row("detail.status", h("dd", {}, dv.status));
    dv.runtime = h("span", { "data-runtime-key": s.key, "data-src": "detail", text: formatDuration(liveRuntime(s, detail?.fetchedAt ?? listFetchedAt)) });
    const rt = h("dd", {}, dv.runtime);
    if (s.timedOutAfterMs) rt.append(h("span", { style: "color:var(--bs-muted)", text: `  (${t("detail.movedAfter", { d: formatDuration(s.timedOutAfterMs) })})` }));
    row("detail.runtime", rt);
    if (s.timer) {
      const dd = h("dd", {}, h("span", { text: `${t("sched.timer", { d: formatDuration(s.timer.seconds * 1000) })} · ${t("detail.timerEnds", { time: formatClock(s.timer.endsAt, locale) })}  ` }));
      if (running) dd.append(h("span", { class: "bs-status scheduled", "data-countdown": s.timer.endsAt, text: countdown(s.timer.endsAt) }));
      row("detail.timer", dd);
    }
    row("detail.command", h("dd", {}, h("div", { class: "bs-cmd", text: s.command || "—" })));
    if (s.description) row("detail.description", s.description);
    row("detail.started", formatClock(s.startedAt, locale), "muted");
    if (s.summary && !running) row("detail.summary", s.summary, "muted");
    if (s.cwd) row("detail.cwd", s.cwd, "muted");
    if (running) dv.pids = row("detail.pids", (s.pids ?? []).join(", ") || "—", "muted");

    const body = h("div", { class: "bs-detail" }, kv);
    if (detail?.error) body.append(h("div", { class: "bs-error", text: detail.error }));
    dv.note = h("span", { class: "bs-note" });
    body.append(h("div", { class: "bs-out-head" }, h("span", { text: `${t("detail.output")}:` }), dv.note));
    dv.pre = h("pre", { class: "bs-out placeholder", tabindex: "0" });
    dv.pre.addEventListener("scroll", () => {
      if (!dv || dv.programmatic) return;
      dv.follow = dv.pre.scrollHeight - dv.pre.scrollTop - dv.pre.clientHeight < 24;
    }, { passive: true });
    body.append(dv.pre);

    const actions = h("div", { class: "bs-actions" });
    if (running) {
      actions.append(h("button", { class: `bs-btn danger${armedStop ? " armed" : ""}`, text: armedStop ? t("action.confirmStop") : t("action.stop"), onclick: () => requestStop() }));
    }
    actions.append(
      h("button", { class: "bs-btn", text: t("action.copyCmd"), onclick: (e) => copy(s.command, e.currentTarget) }),
      (dv.copyOut = h("button", { class: "bs-btn", text: t("action.copy"), onclick: (e) => copy(dv?.text ?? "", e.currentTarget) })),
    );
    body.append(actions);
    detailPane.append(body);
    if (layout === "stack") detailPane.append(h("div", { class: "bs-hint", text: t(running ? "detail.hint" : "detail.hintNoStop") }));
    updateDetail(s);
    if (keepScroll && !dv.follow) {
      dv.programmatic = true;
      dv.pre.scrollTop = keepScroll.top;
      dv.programmatic = false;
    }
  }

  function updateDetail(s) {
    if (!dv?.pre || !s) return;
    dv.status.textContent = statusLabel(s);
    dv.runtime.dataset.src = detail?.shell ? "detail" : "list";
    dv.runtime.textContent = formatDuration(liveRuntime(s, detail?.fetchedAt ?? listFetchedAt));
    if (dv.pids) dv.pids.textContent = (s.pids ?? []).join(", ") || "—";
    const out = detail?.output;
    const running = s.status === "running";
    const text = out && !out.missing ? out.text : "";
    dv.text = text;
    dv.copyOut.disabled = !text;
    dv.note.textContent = out && !out.missing
      ? out.truncated ? t("detail.truncated", { size: formatBytes(out.text.length), total: formatBytes(out.size) }) : formatBytes(out.size)
      : "";
    const shown = text || (!detail ? "…" : out?.missing && !running ? t("detail.outputGone") : t("detail.noOutput"));
    if (dv.pre.textContent !== shown) {
      dv.pre.textContent = shown;
      dv.pre.classList.toggle("placeholder", !text);
      if (dv.follow) {
        dv.programmatic = true;
        dv.pre.scrollTop = dv.pre.scrollHeight;
        dv.programmatic = false;
      }
    }
  }

  async function copy(text, btn) {
    try {
      await globalThis.navigator.clipboard.writeText(text ?? "");
      const old = btn.textContent;
      btn.textContent = t("action.copied");
      setTimeout(() => { if (btn.isConnected) btn.textContent = old; }, 1200);
    } catch {
      /* clipboard blocked */
    }
  }

  async function requestStop() {
    const s = detail?.shell;
    if (!s || s.status !== "running") return;
    if (!armedStop) {
      armedStop = setTimeout(() => { armedStop = 0; renderDetail(); }, 3000);
      renderDetail();
      return;
    }
    clearTimeout(armedStop);
    armedStop = 0;
    const btn = detailPane.querySelector(".bs-btn.danger");
    if (btn) { btn.disabled = true; btn.textContent = t("action.stopping"); }
    try {
      await invoke("shells.stop", { key: s.key });
    } catch (e) {
      detail = { ...detail, error: e?.message ?? String(e) };
    }
    setTimeout(() => { loadDetail(); loadList(); }, 600);
  }

  // ----- navigation
  function select(key, open) {
    if (selected !== key) {
      selected = key;
      detail = null;
      clearTimeout(armedStop);
      armedStop = 0;
    }
    for (const r of listBody.querySelectorAll(".bs-row")) {
      const on = r.dataset.key === key;
      r.classList.toggle("selected", on);
      r.setAttribute("aria-selected", on ? "true" : "false");
    }
    if (open || layout === "split") {
      view = layout === "split" ? "both" : "detail";
      applyView();
      renderDetail();
      loadDetail();
      if (layout === "stack") root.focus({ preventScroll: true });
    }
  }

  function back() {
    if (layout !== "stack") return;
    view = "list";
    clearTimeout(detailTimer);
    clearTimeout(armedStop);
    armedStop = 0;
    applyView();
    renderList();
    listBody.querySelector(".bs-row.selected")?.focus({ preventScroll: false });
  }

  function onKey(e) {
    if (e.defaultPrevented || e.metaKey || e.ctrlKey || e.altKey) return;
    const tag = e.target?.tagName;
    if (tag === "INPUT" || tag === "TEXTAREA") return;
    const inDetail = layout === "split" ? Boolean(selected) && detailPane.contains(e.target) : view === "detail";
    if (e.key === "Escape") {
      if (layout === "stack" && opts.onClose) { e.preventDefault(); opts.onClose(); }
      return;
    }
    if (inDetail || (layout === "split" && selected && !listPane.contains(e.target))) {
      if (e.key === "ArrowLeft" || e.key === "Backspace") { if (layout === "stack") { e.preventDefault(); back(); } }
      else if (e.key === "x" || e.key === "X") { e.preventDefault(); requestStop(); }
      return;
    }
    if (e.key === "ArrowDown" || e.key === "ArrowUp" || e.key === "j" || e.key === "k") {
      e.preventDefault();
      if (!shells.length) return;
      const i = shells.findIndex((s) => s.key === selected);
      const down = e.key === "ArrowDown" || e.key === "j";
      const next = shells[Math.max(0, Math.min(shells.length - 1, i < 0 ? 0 : i + (down ? 1 : -1)))];
      select(next.key, layout === "split");
      listBody.querySelector(`.bs-row[data-key="${CSS.escape(next.key)}"]`)?.focus({ preventScroll: false });
    } else if ((e.key === "Enter" || e.key === " " || e.key === "ArrowRight") && selected) {
      e.preventDefault();
      select(selected, true);
    }
  }

  function destroy() {
    if (signal.aborted) return;
    ctrl.abort();
    clearTimeout(listTimer);
    clearTimeout(detailTimer);
    clearTimeout(tickTimer);
    clearTimeout(armedStop);
    root.removeEventListener("keydown", onKey);
    root.remove();
  }

  loadList().then(() => {
    // In the stack popover, jump straight into the only running shell like the CLI does.
    if (layout === "stack" && opts.autoOpenSingle) {
      const active = shells.filter((s) => s.status === "running" || s.status === "scheduled");
      if (active.length === 1 && shells.length === 1) select(active[0].key, true);
    }
    if (!selected && shells.length && layout === "stack") {
      selected = shells[0].key;
      renderList();
    }
  });
  tick();

  return {
    root,
    destroy,
    refresh: () => { loadList(); if (selected) loadDetail(); },
    focus: () => {
      if (layout === "stack" && view === "list") (listBody.querySelector(".bs-row.selected") ?? listBody).focus({ preventScroll: true });
      else root.focus({ preventScroll: true });
    },
    open: (key) => select(key, true),
  };
}
