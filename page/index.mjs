// Background Shells — independent page (Desktop + Web): every background shell across sessions.

import { adoptCss } from "../shared/css.mjs";
import { createShellBrowser, h } from "../shared/browser.mjs";
import { translator } from "../shared/i18n.mjs";

const FILTERS = [
  { id: "running", key: "page.filterRunning", hours: 24 * 30, running: true },
  { id: "24h", key: "page.filter24h", hours: 24 },
  { id: "7d", key: "page.filter7d", hours: 24 * 7 },
];

export async function mount(root, api) {
  const shadow = ownShadow(root);
  adoptCss(shadow);

  let filter = "24h";
  try {
    const saved = globalThis.localStorage?.getItem(`${api.id}:page-filter`);
    if (FILTERS.some((f) => f.id === saved)) filter = saved;
  } catch {
    /* storage blocked */
  }

  let locale = api.locale;
  let browser = null;
  const page = h("div", { class: "bs-page" });
  shadow.append(page);

  function build() {
    browser?.destroy();
    const t = translator(locale);
    const chips = h("div", { class: "bs-chips", role: "group" });
    for (const f of FILTERS) {
      chips.append(
        h("button", {
          class: "bs-chip",
          "aria-pressed": String(f.id === filter),
          text: t(f.key),
          onclick: () => {
            filter = f.id;
            try {
              globalThis.localStorage?.setItem(`${api.id}:page-filter`, filter);
            } catch {
              /* ignore */
            }
            build();
          },
        }),
      );
    }
    const body = h("div", { class: "bs-page-body" });
    page.replaceChildren(
      h("header", { class: "bs-page-head" }, h("h1", { text: t("page.title") }), h("p", { text: t("page.subtitle") }), chips),
      body,
    );
    const f = FILTERS.find((x) => x.id === filter) ?? FILTERS[1];
    browser = createShellBrowser(body, {
      invoke: (m, p) => api.backend.invoke(m, p),
      t,
      locale,
      layout: "split",
      params: () => ({ hours: f.hours }),
      filter: f.running ? (s) => s.status === "running" || s.status === "scheduled" : undefined,
      groupBySession: true,
      signal: api.signal,
    });
  }

  build();
  const offLocale = api.onLocaleChange((l) => {
    locale = l;
    build();
  });

  return () => {
    offLocale();
    browser?.destroy();
    page.remove();
  };
}

function ownShadow(root) {
  try {
    return root.shadowRoot ?? root.attachShadow({ mode: "open" });
  } catch {
    return root; // already a shadow host we cannot reuse: render in place
  }
}
