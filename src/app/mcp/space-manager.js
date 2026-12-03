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

  create ({ name, ownerAgentId, sessionId, bindToCaller = true } = {}) {
    const space = {
      spaceId: createSpaceId(),
      name: name || '',
      state: 'active',
      ownerAgentId: ownerAgentId || '',
      boundSessions: new Set(),
      tabIds: new Set(),
      activeTabId: ''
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
