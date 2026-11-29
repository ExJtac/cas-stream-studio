import { useEffect, useRef, useState } from 'react'
import { ArrowDownToLine, Captions, Check, CircleHelp, Clapperboard, Clipboard, Crop, FileVideo, Heart, KeyRound, Link2, ListVideo, MessageCircle, Play, Plus, Radio, Scissors, Settings2, Sparkles, Trash2, UserPlus, Users, Volume2, X } from 'lucide-react'
import { Field, IconButton, Modal, Panel } from './ui.jsx'
import { candidates, parseTranscript } from './clips.js'
import { errorText, json, request, saveFile, timecode } from './model.js'
import { library } from './library.js'
import { projectExtension } from './project-file.js'
import { StripeTestPanel } from './stripe-test.jsx'

export function AudienceQueue({ events, pin, setPin, listen, compact = false }) {
  const [paidOnly, setPaidOnly] = useState(false)
  const visible = (paidOnly ? events.filter(event => event.type !== 'chat') : events).slice(0, compact ? 3 : 100)
  return <div className={compact ? 'audience-list compact' : 'audience-list'}>
    {!compact && <div className="tabs small"><button className={!paidOnly ? 'selected' : ''} onClick={() => setPaidOnly(false)}>All messages</button><button className={paidOnly ? 'selected' : ''} onClick={() => setPaidOnly(true)}>Paid support</button></div>}
    {!visible.length ? <div className="empty audience-empty"><MessageCircle size={22}/><strong>{paidOnly ? 'No paid messages yet' : 'No audience messages yet'}</strong><span>{compact ? 'Connect YouTube or add a message.' : 'Viewer messages and payments will appear here.'}</span></div> :
      visible.map(event => <article key={event.id} className={'audience-event ' + (event.type !== 'chat' ? 'paid' : '')}>
        <div className="event-header"><strong>{event.author}</strong><span>{event.sandbox ? `${event.amount} · Test` : event.amount || event.platform}</span></div>
        <p>{event.message}</p>
        <div className="row"><button className={pin?.id === event.id ? 'active-button' : 'quiet'} onClick={() => setPin(pin?.id === event.id ? null : event)}>{pin?.id === event.id ? 'Remove from show' : 'Show on air'}</button><IconButton icon={Volume2} label="Read message aloud" onClick={() => listen(event)}/></div>
      </article>)}
  </div>
}

