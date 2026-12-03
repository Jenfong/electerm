/**
 * Load electerm client ESM (mcp-handler.js, tab.js) from plain Node tests.
 *
 * Those modules are Vite-bundled in the app. Node would otherwise reject
 * `import` in .js, and constants.js pulls PNG assets plus a browser `window`.
 * This hook serves the client graph as ESM, injects the test `window`, and
 * replaces the few modules that cannot run without a DOM or a real session.
 * The MCP handler and tab focus code are the original source.
 */

const { registerHooks } = require('node:module')
const fs = require('fs')
const path = require('path')
const { pathToFileURL, fileURLToPath } = require('node:url')

const ROOT = path.resolve(__dirname, '../../../..')
const CLIENT = path.join(ROOT, 'src/client')

function buildConst (props) {
  return props.reduce((prev, key) => {
    prev[key] = key
    return prev
  }, {})
}

const CONSTANTS_SRC = `
export const maxHistory = 50
export const isWin = false
export const isMac = false
export const statusMap = ${JSON.stringify(buildConst(['default', 'success', 'error', 'processing', 'warning']))}
export const paneMap = ${JSON.stringify(buildConst(['ssh', 'sftp', 'terminal', 'fileManager']))}
export const settingMap = ${JSON.stringify(buildConst([
  'setting',
  'bookmarks',
  'terminalThemes',
  'bookmarkGroups',
  'quickCommands',
  'addressBookmarks',
  'profiles',
  'widgets',
  'aiConfigs',
  'workspaces',
  'triggers'
]))}
export const splitConfig = ${JSON.stringify({
  c1: { children: 1, handle: 0 },
  c2: { children: 2, handle: 1 },
  c3: { children: 3, handle: 2 },
  r2: { children: 2, handle: 1 },
  r3: { children: 3, handle: 2 },
  c2x2: { children: 4, handle: 3 },
  c1r2: { children: 3, handle: 2 },
  r1c2: { children: 3, handle: 2 }
})}
`

// execCmd records which tab the production resolver selected. It does not
// open a network connection. runCmd is only reached by background monitors.
const TERMINAL_APIS_SRC = `
export async function execCmd (tabId, command) {
  const log = globalThis.__electermExecLog || (globalThis.__electermExecLog = [])
  log.push({ tabId, command })
  return {
    stdout: 'TAB=' + tabId + '\\nCMD=' + command + '\\n',
    stderr: '',
    exitCode: 0,
    timedOut: false
  }
}
export function runCmd () { return Promise.resolve('') }
export function createTerm () { return Promise.reject(new Error('stub')) }
export function resizeTerm () { return Promise.resolve() }
export function manageSshTunnel () { return Promise.resolve() }
`

const STUBS = {
  [path.join(CLIENT, 'common/constants.js')]: CONSTANTS_SRC,
  [path.join(CLIENT, 'components/terminal/terminal-apis.js')]: TERMINAL_APIS_SRC,
  [path.join(CLIENT, 'components/terminal/idle-shell.js')]: `
export async function getIdleShellType () { return 'bash' }
`,
  [path.join(CLIENT, 'components/sftp/file-read.js')]: `
export async function getLocalFileInfo () { return { name: 'local', isDirectory: false } }
export async function getRemoteFileInfo () { return { name: 'remote', isDirectory: false } }
export const getFileExt = (name) => ({ base: name, ext: '' })
`,
  [path.join(CLIENT, 'components/common/mcp-transfer-approval.jsx')]: `
export default async function confirmMcpTransfer () { return true }
`,
  [path.join(CLIENT, 'components/common/message.jsx')]: `
const message = { warning () {}, error () {}, success () {}, info () {}, warn () {}, open () {} }
export default message
`,
  // Headless SFTP imports this client. The real module opens a websocket.
  // Tests substitute a client whose list() succeeds without a panel ref.
  [path.join(CLIENT, 'common/sftp.js')]: `
export default async function createClient (terminalId) {
  return {
    async connect () { return { username: 'space' } },
    async list (remotePath) {
      return [{ name: 'headless', type: 'd', path: remotePath, terminalId }]
    },
    async stat () { return { isDirectory () { return true } } },
    async destroy () {}
  }
}
`
}

let installed = false

function registerClientEsmHooks () {
  if (installed) return
  installed = true
  registerHooks({
    resolve (specifier, context, nextResolve) {
      if (specifier === 'electerm-test:window') {
        return { url: 'electerm-test:window', shortCircuit: true }
      }
      const parentIsClient = context.parentURL &&
        context.parentURL.startsWith('file:') &&
        fileURLToPath(context.parentURL).startsWith(CLIENT)
      if (specifier.startsWith('.') && parentIsClient) {
        const parent = fileURLToPath(context.parentURL)
        const raw = path.resolve(path.dirname(parent), specifier)
        const candidates = [raw, raw + '.js', raw + '.jsx', path.join(raw, 'index.js')]
        for (const candidate of candidates) {
          if (fs.existsSync(candidate) && fs.statSync(candidate).isFile()) {
            return { url: pathToFileURL(candidate).href, shortCircuit: true }
          }
        }
      }
      return nextResolve(specifier, context)
    },
    load (url, context, nextLoad) {
      if (url === 'electerm-test:window') {
        return {
          format: 'module',
          source: 'export default globalThis.window\n',
          shortCircuit: true
        }
      }
      if (!url.startsWith('file:')) return nextLoad(url, context)
      const file = fileURLToPath(url)
      if (!file.startsWith(CLIENT)) return nextLoad(url, context)
      if (STUBS[file]) {
        return { format: 'module', source: STUBS[file], shortCircuit: true }
      }
      if (file.endsWith('.jsx') || file.endsWith('.styl') || file.endsWith('.png')) {
        return { format: 'module', source: 'export default {}\n', shortCircuit: true }
      }
      let source = fs.readFileSync(file, 'utf8')
      if (!/^\s*(import|export)\s/m.test(source)) return nextLoad(url, context)
      // ESM has no browser global. Bind `window` to the object the test owns.
      if (/\bwindow\b/.test(source) && !/^import\s+window\b/m.test(source)) {
        source = "import window from 'electerm-test:window'\n" + source
      }
      return { format: 'module', source, shortCircuit: true }
    }
  })
}

function prepareTestWindow () {
  const window = {
    et: {
      packInfo: { version: 'test' },
      tabCount: 0,
      isWebApp: false,
      hideLocalTerminal: false
    },
    pre: {
      packInfo: { version: 'test' },
      ipcOnEvent () {},
      runSync () { return '' }
    },
    translate: (key) => key,
    localStorage: {
      getItem () { return '' },
      setItem () {},
      removeItem () {},
      key () { return null },
      get length () { return 0 }
    },
    store: null,
    api: {
      sendMcpResponse () {}
    }
  }
  globalThis.window = window
  global.window = window
  if (typeof globalThis.navigator === 'undefined') {
    globalThis.navigator = { userAgent: 'node' }
  }
  return window
}

function clientModuleUrl (rel) {
  return pathToFileURL(path.join(CLIENT, rel)).href
}

module.exports = {
  registerClientEsmHooks,
  prepareTestWindow,
  clientModuleUrl,
  CLIENT
}
