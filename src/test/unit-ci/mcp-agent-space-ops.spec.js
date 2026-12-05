/**
 * Space operations: use-or-create by task name, finish/keep, and the
 * in-app takeover path. Same harness as P1: real MCP HTTP server,
 * production handlers, stubbed exec.
 */

const { test, describe, before, after } = require('node:test')
const assert = require('assert/strict')
const axios = require('axios')
const Module = require('module')
const {
  registerClientEsmHooks,
  prepareTestWindow,
  clientModuleUrl
} = require('./lib/client-esm-hooks')

registerClientEsmHooks()
const window = prepareTestWindow()
window.et.spaceSftpWaitMs = 0

let store = null
let ipcHandler = null

const mockIpcMain = {
  on (channel, fn) {
    if (channel === 'mcp-response') ipcHandler = fn
  },
  removeListener (channel, fn) {
    if (channel === 'mcp-response' && ipcHandler === fn) ipcHandler = null
  }
}

const mockWin = {
  webContents: {
    send (channel, payload) {
      if (channel !== 'mcp-request') return
      setImmediate(() => {
        const data = payload.data || {}
        if (payload.action === 'tool-call') {
          store.handleMcpToolCall(
            payload.requestId,
            data.toolName,
            data.args,
            data.transferPolicy
          )
        }
      })
    }
  }
}

window.api.sendMcpResponse = (response) => {
  if (ipcHandler) ipcHandler({}, response)
}

const mockGlobState = {
  get (key) { return key === 'win' ? mockWin : null },
  set () {}
}

const originalLoad = Module._load.bind(Module)
Module._load = function (request, parent, isMain) {
  if (request === 'electron') return { ipcMain: mockIpcMain }
  if (request.includes('glob-state')) return mockGlobState
  return originalLoad(request, parent, isMain)
}

const { widgetRun } = require('../../../src/app/widgets/widget-mcp-server')

Module._load = originalLoad

const PORT = 30994
const TEST_API_KEY = 'ops-agent-space-key'
const USER_TAB_ID = 'tab-user'

function parseBody (body) {
  if (body && typeof body === 'object') return body
  if (typeof body !== 'string') return null
  const dataLine = body.split('\n').find(line => line.startsWith('data: '))
  if (dataLine) return JSON.parse(dataLine.slice(6))
  try {
    return JSON.parse(body)
  } catch (err) {
    return null
  }
}

async function mcpPost (body, sid) {
  const headers = {
    'Content-Type': 'application/json',
    Accept: 'application/json, text/event-stream',
    Authorization: `Bearer ${TEST_API_KEY}`
  }
  if (sid) headers['mcp-session-id'] = sid
  const res = await axios.post(`http://127.0.0.1:${PORT}/mcp`, body, {
    headers,
    proxy: false,
    timeout: 20000
  })
  return { status: res.status, headers: res.headers, data: parseBody(res.data) }
}

async function initSession (name) {
  const res = await mcpPost({
    jsonrpc: '2.0',
    id: 1,
    method: 'initialize',
    params: {
      protocolVersion: '2025-11-25',
      capabilities: {},
      clientInfo: { name, version: '1' }
    }
  })
  const sid = res.headers['mcp-session-id']
  assert.ok(sid, `${name} did not receive mcp-session-id`)
  return sid
}

async function endSession (sid) {
  const res = await axios.delete(`http://127.0.0.1:${PORT}/mcp`, {
    headers: {
      Authorization: `Bearer ${TEST_API_KEY}`,
      'mcp-session-id': sid
    },
    proxy: false,
    timeout: 5000
  })
  assert.equal(res.status, 200)
}

let rpcId = 10

async function callTool (sid, toolName, args) {
  const id = ++rpcId
  const res = await mcpPost({
    jsonrpc: '2.0',
    id,
    method: 'tools/call',
    params: { name: toolName, arguments: args || {} }
  }, sid)
  assert.equal(res.status, 200)
  const result = res.data && res.data.result
  assert.ok(result, `no result for ${toolName}: ${JSON.stringify(res.data)}`)
  const text = result.content && result.content[0] && result.content[0].text
  let json = null
  if (text) {
    try {
      json = JSON.parse(text)
    } catch (err) {
      json = null
    }
  }
  return { isError: !!result.isError, text, json }
}