export function AudiencePage({ events, pin, setPin, listen, notify, refresh, paymentLink, stripe, sandbox, twitch, connected, connect, disconnect }) {
  const [author, setAuthor] = useState('')
  const [message, setMessage] = useState('')
  const [amount, setAmount] = useState('')
  const [token, setToken] = useState('')
  const [chatId, setChatId] = useState('')
  const [video, setVideo] = useState('')
  const [discovering, setDiscovering] = useState(false)
  const [busy, setBusy] = useState(false)
  async function add(event) {
    event.preventDefault()
    setBusy(true)
    try { await request('/api/audience', json({ author, message, amount })); setMessage(''); setAmount(''); await refresh() }
    catch (error) { notify(errorText(error), true) } finally { setBusy(false) }
  }
  return <div className="two-column">
    <Panel title="Audience queue" icon={MessageCircle} action={<div className="row tight">{pin && <button className="quiet" onClick={() => setPin(null)}>Clear on-air message</button>}<IconButton icon={ArrowDownToLine} label="Export audience journal" onClick={async () => {
        try { const result = await request('/api/audience/export'); saveFile(new Blob([JSON.stringify(await result.json(), null, 2)], { type: 'application/json' }), 'signal-audience.json') }
        catch (error) { notify(errorText(error), true) }
      }}/></div>}><AudienceQueue {...{ events, pin, setPin, listen }}/></Panel>
    <div className="stack">
      <Panel title="YouTube live chat" icon={Radio}>
        <form className="panel-body stack" onSubmit={event => { event.preventDefault(); connect(chatId, token) }}>
          <p className="subtle">{connected ? 'Polling YouTube for chat and paid messages.' : 'Connect an active live chat to receive Super Chats and Super Stickers.'}</p>
          <Field label="Live chat ID"><input required value={chatId} onChange={event => setChatId(event.target.value)} placeholder="Your broadcast’s liveChatId" disabled={connected}/></Field>
          <Field label="YouTube OAuth access token"><input required type="password" value={token} onChange={event => setToken(event.target.value)} autoComplete="off" disabled={connected}/></Field>
          {!connected && <div className="stack">
            <Field label="YouTube live video link (optional)"><input value={video} onChange={event => setVideo(event.target.value)} placeholder="https://www.youtube.com/watch?v=…"/></Field>
            <button type="button" disabled={!video.trim() || !token.trim() || discovering} onClick={async () => {
              setDiscovering(true)
              try {
                const data = await (await request('/api/youtube/discover', json({ token, video }))).json()
                setChatId(data.chatId)
                notify('YouTube confirmed the live chat ID.')
              } catch (error) { notify(errorText(error), true) }
              finally { setDiscovering(false) }
            }}>Find live chat ID</button>
          </div>}
          {connected ? <button type="button" onClick={() => { disconnect(); setToken('') }}>Disconnect YouTube</button> : <button className="primary"><Link2 size={16}/> Connect YouTube</button>}
        </form>
      </Panel>
      <Panel title="Donations" icon={Heart}><div className="panel-body stack">
        <p className="subtle">{stripe ? 'Stripe payment verification is enabled.' : 'Set a Stripe Payment Link and webhook secret on your studio service to receive verified donations.'}</p>
        {twitch && <p className="subtle">Twitch EventSub verification is enabled for Bits cheers.</p>}
        {paymentLink && <button onClick={() => navigator.clipboard.writeText(paymentLink).then(() => notify('Donation link copied.')).catch(error => notify(errorText(error), true))}><Clipboard size={16}/> Copy donation link</button>}
        <form className="stack" onSubmit={add}><Field label="Display name"><input value={author} onChange={event => setAuthor(event.target.value)} maxLength={120}/></Field>
          <Field label="Message"><textarea required rows={2} value={message} onChange={event => setMessage(event.target.value)} maxLength={800}/></Field>
          <Field label="Amount (optional)"><input placeholder="e.g. $5.00" value={amount} onChange={event => setAmount(event.target.value)} maxLength={50}/></Field>
          <button disabled={busy}><Plus size={16}/> Add manual message</button>
        </form>
      </div></Panel>
      {sandbox && <StripeTestPanel notify={notify}/>}
    </div>
  </div>
}

export function GuestsPage({ room, guests, host, invite, take, remove, close, report }) {
  const [publicUrl, setPublicUrl] = useState('')
  const [busy, setBusy] = useState(false)
  async function startRoom() {
    setBusy(true)
    try { await host() } catch (error) { report(errorText(error), true) } finally { setBusy(false) }
  }
  return <div className="two-column">
    <Panel title="Green room" icon={Users} action={room && <button className="quiet" onClick={close}>Close room</button>}>
      {!guests.length && <div className="empty big-empty"><Users size={30}/><strong>{room ? 'Waiting for guests' : 'Bring guests into your show'}</strong><span>{room ? 'Send the invitation to your guests.' : 'Start a room and share a browser invitation. You decide who goes on air.'}</span></div>}
      <div className="panel-body stack">{guests.map(guest => <div key={guest.id} className="guest-row">
        <div className="avatar">{guest.name.slice(0, 1).toUpperCase()}</div><div><strong>{guest.name}</strong><small>{guest.state}</small></div>
        <div className="row">
          {guest.state === 'Waiting' && <button className="primary" onClick={() => room.admit(guest.id).catch(error => report(errorText(error), true))}>Admit</button>}
          {guest.hasVideo && <button className={guest.onStage ? 'active-button' : ''} onClick={() => take(guest)}>{guest.onStage ? 'Off stage' : 'On stage'}</button>}
          <IconButton icon={X} label={'Remove ' + guest.name} onClick={() => remove(guest.id)}/>
        </div>
      </div>)}</div>
    </Panel>
    <Panel title="Guest invitation" icon={UserPlus}><div className="panel-body stack">
      {room ? <>
        <Field label="Public studio URL (optional)"><input placeholder="https://studio.example.com" value={publicUrl} onChange={event => setPublicUrl(event.target.value)} /></Field>
        <button className="primary" onClick={() => {
          try { const url = invite(publicUrl); navigator.clipboard.writeText(url).then(() => report('Guest invitation copied.')).catch(error => report(errorText(error), true)) }
          catch (error) { report(errorText(error), true) }
        }}><Clipboard size={17}/> Copy guest invitation</button>
        <p className="subtle">For remote guests, run the studio on a reachable HTTPS address and configure STUN or TURN as needed.</p>
      </> : <><p className="subtle">Guests join from a browser with their camera and microphone.</p><button className="primary" onClick={startRoom} disabled={busy}><Users size={17}/> {busy ? 'Opening…' : 'Open green room'}</button></>}
    </div></Panel>
  </div>
}

