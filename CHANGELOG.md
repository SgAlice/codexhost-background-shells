# Changelog

## 1.5.0 — 2026-12-04

- **Antigravity support**: background `run_command` shells and `schedule` tasks (one-shot timers and recurring crons) in CodexHost Antigravity sessions are now tracked alongside Claude Code sessions.
  - Incrementally parses `~/.gemini/antigravity-cli/brain/<sessionId>/.system_generated/logs/transcript.jsonl` and reads live output from `.system_generated/tasks/task-*.log`.
  - Detects live Antigravity sessions via open `conversations/<sessionId>.db` handles and matches running background commands to their isolated child shell process groups for live PIDs and safe Stop (`SIGTERM` to the command's own PGID without affecting `agy`).
  - Recognizes `schedule` timers (`DurationSeconds`), recurring crons (`CronExpression`, `IsDaemon`, `MaxIterations`), `manage_task` cancellations, firing notifications, and server-restart notices.
  - Adds an optional **Antigravity data folder** setting (`antigravityConfigDir`).

## 1.4.0 — 2026-12-03

- Renamed to **Shell后台面板 / Shell Background Panel**. The extension ID stays `background-shells`, so existing installs update in place.

## 1.3.0 — 2026-12-03

- **More timers recognised.** Besides `sleep N`, these wait-only shells are now shown as timers with a countdown: `caffeinate -t N`, `perl -e 'select(undef,undef,undef,N)'` and `perl`/`ruby -e 'sleep N'`, `python3 -c 'import time; time.sleep(N)'`, `node -e 'setTimeout(()=>{},MS)'`, `ping -c N -i I` to localhost (or lasting 30 s or more), and `timeout N tail -f /dev/null`.
- When the command is not recognised, the agent's description can still mark a shell as a timer, for example "Wait 5 minutes", "5分待つ" or "等待5分钟".
- Timer labels no longer say "sleep": `⏱ 5m · Timer`.

## 1.2.4 — 2026-12-03

- Fixed: shells that an agent stopped with `TaskStop` were shown as "exited (unreported)". Claude Code sends no completion notice for `TaskStop`; it only writes `[killed]` at the end of the output file. The plugin now reads that marker, and the `[exited with code N]` marker, so these shells show as **stopped**, **completed** or **failed**.
- Clearer wording for shells whose result really is unknown: "ended (result unknown)" (zh-CN: 已结束（结果未知）, ja: 終了（結果不明）).

## 1.2.3 — 2026-12-03

- Plain pill style: the status dot now stays grey in every state. Before this fix, it still turned red for failed shells (and could get a coloured ring for scheduled tasks). With the plain style, the pill never changes colour, whatever happens: errors, lost or missed schedules, and so on. Colours only appear if you choose *Accent colours*.

## 1.2.2 — 2026-12-03

- The composer pill now looks exactly like CH Web's own stats next to it by default: the same font, size and grey text colour, no background or border, and the same hover highlight. All colours are removed.
- The clock and timer icons in the pill are now monochrome line icons, like the neighbouring stats icons, instead of colour emoji.
- New setting **Pill style**: *Plain* (default) or *Accent colours* (the coloured look of 1.1.1).

## 1.2.1 — 2026-12-03

- Shells that end with a signal exit code (129–159, for example 143 = SIGTERM) are now shown as **stopped** (grey, with the signal name when it is known) instead of **failed** (red). When a shell is stopped from outside (`kill`, a service restart, or the plugin's Stop button), Claude Code reports it as "failed with exit code 143/144", which made the list look full of errors. Real failures such as `exit 1` or `exit 128` stay red.

## 1.2.0 — 2026-12-03

- **Sleep timers**: background shells that start with `sleep N` (for example `sleep 300 && echo done` or `sleep 5m; …`) are shown as timers. They count as scheduled in the pill (`· ⏱ 1 scheduled · next in 3m 25s ·`), and the list and details show the end time with a live countdown. You can still stop them like any other shell.
- Shorter durations: `5m` instead of `5m 0s`, and `2h` instead of `2h 0m`.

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
