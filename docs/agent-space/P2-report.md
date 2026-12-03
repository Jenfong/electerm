# Agent Space P2 报告

日期：2026-12-03。范围仍是 SSH / SFTP。`agentSpaceMode` 默认关闭。P0 基线和 P1 检查保持通过。

## 改了什么

| 文件 | 作用 |
| --- | --- |
| `src/app/mcp/space-manager.js` | 输入锁、空闲时间、断线宽限、观看时间、会话断开后的状态 |
| `src/app/mcp/agent-space-tools.js` | 书签打开和复制标签走不抢焦点的路径；接管 / 交还 / 恢复 / 列表 / 观看 URL；定时回收 |
| `src/app/widgets/widget-mcp-server.js` | 会话 DELETE 时记下断线；挂上 `/agent-spaces`；停服务时清掉回收定时器 |
| `src/client/store/tab.js` | `duplicateTab(..., { focus: false })` 不改用户正在看的标签 |
| `src/client/store/mcp-handler.js` | `space_open_bookmark`、`space_duplicate_tab` |
| `src/test/unit-ci/mcp-agent-space-p2.spec.js` | P2-1 到 P2-4 |

开关关闭时，`open_electerm_bookmark` 仍调用原来的 `onSelectBookmark`，`duplicateTab` 不带选项时仍把新标签设成活动标签。

权威会话没有从渲染进程搬出。Space 的成员、锁和计时已经在主进程的 MCP 部件里。SSH 通道、PTY 和标签对象仍在渲染进程。把它们搬进 session-server 等于重做终端生命周期，这一步没有做一半。

## 验收

```bash
node --test src/test/unit-ci/mcp-*.spec.js
```

113 项通过，0 失败。其中包括 P2 的 4 项、P1 的 4 项，以及 P0 基线 `omitted tabId follows the global active tab across two MCP sessions`。

执行仍用测试桩，stdout 形如 `TAB=<tabId>\nCMD=<命令>\n`。拒绝发生在调用渲染进程之前，所以桩的调用次数不会增加。

### P2-1 通过

书签打开和复制标签都不改变 `store.activeTabId`（仍是 `tab-user`）。B 使用 A 的标签得到 `TAB_NOT_IN_SPACE`，复制也不会多出标签。

```json
{"check":"P2-1","activeTabId":"tab-user","bookmarkTabId":"x1AkXib_2026-12-03-16-15-39","duplicateTabId":"M9zMWdR_2026-12-03-16-15-39","crossExec":"{\"code\":\"TAB_NOT_IN_SPACE\",\"message\":\"tab x1AkXib_2026-12-03-16-15-39 is not in space spc_9d8a14bfd6ad\"}","crossDuplicate":"{\"code\":\"TAB_NOT_IN_SPACE\",\"message\":\"tab x1AkXib_2026-12-03-16-15-39 is not in space spc_9d8a14bfd6ad\"}"}
```

同一测试里，不带 Space 选项直接调用 `duplicateTab(用户标签)` 仍会把活动标签改成新标签。这是开关关闭时的旧行为。

### P2-2 通过

对标签加用户锁之后，`space_exec` 和 `send_electerm_terminal_command` 都返回 `INPUT_LOCKED`。锁定期间 `execCmd` 的调用次数没有增加，终端写入记录也没有增加。同一 Space 里没有加锁的另一张标签仍可执行。`space_handback` 之后原来的标签恢复为 `auto`，`echo FREE` 打回那张标签。

```json
{"check":"P2-2","blockedExec":"{\"code\":\"INPUT_LOCKED\",\"message\":\"Space spc_8042596a8fdd is locked for the user\"}","blockedSend":"{\"code\":\"INPUT_LOCKED\",\"message\":\"Space spc_8042596a8fdd is locked for the user\"}","execLogGrowthWhileLocked":0,"freeTabId":"FwlMVT3_2026-12-03-16-15-39"}
```

### P2-3 通过

