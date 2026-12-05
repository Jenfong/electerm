/**
 * Agent Space bookkeeping for one MCP server process.
 *
 * A space owns a set of tab ids and one default tab. MCP sessions bind to a
 * space. This object does not open SSH connections; the renderer still owns
 * the tabs. It only decides which tab a call is allowed to touch.
 */

const crypto = require('crypto')

class SpaceError extends Error {
  constructor (code, message) {
    super(message)
    this.code = code
    this.name = 'SpaceError'
  }
}

function createSpaceId () {
  return 'spc_' + crypto.randomBytes(6).toString('hex')
}

class SpaceManager {
  constructor () {
    this.spaces = new Map()
    this.sessionSpace = new Map()
  }

  bindSession (space, sessionId) {
    if (!sessionId) {
      throw new SpaceError('SPACE_REQUIRED', 'Missing mcp-session-id')
    }
    const previousId = this.sessionSpace.get(sessionId)
    if (previousId && previousId !== space.spaceId) {
      const previous = this.spaces.get(previousId)
      if (previous) previous.boundSessions.delete(sessionId)
    }
    space.boundSessions.add(sessionId)
    this.sessionSpace.set(sessionId, space.spaceId)
  }

  resolveSpace ({ sessionId, spaceId } = {}) {
    const boundId = sessionId ? this.sessionSpace.get(sessionId) : ''
    const id = spaceId || boundId
    if (!id) {
      throw new SpaceError(
        'SPACE_REQUIRED',
        'This MCP session is not bound to an Agent Space. Call space_create or space_attach first.'
      )
    }
    const space = this.spaces.get(id)
    if (!space || space.state === 'closed') {
      throw new SpaceError('SPACE_REQUIRED', `Agent Space ${id} is not open`)
    }
    if (!sessionId || !space.boundSessions.has(sessionId)) {
      throw new SpaceError(
        'SPACE_ACCESS_DENIED',
        `This MCP session cannot use space ${space.spaceId}`
      )
    }
    space.lastActivityAt = Date.now()
    if (space.disconnectedAt) space.disconnectedAt = 0
    if (space.state === 'idle') space.state = 'active'
    return space
  }

  resolveTab ({ sessionId, spaceId, tabId } = {}) {
    const space = this.resolveSpace({ sessionId, spaceId })
    if (tabId) {
      if (!space.tabIds.has(tabId)) {
        throw new SpaceError(
          'TAB_NOT_IN_SPACE',
          `tab ${tabId} is not in space ${space.spaceId}`
        )
      }
      return { space, tabId }
    }
    if (!space.activeTabId || !space.tabIds.has(space.activeTabId)) {
      throw new SpaceError(
        'NO_SPACE_DEFAULT_TAB',
        `Space ${space.spaceId} has no default tab. Open one with space_ssh_connect or set one with space_tab_set_active.`
      )
    }
    return { space, tabId: space.activeTabId }
  }

  // Resume an unbound space with this task name, or create one.
  // A space another live session still holds is left alone, so two agents
  // that pick the same name do not share tabs.
  useOrCreate ({
    name,
    ownerAgentId,
    sessionId,
    idleTimeoutMs,
    gracePeriodMs
  } = {}) {
    const taskName = String(name || '').trim()
    if (!taskName) {
      throw new SpaceError('SPACE_REQUIRED', 'A task name is required')
    }
    const matches = []
    for (const space of this.spaces.values()) {
      if (space.state === 'closed' || space.name !== taskName) continue
      matches.push(space)
    }
    const mine = matches.find(space => sessionId && space.boundSessions.has(sessionId))
    if (mine) {
      mine.disconnectedAt = 0
      mine.lastActivityAt = Date.now()
      if (mine.state === 'idle') mine.state = 'active'
      return { space: mine, created: false, resumed: false, nameInUse: false }
    }
    const free = matches
      .filter(space => space.boundSessions.size === 0)
      .sort((a, b) => (b.lastActivityAt || 0) - (a.lastActivityAt || 0))[0]
    if (free) {
      this.bindSession(free, sessionId)
      free.disconnectedAt = 0
      free.state = 'active'
      free.lastActivityAt = Date.now()
      return { space: free, created: false, resumed: true, nameInUse: false }
    }
    const space = this.create({
      name: taskName,
      ownerAgentId,
      sessionId,
      idleTimeoutMs,
      gracePeriodMs
    })
    return {
      space,
      created: true,
      resumed: false,
      nameInUse: matches.some(item => item.boundSessions.size > 0)
    }
  }

