/**
 * MCP tool gating for Agent Space.
 *
 * Installed around every tool when the widget starts. With agentSpaceMode
 * off, the wrapper calls the original handler and changes nothing. With it
 * on, tab targets are resolved in the main-process SpaceManager before the
 * renderer runs, so a foreign tabId never becomes an exec/SFTP call.
 */

const { SpaceError } = require('./space-manager')

const TAB_DEFAULT_TOOLS = new Set([
  'reload_electerm_tab',
  'send_electerm_terminal_command',
  'get_electerm_terminal_selection',
  'get_electerm_terminal_output',
  'wait_for_electerm_terminal_idle',
  'get_electerm_terminal_status',
  'set_electerm_terminal_keepalive',
  'cancel_electerm_terminal_command',
  'execute_electerm_command',
  'electerm_sftp_list',
  'electerm_sftp_stat',
  'electerm_sftp_read_file',
  'electerm_sftp_del_file_or_folder',
  'electerm_sftp_upload',
  'electerm_sftp_download',
  'electerm_zmodem_upload',
  'electerm_zmodem_download'
])

const WRITE_TOOLS = new Set([
  'send_electerm_terminal_command',
  'execute_electerm_command',
  'cancel_electerm_terminal_command',
  'electerm_zmodem_upload',
  'electerm_zmodem_download'
])

const OPEN_TYPE = {
  open_electerm_tab_ssh: 'ssh',
  open_electerm_tab_telnet: 'telnet',
  open_electerm_tab_serial: 'serial',
  open_electerm_tab_local: 'local',
  open_electerm_local_terminal: 'local'
}

function toolText (value) {
  return {
    content: [{ type: 'text', text: JSON.stringify(value, null, 2) }]
  }
}

function toolError (err) {
  const code = err && err.code
  const message = (err && err.message) || String(err)
  return {
    isError: true,
    content: [{
      type: 'text',
      text: code ? JSON.stringify({ code, message }) : message
    }]
  }
}

function sessionIdOf (extra) {
  return extra && extra.sessionId
}

async function openSpaceTab (self, space, rawArgs, type) {
  const sanitize = self.sanitizeTabArgs || (value => value)
  const safe = sanitize(rawArgs || {})
  const opened = await self.sendToRenderer('tool-call', {
    toolName: 'space_open_tab',
    args: {
      ...safe,
      type: type || safe.type || 'ssh',
      spaceId: space.spaceId
    }
  })
  const tabId = opened && opened.tabId
  if (!tabId) {
    throw new SpaceError('NO_SPACE_DEFAULT_TAB', 'Opening the tab did not return a tabId')
  }
  self.spaces.noteTab(space, tabId, true)
  return {
    ...opened,
    spaceId: space.spaceId,
    tabId
  }
}

async function closeSpaceTabs (self, space) {
  const ids = Array.from(space.tabIds)
  for (const tabId of ids) {
    try {
      await self.sendToRenderer('tool-call', {
        toolName: 'close_tab',
        args: { tabId }
      })
    } catch (err) {
      self.logLine('warn', `closing space tab ${tabId} failed: ${err.message}`)
    }
    self.spaces.forgetTab(space, tabId)
  }
}

function installAgentSpace (self) {
  const server = self.mcpServer
  if (!server || server._agentSpaceWrapped) return
  server._agentSpaceWrapped = true
  const register = server.registerTool.bind(server)
  server.registerTool = (name, spec, handler) => {
    register(name, spec, async (args, extra) => {
      if (!self.config.agentSpaceMode) {
        return handler(args, extra)
      }
      try {
        return await dispatch(self, name, args || {}, extra || {}, handler)
      } catch (err) {
        if (err && err.code) return toolError(err)
        throw err
      }
    })
  }
}

