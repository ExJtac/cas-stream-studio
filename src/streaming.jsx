import { useState } from 'react'
import { Plus, Radio, Trash2 } from 'lucide-react'
import { errorText } from './model.js'
import { Field, IconButton, Modal } from './ui.jsx'

function draft(provider, services) {
  return { id: crypto.randomUUID(), provider, server: services[provider]?.server || '', key: '' }
}

export function StreamSetup({ service, close, start }) {
  const services = service?.streamServices || {}
  const [routes, setRoutes] = useState(() => [draft('youtube', services)])
  const [pending, setPending] = useState(false)
  const [error, setError] = useState('')

  function change(id, patch) {
    setError('')
    setRoutes(items => items.map(item => item.id === id ? { ...item, ...patch } : item))
  }

  function add() {
    const provider = Object.keys(services).find(key => !routes.some(route => route.provider === key)) || 'custom'
    setRoutes(items => [...items, draft(provider, services)])
  }

  async function submit(event) {
    event.preventDefault()
    if (pending) return
    setPending(true)
    setError('')
    try {
      const counts = new Map()
      const names = routes.map(({ provider }) => {
        const count = (counts.get(provider) || 0) + 1
        counts.set(provider, count)
        return services[provider].name + (count > 1 ? ` ${count}` : '')
      })
      await start(routes.map(({ provider, server, key }) => ({ provider, server, key })), names)
    } catch (failure) {
      setError(errorText(failure))
      setPending(false)
    }
  }

  return <Modal title="Go live" onClose={() => { if (!pending) close() }}><form className="stack" autoComplete="off" onSubmit={submit}>
    {!service?.ffmpeg && <p className="inline-error">FFmpeg is required on the studio service before you can go live.</p>}
    {routes.map((route, index) => {
      const platform = services[route.provider]
      const custom = route.provider === 'custom'
      if (!platform) return null
      return <fieldset key={route.id} className="stream-destination stack" disabled={pending}>
        <legend>Destination {index + 1}</legend>
        <div className="row stream-platform">
          <div className="grow"><Field label="Platform"><select value={route.provider} onChange={event => {
            const { provider, server } = draft(event.target.value, services)
            change(route.id, { provider, server, key: '' })
          }}>{Object.entries(services).map(([key, item]) => <option key={key} value={key}>{item.name}</option>)}</select></Field></div>
          {routes.length > 1 && <IconButton icon={Trash2} label={`Remove destination ${index + 1}`} onClick={() => setRoutes(items => items.filter(item => item.id !== route.id))}/>}
        </div>
        <p className="subtle">{platform.instructions} {platform.help && <a href={platform.help} target="_blank" rel="noreferrer">{platform.name} setup guide</a>}</p>
        <Field label={custom ? 'RTMP destination' : 'Server URL'}><input required={!platform.server} type={custom ? 'password' : 'text'} maxLength={4096} autoComplete="off" spellCheck={false} placeholder={platform.server || 'rtmps://ingest.example.com/live'} value={route.server} onChange={event => change(route.id, { server: event.target.value })}/></Field>
        <Field label={custom ? 'Stream key (optional)' : 'Stream key'}><input required={!custom} type="password" maxLength={2048} autoComplete="off" value={route.key} onChange={event => change(route.id, { key: event.target.value })}/></Field>
      </fieldset>
    })}
    {routes.length < service?.liveOutputLimit && <button type="button" disabled={pending} onClick={add}><Plus size={16}/> Add destination</button>}
    {error && <p className="inline-error" role="alert">{error}</p>}
    <div className="row right"><button type="button" disabled={pending} onClick={close}>Cancel</button><button className="primary" disabled={pending || !service?.ffmpeg}><Radio size={16}/> {pending ? 'Preparing…' : 'Start stream'}</button></div>
  </form></Modal>
}

const labels = { connecting: 'Connecting', live: 'Sending', ended: 'Ended', failed: 'Failed', canceled: 'Canceled', disconnected: 'Disconnected' }
const statusColors = { live: 'green', connecting: 'amber', failed: 'red', disconnected: 'red' }

export function StreamStatuses({ outputs }) {
  if (!outputs.length) return null
  return <ul className="stream-statuses" aria-label="Streaming destinations" aria-live="polite">
    {outputs.map(({ name, status, message }) => <li key={name}>
      <div className="row spread"><strong>{name}</strong><span className="row tight"><span className={'dot ' + (statusColors[status] || '')}/>{labels[status]}</span></div>
      {message && <p>{message}</p>}
    </li>)}
  </ul>
}
