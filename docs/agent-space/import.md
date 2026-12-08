# 从官方 electerm 复制数据

electerm Space 的数据库在自己的 userData 里（打包后的 macOS 一般是 `~/Library/Application Support/electerm Space/users/`）。官方 electerm 的数据库仍在 `~/Library/Application Support/electerm/users/`（Linux 是 `~/.config/electerm`，Windows 是 `%APPDATA%\electerm`）。两边不再写同一个目录。

第一次启动如果 Space 还是空的（`electerm_data.db` 里没有 version），会自动复制。20e00dcd 会在写入任何行之前去读钥匙串，官方数据库被占用时启动会停在那里，所以明文表也是 0 行。现在先把明文表和 `electerm_data` 里的明文键写入 Space，再解密 `enc:v2:safe:`。官方文件只做字节复制，`VACUUM INTO` 跑在临时副本上，不打开官方库的写连接。

侧栏书签页的 **Copy official bookmarks** 可以再复制一次：只补 Space 里还没有的记录，不覆盖已经改过的。空库再启动也会再试。

复制的内容：`users/` 下的书签、分组、快速命令、配置、主题、历史、配置文件、工作区，以及 `icons/`、`ai-chat/`、`widgets/`。不复制 Cache、GPUCache、Cookies、SingletonLock 这类 Electron 运行时文件。

官方数据库只用只读连接做 `VACUUM INTO` 快照，不打开写入，也不删除官方文件。官方 electerm 正在运行时也可以复制。

身份相关的设置会改掉再写入 Space：`checkUpdateOnStart` 保持关闭；名字里带 port、值是 `30837` 的设置改成 `30838`；指向 `github.com/electerm/electerm` 的更新地址丢掉。其余设置照常复制。`agentSpaceMode` 仍然默认关闭。

macOS 上官方 electerm 用自己的钥匙串项加密的记录，Space 会尝试读取 `electerm Safe Storage`（以及旧的 `Chromium Safe Storage`）来解密，再按 Space 自己的钥匙串重新加密。解不开的记录跳过并计数，内容不会写进日志。

## 这次量到的数字

在这台 Linux 构建机上，不是用户的 Mac：

- 复制 2000 条书签（不含那 8MB 的假 Cache）：约 591 ms。随后把这 2000 条从 Space 的库里读出来：约 2 ms。
- `font-list` 枚举系统字体：约 73 ms。它只在设置里的字体建议第一次打开时才跑，不再挡启动。
- iTerm 主题目录加载约 2 ms，留在启动路径上，没有为了这个数字改行为。
- 没有量到 Mac 上「从启动到窗口可交互」的时间，也没有量到用户那份 288 MB 缓存目录的真实体积差异。Space 不复制那棵缓存树。
