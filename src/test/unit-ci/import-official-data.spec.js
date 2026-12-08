/**
 * Official electerm data is copied into electerm Space. The source directory
 * is never written. Identity settings that would point Space at official
 * electerm are remapped. Secret values are not logged.
 */

const { test, describe, before, after } = require('node:test')
const assert = require('assert/strict')
const fs = require('fs')
const os = require('os')
const path = require('path')
const { DatabaseSync } = require('node:sqlite')
const crypto = require('crypto')

const {
  importOfficialUserData,
  decryptV10,
  deriveKey
} = require('../../app/lib/import-official-data')
const { createDb } = require('../../app/lib/sqlite')

const SECRET = 'bookmark-secret-value'

function writeSource (root) {
  const user = path.join(root, 'users', 'default_user')
  fs.mkdirSync(user, { recursive: true })
  fs.mkdirSync(path.join(root, 'Cache'), { recursive: true })
  fs.writeFileSync(path.join(root, 'Cache', 'junk'), 'x'.repeat(1024))
  fs.mkdirSync(path.join(root, 'icons'), { recursive: true })
  fs.writeFileSync(path.join(root, 'icons', 'host.png'), 'png')
  const main = new DatabaseSync(path.join(user, 'electerm.db'))
  const data = new DatabaseSync(path.join(user, 'electerm_data.db'))
  main.exec('CREATE TABLE bookmarks (_id TEXT PRIMARY KEY, data TEXT)')
  main.exec('CREATE TABLE quickCommands (_id TEXT PRIMARY KEY, data TEXT)')
  data.exec('CREATE TABLE data (_id TEXT PRIMARY KEY, data TEXT)')
  main.prepare('INSERT INTO bookmarks VALUES (?, ?)').run('bm-1', JSON.stringify({
    title: 'office',
    host: 'office.example',
    password: SECRET
  }))
  main.prepare('INSERT INTO bookmarks VALUES (?, ?)').run('bm-locked', 'enc:not-json')
  main.prepare('INSERT INTO quickCommands VALUES (?, ?)').run('qc-1', JSON.stringify({ name: 'ls' }))
  data.prepare('INSERT INTO data VALUES (?, ?)').run('userConfig', JSON.stringify({
    checkUpdateOnStart: true,
    mcpPort: 30837,
    fontSize: 18,
    syncServer: 'https://github.com/electerm/electerm/releases/download/v1/app'
  }))
  data.prepare('INSERT INTO data VALUES (?, ?)').run('version', JSON.stringify({ value: '6.0.6' }))
  main.close()
  data.close()
}

function snapshotDir (root) {
  const out = []
  const walk = (dir) => {
    for (const name of fs.readdirSync(dir)) {
      const full = path.join(dir, name)
      const st = fs.statSync(full)
      out.push(full + ':' + st.size + ':' + Math.floor(st.mtimeMs))
      if (st.isDirectory()) walk(full)
    }
  }
  walk(root)
  return out.sort()
}

