/**
 * P1 Agent Space. Two MCP sessions, one shared renderer store.
 * execCmd and the SFTP websocket client are stubbed (see client-esm-hooks).
 * Tab focus and space membership use the production handler and SpaceManager.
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

const PORT = 30992
const TEST_API_KEY = 'p1-agent-space-key'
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

function execLog () {
  return globalThis.__electermExecLog || []
}

describe('Agent Space P1', () => {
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

  test('P1-3 agent SSH open does not change store.activeTabId', async () => {
    const sid = await initSession('p1-3')
    const created = await callTool(sid, 'space_create', { name: 'focus' })
    assert.equal(created.isError, false, created.text)
    const before = store.activeTabId
    const opened = await callTool(sid, 'space_ssh_connect', {
      host: 'a.example',
      title: 'agent-a'
    })
    assert.equal(opened.isError, false, opened.text)
    assert.equal(store.activeTabId, before)
    assert.equal(before, USER_TAB_ID)
    assert.notEqual(opened.json.tabId, USER_TAB_ID)
    assert.equal(store.tabs.some(tab => tab.id === opened.json.tabId), true)
    console.log(JSON.stringify({
      check: 'P1-3',
      activeTabIdBefore: before,
      activeTabIdAfter: store.activeTabId,
      agentTabId: opened.json.tabId,
      spaceId: opened.json.spaceId
    }))
  })

  test('P1-1 two spaces concurrent space_exec stay on their own tabs', async () => {
    const sidA = await initSession('p1-1-a')
    const sidB = await initSession('p1-1-b')
    assert.notEqual(sidA, sidB)
    const spaceA = await callTool(sidA, 'space_create', { name: 'alpha' })
    const spaceB = await callTool(sidB, 'space_create', { name: 'beta' })
    assert.equal(spaceA.isError, false, spaceA.text)
    assert.equal(spaceB.isError, false, spaceB.text)
    assert.notEqual(spaceA.json.spaceId, spaceB.json.spaceId)

    const openA = await callTool(sidA, 'space_ssh_connect', { host: 'a.example', title: 'A' })
    const openB = await callTool(sidB, 'space_ssh_connect', { host: 'b.example', title: 'B' })
    assert.equal(openA.isError, false, openA.text)
    assert.equal(openB.isError, false, openB.text)
    assert.equal(store.activeTabId, USER_TAB_ID)
    const tabA = openA.json.tabId
    const tabB = openB.json.tabId
    assert.notEqual(tabA, tabB)

    const [execA, execB] = await Promise.all([
      callTool(sidA, 'space_exec', { command: 'echo ALPHA' }),
      callTool(sidB, 'space_exec', { command: 'echo BETA' })
    ])
    assert.equal(execA.isError, false, execA.text)
    assert.equal(execB.isError, false, execB.text)
    assert.equal(execA.json.tabId, tabA)
    assert.equal(execB.json.tabId, tabB)
    assert.equal(execA.json.spaceId, spaceA.json.spaceId)
    assert.equal(execB.json.spaceId, spaceB.json.spaceId)
    assert.match(execA.json.stdout, /CMD=echo ALPHA/)
    assert.match(execB.json.stdout, /CMD=echo BETA/)
    assert.equal(execA.json.stdout.includes('BETA'), false)
    assert.equal(execB.json.stdout.includes('ALPHA'), false)
    assert.equal(execA.json.stdout.includes(tabB), false)
    assert.equal(execB.json.stdout.includes(tabA), false)
    console.log(JSON.stringify({
      check: 'P1-1',
      sidA,
      sidB,
      spaceA: spaceA.json.spaceId,
      spaceB: spaceB.json.spaceId,
      tabA,
      tabB,
      stdoutA: execA.json.stdout,
      stdoutB: execB.json.stdout,
      activeTabId: store.activeTabId
    }))
  })

  test('P1-2 cross-space tabId is rejected and not executed', async () => {
    const sidA = await initSession('p1-2-a')
    const sidB = await initSession('p1-2-b')
    await callTool(sidA, 'space_create', { name: 'owner' })
    await callTool(sidB, 'space_create', { name: 'other' })
    const openA = await callTool(sidA, 'space_ssh_connect', { host: 'a.example', title: 'owned-by-a' })
    const openB = await callTool(sidB, 'space_ssh_connect', { host: 'b.example', title: 'owned-by-b' })
    assert.equal(openA.isError, false, openA.text)
    const before = execLog().length
    const denied = await callTool(sidB, 'space_exec', {
      command: 'echo PWNED',
      tabId: openA.json.tabId
    })
    assert.equal(denied.isError, true)
    assert.match(denied.text, /TAB_NOT_IN_SPACE/)
    const growthAtDenial = execLog().length - before
    assert.equal(growthAtDenial, 0)
    const own = await callTool(sidB, 'space_exec', { command: 'echo SAFE' })
    assert.equal(own.isError, false, own.text)
    assert.equal(own.json.tabId, openB.json.tabId)
    assert.match(own.json.stdout, /CMD=echo SAFE/)
    console.log(JSON.stringify({
      check: 'P1-2',
      denied: denied.text,
      execLogGrowthAtDenial: growthAtDenial,
      ownTabId: own.json.tabId
    }))
  })

  test('P1-4 space_sftp_list works with no SFTP panel ref', async () => {
    const sid = await initSession('p1-4')
    await callTool(sid, 'space_create', { name: 'files' })
    const opened = await callTool(sid, 'space_ssh_connect', {
      host: 'files.example',
      title: 'files'
    })
    assert.equal(opened.isError, false, opened.text)
    const tabId = opened.json.tabId
    assert.equal(window.refs.get('sftp-' + tabId), undefined)
    const listed = await callTool(sid, 'space_sftp_list', { remotePath: '/srv' })
    assert.equal(listed.isError, false, listed.text)
    assert.equal(listed.json.tabId, tabId)
    assert.equal(listed.json.path, '/srv')
    assert.equal(listed.json.list[0].name, 'headless')
    assert.equal(window.refs.get('sftp-' + tabId), undefined)
    assert.equal(store.activeTabId, USER_TAB_ID)
    console.log(JSON.stringify({
      check: 'P1-4',
      tabId,
      panelRef: window.refs.get('sftp-' + tabId) || null,
      list: listed.json.list,
      activeTabId: store.activeTabId
    }))
  })
})
