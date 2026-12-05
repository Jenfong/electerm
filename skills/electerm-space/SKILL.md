---
name: electerm-space
description: Drive electerm Space over its MCP server. Use when an agent should open, resume, watch, take over, hand back, or finish SSH, SFTP, and terminal Spaces inside electerm Space.
---

# electerm Space

This is the electerm Space app, not official electerm. The built-in MCP server defaults to `http://127.0.0.1:30838/mcp`. Agent Space tools exist only when the MCP Server widget has `agentSpaceMode` on. It is off until the user turns it on.

The user watches a real terminal or SFTP view in the app. Do not invent a browser snapshot of the terminal. Read output with the terminal tools below.

## Start or resume by task name

Call `space_use` with a human-readable `name`. Do not invent a spaceId for a new task.

- `created: false` and `resumed: true` means you are back on the same space and its tabs.
- `created: false` and `resumed: false` means this session already had that space.
- `nameInUse: true` means another live session still holds that name. You received a different space. Do not use the other agent's tab ids.

Two agents with different names, or the same name while both are connected, stay on separate spaces.

## Work inside the space

- Open SSH with `space_ssh_connect` or `open_electerm_tab_ssh`. These do not switch the tab the user is looking at.
- Run a command with `space_exec`. An omitted `tabId` uses this space's default tab, never the user's tab.
- List files with `space_sftp_list` and the other `electerm_sftp_*` tools. They stay inside the space.
- `space_tab_list` is the list of sessions you own.

A `tabId` from another space returns `TAB_NOT_IN_SPACE` and does not run.

## When a person has to type

Stop writing when the next step is a password, bastion or MFA prompt, or a decision. The user takes over from the Spaces tab in the sidebar. Further writes return `INPUT_LOCKED` and are not sent to the terminal.

You can also call `space_takeover` yourself, and `space_handback` when the person is done. The default after hand-back is `auto`.

## Finish

Call `space_finish` when the task is done.

- `keepTabIds` lists tabs in this space that should stay open for the user. Those tabs leave the space.
- Omit `keepTabIds` to close every tab in the space.
- A keep id that is not in the space is refused, and nothing is closed.
- Tabs the user opened outside the space are never closed.

## What the person sees

The Spaces sidebar lists spaces, opens the real terminal or SFTP view, and has Take over, Hand back, and Finish. `space_watch_url` is still the JSON page. Prefer the sidebar when the person is at the machine.
