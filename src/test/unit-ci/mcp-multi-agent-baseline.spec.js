/**
 * P0 baseline: two MCP clients share one renderer store.
 *
 * A headed electerm window is not required to hit the conflict. This test
 * starts the real MCP HTTP server (widget-mcp-server.js) and dispatches tool
 * calls into the real client handlers (mcp-handler.js + tab.js add/remove
 * focus). execCmd is stubbed so the assertion can see which tab was selected
 * without an SSH network. terminal-apis.js is the only stand-in on that path;
 * `args.tabId || store.activeTabId`, switch/close, and addTab's focus write
 * are production code.
 *
 * What this shows today, before Agent Space:
 * - Two initialize calls get two mcp-session-id values, and neither is sent
 *   to the renderer. The session does not own a tab.
 * - Omitting tabId resolves to the single global store.activeTabId.
 * - One client switching, opening, or closing a tab changes the tab the
 *   other client hits when it omits tabId.
 * - A client that knows the other client's tabId may operate and close it.
 * - Opening a tab assigns store.activeTabId (the user's visible tab moves).
 * - SFTP still requires the panel ref `sftp-<tabId>`.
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

let store = null
let ipcHandler = null
const ipcPayloads = []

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
      ipcPayloads.push(payload)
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

const PORT = 30991
const TEST_API_KEY = 'p0-baseline-key'
const USER_TAB_ID = 'tab-user'

function parseBody (body) {
  if (body && typeof body === 'object') return body
  if (typeof body !== 'string') return null
  const dataLine = body.split('\n').find(line => line.startsWith('data: '))
  if (dataLine) return JSON.parse(dataLine.slice(6))
  try {
    return JSON.parse(body)
  } catch (e) {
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
  const before = store.activeTabId
  const res = await mcpPost({
    jsonrpc: '2.0',
    id,
    method: 'tools/call',
    params: { name: toolName, arguments: args }
  }, sid)
  assert.equal(res.status, 200)
  const result = res.data && res.data.result
  assert.ok(result, `no result for ${toolName}: ${JSON.stringify(res.data)}`)
  const text = result.content && result.content[0] && result.content[0].text
  let json = null
  if (!result.isError && text) {
    try {
      json = JSON.parse(text)
    } catch (e) {
      json = null
    }
  }
  return {
    before,
    after: store.activeTabId,
    isError: !!result.isError,
    text,
    json
  }
}

function escapeRegExp (value) {
  return String(value).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

function step (transcript, actor, tool, args, outcome, note) {
  const row = {
    actor,
    tool,
    args,
    activeTabIdBefore: outcome.before,
    activeTabIdAfter: outcome.after,
    isError: outcome.isError,
    text: outcome.text,
    note
  }
  transcript.push(row)
  console.log(JSON.stringify(row))
  return outcome
}

describe('MCP multi-agent baseline (shared active tab)', () => {
  let instance = null
  const transcript = []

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
    store.focusCount = 0
    store.focus = () => { store.focusCount++ }
    store.stopQuickCommand = () => {}
    store.stopQuickCommandRecording = () => {}
    store.writes = []
    store.runQuickCommand = (command, inputOnly, tabId) => {
      store.writes.push({ command, inputOnly, tabId })
    }
    window.store = store

    // The user is already looking at their own SSH session. Type ssh so
    // execute_electerm_command takes the exec-channel path (the stub records
    // the resolved tab). A local tab would enter the PTY sentinel instead.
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
      apiKey: TEST_API_KEY
    })
    await instance.start()
  })

  after(async () => {
    if (instance) await instance.stop()
    console.log('P0_BASELINE_TRANSCRIPT ' + JSON.stringify(transcript))
  })

  test('omitted tabId follows the global active tab across two MCP sessions', async () => {
    const sidA = await initSession('agent-a')
    const sidB = await initSession('agent-b')
    assert.notEqual(sidA, sidB, 'the two clients must be different MCP sessions')
    transcript.push({
      actor: 'both',
      tool: 'initialize',
      args: {},
      note: `distinct mcp-session-id values ${sidA} and ${sidB}`
    })

    const listA = step(
      transcript, 'agent-a', 'list_electerm_tabs', {},
      await callTool(sidA, 'list_electerm_tabs', {}),
      'session A lists every tab, not a private set'
    )
    const listB = step(
      transcript, 'agent-b', 'list_electerm_tabs', {},
      await callTool(sidB, 'list_electerm_tabs', {}),
      'session B sees the same tabs'
    )
    assert.deepEqual(
      listA.json.map(tab => tab.id),
      [USER_TAB_ID]
    )
    assert.deepEqual(
      listB.json.map(tab => tab.id),
      listA.json.map(tab => tab.id)
    )

    const openA = step(
      transcript, 'agent-a', 'open_electerm_tab_ssh',
      { host: 'a.example', title: 'agent-a' },
      await callTool(sidA, 'open_electerm_tab_ssh', { host: 'a.example', title: 'agent-a' }),
      'opening a tab writes store.activeTabId, so the user visible tab moves'
    )
    const tabA = openA.json.tabId
    assert.equal(openA.before, USER_TAB_ID)
    assert.equal(openA.after, tabA)
    assert.notEqual(tabA, USER_TAB_ID)

    const execA1 = step(
      transcript, 'agent-a', 'execute_electerm_command',
      { command: 'echo A1' },
      await callTool(sidA, 'execute_electerm_command', { command: 'echo A1' }),
      'A omits tabId and hits the tab it just opened, which is the global active tab'
    )
    assert.equal(execA1.json.tabId, tabA)
    assert.match(execA1.json.stdout, new RegExp('TAB=' + escapeRegExp(tabA)))
    assert.match(execA1.json.stdout, /CMD=echo A1/)

    const switched = step(
      transcript, 'agent-b', 'switch_electerm_tab',
      { tabId: USER_TAB_ID },
      await callTool(sidB, 'switch_electerm_tab', { tabId: USER_TAB_ID }),
      'B switches the global active tab back to the user tab'
    )
    assert.equal(switched.after, USER_TAB_ID)

    const execA2 = step(
      transcript, 'agent-a', 'execute_electerm_command',
      { command: 'echo A2' },
      await callTool(sidA, 'execute_electerm_command', { command: 'echo A2' }),
      'A still omits tabId. The command now runs on the user tab, not tab A'
    )
    assert.equal(execA2.json.tabId, USER_TAB_ID)
    assert.match(execA2.json.stdout, new RegExp('TAB=' + escapeRegExp(USER_TAB_ID)))
    assert.doesNotMatch(execA2.json.stdout, new RegExp('TAB=' + escapeRegExp(tabA)))

    const sent = step(
      transcript, 'agent-a', 'send_electerm_terminal_command',
      { command: 'printf A-on-user' },
      await callTool(sidA, 'send_electerm_terminal_command', { command: 'printf A-on-user' }),
      'send with no tabId also uses store.activeTabId'
    )
    assert.equal(sent.isError, false)
    assert.equal(store.writes.at(-1).tabId, USER_TAB_ID)
    assert.equal(store.writes.at(-1).command, 'printf A-on-user')

    const openB = step(
      transcript, 'agent-b', 'open_electerm_tab_ssh',
      { host: 'b.example', title: 'agent-b' },
      await callTool(sidB, 'open_electerm_tab_ssh', { host: 'b.example', title: 'agent-b' }),
      'B opens its SSH tab and becomes the global active tab'
    )
    const tabB = openB.json.tabId
    assert.equal(openB.after, tabB)
    assert.notEqual(tabB, tabA)
    assert.notEqual(tabB, USER_TAB_ID)

    const execA3 = step(
      transcript, 'agent-a', 'execute_electerm_command',
      { command: 'echo A3' },
      await callTool(sidA, 'execute_electerm_command', { command: 'echo A3' }),
      'A omits tabId again and now writes B\'s host'
    )
    assert.equal(execA3.json.tabId, tabB)
    assert.match(execA3.json.stdout, new RegExp('TAB=' + escapeRegExp(tabB)))

    const execB1 = step(
      transcript, 'agent-b', 'execute_electerm_command',
      { command: 'echo B1' },
      await callTool(sidB, 'execute_electerm_command', { command: 'echo B1' }),
      'B omits tabId and selects the same tab A just used'
    )
    assert.equal(execB1.json.tabId, tabB)
    assert.equal(execA3.json.tabId, execB1.json.tabId)

    const cross = step(
      transcript, 'agent-b', 'execute_electerm_command',
      { command: 'echo B-on-A', tabId: tabA },
      await callTool(sidB, 'execute_electerm_command', { command: 'echo B-on-A', tabId: tabA }),
      'B passes A\'s tabId and is allowed. There is no space ownership check'
    )
    assert.equal(cross.isError, false)
    assert.equal(cross.json.tabId, tabA)
    assert.match(cross.json.stdout, /CMD=echo B-on-A/)

    // The panel ref is what mcpGetSshSftpRef requires. Only A's tab has it.
    window.refs.set('sftp-' + tabA, {
      sftp: {
        async list (remotePath) {
          return [{ name: 'marker-on-A', type: 'd', path: remotePath }]
        }
      }
    })

    const sftpMiss = step(
      transcript, 'agent-a', 'electerm_sftp_list',
      { remotePath: '/srv' },
      await callTool(sidA, 'electerm_sftp_list', { remotePath: '/srv' }),
      'A omits tabId while B\'s tab is active, so SFTP does not use A\'s open panel'
    )
    assert.equal(sftpMiss.isError, true)
    assert.match(sftpMiss.text, new RegExp(escapeRegExp(tabB)))
    assert.match(sftpMiss.text, /Open the SFTP panel first/)

    const sftpHit = step(
      transcript, 'agent-a', 'electerm_sftp_list',
      { remotePath: '/srv', tabId: tabA },
      await callTool(sidA, 'electerm_sftp_list', { remotePath: '/srv', tabId: tabA }),
      'the same call with an explicit tabId reaches the panel ref'
    )
    assert.equal(sftpHit.isError, false)
    assert.equal(sftpHit.json.tabId, tabA)
    assert.equal(sftpHit.json.list[0].name, 'marker-on-A')

    const sftpCross = step(
      transcript, 'agent-b', 'electerm_sftp_list',
      { remotePath: '/srv', tabId: tabA },
      await callTool(sidB, 'electerm_sftp_list', { remotePath: '/srv', tabId: tabA }),
      'B can list A\'s SFTP directory by passing A\'s tabId'
    )
    assert.equal(sftpCross.isError, false)
    assert.equal(sftpCross.json.tabId, tabA)

    const closed = step(
      transcript, 'agent-b', 'close_electerm_tab',
      { tabId: tabA },
      await callTool(sidB, 'close_electerm_tab', { tabId: tabA }),
      'B closes A\'s tab. close_electerm_tab is not scoped to the caller'
    )
    assert.equal(closed.isError, false)
    assert.equal(store.tabs.some(tab => tab.id === tabA), false)
    assert.equal(store.activeTabId, tabB, 'closing a background tab leaves the global active tab on B')

    const missing = step(
      transcript, 'agent-a', 'execute_electerm_command',
      { command: 'echo A-still-mine', tabId: tabA },
      await callTool(sidA, 'execute_electerm_command', { command: 'echo A-still-mine', tabId: tabA }),
      'A\'s own tabId is now gone because B closed it'
    )
    assert.equal(missing.isError, true)
    assert.match(missing.text, /Tab not found/)
    assert.match(missing.text, new RegExp(escapeRegExp(tabA)))

    const execA4 = step(
      transcript, 'agent-a', 'execute_electerm_command',
      { command: 'echo A4' },
      await callTool(sidA, 'execute_electerm_command', { command: 'echo A4' }),
      'A falls back to the global active tab, which is still B'
    )
    assert.equal(execA4.json.tabId, tabB)

    const closeActive = step(
      transcript, 'agent-b', 'close_electerm_tab',
      { tabId: tabB },
      await callTool(sidB, 'close_electerm_tab', { tabId: tabB }),
      'B closes the active tab. tab.js moves store.activeTabId to a remaining tab'
    )
    assert.equal(closeActive.isError, false)
    assert.equal(closeActive.after, USER_TAB_ID)

    const execA5 = step(
      transcript, 'agent-a', 'execute_electerm_command',
      { command: 'echo A5' },
      await callTool(sidA, 'execute_electerm_command', { command: 'echo A5' }),
      'after that close, A\'s omitted tabId lands on the user tab'
    )
    assert.equal(execA5.json.tabId, USER_TAB_ID)

    const listed = await callTool(sidA, 'list_electerm_tabs', {})
    assert.deepEqual(listed.json.map(tab => tab.id), [USER_TAB_ID])

    const rendererSawSession = ipcPayloads.some(payload => {
      return JSON.stringify(payload).includes(sidA) || JSON.stringify(payload).includes(sidB)
    })
    assert.equal(rendererSawSession, false, 'renderer IPC does not carry mcp-session-id')
    assert.ok(ipcPayloads.length > 0)
  })
})
