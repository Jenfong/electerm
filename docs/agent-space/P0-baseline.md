# Agent Space P0 报告

日期：2026-12-03。范围只有 SSH / SFTP。这一步只做基线，没有改 MCP 的默认目标。

## 分支与基线提交

| 项 | 值 |
| --- | --- |
| 仓库 | https://github.com/Jenfong/electerm |
| 分支 | `feature/agent-space` |
| 分支 URL | https://github.com/Jenfong/electerm/tree/feature/agent-space |
| 基线提交 | `435a8b0441dcf5702f2b535755769f516601c152` |
| 基线说明 | 上游 `electerm/electerm` `master` 在 2026-12-03 的 HEAD：`Redesign General and Terminal settings with live search and JSON editing` |
| 应用版本 | electerm 6.0.6（该提交上的 `package.json`） |
| fork `master` | `f56e4aa43ca1ab9c3d38dc96ce506e4acca9d12a`（2026-11-20，落后上游 98 个提交）。本分支不是从 fork `master` 拉出的 |

没有改、没有删、没有 force-push 这三条：

- `master`（`f56e4aa43ca1ab9c3d38dc96ce506e4acca9d12a`）
- `feature/private-clipboard`（`da89cb049c83fc7525909d661f0224a30c1c328f`）
- `hotfix/background-rdp-system-paste`（`484e18af00b947b61ebc96f0bb8055c9bb2978fb`）

也没有把这两条旧分支合进来。它们上面的后台粘贴 / 剪贴板改动不在本分支里。

没有向上游 `electerm/electerm` 开 pull request。

### 以后怎么同步上游

```bash
git fetch upstream master
git checkout feature/agent-space
git merge upstream/master
```

`upstream` 指向 https://github.com/electerm/electerm.git 。只合上游 `master`。不要合 `feature/private-clipboard` 或 `hotfix/background-rdp-system-paste`。

## 构建与测试

环境：Linux，Node `v22.23.5`，npm `10.9.9`。上游 README 建议 Node 24。这次用 22 完成了安装、编译和下面的测试。Electron 二进制可以启动，`./node_modules/.bin/electron --version` 输出 `v44.11.5`。

```bash
npm config set legacy-peer-deps true
npm i
npm run compile
```

`npm run compile` 即 `src/build/bin/build.js`：Vite 生产构建、拷贝资源、生成 HTML。本次结果 `done build in 1.995 s`，退出码 0。产物在 `work/app/`（已 gitignore）。`postinstall` 里的 `electron-rebuild` 编过 `@serialport/bindings-cpp` 和 `node-pty`。

相关测试（都通过）：

| 命令 | 结果 |
| --- | --- |
| `node --test src/test/unit-ci/mcp-*.spec.js` | 105 通过，0 失败 |
| `node --test --test-name-pattern "jump host" src/test/unit-ci/session-ssh.spec.js` | 6 通过，0 失败 |
| `npx standard` 仅检查本次新增的两个测试文件 | 通过 |

没有跑完整 `npm run test`（Playwright e2e，README 写明依赖测试主机，且注明可能只在 macOS 上好用）。没有打开图形界面去点 MCP 开关。没有连 VenusTech 堡垒机：这个环境没有跳板账号。

跳板代码本身在这份上游树上是通的。`session-ssh.spec.js` 用进程内的 `@electerm/ssh2` 起了跳板和目标两台服务器，覆盖了：

- 经跳板的密码登录
- 跳板与目标各自的密钥
- 可复用的 hopping 书签不把目标密码留在跳板上
- 跳板没有 shell 时改走 SFTP 取密钥（两条）
- 目标登录失败时关掉已经建立的跳板传输

这是 P0-2 里「构建通过、跳板 SSH/SFTP 代码路径能跑」的部分。它不能代替用户那台堡垒机上的实测。

## 冲突基线（验收 P0-1）

没有另开两个桌面 Agent。MCP 窗口部件默认不随应用启动（`autoRun` 默认 false），而且冲突不在 HTTP 会话层，在渲染进程那一份 `store`。复现方式是：

1. 拉起真正的 MCP HTTP 服务（`src/app/widgets/widget-mcp-server.js` 的 `widgetRun`）。
2. 两个客户端各自 `initialize`，拿到两个不同的 `mcp-session-id`。
3. 工具调用经原来的 IPC 形状，进入真正的 `mcp-handler.js` 和 `tab.js`（开标签、关标签、`store.activeTabId` 都是生产代码）。
4. `execCmd` 换成测试桩，stdout 固定为 `TAB=<实际 tabId>\nCMD=<命令>\n`。这样不用远程主机也能看见解析落在哪张标签上。解析表达式 `args.tabId || store.activeTabId` 没有被替换。

