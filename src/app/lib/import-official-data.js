/**
 * Copy official electerm user data into electerm Space.
 *
 * The official directory is only read. A sqlite snapshot is taken with
 * VACUUM INTO on a read-only connection, which does not write the source.
 * Electron caches (Cache, GPUCache, Cookies, Singleton*) are not copied.
 * Rows that cannot be decrypted are counted and skipped. Their contents
 * are never logged.
 */

const fs = require('fs')
const os = require('os')
const path = require('path')
const crypto = require('crypto')
const { DatabaseSync } = require('node:sqlite')
const { getOfficialDataDir, getSpaceDataDir, isInside } = require('../common/data-paths')
const { safeDecrypt } = require('./safe-storage')

const USER_TABLES = [
  'bookmarks',
  'bookmarkGroups',
  'addressBookmarks',
  'terminalThemes',
  'lastStates',
  'quickCommands',
  'profiles',
  'workspaces',
  'triggers',
  'history',
  'terminalCommandHistory',
  'aiChatHistory',
  'aiConfigs',
  'autoRunWidgets'
]

const DATA_ID = 'data'
const SKIP_DATA_IDS = new Set(['officialImport'])
const ENC_PREFIX = 'enc:'
const V10 = 'v10'
const PBKDF2_SALT = 'saltysalt'
const PBKDF2_ITERATIONS = 1003
const AES_IV = Buffer.alloc(16, 0x20)

const KEYCHAIN_IDENTITIES = [
  ['electerm Safe Storage', 'electerm Key'],
  ['electerm Safe Storage', 'electerm'],
  ['Electerm Safe Storage', 'Electerm Key'],
  ['Chromium Safe Storage', 'Chromium Key']
]
const SNAPSHOT_TIMEOUT_MS = 1500
const KEYCHAIN_TIMEOUT_MS = 4000

const EXTRA_DIRS = ['icons', 'ai-chat', 'widgets']

function emptyCounts () {
  return { copied: 0, kept: 0, unreadable: 0 }
}

function remapIdentity (doc) {
  const next = { ...doc }
  next.checkUpdateOnStart = false
  for (const key of Object.keys(next)) {
    if (/port/i.test(key) && next[key] === 30837) next[key] = 30838
    const value = next[key]
    if (typeof value === 'string' && value.includes('github.com/electerm/electerm')) {
      delete next[key]
    }
  }
  return next
}

function deriveKey (password) {
  return crypto.pbkdf2Sync(password, PBKDF2_SALT, PBKDF2_ITERATIONS, 16, 'sha1')
}

function decryptV10 (buffer, password) {
  if (!Buffer.isBuffer(buffer) || buffer.length < 3) return null
  if (buffer.subarray(0, 3).toString('ascii') !== V10) return null
  try {
    const key = deriveKey(password)
    const decipher = crypto.createDecipheriv('aes-128-cbc', key, AES_IV)
    const body = Buffer.concat([decipher.update(buffer.subarray(3)), decipher.final()])
    return body.toString('utf8')
  } catch (e) {
    return null
  }
}

function readKeychainPassword (service, account) {
  if (process.platform !== 'darwin') return null
  try {
    const { spawnSync } = require('child_process')
    const res = spawnSync('security', [
      'find-generic-password',
      '-s', service,
      '-a', account,
      '-w'
    ], {
      encoding: 'utf8',
      timeout: KEYCHAIN_TIMEOUT_MS,
      stdio: ['ignore', 'pipe', 'ignore']
    })
    if (!res || res.status !== 0 || res.error) return null
    const password = String(res.stdout || '').replace(/\n$/, '')
    return password || null
  } catch (e) {
    return null
  }
}

function officialPasswords () {
  const found = []
  for (const [service, account] of KEYCHAIN_IDENTITIES) {
    const password = readKeychainPassword(service, account)
    if (password) found.push(password)
  }
  return found
}

function parseJson (text) {
  if (typeof text !== 'string' || !text) return null
  try {
    const value = JSON.parse(text)
    if (!value || typeof value !== 'object' || Array.isArray(value)) return null
    return value
  } catch (e) {
    return null
  }
}

