# Agent Space P1 报告

日期：2026-12-03。范围仍是 SSH / SFTP。`agentSpaceMode` 默认关闭。

## 改了什么

开关打开之后，一个 MCP 会话必须先 `space_create` 或 `space_attach`。省略 `tabId` 只在该 Space 里解析。给了别的 Space 的 `tabId` 会在进渲染进程之前被拒绝。Agent 开的标签不改用户正在看的 `store.activeTabId`。`space_sftp_list` 不依赖 SFTP 面板上的 `sftp-<tabId>` 引用。

| 文件 | 作用 |
| --- | --- |
| `src/app/mcp/space-manager.js` | Space 的创建、绑定、关闭、默认标签、跨 Space 拒绝。状态在 MCP 部件进程里 |
| `src/app/mcp/agent-space-tools.js` | 注册 `space_*` 工具。开关打开时，旧的开标签 / 执行 / SFTP / 列表也走同一套解析 |
| `src/app/widgets/widget-mcp-server.js` | 配置项 `agentSpaceMode`（默认 false），挂上 SpaceManager |
| `src/app/mcp/server/streamableHttp.js` | 工具调用把当前 `mcp-session-id` 传进 handler，并发调用各带各的会话 |
| `src/client/store/tab.js` | `addTab(..., { focus: false })` 时，已有用户活动标签则不改 `store.activeTabId` |
| `src/client/store/mcp-handler.js` | `space_open_tab`、`space_sftp_list`。SFTP 先试已挂上的面板，否则走无面板客户端 |
| `src/client/common/space-sftp.js` | 无面板时用和面板相同的 SFTP websocket 客户端，按标签缓存 |
| `src/test/unit-ci/mcp-agent-space.spec.js` | P1-1 到 P1-4 |
| `src/test/unit-ci/lib/client-esm-hooks.js` | 测试里记下 `execCmd` 调用；SFTP websocket 客户端换成可列目录的桩 |
| `src/test/unit-ci/mcp-multi-agent-baseline.spec.js` | 未改断言。开关关闭时它仍是原来的冲突基线（P1-5） |

新工具：`space_create`、`space_attach`、`space_close`、`space_ssh_connect`、`space_exec`、`space_tab_list`、`space_tab_set_active`、`space_sftp_list`。只在 `agentSpaceMode: true` 时注册。

`space_open_tab` 不是 MCP 工具名，只在主进程到渲染进程的 IPC 里出现，所以调用方不能自己填 `spaceId` 来冒充。

## 验收

命令：

```bash
node --test src/test/unit-ci/mcp-agent-space.spec.js src/test/unit-ci/mcp-multi-agent-baseline.spec.js
node --test src/test/unit-ci/mcp-*.spec.js
```

`mcp-*.spec.js` 一共 109 项，0 失败（含下面 4 项和原来的基线）。`npx standard` 检查过本次改动的源文件。

执行和 SFTP 没有连真实 SSH 主机。`execCmd` 的桩把 stdout 固定成 `TAB=<tabId>\nCMD=<命令>\n`，用来看见解析落点。SFTP 桩的 `list()` 返回名为 `headless` 的目录项。标签焦点、Space 成员关系和「拒绝后不调用 exec」走的是生产代码。

### P1-1 通过

两个会话、两个 Space，同时 `space_exec`，都省略 `tabId`。

```json
{"check":"P1-1","sidA":"ga3wWot","sidB":"fglfdKn","spaceA":"spc_025141b09025","spaceB":"spc_4e0de49444cc","tabA":"AJ4wP2u_2026-12-03-08-07-33","tabB":"usL9zbe_2026-12-03-08-07-33","stdoutA":"TAB=AJ4wP2u_2026-12-03-08-07-33\nCMD=echo ALPHA\n","stdoutB":"TAB=usL9zbe_2026-12-03-08-07-33\nCMD=echo BETA\n","activeTabId":"tab-user"}
```

A 的 stdout 只有 `echo ALPHA` 和 A 的标签，B 只有 `echo BETA` 和 B 的标签。用户活动标签仍是 `tab-user`。

### P1-2 通过