export function EditorPage({ recordings, pick, chosen, ready, settings, notify, refresh, premiere, service, visible }) {
  const video = useRef()
  const [media, setMedia] = useState(null)
  const [mediaUrl, setMediaUrl] = useState('')
  const [title, setTitle] = useState('')
  const [duration, setDuration] = useState(0)
  const [current, setCurrent] = useState(0)
  const [start, setStart] = useState('0')
  const [end, setEnd] = useState('')
  const [shape, setShape] = useState('vertical')
  const [crop, setCrop] = useState(50)
  const [busy, setBusy] = useState(false)
  const [analysis, setAnalysis] = useState(false)
  const [transcribing, setTranscribing] = useState(false)
  const [captionProvider, setCaptionProvider] = useState('')
  const [cropPreview, setCropPreview] = useState(false)
  const transcription = useRef()
  useEffect(() => () => transcription.current?.abort(), [])
  useEffect(() => { if (!visible) video.current?.pause() }, [visible])
  const [transcript, setTranscript] = useState('')
  const [markers, setMarkers] = useState([])
  const [clips, setClips] = useState([])
  const [provider, setProvider] = useState('local')
  const [removeItem, setRemoveItem] = useState(null)
  const [spans, setSpans] = useState([])
  const [models, setModels] = useState([])
  const [model, setModel] = useState('')

  useEffect(() => {
    if (!media) { setMediaUrl(''); return }
    const url = URL.createObjectURL(media)
    setMediaUrl(url)
    return () => URL.revokeObjectURL(url)
  }, [media])

  function select(file, label, item) {
    transcription.current?.abort(); setTranscript(''); setMedia(file); setTitle(label); setDuration(item?.duration || 0); setMarkers(item?.markers || [])
    setStart('0'); setEnd(item?.duration ? String(Math.round(item.duration * 100) / 100) : ''); setCurrent(0); setClips([]); setSpans([])
  }
  useEffect(() => {
    if (!chosen) return
    let valid = true
    library.file(chosen).then(file => { if (valid) select(file, chosen.title, chosen) }).catch(error => { if (valid) notify(errorText(error), true) })
    return () => { valid = false }
  }, [chosen])
  useEffect(() => {
    if (provider !== 'chatgpt') { setModels([]); setModel(''); return }
    let valid = true
    request('/api/ai/chatgpt/models').then(response => response.json()).then(({ models }) => {
      if (valid) { setModels(models); setModel(models[0]?.id || '') }
    }).catch(error => { if (valid) notify(errorText(error), true) })
    return () => { valid = false }
  }, [provider])

  function metadata(event) {
    const element = event.currentTarget
    if (!Number.isFinite(element.duration)) return
    setDuration(element.duration)
    setEnd(old => old || String(Math.round(element.duration * 100) / 100))
  }
  function seek(value) { if (video.current) video.current.currentTime = value; setCurrent(value) }
  function apply(clip) { setStart(String(clip.start)); setEnd(String(clip.end)); seek(clip.start); notify('Clip range applied.') }

  async function generateCaptions() {
    if (!media) return
    const selected = captionProvider || (service?.whisper ? 'local' : 'openai')
    const task = new AbortController()
    transcription.current = task
    setTranscribing(true)
    try {
      const result = await request('/api/transcribe?provider=' + selected, { method: 'POST', body: media, signal: task.signal })
      const data = await result.json()
      if (task.signal.aborted) return
      setTranscript(data.transcript)
      notify(data.cues ? `${data.cues} caption cues generated.` : 'No spoken captions were detected.')
    } catch (error) {
      if (!task.signal.aborted) notify(errorText(error), true)
    } finally {
      if (transcription.current === task) {
        setTranscribing(false)
        transcription.current = null
      }
    }
  }

  async function analyze() {
    setAnalysis(true)
    try {
      const cues = parseTranscript(transcript)
      if (transcript.trim() && !cues.length) throw new Error('Use timestamped SRT or WebVTT for accurate cuts.')
      const length = duration || cues.at(-1)?.end || 0
      let result
      if (provider === 'local') result = candidates(cues, markers, length)
      else {
        const text = cues.map(cue => `[${cue.start}–${cue.end}] ${cue.text}`).join('\n')
        result = (await (await request('/api/ai/suggest', json({ provider, transcript: text, duration: length, model }))).json()).clips
      }
      setClips(result)
      if (!result.length) notify('No clips found. Try a longer transcript or add show markers.')
    } catch (error) { notify(errorText(error), true) } finally { setAnalysis(false) }
  }

  function span() {
    const from = Number(start)
    const to = end ? Number(end) : duration
    if (!Number.isFinite(from) || !Number.isFinite(to) || from < 0 || to <= from) throw new Error('Enter a valid in and out point.')
    return { start: from, end: to }
  }

  async function exportClips(queue) {
    if (!media) return
    setBusy(true)
    try {
      const ranges = queue.length ? queue : [span()]
      for (const [index, entry] of ranges.entries()) {
        const params = new URLSearchParams({ ...entry, shape, crop })
        const result = await request('/api/export?' + params, { method: 'POST', body: media })
        saveFile(await result.blob(), `${title.replace(/[^a-z0-9 -]+/gi, '').slice(0, 55) || 'Signal'}-clip${ranges.length > 1 ? '-' + (index + 1) : ''}.mp4`)
      }
      notify(ranges.length === 1 ? 'MP4 clip exported.' : `${ranges.length} MP4 clips exported.`)
    } catch (error) { notify(errorText(error), true) } finally { setBusy(false) }
  }

  function importVideo(event) {
    const file = event.target.files?.[0]
    if (!file) return
    pick(null)
    select(file, file.name.replace(/\.[^.]+$/, ''))
    event.target.value = ''
  }

  const openAI = ready.some(connection => connection.id === 'openai' && connection.connected)
  const ratio = { vertical: '9 / 16', horizontal: '16 / 9', square: '1 / 1' }[shape]
  return <div className="editor-grid">
    <div className="stack">
      <Panel title={title || 'Editing monitor'} icon={Clapperboard} action={<label className="button quiet"><Plus size={16}/> Import video<input className="visually-hidden" type="file" accept="video/*,.mkv" onChange={importVideo}/></label>}>
        <div className={"edit-monitor " + (cropPreview && ratio ? "crop-preview" : "")}>
          {mediaUrl ? <video ref={video} src={mediaUrl} controls playsInline style={cropPreview && ratio ? { aspectRatio: ratio, objectPosition: crop + "% center" } : {}} onLoadedMetadata={metadata} onTimeUpdate={event => setCurrent(event.currentTarget.currentTime)} /> :
            <div className="empty big-empty"><FileVideo size={34}/><strong>Choose a recording or import a video</strong><span>Your original video stays intact as you make clips.</span></div>}
        </div>
        {media && <div className="panel-body stack">
          <div className="row spread"><span className="mono">{timecode(current)}</span><span className="mono subtle">{duration ? timecode(duration) : 'Duration unavailable'}</span></div>
          <input aria-label="Timeline" type="range" min="0" max={duration || 1} step="0.1" value={Math.min(current, duration || 1)} onChange={event => seek(Number(event.target.value))}/>
          <div className="trim-grid">
            <Field label="In (seconds)"><input type="number" min="0" step=".01" value={start} onChange={event => setStart(event.target.value)}/></Field>
            <Field label="Out (seconds)"><input type="number" min="0" step=".01" value={end} onChange={event => setEnd(event.target.value)}/></Field>
            <Field label="Aspect ratio"><select value={shape} onChange={event => setShape(event.target.value)}><option value="vertical">9:16 Vertical</option><option value="horizontal">16:9 Landscape</option><option value="square">1:1 Square</option><option value="original">Original</option></select></Field>
          </div>
          {shape !== 'original' && <div className="row wrap"><label className="row"><input type="checkbox" checked={cropPreview} onChange={event => setCropPreview(event.target.checked)}/> Preview crop</label><Field label={`Horizontal crop focus · ${crop}%`}><input type="range" min="0" max="100" value={crop} onChange={event => setCrop(Number(event.target.value))}/></Field></div>}
          <div className="row wrap">
            <button onClick={() => setStart(current.toFixed(2))}>Set in here</button><button onClick={() => setEnd(current.toFixed(2))}>Set out here</button>
            <button onClick={() => { try { setSpans(previous => [...previous, span()]) } catch (error) { notify(errorText(error), true) } }}><Plus size={16}/> Queue cut</button>
            <button className="primary" onClick={() => exportClips([])} disabled={busy || !service?.ffmpeg}><ArrowDownToLine size={17}/> {busy ? 'Exporting…' : 'Export MP4'}</button>
            <button onClick={() => premiere(media, title)}><Play size={16}/> Play in studio</button>
          </div>
          {!service?.ffmpeg && <p className="subtle">MP4 export requires FFmpeg on the studio service.</p>}
          {spans.length > 0 && <div className="batch stack">
            {spans.map((entry, index) => <div className="row spread" key={index}><span>Cut {index + 1} · {timecode(entry.start)}–{timecode(entry.end)}</span><IconButton icon={X} label={'Remove cut ' + (index + 1)} onClick={() => setSpans(previous => previous.filter((_, i) => i !== index))}/></div>)}
            <button disabled={busy || !service?.ffmpeg} onClick={() => exportClips(spans)}><ArrowDownToLine size={16}/> Export {spans.length} queued cuts</button>
          </div>}
        </div>}
      </Panel>
      <Panel title="Recordings" icon={ListVideo}>
        {!recordings.length ? <div className="empty"><Clapperboard size={22}/><strong>No recordings yet</strong><span>Recordings appear here when you start a take.</span></div> :
          <div className="panel-body stack recordings">{recordings.map(item => <div className="row recording-row" key={item.id}>
            <div className="recording-icon"><FileVideo size={20}/></div><div className="grow"><strong>{item.title}</strong><small>{timecode(item.duration)} · {item.bytesSaved === 0 ? 'No saved media' : item.status === 'ready' ? 'Ready' : 'Recovery available'} · {new Date(item.started).toLocaleDateString()}</small></div>
            <IconButton icon={Play} label={'Open ' + item.title} disabled={item.bytesSaved === 0} onClick={() => pick(item)}/>
            <IconButton icon={ArrowDownToLine} label={'Download ' + item.title} disabled={item.bytesSaved === 0} onClick={() => library.file(item).then(blob => saveFile(blob, `${item.title}.${item.mime.startsWith('video/mp4') ? 'mp4' : 'webm'}`)).catch(error => notify(errorText(error), true))}/>
            <IconButton icon={Trash2} label={'Delete ' + item.title} onClick={() => setRemoveItem(item)}/>
          </div>)}</div>}
      </Panel>
    </div>
    <div className="stack">
      <Panel title="Clip assistant" icon={Sparkles} action={<button className="quiet" onClick={settings}><Settings2 size={15}/> Providers</button>}>
        <div className="panel-body stack">
          <p className="subtle">Find self-contained clips from show markers or a timestamped transcript. Review the suggested hooks before exporting.</p>
          <Field label="Analysis provider"><select value={provider} onChange={event => setProvider(event.target.value)}><option value="local">Local suggestions</option>
            {ready.map(connection => <option key={connection.id} value={connection.id} disabled={!connection.connected}>{connection.label}{connection.connected ? '' : ' · connect in Settings'}</option>)}
          </select></Field>
          {provider === 'chatgpt' && models.length > 0 && <Field label="ChatGPT model"><select value={model} onChange={event => setModel(event.target.value)}>{models.map(item => <option key={item.id} value={item.id}>{item.label}</option>)}</select></Field>}
          <Field label="Timestamped transcript"><textarea rows={6} value={transcript} onChange={event => setTranscript(event.target.value)} placeholder="Paste SRT or WebVTT captions…" /></Field>
          <label className="button quiet"><Captions size={16}/> Import captions<input type="file" className="visually-hidden" accept=".srt,.vtt,.txt" onChange={async event => {
            const file = event.target.files?.[0]
            if (file) setTranscript(await file.text())
          }}/></label>
          {media && service?.ffmpeg && (service?.whisper || openAI) && <div className="stack">
            <Field label="Caption generation"><select value={captionProvider || (service?.whisper ? 'local' : 'openai')} disabled={transcribing} onChange={event => setCaptionProvider(event.target.value)}>
              {service?.whisper && <option value="local">Local whisper.cpp</option>}
              {openAI && <option value="openai">OpenAI speech-to-text</option>}
            </select></Field>
            {(captionProvider || (service?.whisper ? 'local' : 'openai')) === 'openai' && <p className="subtle">Generating captions sends the video’s extracted audio to OpenAI.</p>}
            <div className="row wrap"><button onClick={generateCaptions} disabled={transcribing}><Captions size={16}/> {transcribing ? 'Generating…' : 'Generate captions'}</button>
              {transcribing && <button onClick={() => transcription.current?.abort()}>Cancel captions</button>}
              {transcript.trim() && <button onClick={() => saveFile(new Blob([transcript], { type: 'text/plain' }), title + (transcript.trimStart().startsWith('WEBVTT') ? '.vtt' : '.srt'))}><ArrowDownToLine size={16}/> Save captions</button>}
            </div>
          </div>}
          {provider !== 'local' && <p className="subtle">Analyze sends the transcript to the selected provider.</p>}
          <button className="primary" onClick={analyze} disabled={analysis || (!transcript.trim() && !markers.length)}><Sparkles size={17}/> {analysis ? 'Analyzing…' : 'Find clip candidates'}</button>
        </div>
      </Panel>
      {clips.length > 0 && <Panel title="Suggested clips" icon={Scissors}><div className="panel-body stack">{clips.map((clip, index) => <article className="clip" key={index}>
        <div className="row spread"><span className="mono">{timecode(clip.start)}–{timecode(clip.end)}</span>{clip.score != null && <span className="chip">{clip.score}/100</span>}</div>
        <strong>{clip.title}</strong><p className="subtle">{clip.reason}</p><button className="quiet" onClick={() => apply(clip)}><Crop size={16}/> Use this cut</button>
      </article>)}</div></Panel>}
    </div>
    {removeItem && <Modal title="Delete this recording?" onClose={() => setRemoveItem(null)}><p>{removeItem.title} will be removed from this browser’s library.</p><div className="row right"><button onClick={() => setRemoveItem(null)}>Cancel</button><button className="danger" onClick={async () => {
      try { await library.remove(removeItem.id); if (chosen?.id === removeItem.id) { pick(null); select(null, '') }; setRemoveItem(null); refresh(); notify('Recording deleted.') }
      catch (error) { notify(errorText(error), true) }
    }}><Trash2 size={16}/> Delete recording</button></div></Modal>}
  </div>
}