function decodeStored (stored, passwords) {
  if (typeof stored !== 'string' || !stored) return { ok: false }
  let text = stored
  if (text.startsWith(ENC_PREFIX)) text = text.slice(ENC_PREFIX.length)
  const plain = parseJson(text)
  if (plain) return { ok: true, value: plain }
  // Official rows are enc:v2:safe:<base64 of v10 ciphertext>. Space's own
  // safeStorage key cannot read those, so try the official keychain password
  // and do not pass the ciphertext to safeDecrypt (that logs a decrypt error).
  if (text.startsWith('v2:safe:')) {
    const payload = text.slice('v2:safe:'.length)
    const bytes = Buffer.from(payload, 'base64')
    if (bytes.length && passwords) {
      for (const password of passwords) {
        const decoded = decryptV10(bytes, password)
        const json = parseJson(decoded)
        if (json) return { ok: true, value: json }
      }
    }
    return { ok: false }
  }
  const viaSpace = safeDecrypt(text)
  const spaceJson = parseJson(viaSpace)
  if (spaceJson) return { ok: true, value: spaceJson }
  return { ok: false }
}

function copySidecar (sourcePath, destPath) {
  fs.copyFileSync(sourcePath, destPath)
  for (const suffix of ['-wal', '-shm']) {
    const side = sourcePath + suffix
    if (!fs.existsSync(side)) continue
    try {
      fs.copyFileSync(side, destPath + suffix)
    } catch (e) {
      // A missing sidecar is fine. A failure to read it must not write the source.
    }
  }
}

// Never open the official database path. A running electerm holds its lock,
// and VACUUM INTO on that file can stall startup before any row is written.
// The bytes are copied out, then VACUUM INTO runs only on the private copy.
function snapshotSqlite (sourcePath) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'electerm-space-import-'))
  const copied = path.join(dir, 'copied.db')
  const dest = path.join(dir, 'snap.db')
  copySidecar(sourcePath, copied)
  const db = new DatabaseSync(copied, { readOnly: true, timeout: SNAPSHOT_TIMEOUT_MS })
  try {
    const escaped = dest.replace(/'/g, "''")
    db.exec(`VACUUM INTO '${escaped}'`)
  } finally {
    db.close()
  }
  return { dir, dest }
}

function isEncryptedStored (data) {
  return typeof data === 'string' && (
    data.startsWith(ENC_PREFIX) || data.startsWith('v2:safe:')
  )
}

function readSqliteTable (snapPath, table) {
  const db = new DatabaseSync(snapPath, { readOnly: true })
  try {
    const known = db.prepare(
      "SELECT name FROM sqlite_master WHERE type = 'table' AND name = ?"
    ).get(table)
    if (!known) return []
    return db.prepare(`SELECT _id, data FROM \`${table}\``).all()
  } finally {
    db.close()
  }
}

function readNedb (file) {
  let text = ''
  try {
    text = fs.readFileSync(file, 'utf8')
  } catch (e) {
    return []
  }
  const docs = []
  for (const line of text.split('\n')) {
    if (!line.trim()) continue
    try {
      const doc = JSON.parse(line)
      if (doc && !doc.$$deleted) docs.push(doc)
    } catch (e) {
      continue
    }
  }
  return docs
}

function listUsers (officialRoot) {
  const usersDir = path.join(officialRoot, 'users')
  if (!fs.existsSync(usersDir)) return []
  const names = []
  for (const name of fs.readdirSync(usersDir)) {
    if (!name || name.startsWith('.')) continue
    const dir = path.join(usersDir, name)
    if (!isInside(usersDir, dir)) continue
    let st
    try {
      st = fs.lstatSync(dir)
    } catch (e) {
      continue
    }
    if (!st.isDirectory()) continue
    names.push(name)
  }
  return names
}

function userSources (userDir) {
  const sqliteMain = path.join(userDir, 'electerm.db')
  const sqliteData = path.join(userDir, 'electerm_data.db')
  if (fs.existsSync(sqliteMain) || fs.existsSync(sqliteData)) {
    return { kind: 'sqlite', main: sqliteMain, data: sqliteData }
  }
  return { kind: 'nedb', dir: userDir }
}

async function writeDoc (dbAction, table, doc) {
  const id = doc._id || doc.id
  if (!id) return 'unreadable'
  const existing = await dbAction(table, 'findOne', { _id: id })
  if (existing) return 'kept'
  await dbAction(table, 'insert', { ...doc, _id: id })
  return 'copied'
}