B 把 A 的 `tabId` 传给 `space_exec`。命令没有进入 `execCmd`。

```json
{"check":"P1-2","denied":"{\"code\":\"TAB_NOT_IN_SPACE\",\"message\":\"tab Nsiq8fw_2026-12-03-08-07-33 is not in space spc_71d34511ba81\"}","execLogGrowthAtDenial":0,"ownTabId":"LaF9LMr_2026-12-03-08-07-33"}
```

`execLogGrowthAtDenial` 为 0。随后 B 省略 `tabId` 的 `echo SAFE` 打到 B 自己的标签 `LaF9LMr_...`。

### P1-3 通过

```json
{"check":"P1-3","activeTabIdBefore":"tab-user","activeTabIdAfter":"tab-user","agentTabId":"9Vorh-S_2026-12-03-08-07-33","spaceId":"spc_813a5fedabd6"}
```

`space_ssh_connect` 前后 `store.activeTabId` 都是 `tab-user`。新标签 `9Vorh-S_...` 在标签列表里，但不是用户正在看的那张。

### P1-4 通过

新连接上没有 `sftp-<tabId>` 面板引用。`space_sftp_list` 成功。

```json
{"check":"P1-4","tabId":"GYT6GH2_2026-12-03-08-07-33","panelRef":null,"list":[{"name":"headless","type":"d","path":"/srv","terminalId":"GYT6GH2_2026-12-03-08-07-33"}],"activeTabId":"tab-user"}
```

调用结束后面板引用仍是 `null`。活动标签仍是 `tab-user`。

### P1-5 通过

`mcp-multi-agent-baseline.spec.js` 不打开 `agentSpaceMode`。同一轮 `node --test` 里：

```text
ok 1 - omitted tabId follows the global active tab across two MCP sessions
```

基线里省略 `tabId` 的 `electerm_sftp_list` 仍然失败，原文是：

```text
SFTP not initialized for tab "Ovdo_Zm_2026-12-03-08-07-34". Open the SFTP panel first.
```

打开 SSH 标签仍会把 `store.activeTabId` 从 `tab-user` 改走。这就是开关关闭时的旧行为。

## 已知限制

- 工具调用仍要经过 `sendToRenderer`。没有窗口时主进程直接报 `No active window`。Space 表在 MCP 部件进程里，标签在渲染进程里，关掉窗口两边都没了。
- 自动化测试没有真实 SSH 握手。`space_sftp_list` 在测试里走的是被替换的 websocket 客户端，证明的是「不读面板引用、仍然返回目录」。真机上会用 `src/client/common/sftp.js` 去连已经建立的 SSH 会话。会话还没起来时最多等 1.5 秒（`window.et.spaceSftpWaitMs`，测试里设为 0），然后按标签 id 发起连接；连不上是会话错误，不再是 “Open the SFTP panel first”。
- 所有标签对应的 Session 组件本来就会挂上（不只活动标签），所以不抢焦点的标签仍会在界面里建连。这依赖现有的「全部标签都渲染」行为。
- 开关打开时，`open_electerm_bookmark` 仍走原来的打开路径，可能改动用户焦点。`duplicate_electerm_tab` 会检查标签属于本 Space，但复制出来的新标签仍可能成为活动标签。
- 没有输入锁、空闲回收、观察页、`space_watch_url`、electerm-web。书签写入没有按 Space 关掉。RDP / VNC / 串口没有单独的 Space 工具（串口和 telnet 的旧打开工具在开关打开时会无焦点地放进当前 Space，但不在本阶段验收里）。

## 留给 P2

- 观察层：Space 列表、`space_watch_url`、takeover / handback、输入锁（`INPUT_LOCKED` 时不向 PTY 写字节）。
- `idleTimeoutMs` 和断线 `gracePeriodMs`，resume 回到同一个 `spaceId`。
- 传输队列按 Space 过滤，敏感路径审批保持 #4706 的行为。
- 权威状态从「必须有窗口的渲染进程」挪到 session-server，避免关窗口就断掉 Agent。
- electerm-web 的 `/space/:spaceId` 只看见自己的 Space。
- 书签打开和复制标签也要遵守不抢焦点、不跨 Space。
