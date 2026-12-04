// Background Shells — CH Web host injection.
// Puts a CLI-style "· 1 shell ·" pill into the composer dock of the active conversation; clicking
// it opens a popover with the session's background shells (list → details with live output).

import { adoptCss } from "../shared/css.mjs";
import { createShellBrowser, h } from "../shared/browser.mjs";
import { documentLocale, translator } from "../shared/i18n.mjs";
import { formatDuration } from "../shared/format.mjs";

const RECENT_MS = 15 * 60 * 1000;
const FAST_POLL_MS = 2000;
const SLOW_POLL_MS = 6000;

export async function activate(api) {
  const doc = globalThis.document;
  if (!doc) return undefined;
  const t = translator(documentLocale());
  const signal = api.signal;

  let settings = {};
  try {
    settings = (await api.storage.get()) ?? {};
  } catch {
    /* defaults */
  }
  api.track(api.storage.onChange((v) => { settings = v ?? {}; schedule(0); }));

  let session = api.session.getActive();
  api.track(api.session.onChange((next) => {
    const changed = next?.id !== session?.id;
    session = next;
    if (changed) {
      shells = [];
      closePopover(false);
      render();
    }
    schedule(0);
  }));

  /** @type {null | { m: { container: HTMLElement, dispose(): void }, shadow: ShadowRoot, pill: HTMLButtonElement, popover: HTMLElement, dock: Element }} */
  let ui = null;
  let shells = [];
  let browser = null;
  let timer = 0;
  let inflight = false;

  function currentDock() {
    return doc.querySelector('[data-cx-region="conversation"] [data-cx-region="composer-dock"]');
  }

  function ensureUi() {
    const dock = currentDock();
    if (ui && ui.m.container.isConnected && ui.dock === dock) return ui;
    if (ui) {
      const old = ui;
      closePopover(false);
      ui = null;
      old.m.dispose();
    }
    if (!dock) return null;
    const m = api.dom.mount("composer-dock", "append");
    if (!m) return null;
    m.container.classList.add("bs-dock-mount");
    const shadow = m.container.attachShadow({ mode: "open" });
    adoptCss(shadow);
    const pill = h("button", { class: "bs-pill", type: "button", title: t("pill.title"), "aria-haspopup": "dialog", "aria-expanded": "false" });
    pill.addEventListener("click", () => (browser ? closePopover() : openPopover()));
    const popover = h("div", { class: "bs-popover", role: "dialog", "aria-label": t("list.title"), hidden: true });
    shadow.append(pill, popover);
    ui = { m, shadow, pill, popover, dock };
    return ui;
  }

  function visibleShells() {
    const mode = settings.pill ?? "auto";
    if (mode === "always") return shells;
    if (mode === "running") return shells.filter(isActive);
    const now = Date.now();
    return shells.filter(
      (s) =>
        isActive(s) ||
        now - (Date.parse(s.endedAt ?? s.nextFireAt ?? s.startedAt ?? "") || 0) < RECENT_MS,
    );
  }

  function render() {
    const usable = session && !session.isBlank && !session.isRemote;
    const list = usable ? visibleShells() : [];
    const show = list.length > 0 || Boolean(browser);
    if (!show) {
      if (ui) ui.m.container.hidden = true;
      return;
    }
    const u = ensureUi();
    if (!u) return;
    u.m.container.hidden = false;
    // `sleep N` shells are timers: count them with scheduled tasks and show their countdown.
    const isTimer = (s) => (!s.kind || s.kind === "shell") && Boolean(s.timer);
    const shellList = list.filter((s) => (!s.kind || s.kind === "shell") && !s.timer);
    const schedList = list.filter((s) => (s.kind && s.kind !== "shell") || isTimer(s));
    const running = shellList.filter((s) => s.status === "running").length;
    const pending = schedList.filter((s) => s.status === "scheduled" || (isTimer(s) && s.status === "running"));
    const fireAt = (s) => Date.parse((isTimer(s) ? s.timer.endsAt : s.nextFireAt) ?? "");
    const latest = list[0];
    const parts = [];
    const sep = () => h("span", { class: "bs-sep", text: "·" });
    const status = (st) => h("span", { class: `bs-status ${st}`, text: t(`status.${st}`) });
    if (shellList.length) {
      const n = running || shellList.length;
      parts.push(h("span", { class: "bs-num", text: t(n === 1 ? "pill.one" : "pill.many", { n }) }));
      parts.push(sep(), status(running ? "running" : shellList[0].status));
    }
    if (schedList.length) {
      if (parts.length) parts.push(sep());
      const n = pending.length || schedList.length;
      const isTimerIcon = (s) => isTimer(s) || s.kind === "timer";
      const timerOnly = (pending.length ? pending : schedList).every(isTimerIcon);
      parts.push(icon(timerOnly ? "timer" : "clock"), h("span", { class: "bs-num", text: t(n === 1 ? "pill.sched.one" : "pill.sched.many", { n }) }));
      const next = pending.map(fireAt).filter(Boolean).sort((a, b) => a - b)[0];
      parts.push(sep());
      if (next) parts.push(h("span", { class: "bs-status scheduled", "data-countdown": new Date(next).toISOString(), text: countdownText(next) }));
      else parts.push(status(pending.length ? (isTimer(pending[0]) ? "running" : "scheduled") : schedList[0].status));
    }
    const active = running || pending.length;
    const accent = settings.pillStyle === "accent";
    u.pill.className = `bs-pill${active ? " is-running" : ""}${accent ? " accent" : ""}`;
    u.pill.replaceChildren(
      active
        ? h("span", { class: "bs-dot" })
        : h("span", { class: `bs-status-dot ${latest?.status ?? "completed"}`, style: "width:6px;height:6px" }),
      ...parts,
    );
  }

  /** Monochrome line icons (like CH Web's own stats icons) instead of colour emoji. */
  function icon(kind) {
    const NS = "http://www.w3.org/2000/svg";
    const svg = doc.createElementNS(NS, "svg");
    svg.setAttribute("viewBox", "0 0 16 16");
    svg.setAttribute("class", "bs-ico");
    svg.setAttribute("aria-hidden", "true");
    const paths = kind === "timer"
      ? ["M8 15a5.5 5.5 0 1 0 0-11 5.5 5.5 0 0 0 0 11Z", "M8 6.5v3l1.8 1.2", "M6.5 1.5h3", "M8 1.5V4"]
      : ["M8 14.5a6 6 0 1 0 0-12 6 6 0 0 0 0 12Z", "M8 5v3.5l2.2 1.4"];
    for (const d of paths) {
      const path = doc.createElementNS(NS, "path");
      path.setAttribute("d", d);
      svg.append(path);
    }
    return svg;
  }

  function isActive(s) {
    return s.status === "running" || s.status === "scheduled";
  }

  function countdownText(at) {
    const ms = at - Date.now();
    return ms > 1000 ? t("pill.next", { d: formatDuration(ms) }) : t("sched.now");
  }

  // Keep the pill's countdown ticking between polls.
  const tickPill = () => {
    if (signal.aborted) return;
    const el = ui?.pill.querySelector("[data-countdown]");
    if (el) el.textContent = countdownText(Date.parse(el.dataset.countdown));
    setTimeout(tickPill, 1000);
  };
  tickPill();

  async function poll() {
    clearTimeout(timer);
    if (signal.aborted) return;
    const usable = session && !session.isBlank && !session.isRemote;
    if (usable && !inflight) {
      inflight = true;
      const id = session.id;
      try {
        const r = await api.backend.invoke("shells.list", { threadId: id, cwd: session.cwd ?? null });
        if (session?.id === id) shells = r?.shells ?? [];
      } catch {
        /* backend restarting; keep the last state */
      } finally {
        inflight = false;
      }
    }
    if (!usable) shells = [];
    render();
    const fast = shells.some(isActive) || session?.running || browser;
    timer = setTimeout(poll, fast ? FAST_POLL_MS : SLOW_POLL_MS);
  }

  function schedule(ms) {
    clearTimeout(timer);
    timer = setTimeout(poll, ms);
  }

  // ----- popover
  function placePopover() {
    if (!ui || !browser) return;
    const r = ui.pill.getBoundingClientRect();
    const vw = globalThis.innerWidth;
    const vh = globalThis.innerHeight;
    const width = Math.min(680, vw - 24);
    const left = Math.max(12, Math.min(vw - width - 12, r.left + r.width / 2 - width / 2));
    const p = ui.popover;
    p.style.left = `${left}px`;
    p.style.width = `${width}px`;
    const above = r.top - 12;
    const below = vh - r.bottom - 12;
    if (above >= 260 || above >= below) {
      p.style.top = "";
      p.style.bottom = `${vh - r.top + 8}px`;
      p.style.maxHeight = `${Math.max(200, Math.min(640, above - 8))}px`;
    } else {
      p.style.bottom = "";
      p.style.top = `${r.bottom + 8}px`;
      p.style.maxHeight = `${Math.max(200, Math.min(640, below - 8))}px`;
    }
  }

  function openPopover() {
    const u = ensureUi();
    if (!u || browser || !session) return;
    const threadId = session.id;
    const cwd = session.cwd ?? null;
    u.popover.hidden = false;
    u.pill.setAttribute("aria-expanded", "true");
    browser = createShellBrowser(u.popover, {
      invoke: (m, p) => api.backend.invoke(m, p),
      t,
      locale: documentLocale(),
      layout: "stack",
      params: () => ({ threadId, cwd }),
      onClose: closePopover,
      autoOpenSingle: true,
      signal,
    });
    placePopover();
    requestAnimationFrame(() => browser?.focus());
    schedule(0);
  }

  function closePopover(rerender = true) {
    if (!browser) return;
    browser.destroy();
    browser = null;
    if (ui) {
      ui.popover.hidden = true;
      ui.pill.setAttribute("aria-expanded", "false");
      if (ui.shadow.activeElement) ui.pill.focus({ preventScroll: true });
    }
    if (rerender) render();
  }

  const onPointerDown = (e) => {
    if (!browser || !ui) return;
    const path = e.composedPath();
    if (path.includes(ui.popover) || path.includes(ui.pill)) return;
    closePopover();
  };
  const onResize = () => placePopover();
  doc.addEventListener("pointerdown", onPointerDown, { capture: true, signal });
  globalThis.addEventListener("resize", onResize, { signal });

  schedule(0);

  return () => {
    clearTimeout(timer);
    closePopover(false);
    ui?.m.dispose();
    ui = null;
  };
}