async function importRows (dbAction, table, rows, passwords, mode, counts) {
  for (const row of rows) {
    const id = row._id || row.id
    if (table === DATA_ID && SKIP_DATA_IDS.has(id)) continue
    if (table === DATA_ID && id === 'version' && mode === 'merge') {
      const existing = await dbAction(DATA_ID, 'findOne', { _id: 'version' })
      if (existing) {
        counts.kept++
        continue
      }
    }
    let doc = null
    if (row.data !== undefined && (row._id || row.id)) {
      const decoded = decodeStored(row.data, passwords)
      if (!decoded.ok) {
        counts.unreadable++
        continue
      }
      doc = { ...decoded.value, _id: id }
    } else if (row._encdata && typeof row._encdata === 'string') {
      const decoded = decodeStored(row._encdata, passwords)
      if (!decoded.ok) {
        counts.unreadable++
        continue
      }
      doc = { ...decoded.value, _id: id }
    } else {
      doc = { ...row }
      delete doc.$$indexCreated
      delete doc.$$deleted
    }
    if (table === DATA_ID && id === 'userConfig') doc = remapIdentity(doc)
    const outcome = await writeDoc(dbAction, table, doc)
    if (outcome === 'copied') counts.copied++
    else if (outcome === 'kept') counts.kept++
    else counts.unreadable++
  }
}

function openUserDb (spaceRoot, userName, dbAction, activeUser) {
  if (userName === activeUser && dbAction) return { dbAction, close () {} }
  const { createDb } = require('./sqlite')
  const opened = createDb(spaceRoot, userName, {
    enc: require('./safe-storage').safeEncrypt,
    dec: safeDecrypt,
    dataRoot: spaceRoot
  })
  return { dbAction: opened.dbAction, close () {} }
}

async function importUser (officialRoot, spaceRoot, userName, options) {
  const userDir = path.join(officialRoot, 'users', userName)
  const sources = userSources(userDir)
  const counts = {}
  let passwords = options.passwords
  if (!passwords) passwords = []
  const activeUser = options.activeUser || 'default_user'
  const handle = openUserDb(spaceRoot, userName, options.dbAction, activeUser)
  const dbAction = handle.dbAction

  async function take (table, rows) {
    if (!counts[table]) counts[table] = emptyCounts()
    await importRows(dbAction, table, rows, passwords, options.mode, counts[table])
  }

  if (sources.kind === 'sqlite') {
    const snaps = []
    const load = (file) => {
      if (!file || !fs.existsSync(file)) return null
      try {
        const snap = snapshotSqlite(file)
        snaps.push(snap)
        return snap.dest
      } catch (e) {
        return null
      }
    }
    try {
      const dataSnap = load(sources.data)
      const mainSnap = load(sources.main)
      const batches = []
      if (dataSnap) batches.push([DATA_ID, readSqliteTable(dataSnap, DATA_ID)])
      if (mainSnap) {
        for (const table of USER_TABLES) {
          batches.push([table, readSqliteTable(mainSnap, table)])
        }
      }
      const plain = []
      const locked = []
      for (const [table, rows] of batches) {
        const openRows = []
        const closedRows = []
        for (const row of rows) {
          if (isEncryptedStored(row.data) || isEncryptedStored(row._encdata)) closedRows.push(row)
          else openRows.push(row)
        }
        plain.push([table, openRows])
        locked.push([table, closedRows])
      }
      for (const [table, rows] of plain) await take(table, rows)
      const needsKey = locked.some(([, rows]) => rows.length)
      if (needsKey && !passwords.length && !options._passwordsLoaded) {
        try {
          passwords = options.loadPasswords
            ? await options.loadPasswords()
            : officialPasswords()
        } catch (e) {
          passwords = []
        }
        passwords = passwords || []
        if (options.shared) options.shared.passwords = passwords
        options._passwordsLoaded = true
      }
      for (const [table, rows] of locked) {
        if (rows.length) await take(table, rows)
      }
    } finally {
      for (const snap of snaps) {
        fs.rmSync(snap.dir, { recursive: true, force: true })
      }
    }
  } else {
    const dataFile = path.join(sources.dir, 'electerm.data.nedb')
    if (fs.existsSync(dataFile)) await take(DATA_ID, readNedb(dataFile))
    for (const table of USER_TABLES) {
      const file = path.join(sources.dir, `electerm.${table}.nedb`)
      if (!fs.existsSync(file)) continue
      await take(table, readNedb(file))
    }
  }
  return counts
}