async function dispatch (self, name, args, extra, handler) {
  if (name.startsWith('space_')) {
    return handler(args, extra)
  }
  const sessionId = sessionIdOf(extra)
  if (OPEN_TYPE[name]) {
    const space = self.spaces.resolveSpace({ sessionId, spaceId: args.spaceId })
    const opened = await openSpaceTab(self, space, args, OPEN_TYPE[name])
    return toolText(opened)
  }
  if (name === 'open_electerm_bookmark') {
    const space = self.spaces.resolveSpace({ sessionId, spaceId: args.spaceId })
    const opened = await self.sendToRenderer('tool-call', {
      toolName: 'space_open_bookmark',
      args: { id: args.id, spaceId: space.spaceId }
    })
    const tabId = opened && opened.tabId
    if (!tabId) {
      throw new SpaceError('NO_SPACE_DEFAULT_TAB', 'Opening the bookmark did not return a tabId')
    }
    self.spaces.noteTab(space, tabId, true)
    return toolText({ ...opened, spaceId: space.spaceId, tabId })
  }
  if (name === 'switch_electerm_tab') {
    const resolved = self.spaces.resolveTab({
      sessionId,
      spaceId: args.spaceId,
      tabId: args.tabId
    })
    self.spaces.setActive(resolved.space, resolved.tabId)
    return toolText({
      success: true,
      spaceId: resolved.space.spaceId,
      tabId: resolved.tabId
    })
  }
  if (name === 'close_electerm_tab') {
    const resolved = self.spaces.resolveTab({
      sessionId,
      spaceId: args.spaceId,
      tabId: args.tabId
    })
    await self.sendToRenderer('tool-call', {
      toolName: 'close_tab',
      args: { tabId: resolved.tabId }
    })
    self.spaces.forgetTab(resolved.space, resolved.tabId)
    return toolText({ success: true, spaceId: resolved.space.spaceId, tabId: resolved.tabId })
  }
  if (name === 'list_electerm_tabs') {
    const space = self.spaces.resolveSpace({ sessionId, spaceId: args.spaceId })
    const listed = await self.sendToRenderer('tool-call', {
      toolName: 'list_tabs',
      args: {}
    })
    const tabs = (Array.isArray(listed) ? listed : []).filter(tab => space.tabIds.has(tab.id))
    return toolText(tabs)
  }
  if (name === 'get_electerm_active_tab') {
    const space = self.spaces.resolveSpace({ sessionId, spaceId: args.spaceId })
    const listed = await self.sendToRenderer('tool-call', {
      toolName: 'list_tabs',
      args: {}
    })
    const tab = (Array.isArray(listed) ? listed : []).find(item => item.id === space.activeTabId) || null
    return toolText({
      activeTabId: space.activeTabId || null,
      spaceId: space.spaceId,
      tab
    })
  }
  if (name === 'duplicate_electerm_tab') {
    const resolved = self.spaces.resolveTab({
      sessionId,
      spaceId: args.spaceId,
      tabId: args.tabId
    })
    const duplicated = await self.sendToRenderer('tool-call', {
      toolName: 'space_duplicate_tab',
      args: { tabId: resolved.tabId, spaceId: resolved.space.spaceId }
    })
    const tabId = duplicated && duplicated.tabId
    if (!tabId) {
      throw new SpaceError('NO_SPACE_DEFAULT_TAB', 'Duplicating the tab did not return a tabId')
    }
    self.spaces.noteTab(resolved.space, tabId, true)
    return toolText({ ...duplicated, spaceId: resolved.space.spaceId, tabId })
  }
  if (TAB_DEFAULT_TOOLS.has(name)) {
    const resolved = self.spaces.resolveTab({
      sessionId,
      spaceId: args.spaceId,
      tabId: args.tabId
    })
    if (WRITE_TOOLS.has(name)) self.spaces.assertWritable(resolved.space, resolved.tabId)
    return handler({ ...args, tabId: resolved.tabId, spaceId: resolved.space.spaceId }, extra)
  }
  return handler(args, extra)
}

