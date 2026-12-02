# Changelog

## 1.1.1 — 2026-12-03

- The composer pill always has color now. Counts use the theme accent (blue in CH Web), and each status word uses its status color (running / scheduled blue, completed / fired green, failed red, cancelled grey). The pill also has a light accent background and border, so it stands out in the composer's stats bar. Before this fix, the whole pill turned grey when nothing was running.

## 1.1.0 — 2026-12-03

- **Scheduled tasks**: prompts scheduled with `CronCreate` (one-shot and recurring) and `ScheduleWakeup` now appear next to background shells. Each one shows its schedule, the next run with a live countdown, when it fired, the 7-day expiry of recurring jobs, and whether the session's Claude process is still alive.
- New statuses: *scheduled*, *fired*, *cancelled* (`CronDelete`), *expired*, *missed*, and *lost*. *Lost* means the session's Claude process has ended, so a session-only job will never fire.
- The pill now reads like `· ⏰ 1 scheduled · next in 4m 12s ·`. The Desktop badge also counts scheduled tasks, and the page filter "Running" is now "Active".
- The plugin is renamed to **Background Shells & Tasks**.


## 1.0.0 — 2026-12-02

- First release.
- CH Web: CLI-style `· N shells ·` pill under the composer; popover with list → Shell details (status, live runtime, command, description, summary, PIDs, live output tail) and two-step Stop. Keys `↑/↓ Enter ← Esc x`.
- Page (Desktop + Web): all background shells grouped by session, filters Running / 24 hours / 7 days.
- Desktop widget: corner badge while shells are running.
- Backend: incremental Claude Code transcript parsing, codexhost thread → Claude session mapping, `lsof` / `/proc` liveness, ANSI stripping and `\r` progress collapsing, stop by process group.
