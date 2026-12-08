# Agent Space 是验证，不是产品

electerm Space 只用来验证「多个 Agent 不抢同一个标签」和「人可以接管 Space」。它不是要发布的应用。不要再把试用包当成交付物。官方 electerm 的仓库没有、也不该有对应的 PR。fork PR #1 不要合并。

## 设计里站住的部分

`agentSpaceMode` 默认关闭。打开之后，MCP 会话先 `space_create` / `space_attach`，或用任务名 `space_use` 开始或恢复。省略 `tabId` 只在本 Space 里解析；别的 Space 的 `tabId` 是 `TAB_NOT_IN_SPACE`，命令不会执行。Agent 开的标签不改用户正在看的 `store.activeTabId`。用户锁住之后，Agent 写终端得到 `INPUT_LOCKED`；交还用 hand back。`space_finish` 可以留下指定标签，用户自己的非 Space 标签不动。

应用里的 Spaces 侧栏可以列出 Space、打开真实终端或 SFTP、接管、交还、结束。这些都在本机测试里走过，没有改成浏览器快照接口。

Mac 身份也分开了：`org.jenfong.electerm-space`，只注册 `electerm-space://`，不抢 `ssh://` 和 `.vv`，MCP 默认端口 `30838`，更新源不走官方 `electerm/electerm`。

## Mac 上实际看到的

试用包 `e0008b22`（SHA-256 `fbad0b49106f7e70c18c26f5bf9817e765afc595d6c6c0f20d922b44e8689961`）不能算导入已修好。

2026-12-08 冷启动：只停 Space，删掉 `~/Library/Application Support/electerm Space` 后再打开。官方 `electerm.db` 的 SHA-256 在 Space 运行前后都是 `6535c97871755b95446f4b1f1785e181ceed8a365f2c9b660eff7ebda364bb71`（33 个书签，3 个分组），官方库没有被写。

Space 在几秒内建出空的 `users/default_user/electerm.db`（16 张空表，书签 0，分组 0）和 `electerm_data.db`（data 表 0 行，没有 version，没有 officialImport）。90 秒后仍然是空的。

进程树只有 main、gpu-process、network utility。没有官方 electerm 那类 `server.js` / NodeService 子进程。`seedIfEmpty` 和 `importOfficialUserData` 挂在渲染进程来读库之后；Node 后端没起来，这段就不会跑。空表是 sqlite 模块加载时建的，不是导入写进去的。

`seedIfEmpty` 还只在数据库版本为 `0.0.0` 时导入。Mac 上没有观察到「空库下次启动会再导入」。

## 接下来

产品线换到新的栈，不在 electerm 上继续做发布包。除非 PM 另外要求一次性验证，否则不再打试用 zip。