function registerSpaceTools (self) {
  const { z } = require('../lib/zod')
  const server = self.mcpServer

  server.registerTool(
    'space_use',
    {
      description: 'Start or resume an Agent Space by task name. Reuses an unbound space with that name. A name another live session still holds creates a separate space, so two agents do not share tabs.',
      inputSchema: {
        name: z.string().describe('Human-readable task name'),
        ownerAgentId: z.string().optional().describe('Caller identity, not an authorization secret'),
        idleTimeoutMs: z.number().optional().describe('Close an unbound, unwatched space after this idle time. 0 disables. Default 1800000'),
        gracePeriodMs: z.number().optional().describe('How long a disconnected space can still be resumed. Default 300000')
      }
    },
    async (args, extra) => {
      const result = self.spaces.useOrCreate({
        name: args.name,
        ownerAgentId: args.ownerAgentId,
        sessionId: sessionIdOf(extra),
        idleTimeoutMs: args.idleTimeoutMs,
        gracePeriodMs: args.gracePeriodMs
      })
      const space = result.space
      return toolText({
        spaceId: space.spaceId,
        name: space.name,
        state: space.state,
        created: result.created,
        resumed: result.resumed,
        nameInUse: result.nameInUse,
        tabs: Array.from(space.tabIds),
        mcpSessionId: sessionIdOf(extra)
      })
    }
  )

  server.registerTool(
    'space_finish',
    {
      description: 'End the task. Closes this space\'s tabs. keepTabIds stay open and leave the space, so the user keeps them. Tabs that were never in the space are not closed.',
      inputSchema: {
        spaceId: z.string().optional().describe('Defaults to the space bound to this session'),
        keepTabIds: z.array(z.string()).optional().describe('Tab ids in this space to leave open for the user')
      }
    },
    async (args, extra) => {
      const space = self.spaces.resolveSpace({
        sessionId: sessionIdOf(extra),
        spaceId: args.spaceId
      })
      const plan = self.spaces.planFinish(space, args.keepTabIds)
      for (const tabId of plan.closeTabIds) {
        await self.sendToRenderer('tool-call', {
          toolName: 'close_tab',
          args: { tabId }
        })
        self.spaces.forgetTab(space, tabId)
      }
      if (plan.keepTabIds.length) {
        await self.sendToRenderer('tool-call', {
          toolName: 'space_release_tabs',
          args: { tabIds: plan.keepTabIds }
        })
        for (const tabId of plan.keepTabIds) self.spaces.forgetTab(space, tabId)
      }
      self.spaces.close(space)
      return toolText({
        closed: true,
        spaceId: plan.spaceId,
        closedTabs: plan.closeTabIds,
        keptTabs: plan.keepTabIds
      })
    }
  )

  server.registerTool(
    'space_create',
    {
      description: 'Create an Agent Space and bind it to this MCP session. Later calls from this session default to the space.',
      inputSchema: {
        name: z.string().describe('Human-readable task name'),
        ownerAgentId: z.string().optional().describe('Caller identity, not an authorization secret'),
        bindToCaller: z.boolean().optional().describe('Bind this MCP session (default true)'),
        idleTimeoutMs: z.number().optional().describe('Close an unbound, unwatched space after this idle time. 0 disables. Default 1800000'),
        gracePeriodMs: z.number().optional().describe('How long a disconnected space can still be resumed. Default 300000')
      }
    },
    async (args, extra) => {
      const space = self.spaces.create({
        name: args.name,
        ownerAgentId: args.ownerAgentId,
        sessionId: sessionIdOf(extra),
        bindToCaller: args.bindToCaller !== false,
        idleTimeoutMs: args.idleTimeoutMs,
        gracePeriodMs: args.gracePeriodMs
      })
      return toolText({
        spaceId: space.spaceId,
        name: space.name,
        state: space.state,
        mcpSessionId: sessionIdOf(extra)
      })
    }
  )

  server.registerTool(
    'space_attach',
    {
      description: 'Bind this MCP session to an existing Agent Space.',
      inputSchema: {
        spaceId: z.string().describe('Space to bind')
      }
    },
    async (args, extra) => {
      const space = self.spaces.attach({
        spaceId: args.spaceId,
        sessionId: sessionIdOf(extra)
      })
      return toolText({
        spaceId: space.spaceId,
        bound: true,
        tabs: Array.from(space.tabIds)
      })
    }
  )

  server.registerTool(
    'space_close',
    {
      description: 'Close one Agent Space and its tabs. Tabs outside the space stay open.',
      inputSchema: {
        spaceId: z.string().optional().describe('Defaults to the space bound to this session')
      }
    },
    async (args, extra) => {
      const space = self.spaces.resolveSpace({
        sessionId: sessionIdOf(extra),
        spaceId: args.spaceId
      })
      const ids = Array.from(space.tabIds)
      await closeSpaceTabs(self, space)
      self.spaces.close(space)
      return toolText({
        closed: true,
        closedTabs: ids.length,
        spaceId: space.spaceId
      })
    }
  )

  server.registerTool(
    'space_ssh_connect',
    {
      description: 'Open an SSH tab inside the caller\'s Agent Space. Does not change the user\'s visible tab. SFTP can be used afterwards without opening the SFTP panel.',
      inputSchema: {
        spaceId: z.string().optional(),
        host: z.string().describe('SSH host'),
        port: z.number().optional(),
        username: z.string().optional(),
        title: z.string().optional()
      }
    },
    async (args, extra) => {
      const space = self.spaces.resolveSpace({
        sessionId: sessionIdOf(extra),
        spaceId: args.spaceId
      })
      const opened = await openSpaceTab(self, space, args, 'ssh')
      return toolText(opened)
    }
  )

  server.registerTool(
    'space_tab_list',
    {
      description: 'List tabs that belong to the caller\'s Agent Space.',
      inputSchema: {
        spaceId: z.string().optional()
      }
    },
    async (args, extra) => {
      const space = self.spaces.resolveSpace({
        sessionId: sessionIdOf(extra),
        spaceId: args.spaceId
      })
      const listed = await self.sendToRenderer('tool-call', {
        toolName: 'list_tabs',
        args: {}
      })
      const tabs = (Array.isArray(listed) ? listed : []).filter(tab => space.tabIds.has(tab.id))
      return toolText({ spaceId: space.spaceId, tabs })
    }
  )

  server.registerTool(
    'space_tab_set_active',
    {
      description: 'Set the default tab inside a space. Does not change the user\'s visible tab.',
      inputSchema: {
        spaceId: z.string().optional(),
        tabId: z.string()
      }
    },
    async (args, extra) => {
      const resolved = self.spaces.resolveTab({
        sessionId: sessionIdOf(extra),
        spaceId: args.spaceId,
        tabId: args.tabId
      })
      self.spaces.setActive(resolved.space, resolved.tabId)
      return toolText({
        spaceId: resolved.space.spaceId,
        tabId: resolved.tabId
      })
    }
  )

  server.registerTool(
    'space_exec',
    {
      description: 'Run a command in the caller\'s Agent Space. Omitted tabId uses that space\'s default tab, never the global UI tab.',
      inputSchema: {
        spaceId: z.string().optional(),
        tabId: z.string().optional(),
        command: z.string(),
        timeoutMs: z.number().optional(),
        mode: z.enum(['exec', 'pty']).optional()
      }
    },
    async (args, extra) => {
      const resolved = self.spaces.resolveTab({
        sessionId: sessionIdOf(extra),
        spaceId: args.spaceId,
        tabId: args.tabId
      })
      self.spaces.assertWritable(resolved.space, resolved.tabId)
      const check = self.validateCommand(args.command || '')
      if (!check.allowed) {
        return {
          isError: true,
          content: [{ type: 'text', text: JSON.stringify({ error: check.reason }) }]
        }
      }
      const result = await self.sendToRenderer('tool-call', {
        toolName: 'execute_command',
        args: {
          command: args.command,
          tabId: resolved.tabId,
          timeoutMs: args.timeoutMs,
          mode: args.mode
        }
      })
      return toolText({
        ...result,
        spaceId: resolved.space.spaceId,
        tabId: resolved.tabId
      })
    }
  )

  server.registerTool(
    'space_sftp_list',
    {
      description: 'List a remote directory in the caller\'s Agent Space. Does not require the SFTP panel to be open.',
      inputSchema: {
        spaceId: z.string().optional(),
        tabId: z.string().optional(),
        remotePath: z.string()
      }
    },
    async (args, extra) => {
      const resolved = self.spaces.resolveTab({
        sessionId: sessionIdOf(extra),
        spaceId: args.spaceId,
        tabId: args.tabId
      })
      const result = await self.sendToRenderer('tool-call', {
        toolName: 'space_sftp_list',
        args: {
          tabId: resolved.tabId,
          remotePath: args.remotePath,
          spaceId: resolved.space.spaceId
        }
      })
      return toolText({
        ...result,
        spaceId: resolved.space.spaceId,
        tabId: resolved.tabId
      })
    }
  )

  server.registerTool(
    'space_input_lock',
    {
      description: 'Set who may write to a space or one of its tabs: common, user, auto, or agent.',
      inputSchema: {
        spaceId: z.string().optional(),
        tabId: z.string().optional(),
        policy: z.enum(['common', 'user', 'auto', 'agent'])
      }
    },
    async (args, extra) => {
      const space = self.spaces.resolveSpace({
        sessionId: sessionIdOf(extra),
        spaceId: args.spaceId
      })
      const policy = self.spaces.setInputLock(space, args.policy, args.tabId)
      return toolText({ spaceId: space.spaceId, tabId: args.tabId, policy })
    }
  )

  server.registerTool(
    'space_takeover',
    {
      description: 'User takeover. Agent writes to the space return INPUT_LOCKED and are not sent to the terminal.',
      inputSchema: {
        spaceId: z.string().optional(),
        tabId: z.string().optional()
      }
    },
    async (args, extra) => {
      const space = self.spaces.resolveSpace({
        sessionId: sessionIdOf(extra),
        spaceId: args.spaceId
      })
      const policy = self.spaces.takeover(space, args.tabId)
      return toolText({ spaceId: space.spaceId, tabId: args.tabId, policy })
    }
  )

  server.registerTool(
    'space_handback',
    {
      description: 'Return a space to the agent. Default policy is auto.',
      inputSchema: {
        spaceId: z.string().optional(),
        tabId: z.string().optional(),
        policy: z.enum(['common', 'user', 'auto', 'agent']).optional()
      }
    },
    async (args, extra) => {
      const space = self.spaces.resolveSpace({
        sessionId: sessionIdOf(extra),
        spaceId: args.spaceId
      })
      const policy = self.spaces.handback(space, args.tabId, args.policy || 'auto')
      return toolText({ spaceId: space.spaceId, tabId: args.tabId, policy })
    }
  )

  server.registerTool(
    'space_resume',
    {
      description: 'Bind this MCP session back to an existing space during its disconnect grace period. The spaceId does not change.',
      inputSchema: {
        spaceId: z.string()
      }
    },
    async (args, extra) => {
      const space = self.spaces.attach({
        spaceId: args.spaceId,
        sessionId: sessionIdOf(extra)
      })
      space.disconnectedAt = 0
      space.state = 'active'
      space.lastActivityAt = Date.now()
      return toolText({
        spaceId: space.spaceId,
        state: space.state,
        tabs: Array.from(space.tabIds),
        resumed: true
      })
    }
  )

  server.registerTool(
    'space_list',
    {
      description: 'List Agent Spaces visible to this session. mineOnly defaults to true.',
      inputSchema: {
        mineOnly: z.boolean().optional()
      }
    },
    async (args, extra) => {
      const mineOnly = args.mineOnly !== false
      return toolText({
        spaces: self.spaces.listFor(sessionIdOf(extra), mineOnly)
      })
    }
  )

  server.registerTool(
    'space_watch_url',
    {
      description: 'URL for a human to watch this space. The page lists only this space.',
      inputSchema: {
        spaceId: z.string().optional()
      }
    },
    async (args, extra) => {
      const space = self.spaces.resolveSpace({
        sessionId: sessionIdOf(extra),
        spaceId: args.spaceId
      })
      self.spaces.markWatched(space)
      const host = self.config.host || '127.0.0.1'
      const port = self.config.port
      const key = encodeURIComponent(self.config.apiKey || '')
      return toolText({
        spaceId: space.spaceId,
        url: `http://${host}:${port}/agent-spaces/${space.spaceId}?apiKey=${key}`
      })
    }
  )

  if (!self._spaceSweep) {
    self._spaceSweep = setInterval(() => {
      const due = self.spaces.sweep(Date.now())
      for (const space of due) {
        closeSpaceTabs(self, space).then(() => {
          if (space.state !== 'closed') self.spaces.close(space)
        }).catch((err) => {
          self.logLine('warn', `space sweep failed: ${err.message}`)
          if (space.state !== 'closed') self.spaces.close(space)
        })
      }
    }, 50)
    if (typeof self._spaceSweep.unref === 'function') self._spaceSweep.unref()
  }
}

