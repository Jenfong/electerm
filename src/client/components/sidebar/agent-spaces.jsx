import { useState } from 'react'
import { Button, Checkbox } from 'antd'
import { auto } from 'manate/react'

function tabLabel (tab) {
  return tab.title || tab.host || tab.id
}

function AgentSpaces () {
  const { store } = window
  const spaces = store.agentSpaces || []
  const enabled = store.agentSpaceEnabled
  const running = !!store.mcpServerInstance()
  const [keep, setKeep] = useState({})
  const [error, setError] = useState('')

  async function run (fn) {
    setError('')
    try {
      await fn()
    } catch (err) {
      setError(err && err.message ? err.message : String(err))
    }
  }

  if (!running) {
    return (
      <div className='pd2'>
        Start the MCP Server widget to use Agent Spaces.
      </div>
    )
  }
  if (!enabled) {
    return (
      <div className='pd2'>
        Agent Space is off. Turn on agentSpaceMode in the MCP Server widget.
        The default URL is http://127.0.0.1:30838/mcp.
      </div>
    )
  }
  if (!spaces.length) {
    return (
      <div className='pd2'>
        No agent Spaces yet. An agent starts one by task name with space_use.
      </div>
    )
  }

  return (
    <div className='pd2 agent-spaces'>
      {
        store.agentSpaceReturnTabId
          ? (
            <Button size='small' className='agent-space-back' onClick={() => store.leaveAgentSpaceWatch()}>
              Back to my tab
            </Button>
            )
          : null
      }
      {error ? <div className='agent-space-error color-red'>{error}</div> : null}
      {
        spaces.map(space => {
          const tabs = store.tabs.filter(tab => tab.spaceId === space.spaceId)
          const held = space.inputLock === 'user'
          return (
            <div className='agent-space-card' key={space.spaceId}>
              <div className='agent-space-name'>
                <b>{space.name || space.spaceId}</b>
                {' '}
                <span>{space.state}</span>
                {held ? <span> · you have it</span> : null}
                {space.bound ? <span> · agent connected</span> : <span> · agent away</span>}
              </div>
              <div className='agent-space-actions'>
                <Button
                  size='small'
                  className='mg1r'
                  onClick={() => run(() => store.setAgentSpaceLock(space.spaceId, held ? 'handback' : 'takeover'))}
                >
                  {held ? 'Hand back' : 'Take over'}
                </Button>
                <Button
                  size='small'
                  onClick={() => run(() => store.finishAgentSpace(space.spaceId, keep[space.spaceId] || []))}
                >
                  Finish
                </Button>
              </div>
              {
                tabs.length
                  ? tabs.map(tab => {
                    const checked = ((keep[space.spaceId] || []).includes(tab.id))
                    return (
                      <div className='agent-space-tab' key={tab.id}>
                        <Checkbox
                          checked={checked}
                          onChange={event => {
                            const current = keep[space.spaceId] || []
                            const next = event.target.checked
                              ? current.concat(tab.id)
                              : current.filter(id => id !== tab.id)
                            setKeep({ ...keep, [space.spaceId]: next })
                          }}
                        >
                          Keep
                        </Checkbox>
                        <span className='mg1x'>{tabLabel(tab)}</span>
                        <Button size='small' className='mg1r' onClick={() => store.watchAgentSpace(space.spaceId, tab.id, 'terminal')}>
                          Terminal
                        </Button>
                        <Button size='small' onClick={() => store.watchAgentSpace(space.spaceId, tab.id, 'sftp')}>
                          SFTP
                        </Button>
                      </div>
                    )
                  })
                  : <div>No sessions in this Space yet.</div>
              }
            </div>
          )
        })
      }
    </div>
  )
}

export default auto(AgentSpaces)
