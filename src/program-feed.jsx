import { useEffect, useState } from 'react'
import { joinRoom } from './rooms.js'
import { Media } from './ui.jsx'

export function ProgramFeed() {
  const [stream, setStream] = useState(null)
  useEffect(() => {
    const invite = Object.fromEntries(new URLSearchParams(location.hash.slice(1)))
    let close
    let stopped = false
    if (invite.room && invite.key) joinRoom(invite, 'Program output', null, {
      track: setStream, state: () => {}, closed: () => setStream(null), error: () => setStream(null),
    }).then(dispose => { if (stopped) dispose(); else close = dispose }).catch(() => {})
    return () => { stopped = true; close?.() }
  }, [])
  return <div className="program-feed"><Media stream={stream} muted aria-label="Signal Foundry program output"/></div>
}