export function SettingsPage({ project, change, service, auth, refresh, refreshAi, notify, importProject, exportProject, exportSettings, projectTransfer, busyOutputs }) {
  const [admin, setAdmin] = useState(sessionStorage.getItem('signal-admin') || '')
  const [provider, setProvider] = useState('openai')
  const [key, setKey] = useState('')
  const [selectedModel, setModel] = useState('')
  const [busy, setBusy] = useState(false)
  const providers = (auth?.connections || []).filter(item => item.id !== 'chatgpt' && (item.id !== 'ollama' || service?.local))
  const setting = providers.find(item => item.id === provider)
  async function connect(event) {
    event.preventDefault(); setBusy(true)
    try { await request('/api/ai/' + provider, json({ key, model: selectedModel }, 'PUT')); setKey(''); await refreshAi(); notify('Provider configured for this studio session.') }
    catch (error) { notify(errorText(error), true) } finally { setBusy(false) }
  }

  async function signIn() {
    const popup = !window.signalDesktop ? window.open('about:blank', '_blank') : null
    if (popup) popup.opener = null
    setBusy(true)
    try {
      const { url } = await (await request('/api/ai/chatgpt/start', json({}))).json()
      if (window.signalDesktop) await window.signalDesktop.openAuth(url)
      else if (popup) popup.location.href = url
      else location.assign(url)
      refreshAi()
    } catch (error) { popup?.close(); notify(errorText(error), true) } finally { setBusy(false) }
  }

  const resolutions = { '1920×1080': [1920, 1080], '1280×720': [1280, 720], '2560×1440': [2560, 1440], '3840×2160': [3840, 2160], '1080×1920': [1080, 1920] }
  return <div className="two-column">
    <div className="stack">
      <Panel title="Recording and production" icon={Settings2}><div className="panel-body stack">
        <Field label="Show name"><input value={project.name} onChange={event => change({ name: event.target.value })} maxLength={120}/></Field>
        <Field label="Output canvas"><select value={`${project.width}×${project.height}`} disabled={busyOutputs} onChange={event => { const [width, height] = resolutions[event.target.value]; change({ width, height }) }}>{Object.keys(resolutions).map(item => <option key={item}>{item}</option>)}</select></Field>
        <Field label="Frames per second"><select value={project.fps} disabled={busyOutputs} onChange={event => change({ fps: Number(event.target.value) })}>{[24,25,30,50,60].map(item => <option key={item}>{item}</option>)}</select></Field>
        <Field label={`Target video bitrate · ${project.bitrate} Mbps`}><input disabled={busyOutputs} type="range" min="1" max="35" value={project.bitrate} onChange={event => change({ bitrate: Number(event.target.value) })}/></Field>
        <Field label="Scene switch"><select value={project.transition} onChange={event => change({ transition: event.target.value })}><option value="cut">Cut</option><option value="fade">Crossfade</option></select></Field>
        <div className="row wrap">
          <button disabled={Boolean(projectTransfer)} onClick={exportProject}><ArrowDownToLine size={16}/> {projectTransfer === 'exporting' ? 'Exporting…' : 'Export project'}</button>
          <label className="button" aria-disabled={busyOutputs || Boolean(projectTransfer)}><Plus size={16}/> {projectTransfer === 'importing' ? 'Importing…' : 'Import project'}<input className="visually-hidden" type="file" accept={`${projectExtension},.json`} disabled={busyOutputs || Boolean(projectTransfer)} onChange={importProject}/></label>
          <button className="quiet" disabled={Boolean(projectTransfer)} onClick={exportSettings}>Export settings JSON</button>
        </div>
        <p className="subtle">Project bundles include scenes, settings, and attached images and videos. Reconnect live inputs on the destination device.</p>
      </div></Panel>
      <Panel title="Studio service" icon={Radio}><div className="panel-body stack">
        <p className="subtle">{service ? (service.ffmpeg ? 'FFmpeg is ready for live streaming and MP4 exports.' : 'Install FFmpeg for streaming and MP4 exports.') : 'The studio service is unavailable or needs an access token.'}</p>
        <form className="stack" onSubmit={event => { event.preventDefault(); sessionStorage.setItem('signal-admin', admin.trim()); refresh() }}><Field label="Self-hosted studio access token"><input type="password" autoComplete="off" value={admin} onChange={event => setAdmin(event.target.value)}/></Field><button>Apply access token</button></form>
      </div></Panel>
    </div>
    <div className="stack">
      <Panel title="ChatGPT account" icon={Sparkles}><div className="panel-body stack">
        <p className="subtle">Use your ChatGPT plan for eligible clip analysis on desktop or in the browser on localhost.</p>
        {auth?.chatgpt?.failure && <p className="inline-error">{auth.chatgpt.failure}</p>}
        {auth?.chatgpt?.signedIn ? <><div className="row"><Check size={17}/><span>{auth.chatgpt.email || 'Signed in'} · {auth.chatgpt.connected ? 'Plan usage enabled' : 'Plan usage requires consent'}</span></div>
          {!auth.chatgpt.connected && <button onClick={signIn} disabled={busy}>Grant plan usage</button>}
          <button onClick={() => request('/api/ai/chatgpt', { method: 'DELETE' }).then(refreshAi).catch(error => notify(errorText(error), true))}>Sign out of ChatGPT</button>
        </> : <button className="primary" onClick={signIn} disabled={busy || !auth?.chatgpt?.available || auth.chatgpt.pending}><Sparkles size={16}/> {auth?.chatgpt?.pending ? 'Waiting for ChatGPT…' : 'Continue with ChatGPT'}</button>}
      </div></Panel>
      <Panel title="Model providers" icon={KeyRound}><div className="panel-body stack">
        <form className="stack" onSubmit={connect}>
          <Field label="Provider"><select value={provider} onChange={event => { setProvider(event.target.value); setKey(''); setModel('') }}>{providers.map(item => <option key={item.id} value={item.id}>{item.label}{item.connected && item.id !== 'ollama' ? ' · configured' : ''}</option>)}</select></Field>
          {provider !== 'ollama' && <Field label="API key"><input type="password" autoComplete="off" placeholder={setting?.connected ? 'Enter a replacement key' : 'Enter your provider API key'} value={key} onChange={event => setKey(event.target.value)}/></Field>}
          <Field label="Model ID"><input placeholder={setting?.model || 'Provider model ID'} value={selectedModel} onChange={event => setModel(event.target.value)}/></Field>
          <div className="row wrap"><button className="primary" disabled={!setting || busy}><KeyRound size={16}/> Save provider</button>{setting?.connected && provider !== 'ollama' && <button type="button" onClick={() => request('/api/ai/' + provider, { method: 'DELETE' }).then(refreshAi).catch(error => notify(errorText(error), true))}>Remove key</button>}</div>
        </form>
        <p className="subtle">Keys are held in the running studio service. Claude uses a Console key. Ollama connects to a model on your own computer.</p>
      </div></Panel>
      <Panel title="Keyboard controls" icon={CircleHelp}><div className="panel-body shortcut-list"><div><span>Start or stop recording</span><kbd>Alt R</kbd></div><div><span>Add a show marker</span><kbd>Alt M</kbd></div><div><span>Take preview live</span><kbd>Alt T</kbd></div></div></Panel>
    </div>
  </div>
}
