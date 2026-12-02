// Background Shells — component CSS, adopted into each entry's own shadow root so the same
// rules work in CH Web (host injection), the page and the widget on Desktop and Web.
// Colours come from the host's --cx-page-* variables, then CH Web's design tokens, then fallbacks.

export const CSS = String.raw`
:host {
  --bs-bg: var(--cx-page-bg, var(--dsw-alias-bg-layer-1, light-dark(#ffffff, #1c1c1c)));
  --bs-surface: var(--cx-page-surface, var(--dsw-alias-bg-layer-2, light-dark(#f5f5f4, #262626)));
  --bs-text: var(--cx-page-text, var(--dsw-alias-label-primary, light-dark(#1f2328, #e6e6e6)));
  --bs-muted: var(--cx-page-text-muted, var(--dsw-alias-label-secondary, light-dark(#6b7280, #9a9a9a)));
  --bs-border: var(--cx-page-border, var(--dsw-alias-border-l2, light-dark(#e5e7eb, #3a3a3a)));
  --bs-accent: var(--cx-page-accent, var(--dsw-alias-state-business-primary, #5fb3a6));
  --bs-danger: var(--cx-page-danger, var(--dsw-alias-state-error-primary, #e5534b));
  --bs-radius: var(--cx-page-radius, var(--dsw-radius-md, 10px));
  --bs-ok: light-dark(#1a7f37, #57ab5a);
  --bs-warn: light-dark(#9a6700, #d4a72c);
  --bs-mono: ui-monospace, "SF Mono", "JetBrains Mono", Menlo, Consolas, monospace;
  color-scheme: light dark;
}
:host(.bs-dock-mount) { display: inline-flex; align-items: center; line-height: 0; }
:host(.bs-dock-mount[hidden]) { display: none; }
* { box-sizing: border-box; }
button { font: inherit; color: inherit; cursor: pointer; }
:focus-visible { outline: 2px solid color-mix(in srgb, var(--bs-accent) 70%, transparent); outline-offset: 2px; }

/* ---------- pill (CH Web composer dock) ---------- */
/* Default: identical to CH Web's own composer stats pills (HostUsageDock) — no colours. */
.bs-pill {
  display: inline-flex; align-items: center; gap: 6px;
  box-sizing: border-box; margin: 0; padding: 1px 8px;
  border: none; border-radius: 999px; background: transparent;
  color: var(--dsw-alias-label-tertiary, var(--bs-muted));
  font-family: inherit;
  font-size: calc(var(--dsh-content-font-size-secondary, 13px) - 1px);
  line-height: calc(20px + var(--dsh-content-font-delta-secondary, 0px));
  font-variant-numeric: tabular-nums;
  white-space: nowrap; pointer-events: auto; cursor: pointer;
}
.bs-pill:hover, .bs-pill:focus-visible, .bs-pill[aria-expanded="true"] {
  background: var(--dsw-alias-interactive-bg-hover, color-mix(in srgb, currentColor 10%, transparent));
  color: var(--dsw-alias-label-secondary, var(--bs-text));
}
.bs-pill .bs-dot, .bs-pill .bs-status-dot { width: 6px; height: 6px; border-radius: 50%; background: currentColor; box-shadow: none; }
/* Plain style never changes colour, whatever the status (failed, lost, missed, ...). */
.bs-pill:not(.accent) .bs-status-dot[class] { background: currentColor; box-shadow: none; }
.bs-pill.is-running .bs-dot { animation: bs-pulse 1.6s ease-in-out infinite; }
.bs-pill .bs-sep { opacity: .7; }
.bs-pill:not(.accent) .bs-num, .bs-pill:not(.accent) .bs-status { color: inherit; font: inherit; }
.bs-pill .bs-ico { width: 14px; height: 14px; flex: none; fill: none; stroke: currentColor; stroke-width: 1.5; stroke-linecap: round; stroke-linejoin: round; margin-right: -2px; }

/* Optional "accent" style (setting): theme accent + status colours. */
.bs-pill.accent {
  border: 1px solid color-mix(in srgb, var(--bs-accent) 35%, transparent);
  background: color-mix(in srgb, var(--bs-accent) 10%, transparent);
  color: var(--bs-accent); font-family: var(--bs-mono); font-size: 12px; line-height: 18px;
}
.bs-pill.accent:hover { border-color: color-mix(in srgb, var(--bs-accent) 70%, transparent); background: color-mix(in srgb, var(--bs-accent) 18%, transparent); color: var(--bs-accent); }
.bs-pill.accent .bs-sep { color: var(--bs-muted); }
.bs-pill.accent .bs-num { color: var(--bs-accent); font-weight: 600; }
.bs-pill.accent .bs-status.running, .bs-pill.accent .bs-status.scheduled { color: var(--bs-accent); }
.bs-pill.accent .bs-status.completed, .bs-pill.accent .bs-status.fired { color: var(--bs-ok); }
.bs-pill.accent .bs-status.failed { color: var(--bs-danger); }
.bs-pill.accent .bs-status.missed, .bs-pill.accent .bs-status.lost { color: var(--bs-warn); }
.bs-pill.accent .bs-status.killed, .bs-pill.accent .bs-status.exited, .bs-pill.accent .bs-status.cancelled, .bs-pill.accent .bs-status.expired { color: var(--bs-muted); }
.bs-pill.accent .bs-status-dot.completed, .bs-pill.accent .bs-status-dot.fired { background: var(--bs-ok); }
.bs-pill.accent .bs-status-dot.failed { background: var(--bs-danger); }
.bs-pill.accent .bs-status-dot.missed, .bs-pill.accent .bs-status-dot.lost { background: var(--bs-warn); }
.bs-pill.accent .bs-status-dot.killed, .bs-pill.accent .bs-status-dot.exited, .bs-pill.accent .bs-status-dot.cancelled, .bs-pill.accent .bs-status-dot.expired { background: var(--bs-muted); }
@keyframes bs-pulse { 0%, 100% { opacity: 1; } 50% { opacity: .25; } }
@media (prefers-reduced-motion: reduce) { .bs-pill.is-running .bs-dot, .bs-status-dot.running { animation: none; } }

/* ---------- popover shell ---------- */
.bs-popover {
  position: fixed; z-index: 2147483000; pointer-events: auto;
  width: min(680px, calc(100vw - 24px)); max-height: min(70vh, 640px);
  display: flex; flex-direction: column;
  background: var(--bs-bg); color: var(--bs-text);
  border: 1px solid var(--bs-border); border-radius: var(--bs-radius);
  box-shadow: 0 12px 40px rgba(0,0,0,.28);
  font: 13px/1.45 system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
  overflow: hidden;
}
.bs-popover[hidden] { display: none; }

/* ---------- browser ---------- */
.bs-browser { display: flex; flex-direction: column; min-height: 0; flex: 1; }
.bs-browser.split { flex-direction: row; height: 100%; }
.bs-pane { display: flex; flex-direction: column; min-height: 0; min-width: 0; }
.bs-browser.split .bs-list-pane { width: 360px; flex: none; border-right: 1px solid var(--bs-border); }
.bs-browser.split .bs-detail-pane { flex: 1; }
.bs-browser.stack .bs-pane { flex: 1; }
.bs-browser.stack .bs-pane[hidden] { display: none; }
@media (max-width: 760px) {
  .bs-browser.split { flex-direction: column; }
  .bs-browser.split .bs-list-pane { width: auto; max-height: 40vh; border-right: 0; border-bottom: 1px solid var(--bs-border); }
}

.bs-head {
  display: flex; align-items: center; gap: 8px;
  padding: 10px 12px 8px; border-bottom: 1px solid var(--bs-border);
}
.bs-head h2 { margin: 0; flex: 1; font: 600 13px/1.4 var(--bs-mono); color: var(--bs-accent); }
.bs-head .bs-count { font: 12px var(--bs-mono); color: var(--bs-muted); }
.bs-iconbtn {
  border: 1px solid transparent; background: transparent; border-radius: 6px;
  padding: 2px 8px; color: var(--bs-muted); font-size: 12px;
}
.bs-iconbtn:hover { color: var(--bs-text); border-color: var(--bs-border); }
.bs-btn {
  border: 1px solid var(--bs-border); background: var(--bs-surface); border-radius: 6px;
  padding: 3px 10px; font-size: 12px;
}
.bs-btn:hover { border-color: color-mix(in srgb, var(--bs-accent) 60%, var(--bs-border)); }
.bs-btn:disabled { opacity: .5; cursor: default; }
.bs-btn.danger { color: var(--bs-danger); }
.bs-btn.danger.armed { background: var(--bs-danger); color: #fff; border-color: var(--bs-danger); }

.bs-scroll { overflow: auto; min-height: 0; flex: 1; }
.bs-scroll:focus-visible, .bs-browser:focus-visible, .bs-out:focus-visible { outline: none; }
.bs-empty, .bs-error { padding: 18px 14px; color: var(--bs-muted); font-size: 12.5px; }
.bs-error { color: var(--bs-danger); }

.bs-group { padding: 8px 12px 2px; font-size: 11px; color: var(--bs-muted); text-transform: none; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.bs-row {
  display: grid; grid-template-columns: 12px 1fr auto; gap: 2px 8px; align-items: baseline;
  width: 100%; padding: 7px 12px; border: 0; border-left: 2px solid transparent;
  background: transparent; text-align: left;
}
.bs-row:hover { background: color-mix(in srgb, var(--bs-surface) 80%, transparent); }
.bs-row.selected { background: var(--bs-surface); border-left-color: var(--bs-accent); }
.bs-row .bs-title { font-size: 12.5px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.bs-row .bs-sub { grid-column: 2 / 4; font: 11.5px var(--bs-mono); color: var(--bs-muted); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.bs-row .bs-time { font: 11.5px var(--bs-mono); color: var(--bs-muted); white-space: nowrap; }
.bs-row .bs-time[data-countdown] { color: var(--bs-accent); }

.bs-status-dot { width: 8px; height: 8px; border-radius: 50%; display: inline-block; background: var(--bs-muted); align-self: center; }
.bs-status-dot.running { background: var(--bs-accent); animation: bs-pulse 1.6s ease-in-out infinite; }
.bs-status-dot.completed { background: var(--bs-ok); }
.bs-status-dot.failed { background: var(--bs-danger); }
.bs-status-dot.killed, .bs-status-dot.exited, .bs-status-dot.cancelled, .bs-status-dot.expired { background: var(--bs-muted); }
.bs-status-dot.scheduled { background: transparent; box-shadow: inset 0 0 0 2px var(--bs-accent); }
.bs-status-dot.fired { background: var(--bs-ok); }
.bs-status-dot.missed, .bs-status-dot.lost { background: var(--bs-warn); }

.bs-status { font-family: var(--bs-mono); }
.bs-status.running { color: var(--bs-accent); }
.bs-status.completed { color: var(--bs-ok); }
.bs-status.failed { color: var(--bs-danger); }
.bs-status.killed, .bs-status.exited, .bs-status.cancelled, .bs-status.expired { color: var(--bs-muted); }
.bs-status.scheduled { color: var(--bs-accent); }
.bs-status.fired { color: var(--bs-ok); }
.bs-status.missed, .bs-status.lost { color: var(--bs-warn); }
.bs-note-box { margin: 10px 0 0; padding: 7px 10px; border-radius: 6px; font-size: 12px; line-height: 1.5;
  border: 1px solid var(--bs-border); background: color-mix(in srgb, var(--bs-surface) 70%, transparent); color: var(--bs-muted); }
.bs-note-box.lost, .bs-note-box.missed { color: var(--bs-warn); border-color: color-mix(in srgb, var(--bs-warn) 45%, var(--bs-border)); }
.bs-out.bs-prompt { flex: none; min-height: 0; max-height: 16em; }

/* ---------- details (CLI-like) ---------- */
.bs-detail { display: flex; flex-direction: column; min-height: 0; flex: 1; padding: 10px 14px 0; }
.bs-kv { display: grid; grid-template-columns: max-content 1fr; gap: 3px 14px; font: 12.5px/1.5 var(--bs-mono); }
.bs-kv dt { font-weight: 700; color: var(--bs-text); }
.bs-kv dd { margin: 0; min-width: 0; overflow-wrap: anywhere; }
.bs-kv dd.muted { color: var(--bs-muted); }
.bs-cmd { white-space: pre-wrap; max-height: 8.5em; overflow: auto; }
.bs-out-head { display: flex; align-items: center; gap: 8px; margin: 12px 0 4px; font: 700 12.5px var(--bs-mono); }
.bs-out-head .bs-note { font-weight: 400; color: var(--bs-muted); flex: 1; font-size: 11.5px; }
.bs-out {
  flex: 1; min-height: 120px; margin: 0; padding: 8px 10px; overflow: auto;
  background: var(--bs-surface); border: 1px solid var(--bs-border); border-radius: 6px;
  font: 12px/1.45 var(--bs-mono); white-space: pre-wrap; overflow-wrap: anywhere; color: var(--bs-text);
}
.bs-out.placeholder { color: var(--bs-muted); }
.bs-actions { display: flex; flex-wrap: wrap; gap: 6px; padding: 8px 0 4px; }
.bs-hint { padding: 6px 12px 8px; font: italic 11.5px var(--bs-mono); color: var(--bs-muted); border-top: 1px solid var(--bs-border); }
.bs-placeholder { margin: auto; color: var(--bs-muted); font-size: 13px; padding: 24px; text-align: center; }

/* ---------- page ---------- */
.bs-page { display: flex; flex-direction: column; height: 100%; min-height: max(480px, 70vh); color: var(--bs-text); background: var(--bs-bg);
  font: 13px/1.45 system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif; }
.bs-page-head { display: flex; align-items: center; gap: 12px; flex-wrap: wrap; padding: 14px 16px; border-bottom: 1px solid var(--bs-border); }
.bs-page-head h1 { margin: 0; font-size: 16px; }
.bs-page-head p { margin: 0; color: var(--bs-muted); font-size: 12px; flex: 1; min-width: 200px; }
.bs-chips { display: inline-flex; gap: 4px; }
.bs-chip { border: 1px solid var(--bs-border); background: transparent; border-radius: 999px; padding: 2px 10px; font-size: 12px; color: var(--bs-muted); }
.bs-chip[aria-pressed="true"] { color: var(--bs-text); background: var(--bs-surface); border-color: var(--bs-accent); }
.bs-page-body { flex: 1; min-height: 0; display: flex; }

/* ---------- widget (Desktop) ---------- */
.bs-widget-badge {
  position: fixed; right: 16px; bottom: 16px; pointer-events: auto;
  display: inline-flex; align-items: center; gap: 6px; padding: 4px 12px;
  border-radius: 999px; border: 1px solid var(--bs-border); background: var(--bs-bg);
  color: var(--bs-accent); font: 12px/18px var(--bs-mono); box-shadow: 0 4px 16px rgba(0,0,0,.2);
}
.bs-widget-badge[hidden] { display: none; }
.bs-widget-badge .bs-dot { width: 6px; height: 6px; border-radius: 50%; background: currentColor; animation: bs-pulse 1.6s ease-in-out infinite; }
`;

export function adoptCss(shadow, extra = "") {
  const text = CSS + extra;
  try {
    const sheet = new CSSStyleSheet();
    sheet.replaceSync(text);
    shadow.adoptedStyleSheets = [...shadow.adoptedStyleSheets, sheet];
  } catch {
    const style = shadow.ownerDocument?.createElement?.("style") ?? globalThis.document.createElement("style");
    style.textContent = text;
    shadow.append(style);
  }
}
