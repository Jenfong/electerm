/**
 * SFTP client for an Agent Space tab.
 *
 * The file panel registers `sftp-<tabId>` only after its React component
 * connects. Agent calls must not wait for that. This opens the same websocket
 * client the panel uses, against the tab's SSH session, and keeps it here.
 */

import createClient from './sftp'

const clients = new Map()

export function dropSpaceSftp (tabId) {
  const client = clients.get(tabId)
  if (!client) return
  clients.delete(tabId)
  if (typeof client.destroy === 'function') {
    try {
      const pending = client.destroy()
      if (pending && typeof pending.catch === 'function') pending.catch(() => {})
    } catch (err) {
      // The session is already gone.
    }
  }
}

export async function ensureHeadlessSftp (tab, term) {
  const cached = clients.get(tab.id)
  if (cached) return cached
  const terminalId = (term && (term.pid || term.id)) || tab.id
  const kind = tab.type === 'ftp' ? 'ftp' : 'sftp'
  const client = await createClient(
    terminalId,
    kind,
    term && term.port,
    term && term.sessionEndpoint
  )
  await client.connect({
    ...tab,
    terminalId,
    type: tab.type || 'ssh',
    enableSftp: tab.enableSftp !== false
  }, { returnAccount: true })
  clients.set(tab.id, client)
  return client
}
