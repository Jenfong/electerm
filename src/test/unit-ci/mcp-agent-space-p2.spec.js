/**
 * P2: focus gaps, input lock, idle/resume, and a scoped watch URL.
 * Same harness as P1: real MCP HTTP server, production handlers, stubbed exec.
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

const PORT = 30993
const TEST_API_KEY = 'p2-agent-space-key'
const USER_TAB_ID = 'tab-user'

function delay (ms) {
  return new Promise(resolve => setTimeout(resolve, ms))
}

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

function execLog () {
  return globalThis.__electermExecLog || []
}

describe('Agent Space P2', () => {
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
    store.bookmarks = [{
      id: 'bm-marked',
      title: 'marked-host',
      host: 'marked.example',
      type: 'ssh',
      port: 22
    }]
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

  test('P2-1 bookmark open and duplicate stay in the space and keep user focus', async () => {
    store.activeTabId = USER_TAB_ID
    const sidA = await initSession('p2-1-a')
    const sidB = await initSession('p2-1-b')
    const spaceA = await callTool(sidA, 'space_create', { name: 'bookmarks' })
    const spaceB = await callTool(sidB, 'space_create', { name: 'other' })
    assert.equal(spaceA.isError, false, spaceA.text)
    assert.equal(spaceB.isError, false, spaceB.text)

    const opened = await callTool(sidA, 'open_electerm_bookmark', { id: 'bm-marked' })
    assert.equal(opened.isError, false, opened.text)
    assert.equal(store.activeTabId, USER_TAB_ID)
    assert.notEqual(opened.json.tabId, USER_TAB_ID)
    const listA = await callTool(sidA, 'space_tab_list', {})
    const listB = await callTool(sidB, 'space_tab_list', {})
    assert.equal(listA.json.tabs.some(tab => tab.id === opened.json.tabId), true)
    assert.equal(listB.json.tabs.some(tab => tab.id === opened.json.tabId), false)

    const stolen = await callTool(sidB, 'space_exec', {
      command: 'echo CROSS',
      tabId: opened.json.tabId
    })
    assert.equal(stolen.isError, true)
    assert.match(stolen.text, /TAB_NOT_IN_SPACE/)

    const beforeDup = store.tabs.length
    const deniedDup = await callTool(sidB, 'duplicate_electerm_tab', { tabId: opened.json.tabId })
    assert.equal(deniedDup.isError, true)
    assert.match(deniedDup.text, /TAB_NOT_IN_SPACE/)
    assert.equal(store.tabs.length, beforeDup)
    assert.equal(store.activeTabId, USER_TAB_ID)

    const dup = await callTool(sidA, 'duplicate_electerm_tab', { tabId: opened.json.tabId })
    assert.equal(dup.isError, false, dup.text)
    assert.equal(store.activeTabId, USER_TAB_ID)
    assert.notEqual(dup.json.tabId, opened.json.tabId)
    const listA2 = await callTool(sidA, 'space_tab_list', {})
    const listB2 = await callTool(sidB, 'space_tab_list', {})
    assert.equal(listA2.json.tabs.some(tab => tab.id === dup.json.tabId), true)
    assert.equal(listB2.json.tabs.some(tab => tab.id === dup.json.tabId), false)

    const visible = store.activeTabId
    const plain = store.duplicateTab(USER_TAB_ID)
    assert.equal(store.activeTabId, plain)
    assert.notEqual(plain, visible)
    store.activeTabId = USER_TAB_ID

    console.log(JSON.stringify({
      check: 'P2-1',
      activeTabId: store.activeTabId,
      bookmarkTabId: opened.json.tabId,
      duplicateTabId: dup.json.tabId,
      crossExec: stolen.text,
      crossDuplicate: deniedDup.text
    }))
  })

  test('P2-2 user lock refuses agent PTY writes', async () => {
    store.activeTabId = USER_TAB_ID
    const sid = await initSession('p2-2')
    await callTool(sid, 'space_create', { name: 'locked' })
    const first = await callTool(sid, 'space_ssh_connect', { host: 'lock-a.example', title: 'lock-a' })
    const second = await callTool(sid, 'space_ssh_connect', { host: 'lock-b.example', title: 'lock-b' })
    assert.equal(first.isError, false, first.text)
    assert.equal(second.isError, false, second.text)
    await callTool(sid, 'space_tab_set_active', { tabId: first.json.tabId })

    const beforeExec = execLog().length
    const beforeWrite = store.writes.length
    const takeover = await callTool(sid, 'space_takeover', { tabId: first.json.tabId })
    assert.equal(takeover.isError, false, takeover.text)
    assert.equal(takeover.json.policy, 'user')

    const blockedExec = await callTool(sid, 'space_exec', { command: 'echo LOCKED' })
    const blockedSend = await callTool(sid, 'send_electerm_terminal_command', { command: 'printf LOCKED' })
    assert.equal(blockedExec.isError, true)
    assert.match(blockedExec.text, /INPUT_LOCKED/)
    assert.equal(blockedSend.isError, true)
    assert.match(blockedSend.text, /INPUT_LOCKED/)
    const lockedExecGrowth = execLog().length - beforeExec
    assert.equal(lockedExecGrowth, 0)
    assert.equal(store.writes.length, beforeWrite)

    const other = await callTool(sid, 'space_exec', {
      command: 'echo OTHER',
      tabId: second.json.tabId
    })
    assert.equal(other.isError, false, other.text)
    assert.equal(other.json.tabId, second.json.tabId)
    assert.match(other.json.stdout, /CMD=echo OTHER/)

    const back = await callTool(sid, 'space_handback', { tabId: first.json.tabId })
    assert.equal(back.json.policy, 'auto')
    const again = await callTool(sid, 'space_exec', { command: 'echo FREE' })
    assert.equal(again.isError, false, again.text)
    assert.equal(again.json.tabId, first.json.tabId)
    assert.match(again.json.stdout, /CMD=echo FREE/)
    assert.equal(store.activeTabId, USER_TAB_ID)

    console.log(JSON.stringify({
      check: 'P2-2',
      blockedExec: blockedExec.text,
      blockedSend: blockedSend.text,
      execLogGrowthWhileLocked: lockedExecGrowth,
      freeTabId: again.json.tabId
    }))
  })

  test('P2-3 resume keeps spaceId inside grace and idle close drops it after', async () => {
    store.activeTabId = USER_TAB_ID
    const sid = await initSession('p2-3-live')
    const created = await callTool(sid, 'space_create', {
      name: 'resume-me',
      gracePeriodMs: 5000,
      idleTimeoutMs: 0
    })
    assert.equal(created.isError, false, created.text)
    const opened = await callTool(sid, 'space_ssh_connect', { host: 'resume.example', title: 'resume' })
    assert.equal(opened.isError, false, opened.text)
    const spaceId = created.json.spaceId
    await endSession(sid)

    const sid2 = await initSession('p2-3-back')
    const resumed = await callTool(sid2, 'space_resume', { spaceId })
    assert.equal(resumed.isError, false, resumed.text)
    assert.equal(resumed.json.spaceId, spaceId)
    assert.equal(resumed.json.resumed, true)
    assert.equal(resumed.json.tabs.includes(opened.json.tabId), true)
    const exec = await callTool(sid2, 'space_exec', { command: 'echo STILL' })
    assert.equal(exec.isError, false, exec.text)
    assert.equal(exec.json.tabId, opened.json.tabId)
    assert.equal(exec.json.spaceId, spaceId)

    const sid3 = await initSession('p2-3-short')
    const fading = await callTool(sid3, 'space_create', {
      name: 'fading',
      gracePeriodMs: 40,
      idleTimeoutMs: 0
    })
    const fadingId = fading.json.spaceId
    await endSession(sid3)
    await delay(250)
    const sid4 = await initSession('p2-3-late')
    const late = await callTool(sid4, 'space_resume', { spaceId: fadingId })
    assert.equal(late.isError, true)
    assert.match(late.text, /SPACE_REQUIRED|not open/)

    const sid5 = await initSession('p2-3-idle')
    const quiet = await callTool(sid5, 'space_create', {
      name: 'quiet',
      bindToCaller: false,
      idleTimeoutMs: 60,
      gracePeriodMs: 0
    })
    await delay(300)
    const attached = await callTool(sid5, 'space_attach', { spaceId: quiet.json.spaceId })
    assert.equal(attached.isError, true)
    assert.match(attached.text, /SPACE_REQUIRED|not open/)

    console.log(JSON.stringify({
      check: 'P2-3',
      resumedSpaceId: resumed.json.spaceId,
      resumedTab: exec.json.tabId,
      late: late.text,
      idleAttach: attached.text
    }))
  })

  test('P2-4 watch URL and space list stay inside one space', async () => {
    store.activeTabId = USER_TAB_ID
    const sidA = await initSession('p2-4-a')
    const sidB = await initSession('p2-4-b')
    const spaceA = await callTool(sidA, 'space_create', { name: 'watch-a' })
    const spaceB = await callTool(sidB, 'space_create', { name: 'watch-b' })
    const openA = await callTool(sidA, 'space_ssh_connect', { host: 'watch-a.example', title: 'alpha-watch' })
    const openB = await callTool(sidB, 'space_ssh_connect', { host: 'watch-b.example', title: 'beta-watch' })
    assert.equal(openA.isError, false, openA.text)
    assert.equal(openB.isError, false, openB.text)

    const mine = await callTool(sidA, 'space_list', {})
    assert.equal(mine.isError, false, mine.text)
    const mineIds = mine.json.spaces.map(space => space.spaceId)
    assert.equal(mineIds.includes(spaceA.json.spaceId), true)
    assert.equal(mineIds.includes(spaceB.json.spaceId), false)

    const watch = await callTool(sidA, 'space_watch_url', {})
    assert.equal(watch.isError, false, watch.text)
    assert.match(watch.json.url, new RegExp('/agent-spaces/' + spaceA.json.spaceId))
    const page = await axios.get(watch.json.url, { proxy: false, timeout: 5000 })
    assert.equal(page.status, 200)
    const body = JSON.stringify(page.data)
    assert.equal(page.data.space.spaceId, spaceA.json.spaceId)
    assert.equal(page.data.tabs.some(tab => tab.id === openA.json.tabId), true)
    assert.equal(body.includes(openB.json.tabId), false)
    assert.equal(body.includes(spaceB.json.spaceId), false)

    const catalog = await axios.get(`http://127.0.0.1:${PORT}/agent-spaces`, {
      headers: { Authorization: `Bearer ${TEST_API_KEY}` },
      proxy: false,
      timeout: 5000
    })
    const catalogIds = catalog.data.spaces.map(space => space.spaceId)
    assert.equal(catalogIds.includes(spaceA.json.spaceId), true)
    assert.equal(catalogIds.includes(spaceB.json.spaceId), true)

    console.log(JSON.stringify({
      check: 'P2-4',
      watchUrl: watch.json.url.replace(TEST_API_KEY, 'redacted'),
      watchedSpace: page.data.space.spaceId,
      watchedTabs: page.data.tabs.map(tab => tab.id),
      hiddenTab: openB.json.tabId,
      mineIds,
      catalogHasBoth: true
    }))
  })
})
