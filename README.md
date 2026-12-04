# Shell后台面板 · Shell Background Panel

![Background tasks](assets/preview-list.png)

codexhost 插件（`manifestVersion: 2`）。Claude Code 或 Antigravity Agent 在后台启动命令（或命令超时转入后台）后，codexhost 会把这一轮显示为「已完成」，界面上看不到 Shell 仍在运行。本插件把类似 CLI 的 `· 1 shell ·` 与「Shell 详情」视图带到 codexhost。

从 1.5 起同时支持 **Claude Code** 与 **Antigravity** 会话。只用于等待的后台 Shell（`sleep N`、`caffeinate -t N`、perl/python/node 的定时等待、ping 本机等，或说明为「Wait 5 minutes」的 Shell）会显示为**计时器**（标记中计入定时并显示倒计时）；同时显示 Claude Code 的 `CronCreate` / `ScheduleWakeup` 与 Antigravity 的 `schedule` 创建的**定时任务**：下次执行时间与倒计时、是否已执行、是否已取消，以及会话进程结束后任务是否已丢失。

> A codexhost plugin that shows the background shells and scheduled tasks a Claude Code or Antigravity agent left running: a CLI-style `· 1 shell ·` pill under the composer, Shell details with live output and Stop, and a page listing shells across all sessions.

| 入口 | 作用 |
| --- | --- |
| `web` | CH Web：当前会话输入框下方显示 `· N shells · 运行中 · ⏰ N 个定时 · 4m 后执行 ·`，点击打开列表 → 详情（Shell：状态、运行时长、命令、实时输出、停止；定时任务：计划、倒计时、执行记录、提示词） |
| `page` | Desktop / Web 独立页面：按会话分组列出所有后台 Shell，筛选「运行中 / 24 小时 / 7 天」 |
| `widget` | 仅 Desktop：有 Shell 运行时在右下角显示标记（Web 由 `web` 入口负责，挂件不渲染） |
| `backend` | 单实例 Node 后端：增量读取 `~/.claude/projects/**.jsonl` 与 `~/.gemini/antigravity-cli/brain/**/transcript.jsonl`、读取后台任务日志、判断进程是否运行、按进程组发送 `SIGTERM` 停止 |

快捷键（与 CLI 相同）：`↑/↓` 选择 · `Enter` 打开 · `←` 返回 · `Esc` 关闭 · `x` 停止（按两次确认）。

## 目录

```
manifest.json
backend/index.mjs        # 无依赖 Node 后端（shells.list / shells.get / shells.stop / ping）
web/index.mjs            # CH Web 注入：输入框下方标记 + 弹出面板
page/index.mjs, style.css
widget/index.mjs, style.css
shared/                  # 三个前端入口共用：browser.mjs（列表/详情）、css.mjs、i18n.mjs（en/zh-CN/ja）、format.mjs
assets/                  # icon.png、截图
```

## 安装

1. 从 [Releases](https://github.com/SgAlice/codexhost-background-shells/releases/latest) 下载 `background-shells-<version>.zip`；或自行打包：`./scripts/pack.sh` → `dist/background-shells-<version>.zip`（`manifest.json` 位于 ZIP 根）。
2. **Desktop**：「设置 → 插件」→ 导入 → 选择 `.zip`（开发期也可选择本仓库的本地目录）→ 启用。
3. **Web**：左侧「插件」工作区 → 导入 `.zip` 或本地目录 → 启用。启用后可在插件工作区顶部的切页栏打开「后台 Shell」页面；回到任意 Claude Code 会话，有后台 Shell 时输入框下方会出现标记。
4. 设置（插件详情弹窗）：标记显示时机（运行中及结束后 15 分钟 / 仅运行中 / 始终）、Desktop 角落标记、Claude Code 配置目录。

## 发布 GitHub Release

```bash
git tag v1.0.0 && git push origin v1.0.0
./scripts/pack.sh
gh release create v1.0.0 dist/background-shells-1.0.0.zip \
  --title "Background Shells 1.0.0" --notes-file CHANGELOG.md
```

更新时：改 `manifest.json` 的 `version` 与 `CHANGELOG.md` → 重新打包 → 新 tag + `gh release create`。市场索引优先拉取最新正式 Release 的 `.zip` 资产。

## 限制

- 支持 Claude Code 与 Antigravity 会话；Codex 会话暂不支持。
- 定时任务的「已执行」通过会话记录中再次出现的提示词判断；`ScheduleWakeup` 若使用 `/loop` 哨兵提示词，可能显示为「未执行」。
- 远程会话不可见（后端读取本机文件）。
- Windows 无法判断运行状态和停止（没有 `lsof`）；Linux 使用 `/proc`。
- 「停止」会向持有该 Shell 输出文件的进程组发送 `SIGTERM`。Claude Code 会把它报告为 `failed (exit 143/144)`，插件记住由自己停止的 Shell 并显示为「已停止」。

## License

MIT
