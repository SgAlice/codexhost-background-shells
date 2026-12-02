// Background Shells — main-window widget.
// On Desktop: a small badge in the bottom-right corner while any agent shell is running; clicking
// it opens the same list/details popover. On CH Web the composer pill (web entry) already covers
// this per session, so the widget stays empty there.
// Only the badge and the popover use pointer-events: auto; the overlay never blocks clicks.

import { adoptCss } from "../shared/css.mjs";
import { createShellBrowser, h } from "../shared/browser.mjs";
import { translator } from "../shared/i18n.mjs";

const POLL_MS = 4000;

export async function mount(root, api) {
  if (api.hostTarget !== "desktop") return () => {};
  let settings = {};
  try {
    settings = (await api.storage.get()) ?? {};
  } catch {
    /* defaults */
  }
  const shadow = ownShadow(root);
  adoptCss(shadow, `.bs-popover { right: 16px; bottom: 56px; width: min(680px, calc(100vw - 32px)); }`);
  let t = translator(api.locale);
  const badge = h("button", { class: "bs-widget-badge", type: "button", hidden: true, title: t("widget.title") });
  const popover = h("div", { class: "bs-popover", role: "dialog", hidden: true });
  shadow.append(badge, popover);

  let browser = null;
  let running = [];
  let timer = 0;

  function render() {
    const enabled = settings.desktopBadge !== false;
    badge.hidden = !enabled || (!running.length && !browser);
    const shellsN = running.filter((s) => (!s.kind || s.kind === "shell") && !s.timer).length;
    const schedN = running.length - shellsN;
    const parts = [];
    if (shellsN) parts.push(`${t(shellsN === 1 ? "pill.one" : "pill.many", { n: shellsN })} · ${t("pill.running")}`);
    if (schedN) parts.push(`⏰ ${t(schedN === 1 ? "pill.sched.one" : "pill.sched.many", { n: schedN })}`);
    badge.replaceChildren(h("span", { class: "bs-dot" }), h("span", { text: parts.join(" · ") }));
  }

  async function poll() {
    clearTimeout(timer);
    if (api.signal.aborted) return;
    try {
      const r = await api.backend.invoke("shells.list", { hours: 24 });
      running = (r?.shells ?? []).filter((s) => s.status === "running" || s.status === "scheduled");
    } catch {
      /* backend restarting */
    }
    render();
    timer = setTimeout(poll, POLL_MS);
  }

  function open() {
    if (browser) return close();
    popover.hidden = false;
    browser = createShellBrowser(popover, {
      invoke: (m, p) => api.backend.invoke(m, p),
      t,
      locale: api.locale,
      layout: "stack",
      params: () => ({ hours: 24 * 30 }),
      filter: (s) => s.status === "running" || s.status === "scheduled" || Date.now() - (Date.parse(s.endedAt ?? "") || 0) < 15 * 60 * 1000,
      groupBySession: true,
      onClose: close,
      autoOpenSingle: true,
      signal: api.signal,
    });
    requestAnimationFrame(() => browser?.focus());
  }

  function close() {
    browser?.destroy();
    browser = null;
    popover.hidden = true;
    render();
  }

  badge.addEventListener("click", open);
  const onDown = (e) => {
    if (!browser) return;
    const path = e.composedPath();
    if (!path.includes(popover) && !path.includes(badge)) close();
  };
  globalThis.document.addEventListener("pointerdown", onDown, { capture: true, signal: api.signal });
  const offStorage = api.storage.onChange((v) => {
    settings = v ?? {};
    render();
  });
  const offLocale = api.onLocaleChange((l) => {
    t = translator(l);
    render();
  });

  poll();

  return () => {
    clearTimeout(timer);
    offStorage();
    offLocale();
    close();
    badge.remove();
    popover.remove();
  };
}

function ownShadow(root) {
  try {
    return root.shadowRoot ?? root.attachShadow({ mode: "open" });
  } catch {
    return root; // already a shadow host we cannot reuse: render in place
  }
}