describe('import official electerm data', () => {
  let official
  let space
  let db

  before(() => {
    official = fs.mkdtempSync(path.join(os.tmpdir(), 'electerm-official-'))
    space = fs.mkdtempSync(path.join(os.tmpdir(), 'electerm-space-'))
    writeSource(official)
    db = createDb(space, 'default_user', { dataRoot: space })
  })

  after(() => {
    fs.rmSync(official, { recursive: true, force: true })
    fs.rmSync(space, { recursive: true, force: true })
  })

  test('copies user rows, remaps identity, and does not write the official folder', async () => {
    const before = snapshotDir(official)
    const logs = []
    const orig = console.log
    console.log = (...args) => logs.push(args.join(' '))
    let result
    try {
      result = await importOfficialUserData({
        officialRoot: official,
        spaceRoot: space,
        dbAction: db.dbAction,
        mode: 'first-run',
        passwords: []
      })
    } finally {
      console.log = orig
    }
    assert.equal(snapshotDir(official).join('\n'), before.join('\n'))
    assert.equal(fs.existsSync(path.join(space, 'Cache')), false)
    assert.equal(fs.readFileSync(path.join(space, 'icons', 'host.png'), 'utf8'), 'png')
    assert.ok(result.copiedRows >= 3, 'expected bookmarks, commands, and settings')
    assert.ok(result.unreadableRows >= 1)
    const bookmark = await db.dbAction('bookmarks', 'findOne', { _id: 'bm-1' })
    assert.equal(bookmark.title, 'office')
    assert.equal(bookmark.host, 'office.example')
    assert.equal(bookmark.password, SECRET)
    const locked = await db.dbAction('bookmarks', 'findOne', { _id: 'bm-locked' })
    assert.equal(locked, null)
    const config = await db.dbAction('data', 'findOne', { _id: 'userConfig' })
    assert.equal(config.checkUpdateOnStart, false)
    assert.equal(config.mcpPort, 30838)
    assert.equal(config.fontSize, 18)
    assert.equal(config.syncServer, undefined)
    assert.equal(logs.join('\n').includes(SECRET), false)

    bookmark.title = 'kept-by-space'
    await db.dbAction('bookmarks', 'update', { _id: 'bm-1' }, bookmark)
    const again = await importOfficialUserData({
      officialRoot: official,
      spaceRoot: space,
      dbAction: db.dbAction,
      mode: 'merge',
      passwords: []
    })
    assert.ok(again.keptRows >= 1)
    const kept = await db.dbAction('bookmarks', 'findOne', { _id: 'bm-1' })
    assert.equal(kept.title, 'kept-by-space')
    assert.equal(snapshotDir(official).join('\n'), before.join('\n'))
  })

  test('refuses to import a directory into itself', async () => {
    const result = await importOfficialUserData({
      officialRoot: space,
      spaceRoot: space,
      dbAction: db.dbAction,
      mode: 'merge'
    })
    assert.equal(result.ok, false)
    assert.equal(result.reason, 'same-directory')
  })

  test('a read-only snapshot still sees rows committed in wal mode', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'electerm-wal-'))
    const user = path.join(dir, 'users', 'default_user')
    fs.mkdirSync(user, { recursive: true })
    const file = path.join(user, 'electerm.db')
    const writer = new DatabaseSync(file)
    writer.exec('CREATE TABLE bookmarks (_id TEXT PRIMARY KEY, data TEXT)')
    writer.exec('PRAGMA journal_mode=WAL')
    writer.prepare('INSERT INTO bookmarks VALUES (?, ?)').run('w1', JSON.stringify({ title: 'wal' }))
    const before = fs.readdirSync(user).sort()
    const space2 = fs.mkdtempSync(path.join(os.tmpdir(), 'electerm-wal-space-'))
    const db2 = createDb(space2, 'default_user', { dataRoot: space2 })
    const result = await importOfficialUserData({
      officialRoot: dir,
      spaceRoot: space2,
      dbAction: db2.dbAction,
      mode: 'first-run',
      passwords: []
    })
    assert.deepEqual(fs.readdirSync(user).sort(), before)
    writer.close()
    assert.ok(result.copiedRows >= 1)
    const row = await db2.dbAction('bookmarks', 'findOne', { _id: 'w1' })
    assert.equal(row.title, 'wal')
    fs.rmSync(dir, { recursive: true, force: true })
    fs.rmSync(space2, { recursive: true, force: true })
  })

  test('v10 ciphertext decrypts with the official key and does not need the source', () => {
    const password = 'keychain-password'
    const key = deriveKey(password)
    const iv = Buffer.alloc(16, 0x20)
    const cipher = crypto.createCipheriv('aes-128-cbc', key, iv)
    const body = Buffer.concat([
      cipher.update(JSON.stringify({ title: 'locked-host' }), 'utf8'),
      cipher.final()
    ])
    const blob = Buffer.concat([Buffer.from('v10'), body])
    const text = decryptV10(blob, password)
    assert.equal(JSON.parse(text).title, 'locked-host')
    assert.equal(decryptV10(blob, 'wrong'), null)
  })
})