测试文件：`src/test/unit-ci/mcp-multi-agent-baseline.spec.js`。

```bash
node --test src/test/unit-ci/mcp-multi-agent-baseline.spec.js
```

本次运行：会话 A = `FT5pWlJ`，会话 B = `RpqOTen`。渲染进程收到的 IPC 载荷里没有这两个 id。用户事先开着 SSH 标签 `tab-user`（`user.example`），并且它是全局活动标签。

下面的「活动标签」是调用前后的 `store.activeTabId`。省略 `tabId` 的调用没有在参数里写 `tabId`。

| 调用方 | 工具与参数 | 观察到的结果 |
| --- | --- | --- |
| A | `list_electerm_tabs` `{}` | 返回 `[tab-user]`。B 的同一次调用返回同一份列表 |
| A | `open_electerm_tab_ssh` `{ host: "a.example", title: "agent-a" }` | 新标签 `CmEzRC4_2026-12-03-07-28-53`。活动标签从 `tab-user` 变成这张。用户正在看的标签被抢走 |
| A | `execute_electerm_command` `{ command: "echo A1" }` | `tabId` = `CmEzRC4_...`，stdout `TAB=CmEzRC4_2026-12-03-07-28-53` / `CMD=echo A1`。此时省略 `tabId` 碰巧打到 A 自己刚打开的标签，只因为那张标签成了全局活动标签 |
| B | `switch_electerm_tab` `{ tabId: "tab-user" }` | 活动标签变回 `tab-user` |
| A | `execute_electerm_command` `{ command: "echo A2" }` | `tabId` = `tab-user`，stdout `TAB=tab-user` / `CMD=echo A2`。A 没有改参数，命令打到用户的主机 |
| A | `send_electerm_terminal_command` `{ command: "printf A-on-user" }` | 写入记录的 `tabId` 是 `tab-user` |
| B | `open_electerm_tab_ssh` `{ host: "b.example", title: "agent-b" }` | 新标签 `qeHy1W-_2026-12-03-07-28-53`，活动标签变成它 |
| A | `execute_electerm_command` `{ command: "echo A3" }` | `tabId` = `qeHy1W-_...`。A 的命令打到 B 的主机 |
| B | `execute_electerm_command` `{ command: "echo B1" }` | `tabId` 同样是 `qeHy1W-_...`。两个会话省略 `tabId` 时打在同一张标签上 |
| B | `execute_electerm_command` `{ command: "echo B-on-A", tabId: "CmEzRC4_..." }` | 成功，`tabId` 是 A 的标签。知道对方 `tabId` 就可以操作，没有归属检查 |
| A | `electerm_sftp_list` `{ remotePath: "/srv" }` | 错误：`SFTP not initialized for tab "qeHy1W-_2026-12-03-07-28-53". Open the SFTP panel first.` 活动标签是 B 的，所以不会用到 A 自己的 SFTP |
| A | `electerm_sftp_list` `{ remotePath: "/srv", tabId: "CmEzRC4_..." }` | 成功，`host` = `a.example`，目录项 `marker-on-A`。显式 `tabId` 能选中正确标签 |
| B | 同上，带 A 的 `tabId` | 同样成功。B 列出了 A 的目录 |
| B | `close_electerm_tab` `{ tabId: "CmEzRC4_..." }` | 成功关掉 A 的标签。活动标签仍是 B 的 |
| A | `execute_electerm_command` `{ command: "echo A-still-mine", tabId: "CmEzRC4_..." }` | 错误：`Tab not found: CmEzRC4_2026-12-03-07-28-53` |
| A | `execute_electerm_command` `{ command: "echo A4" }` | 再次落到 B 的标签 |
| B | `close_electerm_tab` `{ tabId: "qeHy1W-_..." }` | 关掉当前活动标签后，`tab.js` 把活动标签改回 `tab-user` |
| A | `execute_electerm_command` `{ command: "echo A5" }` | `tabId` = `tab-user` |

SFTP 成功的那两次，测试在 A 的标签上放了 `refs['sftp-' + tabId]`，用来模拟面板已经挂上。失败的那次没有这个 ref，抛出的是 `mcpGetSshSftpRef` 的原文。面板引用本身来自 `sftp-entry.jsx` 挂载；服务端要等面板发出 `sftp-new` 之后才在 `session-sftp.js` 里 `conn.sftp()`。

结论：两个 MCP 连接只是两份 JSON-RPC 传输。省略 `tabId` 时，发送、执行、SFTP 都回落到同一个 `store.activeTabId`。一方的打开、切换、关闭会改变另一方的默认目标，也会改变用户正在看的标签。一方可以凭 `tabId` 操作或关掉另一方的标签。