function copyExtraTree (officialRoot, spaceRoot) {
  let files = 0
  for (const name of EXTRA_DIRS) {
    const from = path.join(officialRoot, name)
    if (!fs.existsSync(from) || !isInside(officialRoot, from)) continue
    const to = path.join(spaceRoot, name)
    files += copyTree(from, to, officialRoot)
  }
  return files
}

function copyTree (from, to, root) {
  let count = 0
  let st
  try {
    st = fs.lstatSync(from)
  } catch (e) {
    return 0
  }
  if (st.isSymbolicLink()) return 0
  if (st.isDirectory()) {
    fs.mkdirSync(to, { recursive: true })
    for (const name of fs.readdirSync(from)) {
      count += copyTree(path.join(from, name), path.join(to, name), root)
    }
    return count
  }
  if (!st.isFile()) return 0
  if (!isInside(root, from)) return 0
  if (fs.existsSync(to)) return 0
  fs.mkdirSync(path.dirname(to), { recursive: true })
  fs.copyFileSync(from, to)
  return 1
}

function tally (perUser) {
  const total = emptyCounts()
  for (const user of perUser) {
    for (const counts of Object.values(user.tables || {})) {
      total.copied += counts.copied || 0
      total.kept += counts.kept || 0
      total.unreadable += counts.unreadable || 0
    }
  }
  return total
}

async function importOfficialUserData (options = {}) {
  const officialRoot = options.officialRoot || getOfficialDataDir()
  const spaceRoot = options.spaceRoot || getSpaceDataDir()
  if (!officialRoot || !fs.existsSync(officialRoot)) {
    return { ok: true, copiedRows: 0, reason: 'not-found', users: [] }
  }
  if (path.resolve(officialRoot) === path.resolve(spaceRoot) || isInside(officialRoot, spaceRoot) || isInside(spaceRoot, officialRoot)) {
    return { ok: false, copiedRows: 0, reason: 'same-directory', users: [] }
  }
  const dbAction = options.dbAction || require('./db').dbAction
  if (options.mode !== 'merge') {
    const marker = await dbAction('data', 'findOne', { _id: 'officialImport' })
    if (marker && marker.copiedRows > 0) {
      return { ok: true, copiedRows: 0, reason: 'already-imported', users: [] }
    }
  }
  const users = listUsers(officialRoot)
  if (!users.length) {
    return { ok: true, copiedRows: 0, reason: 'not-found', users: [] }
  }
  const perUser = []
  const shared = { passwords: options.passwords || [] }
  for (const name of users) {
    const tables = await importUser(officialRoot, spaceRoot, name, {
      ...options,
      dbAction: name === (options.activeUser || 'default_user') ? dbAction : null,
      passwords: shared.passwords,
      _passwordsLoaded: shared.passwords.length > 0,
      shared,
      activeUser: options.activeUser || 'default_user'
    })
    perUser.push({ name, tables })
  }
  const total = tally(perUser)
  const files = copyExtraTree(officialRoot, spaceRoot)
  if (total.copied > 0) {
    await dbAction('data', 'insert', {
      _id: 'officialImport',
      at: Date.now(),
      copiedRows: total.copied,
      keptRows: total.kept,
      unreadableRows: total.unreadable,
      files
    }).catch(async () => {
      await dbAction('data', 'update', { _id: 'officialImport' }, {
        _id: 'officialImport',
        at: Date.now(),
        copiedRows: total.copied,
        keptRows: total.kept,
        unreadableRows: total.unreadable,
        files
      }, { upsert: true })
    })
  }
  return {
    ok: true,
    copiedRows: total.copied,
    keptRows: total.kept,
    unreadableRows: total.unreadable,
    files,
    users: perUser
  }
}

module.exports = {
  importOfficialUserData,
  decodeStored,
  decryptV10,
  remapIdentity,
  deriveKey
}