function mountAgentSpaceRoutes (self, app) {
  app.get('/agent-spaces', (req, res) => {
    const spaces = []
    for (const space of self.spaces.spaces.values()) {
      if (space.state === 'closed') continue
      spaces.push(self.spaces.summary(space))
    }
    res.json({ spaces })
  })

  app.get('/agent-spaces/:spaceId', async (req, res) => {
    const space = self.spaces.spaces.get(req.params.spaceId)
    if (!space || space.state === 'closed') {
      res.status(404).json({ error: 'SPACE_REQUIRED', message: 'Agent Space is not open' })
      return
    }
    self.spaces.markWatched(space)
    let tabs = []
    try {
      const listed = await self.sendToRenderer('tool-call', {
        toolName: 'list_tabs',
        args: {}
      })
      tabs = (Array.isArray(listed) ? listed : []).filter(tab => space.tabIds.has(tab.id))
    } catch (err) {
      res.status(503).json({
        error: 'NO_WINDOW',
        message: err.message,
        space: self.spaces.summary(space)
      })
      return
    }
    res.json({
      space: self.spaces.summary(space),
      tabs
    })
  })
}

module.exports = {
  installAgentSpace,
  registerSpaceTools,
  mountAgentSpaceRoutes,
  toolText,
  toolError
}