describe('Agent Space operations', () => {
  let instance = null

  before(async () => {
    const installTabs = (await import(clientModuleUrl('store/tab.js'))).default
    const installHandler = (await import(clientModuleUrl('store/mcp-handler.js'))).default
    class Store {}
    installTabs(Store)
    installHandler(Store)
    store = new Store()
    store.tabs = []
    store.activeTabId = ''
    store.history = []
    store.bookmarks = []
    store.config = { disableConnectionHistory: true }
    store.layout = 'c1'
    store.currentLayoutBatch = 0
    store.hasNodePty = true
    store.fileTransfers = []
    store.transferHistory = []
    store.focus = () => {}
    store.stopQuickCommand = () => {}
    store.stopQuickCommandRecording = () => {}
    store.writes = []
    store.runQuickCommand = (command, inputOnly, tabId) => {
      store.writes.push({ command, inputOnly, tabId })
    }
    window.store = store
    store.addTab({
      id: USER_TAB_ID,
      type: 'ssh',
      title: 'user-shell',
      host: 'user.example'
    })
    assert.equal(store.activeTabId, USER_TAB_ID)

    instance = widgetRun({
      host: '127.0.0.1',
      port: PORT,
      apiKey: TEST_API_KEY,
      agentSpaceMode: true
    })
    await instance.start()
  })

  after(async () => {
    if (instance) await instance.stop()
  })

  test('space_use starts by task name and a second live agent does not join it', async () => {
    store.activeTabId = USER_TAB_ID
    const sidA = await initSession('ops-use-a')
    const sidB = await initSession('ops-use-b')
    const first = await callTool(sidA, 'space_use', { name: 'deploy web' })
    assert.equal(first.isError, false, first.text)
    assert.equal(first.json.created, true)
    assert.equal(first.json.name, 'deploy web')
    const opened = await callTool(sidA, 'space_ssh_connect', { host: 'a.example', title: 'a-shell' })
    assert.equal(opened.isError, false, opened.text)
    assert.equal(store.activeTabId, USER_TAB_ID)

    const second = await callTool(sidB, 'space_use', { name: 'deploy web' })
    assert.equal(second.isError, false, second.text)
    assert.equal(second.json.created, true)
    assert.equal(second.json.nameInUse, true)
    assert.notEqual(second.json.spaceId, first.json.spaceId)
    const stolen = await callTool(sidB, 'space_exec', {
      command: 'echo STOLEN',
      tabId: opened.json.tabId
    })
    assert.equal(stolen.isError, true)
    assert.match(stolen.text, /TAB_NOT_IN_SPACE/)
    assert.equal(store.activeTabId, USER_TAB_ID)
    assert.ok(store.tabs.some(tab => tab.id === USER_TAB_ID))

    const again = await callTool(sidA, 'space_use', { name: 'deploy web' })
    assert.equal(again.json.spaceId, first.json.spaceId)
    assert.equal(again.json.created, false)

    await endSession(sidA)
    await endSession(sidB)
  })

  test('space_use resumes an unbound space with the same task name', async () => {
    store.activeTabId = USER_TAB_ID
    const sid = await initSession('ops-resume')
    const created = await callTool(sid, 'space_use', { name: 'bastion check' })
    const opened = await callTool(sid, 'space_ssh_connect', { host: 'bastion.example', title: 'bastion' })
    assert.equal(opened.isError, false, opened.text)
    await endSession(sid)

    const sid2 = await initSession('ops-resume-2')
    const resumed = await callTool(sid2, 'space_use', { name: 'bastion check' })
    assert.equal(resumed.isError, false, resumed.text)
    assert.equal(resumed.json.resumed, true)
    assert.equal(resumed.json.spaceId, created.json.spaceId)
    assert.deepEqual(resumed.json.tabs, [opened.json.tabId])
    assert.equal(store.activeTabId, USER_TAB_ID)
    await endSession(sid2)
  })

  test('space_finish keeps named tabs and leaves the user tab alone', async () => {
    store.activeTabId = USER_TAB_ID
    const sid = await initSession('ops-finish')
    await callTool(sid, 'space_use', { name: 'rotate keys' })
    const keep = await callTool(sid, 'space_ssh_connect', { host: 'keep.example', title: 'keep-me' })
    const drop = await callTool(sid, 'space_ssh_connect', { host: 'drop.example', title: 'drop-me' })
    assert.equal(store.activeTabId, USER_TAB_ID)
    const before = store.tabs.map(tab => tab.id)

    const bad = await callTool(sid, 'space_finish', { keepTabIds: [USER_TAB_ID] })
    assert.equal(bad.isError, true)
    assert.match(bad.text, /TAB_NOT_IN_SPACE/)
    assert.deepEqual(store.tabs.map(tab => tab.id), before)

    const done = await callTool(sid, 'space_finish', { keepTabIds: [keep.json.tabId] })
    assert.equal(done.isError, false, done.text)
    assert.deepEqual(done.json.keptTabs, [keep.json.tabId])
    assert.deepEqual(done.json.closedTabs, [drop.json.tabId])
    assert.equal(store.tabs.some(tab => tab.id === drop.json.tabId), false)
    const kept = store.tabs.find(tab => tab.id === keep.json.tabId)
    assert.ok(kept)
    assert.equal(kept.spaceId, undefined)
    const user = store.tabs.find(tab => tab.id === USER_TAB_ID)
    assert.ok(user)
    assert.equal(user.spaceId, undefined)
    assert.equal(store.activeTabId, USER_TAB_ID)
    await endSession(sid)
  })

  test('the app can take over and hand back without moving the visible tab', async () => {
    store.activeTabId = USER_TAB_ID
    const sid = await initSession('ops-lock')
    const used = await callTool(sid, 'space_use', { name: 'mfa gate' })
    const opened = await callTool(sid, 'space_ssh_connect', { host: 'mfa.example', title: 'mfa' })
    assert.equal(opened.isError, false, opened.text)

    const watched = instance.agentSpaceUserOp('watch', used.json.spaceId)
    assert.equal(watched.spaceId, used.json.spaceId)
    assert.equal(store.activeTabId, USER_TAB_ID)

    const locked = instance.agentSpaceUserOp('takeover', used.json.spaceId)
    assert.equal(locked.policy, 'user')
    const blocked = await callTool(sid, 'space_exec', { command: 'echo LOCKED' })
    assert.equal(blocked.isError, true)
    assert.match(blocked.text, /INPUT_LOCKED/)
    assert.equal(store.activeTabId, USER_TAB_ID)

    const back = instance.agentSpaceUserOp('handback', used.json.spaceId)
    assert.equal(back.policy, 'auto')
    const ran = await callTool(sid, 'space_exec', { command: 'echo OPEN' })
    assert.equal(ran.isError, false, ran.text)
    assert.match(ran.json.stdout, /CMD=echo OPEN/)
    assert.equal(store.activeTabId, USER_TAB_ID)

    const catalog = instance.agentSpaceCatalog()
    assert.equal(catalog.enabled, true)
    assert.ok(catalog.spaces.some(space => space.spaceId === used.json.spaceId))
    await endSession(sid)
  })
})
