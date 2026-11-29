import { useEffect, useState } from 'react'
import { Camera, ExternalLink, Gamepad2, Link2, Monitor, Plug, Plus, RefreshCw, Square } from 'lucide-react'
import { errorText, json, request } from './model.js'
import { Field, Panel } from './ui.jsx'

export function ExtensionsPage({ status, inspect, changeStatus, startCamera, stopCamera, capture, notify, local, sceneName, linuxCamera, linuxState, toggleLinuxCamera }) {
  const [port, setPort] = useState('4455')
  const [password, setPassword] = useState('')
  const [selection, setSelection] = useState('')
  const [inputKind, setInputKind] = useState('')
  const [inputName, setInputName] = useState('')
  const [scene, setScene] = useState('')
  const [projector, setProjector] = useState(null)
  const [working, setWorking] = useState(false)
  const connected = status?.connected
  const input = status?.sources?.find(item => item.id === selection)

  useEffect(() => { if (local) inspect().catch(error => notify(errorText(error), true)) }, [local])

  async function task(work) {
    setWorking(true)
    try { await work() } catch (error) { notify(errorText(error), true) }
    finally { setWorking(false) }
  }

  function connect(event) {
    event.preventDefault()
    task(async () => {
      changeStatus(await (await request('/api/obs/connect', json({ port, password }))).json())
      setPassword('')
      notify('OBS WebSocket connected.')
    })
  }

  function create(event) {
    event.preventDefault()
    task(async () => {
      const newInput = await (await request('/api/obs/input', json({ name: inputName, scene: scene || status.program, kind: inputKind }))).json()
      await inspect()
      setSelection(newInput.id)
      setInputName('')
      notify('OBS source created. Configure it in OBS before opening its projector.')
    })
  }

  function open() {
    return task(async () => {
      await request('/api/obs/projector', json({ source: input.id }))
      setProjector(input)
      notify('OBS opened a projector window. Select it in the capture picker.')
    })
  }

  return <div className="two-column">
    <div className="stack">
      <Panel title="OBS connection" icon={Plug} action={connected && <span className="chip">OBS {status.obsVersion}</span>}>
        {local ? <div className="panel-body stack">
          {connected ? <div className="row wrap">
            <button onClick={() => task(inspect)} disabled={working}><RefreshCw size={16}/> Refresh sources</button>
            <button disabled={working || status.managedCamera} onClick={() => task(async () => {
              await request('/api/obs/connect', { method: 'DELETE' })
              setProjector(null); setSelection(''); await inspect()
            })}>Disconnect OBS</button>
          </div> : <form className="stack" onSubmit={connect}>
            <p className="subtle">In OBS, open Tools → WebSocket Server Settings and enable the server. Enter its local port and password.</p>
            {status?.cleanupPending && <p className="inline-error">Reconnect to the previous OBS port to finish virtual camera cleanup.</p>}
            <Field label="OBS WebSocket port"><input required type="number" min="1" max="65535" value={port} onChange={event => setPort(event.target.value)}/></Field>
            <Field label="OBS WebSocket password"><input type="password" autoComplete="off" value={password} onChange={event => setPassword(event.target.value)}/></Field>
            <button className="primary" disabled={working}><Link2 size={16}/> Connect OBS</button>
          </form>}
        </div> : <div className="panel-body"><p className="subtle">Open the desktop app or the browser studio on your local computer to connect to OBS.</p></div>}
      </Panel>
      <Panel title="Virtual camera" icon={Camera}><div className="panel-body stack">
        <p className="subtle">Send the Signal Foundry program video to the OBS Virtual Camera device. Set the virtual camera’s output to Program in OBS.</p>
        {connected && !status.camera && <p className="subtle">The camera relay needs a current OBS version with Browser Source and an available virtual camera. Check the camera installation and system approval, then refresh sources.</p>}
        {status?.cleanupPending && <p className="inline-error">OBS still has a relay to clean up. Retry Stop virtual camera or reconnect to OBS.</p>}
        {status?.managedCamera && <p className="subtle">{status.cameraActive ? 'OBS reports its virtual camera is running.' : 'OBS has a managed relay ready for cleanup.'}</p>}
        {status?.managedCamera ? <button disabled={!connected || working} onClick={() => task(stopCamera)}><Square size={16}/> Stop virtual camera</button> :
          <button className="primary" disabled={!connected || !status.camera || working} onClick={() => task(startCamera)}><Camera size={17}/> Start virtual camera</button>}
        {linuxCamera && <>
          <p className="subtle">Your Linux studio is configured with a v4l2loopback camera. Select that device in the receiving application.</p>
          <button disabled={linuxState === 'starting' || linuxState === 'stopping'} onClick={() => task(toggleLinuxCamera)}>
            <Camera size={16}/> {({ idle: 'Start Linux virtual camera', starting: 'Starting Linux camera…', live: 'Stop Linux virtual camera', stopping: 'Stopping Linux camera…' })[linuxState]}
          </button>
        </>}
      </div></Panel>
    </div>
    <div className="stack">
      <Panel title="Game capture" icon={Gamepad2}><div className="panel-body stack">
        {status?.game ? <><p className="subtle">Create or choose a Game Capture source below. Configure the game in OBS, open its projector, and share the projector window.</p>
          <button onClick={() => { setInputKind('game_capture'); setInputName('Game Capture') }}><Plus size={16}/> Set up OBS Game Capture</button></> :
          <p className="subtle">Use window capture for a game on this platform. Native Game Capture is available through a connected Windows OBS host.</p>}
        <button onClick={() => capture('game')}><Gamepad2 size={16}/> Capture game window</button>
      </div></Panel>
      <Panel title="OBS source plugins" icon={Monitor}><div className="panel-body stack">
        <p className="subtle">Configure built-in and installed source plugins in OBS. Bring a visual source into {sceneName} by sharing its windowed projector.</p>
        {connected && <>
          <Field label="OBS source"><select value={selection} onChange={event => { setSelection(event.target.value); setProjector(null) }}>
            <option value="">Choose a configured source</option>
            {status.sources.filter(item => item.id).map(item => <option key={item.id} value={item.id}>{item.name} · {item.kind}</option>)}
          </select></Field>
          <div className="row wrap"><button disabled={!input || working} onClick={open}><ExternalLink size={16}/> Open OBS projector</button>
            <button className="primary" disabled={!projector || working} onClick={() => capture(projector.kind === 'game_capture' ? 'game' : 'obs', projector)}><Monitor size={16}/> Share projector window</button></div>
          <details open={inputKind === 'game_capture' || undefined}>
            <summary>Create a source in OBS</summary>
            <form className="stack obs-plugin-form" onSubmit={create}>
              <Field label="Installed OBS input kind"><select required value={inputKind} onChange={event => setInputKind(event.target.value)}>
                <option value="">Choose an input kind</option>
                {status.inputKinds.map(kind => <option key={kind}>{kind}</option>)}
              </select></Field>
              <Field label="New OBS source name"><input required maxLength={100} value={inputName} onChange={event => setInputName(event.target.value)}/></Field>
              <Field label="Destination OBS scene"><select required value={scene || status.program || ''} onChange={event => setScene(event.target.value)}>
                {status.scenes.filter(item => item.id).map(item => <option key={item.id} value={item.id}>{item.name}</option>)}
              </select></Field>
              <button disabled={working || !inputKind}><Plus size={16}/> Create OBS source</button>
            </form>
          </details>
        </>}
      </div></Panel>
    </div>
  </div>
}
