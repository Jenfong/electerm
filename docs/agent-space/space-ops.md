# Agent Space 操作

在 P0–P2 之上。应用身份没有改：`org.jenfong.electerm-space`，显示名 electerm Space，数据目录 `electerm-space`，MCP 默认端口仍是 `30838`。`agentSpaceMode` 默认关闭。

人在应用里操作 Space，不必只看 JSON：

- 左侧书签图标上的数字是当前 Space 数量。打开侧栏后切到 Spaces。
- 每个 Space 列出它自己的会话。点 Terminal 或 SFTP 会打开那个会话的真实终端或文件面板。这是人自己点的，Agent 开标签时仍然不改当前可见标签。
- Take over 之后，Agent 再写终端会得到 `INPUT_LOCKED`。Hand back 交回去。
- Finish 关掉这个 Space 里的会话。勾了 Keep 的标签留着，并退出 Space。用户自己打开的、不属于任何 Space 的标签不会被关。

Agent 侧：

- `space_use` 用任务名开始或恢复。别人还连着的同名 Space 不会被并进去，而是新建一个。断线后的同名 Space 会恢复成原来的 `spaceId`。
- `space_finish` 的 `keepTabIds` 是要留给用户的标签。不在这个 Space 里的 id 会直接拒绝，什么都不关。
- 技能说明在 `skills/electerm-space/SKILL.md`。没有做 xterm 的浏览器快照接口。

关窗口后 SSH 仍然会断。这一轮没有把 PTY 从渲染进程搬出来。