  // Which of this space's tabs to close, and which to hand to the user.
  // Does not close anything. A tab id outside the space is refused before
  // any tab is touched.
  planFinish (space, keepTabIds) {
    const keep = []
    const requested = Array.isArray(keepTabIds) ? keepTabIds : []
    for (const tabId of requested) {
      if (!space.tabIds.has(tabId)) {
        throw new SpaceError(
          'TAB_NOT_IN_SPACE',
          `tab ${tabId} is not in space ${space.spaceId}`
        )
      }
      if (!keep.includes(tabId)) keep.push(tabId)
    }
    const keepSet = new Set(keep)
    const closeTabIds = []
    for (const tabId of space.tabIds) {
      if (!keepSet.has(tabId)) closeTabIds.push(tabId)
    }
    return { spaceId: space.spaceId, closeTabIds, keepTabIds: keep }
  }

  catalog () {
    const rows = []
    for (const space of this.spaces.values()) {
      if (space.state === 'closed') continue
      rows.push({
        ...this.summary(space),
        activeTabId: space.activeTabId || '',
        tabIds: Array.from(space.tabIds),
        bound: space.boundSessions.size > 0
      })
    }
    return rows
  }

  create ({
    name,
    ownerAgentId,
    sessionId,
    bindToCaller = true,
    idleTimeoutMs,
    gracePeriodMs
  } = {}) {
    const now = Date.now()
    const space = {
      spaceId: createSpaceId(),
      name: name || '',
      state: 'active',
      ownerAgentId: ownerAgentId || '',
      boundSessions: new Set(),
      tabIds: new Set(),
      activeTabId: '',
      // auto: agent may write unless the user is holding input.
      // user: agent writes are refused. agent: agent may write. common: both.
      inputLock: 'auto',
      tabLocks: new Map(),
      userHoldUntil: 0,
      idleTimeoutMs: idleTimeoutMs === undefined ? 1800000 : Number(idleTimeoutMs) || 0,
      gracePeriodMs: gracePeriodMs === undefined ? 300000 : Number(gracePeriodMs) || 0,
      lastActivityAt: now,
      disconnectedAt: 0,
      lastWatchedAt: 0
    }
    this.spaces.set(space.spaceId, space)
    if (bindToCaller !== false) {
      this.bindSession(space, sessionId)
    }
    return space
  }

  attach ({ spaceId, sessionId } = {}) {
    const space = this.spaces.get(spaceId)
    if (!space || space.state === 'closed') {
      throw new SpaceError('SPACE_REQUIRED', `Agent Space ${spaceId || ''} is not open`)
    }
    this.bindSession(space, sessionId)
    return space
  }

  noteTab (space, tabId, makeActive = true) {
    if (!tabId) return
    space.tabIds.add(tabId)
    if (makeActive || !space.activeTabId) space.activeTabId = tabId
  }

  setActive (space, tabId) {
    if (!space.tabIds.has(tabId)) {
      throw new SpaceError(
        'TAB_NOT_IN_SPACE',
        `tab ${tabId} is not in space ${space.spaceId}`
      )
    }
    space.activeTabId = tabId
  }

  forgetTab (space, tabId) {
    space.tabIds.delete(tabId)
    if (space.activeTabId === tabId) {
      space.activeTabId = space.tabIds.values().next().value || ''
    }
  }

  effectiveLock (space, tabId) {
    const tabPolicy = tabId && space.tabLocks && space.tabLocks.get(tabId)
    return tabPolicy || space.inputLock || 'auto'
  }