describe('plaintext is copied before keychain decrypt', () => {
  test('groups land even if the key lookup throws, and a v2:safe bookmark decrypts after', async () => {
    const official = fs.mkdtempSync(path.join(os.tmpdir(), 'electerm-plain-'))
    const space = fs.mkdtempSync(path.join(os.tmpdir(), 'electerm-plain-space-'))
    const user = path.join(official, 'users', 'default_user')
    fs.mkdirSync(user, { recursive: true })
    const password = 'keychain-password'
    const key = deriveKey(password)
    const iv = Buffer.alloc(16, 0x20)
    const cipher = crypto.createCipheriv('aes-128-cbc', key, iv)
    const body = Buffer.concat([
      cipher.update(JSON.stringify({ title: 'locked-host', host: 'locked.example' }), 'utf8'),
      cipher.final()
    ])
    const stored = 'enc:v2:safe:' + Buffer.concat([Buffer.from('v10'), body]).toString('base64')
    const main = new DatabaseSync(path.join(user, 'electerm.db'))
    main.exec('CREATE TABLE bookmarks (_id TEXT PRIMARY KEY, data TEXT)')
    main.exec('CREATE TABLE bookmarkGroups (_id TEXT PRIMARY KEY, data TEXT)')
    main.prepare('INSERT INTO bookmarks VALUES (?, ?)').run('bm-locked', stored)
    main.prepare('INSERT INTO bookmarkGroups VALUES (?, ?)').run('grp-prod', JSON.stringify({ title: 'prod' }))
    main.close()
    const before = fs.readdirSync(user).sort()
    const db = createDb(space, 'default_user', {
      dataRoot: space,
      enc: (value) => Buffer.from(value).toString('base64'),
      dec: (value) => Buffer.from(value, 'base64').toString('utf8')
    })
    let sawGroup = false
    const result = await importOfficialUserData({
      officialRoot: official,
      spaceRoot: space,
      dbAction: db.dbAction,
      mode: 'first-run',
      loadPasswords: async () => {
        const group = await db.dbAction('bookmarkGroups', 'findOne', { _id: 'grp-prod' })
        sawGroup = !!(group && group.title === 'prod')
        return [password]
      }
    })
    assert.equal(sawGroup, true)
    assert.equal(result.copiedRows, 2)
    assert.equal(result.unreadableRows, 0)
    const group = await db.dbAction('bookmarkGroups', 'findOne', { _id: 'grp-prod' })
    assert.equal(group.title, 'prod')
    const bookmark = await db.dbAction('bookmarks', 'findOne', { _id: 'bm-locked' })
    assert.equal(bookmark.title, 'locked-host')
    assert.equal(bookmark.host, 'locked.example')
    const raw = fs.readFileSync(path.join(space, 'users', 'default_user', 'electerm.db'))
    assert.equal(raw.includes(Buffer.from('locked-host')), false)
    assert.deepEqual(fs.readdirSync(user).sort(), before)
    fs.rmSync(official, { recursive: true, force: true })
    fs.rmSync(space, { recursive: true, force: true })
  })
})

describe('import timing', () => {
  test('copies a few thousand bookmarks without the cache tree', async () => {
    const official = fs.mkdtempSync(path.join(os.tmpdir(), 'electerm-bench-'))
    const space = fs.mkdtempSync(path.join(os.tmpdir(), 'electerm-bench-space-'))
    const user = path.join(official, 'users', 'default_user')
    fs.mkdirSync(user, { recursive: true })
    fs.mkdirSync(path.join(official, 'Cache'), { recursive: true })
    fs.writeFileSync(path.join(official, 'Cache', 'blob'), Buffer.alloc(8 * 1024 * 1024))
    const main = new DatabaseSync(path.join(user, 'electerm.db'))
    main.exec('CREATE TABLE bookmarks (_id TEXT PRIMARY KEY, data TEXT)')
    const insert = main.prepare('INSERT INTO bookmarks VALUES (?, ?)')
    const n = 2000
    for (let i = 0; i < n; i++) {
      insert.run('id-' + i, JSON.stringify({ title: 'host-' + i, host: 'h' + i + '.example' }))
    }
    main.close()
    const db = createDb(space, 'default_user', { dataRoot: space })
    const started = process.hrtime.bigint()
    const result = await importOfficialUserData({
      officialRoot: official,
      spaceRoot: space,
      dbAction: db.dbAction,
      mode: 'first-run',
      passwords: []
    })
    const ms = Number(process.hrtime.bigint() - started) / 1e6
    console.log(JSON.stringify({ bench: 'import-2000-bookmarks', ms: Math.round(ms), copied: result.copiedRows }))
    assert.equal(result.copiedRows, n)
    assert.equal(fs.existsSync(path.join(space, 'Cache')), false)
    const readStarted = process.hrtime.bigint()
    const rows = await db.dbAction('bookmarks', 'find')
    const readMs = Number(process.hrtime.bigint() - readStarted) / 1e6
    console.log(JSON.stringify({ bench: 'read-2000-bookmarks', ms: Math.round(readMs), rows: rows.length }))
    assert.equal(rows.length, n)
    fs.rmSync(official, { recursive: true, force: true })
    fs.rmSync(space, { recursive: true, force: true })
  })
})
