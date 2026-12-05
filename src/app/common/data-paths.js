/**
 * Where electerm Space stores its own data, and where official electerm's
 * data is found so it can be copied. Official electerm always uses
 * appData/electerm (macOS Application Support/electerm, Linux
 * ~/.config/electerm, Windows %APPDATA%\\electerm). Space must not.
 */

const path = require('path')
const os = require('os')

const OFFICIAL_DIR_NAME = 'electerm'

function electronApp () {
  try {
    const { app } = require('electron')
    if (app && typeof app.getPath === 'function') return app
  } catch (e) {}
  return null
}

function getOfficialDataDir () {
  if (process.env.ELECTERM_OFFICIAL_DATA) {
    return path.resolve(process.env.ELECTERM_OFFICIAL_DATA)
  }
  const app = electronApp()
  if (!app) return null
  return path.join(app.getPath('appData'), OFFICIAL_DIR_NAME)
}

function getSpaceDataDir () {
  if (process.env.DATA_PATH) return path.resolve(process.env.DATA_PATH)
  const app = electronApp()
  if (app) {
    const userData = path.resolve(app.getPath('userData'))
    const official = path.resolve(app.getPath('appData'), OFFICIAL_DIR_NAME)
    if (userData !== official) return userData
    return path.join(app.getPath('appData'), 'electerm-space')
  }
  return path.join(os.tmpdir(), 'electerm-space')
}

function isInside (root, target) {
  if (!root || !target) return false
  const rel = path.relative(path.resolve(root), path.resolve(target))
  return rel === '' || (!!rel && !rel.startsWith('..') && !path.isAbsolute(rel))
}

module.exports = {
  OFFICIAL_DIR_NAME,
  getOfficialDataDir,
  getSpaceDataDir,
  isInside
}