  // Agent PTY writes. Reads are not checked. allowExecWhileUserLocked stays
  // false: a user lock also blocks space_exec, not only keystrokes.
  assertWritable (space, tabId) {
    const policy = this.effectiveLock(space, tabId)
    if (policy === 'user') {
      throw new SpaceError(
        'INPUT_LOCKED',
        `Space ${space.spaceId} is locked for the user`
      )
    }
    if (policy === 'auto' && space.userHoldUntil && Date.now() < space.userHoldUntil) {
      throw new SpaceError(
        'INPUT_LOCKED',
        `Space ${space.spaceId} is locked while the user is at the keyboard`
      )
    }
  }

  setInputLock (space, policy, tabId) {
    const allowed = ['common', 'user', 'auto', 'agent']
    if (!allowed.includes(policy)) {
      throw new SpaceError('SPACE_REQUIRED', `Unknown input lock policy: ${policy}`)
    }
    if (tabId) {
      if (!space.tabIds.has(tabId)) {
        throw new SpaceError(
          'TAB_NOT_IN_SPACE',
          `tab ${tabId} is not in space ${space.spaceId}`
        )
      }
      if (policy === 'auto') space.tabLocks.delete(tabId)
      else space.tabLocks.set(tabId, policy)
    } else {
      space.inputLock = policy
      if (policy !== 'auto') space.userHoldUntil = 0
    }
    return this.effectiveLock(space, tabId)
  }

  takeover (space, tabId) {
    return this.setInputLock(space, 'user', tabId)
  }

  handback (space, tabId, policy = 'auto') {
    space.userHoldUntil = 0
    return this.setInputLock(space, policy || 'auto', tabId)
  }

  markWatched (space, now = Date.now()) {
    space.lastWatchedAt = now
  }

  markSessionDisconnected (sessionId, now = Date.now()) {
    const spaceId = this.sessionSpace.get(sessionId)
    if (!spaceId) return null
    this.sessionSpace.delete(sessionId)
    const space = this.spaces.get(spaceId)
    if (!space || space.state === 'closed') return null
    space.boundSessions.delete(sessionId)
    if (space.boundSessions.size === 0) {
      space.disconnectedAt = now
      space.state = 'idle'
    }
    return space
  }

  // Spaces with no bound session. Grace keeps a disconnected space resumeable.
  // Idle close applies when nobody is bound and nobody has watched it recently.
  sweep (now = Date.now()) {
    const due = []
    for (const space of this.spaces.values()) {
      if (space.state === 'closed' || space.state === 'closing') continue
      if (space.boundSessions.size > 0) continue
      const watchWindow = space.idleTimeoutMs > 0 ? space.idleTimeoutMs : 60000
      if (space.lastWatchedAt && now - space.lastWatchedAt < watchWindow) continue
      if (space.disconnectedAt) {
        if (now - space.disconnectedAt >= (space.gracePeriodMs || 0)) {
          space.state = 'closing'
          due.push(space)
        } else {
          space.state = 'idle'
        }
        continue
      }
      if (space.idleTimeoutMs > 0 && now - space.lastActivityAt >= space.idleTimeoutMs) {
        space.state = 'closing'
        due.push(space)
      }
    }
    return due
  }

  summary (space) {
    const now = Date.now()
    return {
      spaceId: space.spaceId,
      name: space.name,
      state: space.state,
      ownerAgentId: space.ownerAgentId,
      tabCount: space.tabIds.size,
      inputLock: space.inputLock,
      idleForMs: Math.max(0, now - (space.lastActivityAt || now))
    }
  }

  listFor (sessionId, mineOnly = true) {
    const rows = []
    for (const space of this.spaces.values()) {
      if (space.state === 'closed') continue
      if (mineOnly && !space.boundSessions.has(sessionId)) continue
      rows.push(this.summary(space))
    }
    return rows
  }

  close (space) {
    space.state = 'closed'
    space.activeTabId = ''
    for (const sessionId of space.boundSessions) {
      if (this.sessionSpace.get(sessionId) === space.spaceId) {
        this.sessionSpace.delete(sessionId)
      }
    }
    const closedTabs = space.tabIds.size
    space.boundSessions.clear()
    space.tabIds.clear()
    return closedTabs
  }
}

module.exports = {
  SpaceError,
  SpaceManager
}