断线后在 `gracePeriodMs`（这次是 5000）内 `space_resume` 回到同一个 `spaceId`，原来的标签还在，`space_exec` 仍打到那张标签。宽限只有 40 毫秒的 Space，等 250 毫秒后再 resume，得到 `SPACE_REQUIRED` / `is not open`。`bindToCaller: false` 且 `idleTimeoutMs: 60` 的 Space，没有会话绑定时被回收，再 `space_attach` 同样失败。

```json
{"check":"P2-3","resumedSpaceId":"spc_de4fcc9a9225","resumedTab":"vIlhTWo_2026-12-03-16-15-39","late":"{\"code\":\"SPACE_REQUIRED\",\"message\":\"Agent Space spc_5240e0f917ea is not open\"}","idleAttach":"{\"code\":\"SPACE_REQUIRED\",\"message\":\"Agent Space spc_35d2ee02b672 is not open\"}"}
```

默认值：空闲 30 分钟（`idleTimeoutMs`，0 表示不因空闲关闭），断线宽限 5 分钟（`gracePeriodMs`）。

### P2-4 通过

A 的 `space_list` 只有自己的 Space。`space_watch_url` 打开的页面只有 A 的标签，响应正文里没有 B 的 `tabId`，也没有 B 的 `spaceId`。带 API key 的 `GET /agent-spaces` 能同时看到两个 Space，这是本机用户看的目录，不是某个 Agent 的列表。

```json
{"check":"P2-4","watchUrl":"http://127.0.0.1:30993/agent-spaces/spc_a287e4351ce9?apiKey=redacted","watchedSpace":"spc_a287e4351ce9","watchedTabs":["FeS_-YS_2026-12-03-16-15-40"],"hiddenTab":"d45c1Rp_2026-12-03-16-15-40","mineIds":["spc_a287e4351ce9"],"catalogHasBoth":true}
```

### P1 与 P0

同一轮里 P1-1、P1-3 和基线均为 `ok`。开关关闭时，省略 `tabId` 仍落到全局活动标签。

## 已知限制

- 终端读写仍然要有窗口。没有窗口时 `sendToRenderer` 报 `No active window`。关掉窗口后，标签和 PTY 一起消失，宽限只能保住 Space 编号和成员表，不能保住 SSH 连接。
- `auto` 锁不会读取真实键盘。用户停手后自动交还还没接到按键事件。现在能测、能用的是 `space_takeover` / `policy: "user"`，以及 `space_handback`。
- 断线后只要知道 `spaceId` 就可以 `space_resume`。旧会话已经解绑，没有第二套口令。`spaceId` 是随机的。
- 观看 URL 带 API key，和现有 MCP 地址的做法一样，只应留在本机。
- 观看页是 JSON，不是图形终端。没有嵌进 electerm 侧栏，也没有 electerm-web 路由。
- 传输队列还没有按 Space 过滤。敏感路径审批没有改。
- 测试里的命令和目录列表仍是桩，不是一台真实 SSH 主机。

## 没有做的会话搬迁

目标是 Agent 在窗口关掉之后仍能执行。现在的路径是：MCP HTTP 在主进程，工具经 IPC 进渲染进程的 `window.store`，SSH 由已经挂上的 Session 组件去连。Space 表放在主进程只解决了「谁可以碰哪张标签」。要在没有窗口时继续持有连接，就要让 session-server 自己创建并保存 SSH / PTY / SFTP，再让界面变成可有可无的观察者。那是另一套生命周期，不是在现有 IPC 旁边加一个缓存。这一步没有做半截实现。

## 还剩什么

- 把 `auto` 锁接到真实的用户按键，停手后再交给 Agent。
- 图形观察页：侧栏列出 Space，打开某一个只看它的输出。
- 传输队列按 Space 过滤，并回归 #4706 的审批。
- electerm-web 上按 Space 隔离的观察路由。
- 在 session-server 里持有 SSH，使关窗口不等于断连接。