## P1 计划

P1 只做最小闭环：Space 的创建、绑定、关闭；SSH 连接；执行；按 Space 列出标签；省略 `tabId` 时只用本 Space 的默认标签；跨 Space 的 `tabId` 拒绝；Agent 开标签不抢用户焦点；不打开 SFTP 面板也能列目录。RDP / VNC / 串口不做。输入锁、观察页、空闲回收、electerm-web 留到 P2。

`agentSpaceMode` 放在 MCP 窗口部件配置上，默认关闭。关闭时现有工具保持今天的行为，这样本报告里的基线测试继续代表兼容路径。

建议的落点（按现在的代码，不是照抄设计稿里的文件名）：

1. **会话绑定放在主进程。** `ElectermMCPServer.transports` 已经按 `mcp-session-id` 保存传输，但 `sendToRenderer` 只送 `requestId`、`action`、`data`。Space 表（谁绑定了哪个 space、Space 内的默认 `tabId`）放在这个部件旁边。IPC 里带上服务端填的 `spaceId`。标签上的 `spaceId` 只能由服务端在打开时写入。`tabInternalProps` 已经会丢掉调用方传来的 `id` / `batch`，`spaceId` 同样不能让客户端自己填。
2. **标签仍在渲染进程。** 没有窗口时 `sendToRenderer` 现在就抛 `No active window`。P1 接受这个限制，并写在工具说明里。不在这一步把 SSH 会话池搬进 `session-server`。
3. **一个解析函数。** 替换 `mcp-handler.js` 里每一处 `args.tabId || store.activeTabId`（发送、输出、状态、等待、重载、执行、SFTP、Zmodem）。顺序：参数 `spaceId`，否则当前 MCP 会话绑定的 Space，否则 `SPACE_REQUIRED`；会话必须在 `boundSessions` 里，否则 `SPACE_ACCESS_DENIED`；给了 `tabId` 则必须属于该 Space，否则 `TAB_NOT_IN_SPACE`；省略 `tabId` 则用该 Space 的 `activeTabId`，没有则 `NO_SPACE_DEFAULT_TAB`。禁止再读全局 `store.activeTabId`。开关关闭时不走这套，仍用全局活动标签。
4. **工具面。** 新增 `space_create`、`space_attach`、`space_close`、`space_ssh_connect`、`space_exec`、`space_tab_list`、`space_tab_set_active`。`space_exec` 在 SSH 上继续用现有的独立 exec channel（`mcpExecuteCommand`）。开关打开时，旧的 `execute_electerm_command`、`send_electerm_terminal_command`、`electerm_sftp_*` 走同一个解析函数。
5. **开标签不抢焦点。** `tab.js` 的 `addTab` 在约 450–451 行无条件执行 `store.activeTabId = newTab.id`。`mcpOpenTab` / `mcpOpenLocalTerminal` 又用调用之后的 `store.activeTabId` 当作新 id。Agent 路径需要：插入标签、拿到新 id、只更新该 Space 的默认标签，并且把用户原来的 `store.activeTabId` 设回去。`space_tab_set_active` 也只改 Space 内的默认标签。
6. **SFTP 不依赖面板。** `space_ssh_connect` 在 SSH 会话起来之后，走已经存在的 `sftp-new` → `Sftp.remoteInitSftp` → `conn.sftp()`，把句柄登记成 `mcpGetSshSftpRef` 能读到的对象。不要求用户先打开 SFTP 面板。

验收（沿用设计稿，用测试判定）：

| 编号 | 检查 |
| --- | --- |
| P1-1 | 两个 Agent、两个 Space，同时 `space_exec`。输出能对上各自的命令，没有交错。省略 `tabId` 时各自打到自己 Space 的默认标签 |
| P1-2 | B 使用 A 的 `tabId` 得到 `TAB_NOT_IN_SPACE`，不执行命令 |
| P1-3 | Agent 打开 SSH 标签前后，`store.activeTabId` 不变 |
| P1-4 | 没有 SFTP 面板 ref 的新连接上，`space_sftp_list` 成功，不再出现 `Open the SFTP panel first` |
| P1-5 | `agentSpaceMode` 为 false 时，旧工具与改前一致。`mcp-multi-agent-baseline.spec.js` 保持现在的失败形态（全局活动标签），作为兼容回归 |

P1 的测试从这份基线规格往下加：同一套「真实 MCP HTTP + 真实 handler」，先证明隔离，再在开关关闭时重跑现在这条冲突脚本。
