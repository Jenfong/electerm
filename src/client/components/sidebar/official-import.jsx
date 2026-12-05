import { useState } from 'react'
import { Button } from 'antd'

export default function OfficialImport () {
  const [note, setNote] = useState('')
  const [busy, setBusy] = useState(false)

  async function copyOfficial () {
    setBusy(true)
    setNote('')
    try {
      const result = await window.pre.runGlobalAsync('importOfficialUserData', { mode: 'merge' })
      if (!result || result.reason === 'not-found') {
        setNote('No official electerm data was found on this machine.')
        return
      }
      if (result.reason === 'same-directory') {
        setNote('Import refused: that folder is electerm Space\'s own data.')
        return
      }
      const copied = result.copiedRows || 0
      const unread = result.unreadableRows || 0
      setNote(`Copied ${copied} records. ${unread} encrypted records could not be read. Official electerm was not changed.`)
      if (copied > 0) {
        setTimeout(() => window.location.reload(), 800)
      }
    } catch (err) {
      setNote(err && err.message ? err.message : 'Import failed')
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className='official-import pd2x pd1y'>
      <Button size='small' disabled={busy} onClick={copyOfficial}>
        Copy official bookmarks
      </Button>
      {note ? <div className='official-import-note'>{note}</div> : null}
    </div>
  )
}
