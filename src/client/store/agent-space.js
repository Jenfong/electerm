/**
 * In-app Agent Space operations. The main process owns membership and the
 * input lock. This side only shows spaces, and it changes the visible tab
 * when the user asks to watch one.
 */

import { paneMap } from '../common/constants'

export default Store => {
  Store.prototype.mcpServerInstance = function () {
    return (window.store.widgetInstances || []).find(item => item.widgetId === 'mcp-server') || null
  }

  Store.prototype.refreshAgentSpaces = async function () {
    const { store } = window
    const instance = store.mcpServerInstance()
    if (!instance) {
      store.agentSpaces = []
      store.agentSpaceEnabled = false
      return []
    }
    try {
      const catalog = await store.runWidgetFunc(instance.instanceId, 'agentSpaceCatalog')
      store.agentSpaceEnabled = !!(catalog && catalog.enabled)
      store.agentSpaces = (catalog && catalog.spaces) || []
    } catch (err) {
      console.error('refreshAgentSpaces', err)
    }
    return store.agentSpaces
  }

  Store.prototype.watchAgentSpace = function (spaceId, tabId, view) {
    const { store } = window
    const tab = store.tabs.find(item => item.id === tabId)
    if (!tab || tab.spaceId !== spaceId) return
    const current = store.tabs.find(item => item.id === store.activeTabId)
    if (current && !current.spaceId) {
      store.agentSpaceReturnTabId = current.id
    }
    store.watchingSpaceId = spaceId
    if (view === 'sftp') tab.pane = paneMap.fileManager
    if (view === 'terminal') tab.pane = paneMap.terminal
    store.clickTab(tab.id, tab.batch || 0)
    const instance = store.mcpServerInstance()
    if (!instance) return
    store.runWidgetFunc(instance.instanceId, 'agentSpaceUserOp', 'watch', spaceId).catch(err => {
      console.error('watchAgentSpace', err)
    })
  }

  Store.prototype.leaveAgentSpaceWatch = function () {
    const { store } = window
    const backId = store.agentSpaceReturnTabId
    store.watchingSpaceId = ''
    store.agentSpaceReturnTabId = ''
    const tab = store.tabs.find(item => item.id === backId)
    if (tab) store.clickTab(tab.id, tab.batch || 0)
  }

  Store.prototype.setAgentSpaceLock = async function (spaceId, action) {
    const { store } = window
    const instance = store.mcpServerInstance()
    if (!instance) throw new Error('MCP Server is not running')
    const result = await store.runWidgetFunc(instance.instanceId, 'agentSpaceUserOp', action, spaceId)
    await store.refreshAgentSpaces()
    return result
  }

  // keepTabIds stay open and drop their space id. Every other tab in the
  // space is closed. Tabs that were never in the space are not in the plan.
  Store.prototype.finishAgentSpace = async function (spaceId, keepTabIds) {
    const { store } = window
    const instance = store.mcpServerInstance()
    if (!instance) throw new Error('MCP Server is not running')
    const plan = await store.runWidgetFunc(
      instance.instanceId,
      'agentSpaceUserOp',
      'finish',
      spaceId,
      { keepTabIds: keepTabIds || [] }
    )
    const keep = new Set(plan.keepTabIds || [])
    for (const tab of store.tabs) {
      if (keep.has(tab.id)) delete tab.spaceId
    }
    for (const tabId of plan.closeTabIds || []) {
      if (store.tabs.some(tab => tab.id === tabId)) store.delTab(tabId)
    }
    const stayed = keep.has(store.activeTabId)
    const backId = store.agentSpaceReturnTabId
    if (store.watchingSpaceId === spaceId) {
      store.watchingSpaceId = ''
      store.agentSpaceReturnTabId = ''
    }
    if (!stayed && backId) {
      const back = store.tabs.find(tab => tab.id === backId)
      if (back) store.clickTab(back.id, back.batch || 0)
    }
    await store.refreshAgentSpaces()
    return plan
  }
}
