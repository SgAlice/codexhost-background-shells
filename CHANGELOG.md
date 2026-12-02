# Changelog

## 1.0.0 — 2026-12-02

- First release.
- CH Web: CLI-style `· N shells ·` pill under the composer; popover with list → Shell details (status, live runtime, command, description, summary, PIDs, live output tail) and two-step Stop. Keys `↑/↓ Enter ← Esc x`.
- Page (Desktop + Web): all background shells grouped by session, filters Running / 24 hours / 7 days.
- Desktop widget: corner badge while shells are running.
- Backend: incremental Claude Code transcript parsing, codexhost thread → Claude session mapping, `lsof` / `/proc` liveness, ANSI stripping and `\r` progress collapsing, stop by process group.
