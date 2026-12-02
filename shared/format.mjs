// Background Shells — formatting helpers.

export function formatDuration(ms) {
  if (ms == null || !Number.isFinite(ms)) return "—";
  const s = Math.max(0, Math.floor(ms / 1000));
  const d = Math.floor(s / 86400);
  const h = Math.floor((s % 86400) / 3600);
  const m = Math.floor((s % 3600) / 60);
  const sec = s % 60;
  if (d) return h ? `${d}d ${h}h` : `${d}d`;
  if (h) return m ? `${h}h ${m}m` : `${h}h`;
  if (m) return sec ? `${m}m ${sec}s` : `${m}m`;
  return `${sec}s`;
}

export function formatBytes(n) {
  if (n == null || !Number.isFinite(n)) return "—";
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(n < 10240 ? 1 : 0)} KB`;
  return `${(n / 1024 / 1024).toFixed(1)} MB`;
}

export function formatClock(iso, locale) {
  const t = Date.parse(iso ?? "");
  if (!t) return "—";
  const d = new Date(t);
  const sameDay = new Date().toDateString() === d.toDateString();
  try {
    return d.toLocaleString(locale || undefined, sameDay
      ? { hour: "2-digit", minute: "2-digit", second: "2-digit" }
      : { month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit" });
  } catch {
    return d.toISOString();
  }
}

/** Live runtime: running shells keep ticking on the client between polls. */
export function liveRuntime(shell, fetchedAt) {
  if (shell.runtimeMs == null) return null;
  return shell.status === "running" ? shell.runtimeMs + (Date.now() - fetchedAt) : shell.runtimeMs;
}

export function oneLine(s, max = 140) {
  const v = String(s ?? "").replace(/\s+/g, " ").trim();
  return v.length > max ? `${v.slice(0, max - 1)}…` : v;
}

export function basename(p) {
  const v = String(p ?? "").replace(/[\\/]+$/, "");
  return v.slice(v.lastIndexOf("/") + 1) || v;
}
