import { useEffect, useRef, useState } from 'react'
import { Camera, CameraOff, LogOut, Mic, MicOff, Radio } from 'lucide-react'
import { errorText } from './model.js'
import { joinRoom } from './rooms.js'
import { Field, Mark, Media } from './ui.jsx'

const invite = Object.fromEntries(new URLSearchParams(location.hash.slice(1)))

export function GuestPage() {
  const [name, setName] = useState('')
  const [local, setLocal] = useState(null)
  const [remote, setRemote] = useState(null)
  const [state, setState] = useState('Ready to join')
  const [error, setError] = useState('')
  const [working, setWorking] = useState(false)
  const [joined, setJoined] = useState(false)
  const [mic, setMic] = useState(true)
  const [cam, setCam] = useState(true)
  const close = useRef()
  const tracks = useRef()

  function leave() {
    close.current?.()
    close.current = null
    tracks.current?.getTracks().forEach(track => track.stop())
    tracks.current = null
    setJoined(false); setLocal(null); setRemote(null); setState('Ready to join')
  }
  useEffect(() => () => { close.current?.(); tracks.current?.getTracks().forEach(track => track.stop()) }, [])

  async function join(event) {
    event.preventDefault()
    setWorking(true); setError('')
    try {
      if (!invite.room || !invite.key) throw new Error('Open the complete invitation from your host.')
      if (!navigator.mediaDevices) throw new Error('Guest camera access requires HTTPS or localhost.')
      const stream = await navigator.mediaDevices.getUserMedia({ video: true, audio: true })
      tracks.current = stream
      setLocal(stream)
      close.current = await joinRoom(invite, name, stream, {
        track: setRemote, state: setState, error: err => setError(errorText(err)),
        closed: () => { leave(); setState('The guest room closed') },
      })
      setJoined(true); setCam(true); setMic(true)
    } catch (err) { leave(); setError(errorText(err)) }
    finally { setWorking(false) }
  }
  return <div className="guest-page"><div className="brand"><Mark/><span>Signal Foundry Studio</span></div>
    <div className="guest-card">
      <div className="eyebrow"><Radio size={15}/> GUEST GREEN ROOM</div>
      <h1>Join the show</h1>
      <p>Your host controls when your camera and microphone go on stage.</p>
      {(joined || local) && <div className="guest-video">{remote ? <Media stream={remote} controls/> : <div className="guest-offline">{state}</div>}{local && <Media stream={local} muted className="self-preview"/>}</div>}
      {error && <p className="inline-error" role="alert">{error}</p>}
      {joined ? <div className="row wrap">
        <button onClick={() => { local.getAudioTracks().forEach(track => { track.enabled = !mic }); setMic(!mic) }}>{mic ? <Mic size={17}/> : <MicOff size={17}/>} {mic ? 'Mute' : 'Unmute'}</button>
        <button onClick={() => { local.getVideoTracks().forEach(track => { track.enabled = !cam }); setCam(!cam) }}>{cam ? <Camera size={17}/> : <CameraOff size={17}/>} {cam ? 'Camera off' : 'Camera on'}</button>
        <button className="danger" onClick={leave}><LogOut size={16}/> Leave</button>
      </div> : <form onSubmit={join} className="stack">
        <Field label="Your display name"><input required maxLength={48} value={name} onChange={event => setName(event.target.value)} autoComplete="off" placeholder="Alex"/></Field>
        <button className="primary" disabled={working}><Camera size={17}/> {working ? 'Joining…' : 'Join with camera and mic'}</button>
      </form>}
      <div className="subtle guest-status">{state}</div>
    </div>
  </div>
}
