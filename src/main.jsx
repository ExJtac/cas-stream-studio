import { useEffect, useRef, useState } from 'react'
import { createRoot } from 'react-dom/client'
import {
  Activity, ArrowDown, ArrowLeftRight, ArrowRight, ArrowUp, AudioLines, Bookmark, Check,
  ChevronDown, Circle, Clapperboard, Ellipsis, Eye, EyeOff, Flag, GripVertical, Layers3, Maximize2, MessageCircle,
  Mic, Monitor, PanelTop, Pause, Play, Plug, Plus, Radio, Scissors, Settings, SlidersHorizontal, Square, Trash2, Users, Volume2, VolumeX, X,
} from 'lucide-react'
import { acquire, StudioEngine } from './engine.js'
import { library } from './library.js'
import { assetKey, errorText, featuredSlateArtwork, hasLocalMedia, json, loadProject, mediaSources, request, saveFile, saveProject, scene, source, sourceNames, timecode } from './model.js'
import { makeProjectFile, projectExtension, readProjectFile } from './project-file.js'
import { record } from './recording.js'
import { hostRoom, startLinuxCamera, startLive } from './rooms.js'
import { Field, IconButton, Mark, Modal, Panel, sourceIcons } from './ui.jsx'
import { AudiencePage, AudienceQueue, EditorPage, GuestsPage, SettingsPage } from './workspaces.jsx'
import { GuestPage } from './guest.jsx'
import { ExtensionsPage } from './extensions.jsx'
import { ProgramFeed } from './program-feed.jsx'
import { StripeTestReturn } from './stripe-test.jsx'
import './style.css'

const pages = {
  studio: { label: 'Studio', icon: Monitor, info: 'Compose scenes, monitor audio, and produce your show.' },
  editor: { label: 'Clips', icon: Scissors, info: 'Review recordings, shape your cuts, and find short-form moments.' },
  guests: { label: 'Guests', icon: Users, info: 'Invite guests, welcome them backstage, and bring them on air.' },
  audience: { label: 'Audience', icon: MessageCircle, info: 'Manage viewer messages, Super Chats, and donations.' },
  extensions: { label: 'Extensions', icon: Plug, info: 'Connect OBS for game capture, source plugins, and a virtual camera.' },
  settings: { label: 'Settings', icon: Settings, info: 'Configure your studio, recording output, and AI connections.' },
}

function move(items, i, delta) {
  const to = i + delta
  if (to < 0 || to >= items.length) return items
  const next = [...items]
  ;[next[i], next[to]] = [next[to], next[i]]
  return next
}

function StudioApp() {
  const [tab, setTab] = useState(() => location.hash === '#audience' ? 'audience' : 'studio')
  const [editorOpen, setEditorOpen] = useState(false)
  const [projectTransfer, setProjectTransfer] = useState('')
  function navigate(next) {
    if (projectTransfer === 'importing') return
    if (next === 'editor') setEditorOpen(true)
    setTab(next)
  }
  const [project, setProject] = useState(loadProject)
  const [staged, setStaged] = useState(null)
  const [mode, setMode] = useState('program')
  const [modal, setModal] = useState(null)
  const [toast, setToast] = useState(null)
  const [selectedLayer, setSelectedLayer] = useState(null)
  const [name, setName] = useState('')
  const [levels, setLevels] = useState({})
  const [connected, setConnected] = useState(new Set())
  const [recordState, setRecordState] = useState('idle')
  const [linuxState, setLinuxState] = useState('idle')
  const [liveState, setLiveState] = useState('idle')
  const [seconds, setSeconds] = useState(0)
  const [markerCount, setMarkerCount] = useState(0)
  const [recents, setRecents] = useState([])
  const [chosen, setChosen] = useState(null)
  const [service, setService] = useState(null)
  const [auth, setAuth] = useState(null)
  const [events, setEvents] = useState([])
  const [pin, setPin] = useState(null)
  const [support, setSupport] = useState({})
  const [youtube, setYouTube] = useState(null)
  const [room, setRoom] = useState(null)
  const [obs, setObs] = useState(null)
  const [guests, setGuests] = useState([])
  const [liveURL, setLiveURL] = useState('')
  const [showMenu, setShowMenu] = useState(false)
  const [desktopScreens, setDesktopScreens] = useState([])
  const [screenSource, setScreenSource] = useState(null)
  const [premiereAt, setPremiereAt] = useState('')
  const [premiereMedia, setPremiereMedia] = useState(null)
  const canvas = useRef()
  const draftCanvas = useRef()
  const engine = useRef()
  const filePicker = useRef()
  const pendingFile = useRef()
  const toastTimer = useRef()
  const session = useRef()
  const liveStop = useRef()
  const linuxStop = useRef()
  const activeRoom = useRef()
  const outputRoom = useRef()
  const initialMedia = useRef(Promise.resolve())
  const latest = useRef(project)
  const selectedScene = project.scenes.find(item => item.id === (staged && mode === 'preview' ? staged : project.active)) || project.scenes[0]
  const program = project.scenes.find(item => item.id === project.active) || project.scenes[0]
  const layer = selectedScene.sources.find(item => item.id === selectedLayer)
  const busyOutputs = recordState !== 'idle' || liveState !== 'idle' || Boolean(obs?.managedCamera) || linuxState !== 'idle'

  function notify(message, error = false) {
    setToast({ message, error })
    clearTimeout(toastTimer.current)
    toastTimer.current = setTimeout(() => setToast(null), error ? 7500 : 4300)
  }
  function track(key, value) {
    setConnected(previous => {
      const next = new Set(previous)
      if (value) next.add(key); else next.delete(key)
      return next
    })
  }
  function change(patch) { setProject(previous => ({ ...previous, ...patch })) }
  function changeScene(key, transform) {
    setProject(previous => ({ ...previous, scenes: previous.scenes.map(item => item.id === key ? transform(item) : item) }))
  }
  function changeLayer(key, patch) { changeScene(selectedScene.id, current => ({ ...current, sources: current.sources.map(item => item.id === key ? { ...item, ...patch } : item) })) }

  async function refresh() {
    try {
      const status = await (await request('/api/status')).json()
      setService(status)
      return status
    } catch { setService(null); return null }
  }
  async function refreshAi() {
    try { setAuth(await (await request('/api/ai')).json()) } catch { setAuth(null) }
  }
  async function refreshAudience() {
    try {
      const data = await (await request('/api/audience')).json()
      setEvents(data.events); setSupport(data)
    } catch { /* offline browser recording remains available */ }
  }
  async function refreshLibrary() {
    try { setRecents((await library.list()).sort((a, b) => b.started - a.started)) } catch (error) { notify(errorText(error), true) }
  }

  async function restoreMedia(current, data, active = () => true) {
    const results = await Promise.all(mediaSources(data).map(async item => {
      try {
        const file = await library.asset(assetKey(item))
        if (!file || !active(item)) return false
        await current.connect(item, null, file)
        if (!active(item)) {
          if (current.media.get(item.id)?.file === file) current.disconnect(item.id)
          return false
        }
        track(item.id, true)
        return true
      } catch { return false }
    }))
    return results.filter(connected => !connected).length
  }

  useEffect(() => {
    let open = true
    const current = new StudioEngine(canvas.current, item => {
      track(item.id, false)
      notify(`${item.name} disconnected. Reconnect it from Sources.`, true)
    })
    engine.current = current
    initialMedia.current = restoreMedia(current, latest.current, item => open && latest.current.scenes.some(entry =>
      entry.sources.some(layer => layer.id === item.id && assetKey(layer) === assetKey(item))))
    refresh(); refreshAi(); refreshAudience(); refreshLibrary()
    const poll = setInterval(refreshAudience, 4000)
    const meter = setInterval(() => setLevels(current.levels()), 150)
    return () => {
      open = false; clearInterval(meter); clearInterval(poll); clearTimeout(toastTimer.current)
      outputRoom.current?.close(); activeRoom.current?.close(); linuxStop.current?.(); liveStop.current?.(); session.current?.end()
      current.destroy()
    }
  }, [])

  useEffect(() => {
    latest.current = project
    engine.current?.configure(project, pin)
    try { saveProject(project) } catch { notify('Browser storage could not save project settings.', true) }
  }, [project, pin])

  useEffect(() => {
    const stagedCanvas = draftCanvas.current
    if (!stagedCanvas || mode !== 'preview' || tab !== 'studio') return
    const output = new StudioEngine(stagedCanvas, null, true)
    output.media = engine.current.media
    output.configure({ ...project, active: staged || project.active }, pin)
    return () => { output.media = new Map(); output.destroy() }
  }, [mode, staged, project, pin, tab])

  useEffect(() => {
    if (recordState !== 'recording') return
    const timer = setInterval(() => setSeconds(session.current?.time() || 0), 150)
    return () => clearInterval(timer)
  }, [recordState])

  useEffect(() => {
    if (!auth?.chatgpt?.pending) return
    const timer = setInterval(refreshAi, 1500)
    return () => clearInterval(timer)
  }, [auth?.chatgpt?.pending])

  useEffect(() => {
    if (!youtube) return
    let cancelled = false
    let pending
    let cursor
    async function poll() {
      try {
        const response = await (await request('/api/youtube/poll', json({ ...youtube, cursor }))).json()
        if (cancelled) return
        cursor = response.cursor
        await refreshAudience()
        if (response.ended) { setYouTube(null); notify('The YouTube chat has ended.'); return }
        if (!cancelled) pending = setTimeout(poll, response.nextMs)
      } catch (error) { if (!cancelled) { setYouTube(null); notify(errorText(error), true) } }
    }
    poll()
    return () => { cancelled = true; clearTimeout(pending) }
  }, [youtube])

  function updateSceneSelection(item) {
    setSelectedLayer(null)
    if (mode === 'preview') setStaged(item.id)
    else change({ active: item.id })
  }
  function take() {
    if (!staged || !project.scenes.some(item => item.id === staged)) return
    setProject(previous => ({ ...previous, active: staged }))
    setStaged(project.active)
    setSelectedLayer(null)
  }
  function addScene(event) {
    event.preventDefault()
    const entry = scene(name.trim() || 'New scene')
    setProject(previous => ({ ...previous, scenes: [...previous.scenes, entry], ...(mode === 'program' ? { active: entry.id } : {}) }))
    if (mode === 'preview') setStaged(entry.id)
    setSelectedLayer(null); setModal(null)
  }
  function duplicateScene() {
    const entry = scene(selectedScene.name + ' copy', selectedScene.sources.map(({ assetKey, ...item }) => ({ ...item, id: source(item.kind).id, playOnce: false })))
    setProject(previous => ({ ...previous, scenes: [...previous.scenes, entry], active: entry.id }))
    setStaged(entry.id)
    selectedScene.sources.forEach((item, index) => {
      if (!hasLocalMedia(item)) return
      library.asset(assetKey(item)).then(async file => {
        if (!file) return
        const clone = entry.sources[index]
        await library.saveAsset(clone.id, file); await engine.current.connect(clone, null, file); track(clone.id, true)
      }).catch(error => notify(errorText(error), true))
    })
    setShowMenu(false)
  }
  function disconnectSource(item) {
    engine.current.disconnect(item.id)
    track(item.id, false)
    if (hasLocalMedia(item)) library.removeAsset(assetKey(item)).catch(error => notify(errorText(error), true))
  }
  function removeScene() {
    const others = project.scenes.filter(item => item.id !== selectedScene.id)
    if (!others.length) return
    selectedScene.sources.forEach(disconnectSource)
    setProject(previous => ({
      ...previous, scenes: previous.scenes.filter(item => item.id !== selectedScene.id),
      active: previous.active === selectedScene.id ? others[0].id : previous.active,
    }))
    setStaged(others[0].id); setSelectedLayer(null); setModal(null)
  }
  async function exportProject() {
    if (projectTransfer) return
    setProjectTransfer('exporting')
    try {
      const files = new Map(await Promise.all(mediaSources(project).map(async item => [item.id, await library.asset(assetKey(item))])))
      const { file, missing } = makeProjectFile(project, files)
      saveFile(file, 'signal-foundry' + projectExtension)
      notify(missing ? `Project exported. Reconnect ${missing} missing media ${missing === 1 ? 'source' : 'sources'} after import.` : 'Project bundle exported.')
    } catch (error) { notify(errorText(error), true) }
    finally { setProjectTransfer('') }
  }

  async function importProject(event) {
    const file = event.target.files?.[0]
    event.target.value = ''
    if (!file || busyOutputs || projectTransfer) return
    setProjectTransfer('importing')
    try {
      const { project: data, assets } = await readProjectFile(file)
      await initialMedia.current
      if (assets.size) await library.importAssets(assets)
      try { saveProject(data) } catch {
        if (assets.size) await library.removeAssets(assets.keys())
        throw new Error('Browser storage could not save the imported project settings.')
      }
      for (const id of engine.current.media.keys()) engine.current.disconnect(id)
      setConnected(new Set()); setProject(data); setMode('program'); setStaged(null); setSelectedLayer(null)
      const missing = await restoreMedia(engine.current, data)
      notify(missing ? `Project loaded. Reconnect ${missing} unavailable media ${missing === 1 ? 'source' : 'sources'}.` : 'Project loaded.')
    } catch (error) { notify(errorText(error), true) }
    finally { setProjectTransfer('') }
  }

  async function attach(item, key, existing, file = null, preselected = false) {
    let stream
    try {
      if (['camera', 'screen', 'game', 'obs', 'mic'].includes(item.kind)) {
        if (['screen', 'game', 'obs'].includes(item.kind) && window.signalDesktop && !preselected) {
          setScreenSource({ item, key, existing })
          const choices = await window.signalDesktop.screens(item.kind !== 'screen')
          if (!choices.length) throw new Error('No screens or windows are available. Check system screen recording permissions.')
          setDesktopScreens(choices.toSorted((a, b) => Number(b.name.includes(item.obsName || '\0')) - Number(a.name.includes(item.obsName || '\0'))))
          setModal('screens'); return
        }
        stream = await acquire(item.kind)
        if (item.kind === 'screen' && !stream.getAudioTracks().length) notify('Screen connected. The selected source did not provide system audio.')
        await engine.current.unlock()
      }
      if (file && item.kind === 'video') await engine.current.unlock()
      if (file || stream) {
        await engine.current.connect(item, stream, file)
        track(item.id, true)
        if (file) await library.saveAsset(assetKey(item), file).catch(error => notify(errorText(error), true))
      }
      if (!existing) changeScene(key, current => ({ ...current, sources: [...current.sources, item] }))
      setSelectedLayer(item.id); setModal(null)
      if (item.kind === 'obs' || item.kind === 'game') navigate('studio')
    } catch (error) {
      stream?.getTracks().forEach(track => track.stop())
      notify(errorText(error), true)
    }
  }
  function addSource(kind, existing = null) {
    if (kind === 'obs' && !existing) { setModal(null); navigate('extensions'); return }
    const item = existing || source(kind)
    if (kind === 'text' && !existing) Object.assign(item, { x: 5, y: 72, width: 90, height: 20 })
    if (['image', 'video'].includes(kind)) {
      pendingFile.current = { item, key: selectedScene.id, existing: Boolean(existing) }
      filePicker.current.accept = kind === 'image' ? 'image/*' : 'video/*,.mkv'
      filePicker.current.click()
    } else attach(item, selectedScene.id, Boolean(existing))
  }

  async function toggleRecord() {
    if (projectTransfer === 'importing' || recordState === 'starting' || recordState === 'saving') return
    if (session.current) {
      setSeconds(session.current.time()); setRecordState('saving'); session.current.end(); return
    }
    if (!program.sources.some(item => item.visible && (['slate', 'text'].includes(item.kind) || connected.has(item.id)))) {
      notify('Add or reconnect a source in the program scene before recording.', true); return
    }
    setRecordState('starting')
    try {
      setSeconds(0); setMarkerCount(0)
      session.current = await record(engine.current, project.name || 'Untitled broadcast',
        message => notify(message, true), result => {
          session.current = null; setRecordState('idle'); refreshLibrary()
          const message = result.status === 'ready' ? 'Recording saved to Clips.' :
            result.bytesSaved === 0 ? 'Recording stopped before any media was saved.' :
            'Recording interrupted. Recover saved media in Clips.'
          notify(message, result.status !== 'ready')
        })
      setRecordState('recording')
    } catch (error) { setRecordState('idle'); notify(errorText(error), true) }
  }
  function pauseRecord() {
    if (recordState === 'recording') { setSeconds(session.current.time()); session.current.pause(); setRecordState('paused') }
    else if (recordState === 'paused') { session.current.resume(); setRecordState('recording') }
  }
  function mark() {
    if (!session.current || !['recording', 'paused'].includes(recordState)) { notify('Start a recording to add a show marker.'); return }
    const marker = session.current.mark('Show highlight ' + (markerCount + 1))
    if (!marker) return
    setMarkerCount(value => value + 1)
    notify('Marker added at ' + timecode(marker.at) + '.')
  }

  useEffect(() => {
    if (!busyOutputs && projectTransfer !== 'importing') return
    const prompt = event => { event.preventDefault(); event.returnValue = '' }
    window.addEventListener('beforeunload', prompt)
    return () => window.removeEventListener('beforeunload', prompt)
  }, [busyOutputs, projectTransfer])

  useEffect(() => {
    const onKey = event => {
      if (!event.altKey || event.repeat || ['INPUT', 'SELECT', 'TEXTAREA'].includes(event.target.tagName)) return
      const actions = { KeyR: toggleRecord, KeyM: mark, KeyT: take }
      if (actions[event.code]) { event.preventDefault(); actions[event.code]() }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  })

  async function goLive(event) {
    event.preventDefault(); setModal(null); setLiveState('connecting')
    try {
      liveStop.current = await startLive(engine.current, liveURL, project, state => {
        setLiveState(state)
        if (state === 'idle') liveStop.current = null
      }, message => notify(message, true))
    } catch (error) { setLiveState('idle'); notify(errorText(error), true) }
  }
  async function listen(item) {
    const text = [item.author, item.amount, item.message].filter(Boolean).join('. ')
    try {
      await engine.current.unlock()
      const response = await request('/api/voice', json({ text }))
      await engine.current.speak(await response.arrayBuffer())
      notify('Reading the message into the program audio.')
    } catch (error) {
      if (!window.speechSynthesis) { notify(errorText(error), true); return }
      speechSynthesis.cancel()
      speechSynthesis.speak(new SpeechSynthesisUtterance(text))
      notify('Program voice unavailable. Reading locally on this device.')
    }
  }

  async function openRoom() {
    const instance = await hostRoom(engine.current, {
      waiting: guest => setGuests(items => [...items, { ...guest, state: 'Waiting', onStage: false }]),
      left: key => {
        engine.current.disconnect(key); track(key, false)
        setGuests(items => items.filter(item => item.id !== key))
        setProject(previous => ({ ...previous, scenes: previous.scenes.map(item => ({ ...item, sources: item.sources.filter(entry => entry.id !== key) })) }))
      },
      track: (guest, stream) => {
        if (engine.current.media.get(guest.id)?.stream !== stream) engine.current.connect({ ...source('guest', guest.name), id: guest.id }, stream).then(() => track(guest.id, true)).catch(error => notify(errorText(error), true))
        else {
          const current = engine.current.media.get(guest.id)
          if (stream.getAudioTracks().length) { engine.current.attachAudio(current); engine.current.syncAudio() }
          if (stream.getVideoTracks().length) current.element?.play().catch(() => {})
        }
        setGuests(items => items.map(item => item.id === guest.id ? { ...item, hasVideo: stream.getVideoTracks().length > 0, state: 'Backstage' } : item))
      },
      state: (key, state) => setGuests(items => items.map(item => item.id === key ? { ...item, state: state === 'connected' ? 'Backstage' : state } : item)),
      closed: () => {
        setRoom(null); activeRoom.current = null; setGuests([])
        setProject(previous => ({
          ...previous, scenes: previous.scenes.map(item => {
            item.sources.filter(entry => entry.kind === 'guest').forEach(entry => { engine.current.disconnect(entry.id) })
            return { ...item, sources: item.sources.filter(entry => entry.kind !== 'guest') }
          }),
        }))
      },
      error: error => notify(errorText(error), true),
    })
    activeRoom.current = instance; setRoom(instance)
  }

  function toggleGuest(guest) {
    const current = latest.current.scenes.find(item => item.id === latest.current.active)
    const existing = current.sources.some(item => item.id === guest.id)
    setProject(previous => ({
      ...previous,
      scenes: previous.scenes.map(entry => {
        const other = entry.sources.filter(item => item.id !== guest.id)
        if (entry.id !== current.id) return { ...entry, sources: other }
        const roster = other.filter(item => item.kind === 'guest')
        if (!existing) roster.push({ ...source('guest', guest.name), id: guest.id })
        const columns = roster.length <= 2 ? Math.max(1, roster.length) : Math.ceil(Math.sqrt(roster.length))
        const rows = Math.max(1, Math.ceil(roster.length / columns))
        return { ...entry, sources: [...other.filter(item => item.kind !== 'guest'), ...roster.map((item, index) => ({
          ...item, x: index % columns * 100 / columns, y: Math.floor(index / columns) * 100 / rows, width: 100 / columns, height: 100 / rows, fit: 'cover',
        }))] }
      }),
    }))
  }

  function cuePremiere(file, label) { setPremiereMedia({ file, label }); setPremiereAt(''); setModal('premiere') }
  async function preparePremiere(event) {
    event.preventDefault()
    const video = { ...source('video', premiereMedia.label), playOnce: true }
    const entry = scene(premiereMedia.label, [video])
    try {
      await engine.current.unlock()
      await library.saveAsset(video.id, premiereMedia.file)
      await engine.current.connect(video, null, premiereMedia.file)
      track(video.id, true)
      const cue = premiereAt ? new Date(premiereAt).getTime() : 0
      setProject(previous => ({ ...previous, scenes: [...previous.scenes, entry], ...(cue > Date.now() ? { scheduled: { at: cue, scene: entry.id } } : { active: entry.id }) }))
      setModal(null); setPremiereMedia(null); navigate('studio'); setMode('program')
      notify(cue > Date.now() ? 'Premiere cued. Keep the studio open for playback.' : 'Premiere playing on the program feed.')
    } catch (error) { notify(errorText(error), true) }
  }
  useEffect(() => {
    if (!project.scheduled) return
    const { at, scene: key } = project.scheduled
    const timer = setInterval(() => {
      if (Date.now() < at) return
      const show = latest.current.scenes.find(item => item.id === key)
      if (!show) { change({ scheduled: null }); return }
      if (show.sources.some(item => connected.has(item.id))) {
        change({ active: show.id, scheduled: null })
        notify('Scheduled premiere started on the program feed.')
      }
    }, 500)
    return () => clearInterval(timer)
  }, [project.scheduled, connected])

  async function inspectObs() {
    const info = await (await request('/api/obs/status')).json()
    setObs(info)
    return info
  }
  async function startCamera() {
    if (outputRoom.current) return
    const room = await hostRoom(engine.current, {
      closed: () => { outputRoom.current = null },
      error: error => notify(errorText(error), true),
    }, { program: true })
    outputRoom.current = room
    try {
      setObs(await (await request('/api/obs/camera', json(room.programAccess()))).json())
      notify('OBS Virtual Camera is running. Select it in your video application.')
    } catch (error) {
      room.close()
      await inspectObs().catch(() => {})
      throw error
    }
  }
  async function stopCamera() {
    setObs(await (await request('/api/obs/camera', { method: 'DELETE' })).json())
    outputRoom.current?.close()
    notify('Virtual camera stopped.')
  }

  async function toggleLinuxCamera() {
    if (linuxStop.current) { setLinuxState('stopping'); linuxStop.current(); return }
    setLinuxState('starting')
    try {
      linuxStop.current = await startLinuxCamera(engine.current, state => {
        setLinuxState(state)
        if (state === 'idle') linuxStop.current = null
      }, message => notify(message, true))
    } catch (error) {
      setLinuxState('idle')
      throw error
    }
  }

  function captureExtension(kind, projector) {
    const item = source(kind, projector?.name || sourceNames[kind])
    item.obsName = projector?.name
    return attach(item, selectedScene.id, false)
  }

  const audio = program.sources.filter(item => ['mic', 'screen', 'game', 'obs', 'camera', 'video', 'guest'].includes(item.kind))
  const sceneChoose = item => <button className={'scene-row ' + (selectedScene.id === item.id ? 'current' : '')} key={item.id}
    onClick={() => updateSceneSelection(item)} aria-pressed={selectedScene.id === item.id}><Clapperboard size={16}/><span>{item.name}</span>{program.id === item.id && <i className="scene-dot"/>}</button>

  return <div className="application">
    <header className="topbar">
      <div className="brand"><Mark/><span>Signal Foundry</span><span className="edition">STUDIO</span></div>
      <div className="top-divider"/>
      <button className="project-name quiet" onClick={() => { setName(project.name); setModal('project') }}><PanelTop size={16}/><span>{project.name || 'Untitled broadcast'}</span><ChevronDown size={14}/></button>
      <div className="top-spacer"/>
      <div className="header-state"><span className={service ? 'dot green' : 'dot amber'}/><span>{service ? (service.local ? 'Local workspace' : 'Self-hosted workspace') : 'Browser workspace'}</span></div>
      <IconButton icon={Settings} label="Studio settings" onClick={() => navigate('settings')}/>
    </header>
    <aside className="rail" aria-label="Workspace navigation">
      {Object.entries(pages).map(([key, item]) => <button key={key} className={tab === key ? 'rail-active' : ''} onClick={() => navigate(key)} disabled={projectTransfer === 'importing'} aria-current={tab === key ? 'page' : undefined} title={item.label}><item.icon size={21}/><span>{item.label}</span></button>)}
      <div className="rail-bottom"><Activity size={17}/><span>v0.2</span></div>
    </aside>
    <main className="workspace">
      <div className="workspace-title"><div><h1>{tab === 'studio' ? 'Production studio' : pages[tab].label}</h1><p>{pages[tab].info}</p></div>
        {tab === 'studio' && <button onClick={() => navigate('guests')}><Users size={16}/> Invite guests{guests.length > 0 && <span className="chip">{guests.length}</span>}</button>}
      </div>
      <div className="studio-grid" hidden={tab !== 'studio'}>
        <div className="stack studio-left">
          <Panel title="Scenes" icon={Layers3} action={<div className="row tight"><IconButton icon={Plus} label="Add scene" onClick={() => { setName(''); setModal('scene') }}/><div className="menu-anchor">
            <IconButton icon={Ellipsis} label="Scene actions" onClick={() => setShowMenu(!showMenu)} aria-expanded={showMenu}/>
            {showMenu && <div className="popup-menu"><button onClick={() => { setName(selectedScene.name); setModal('rename'); setShowMenu(false) }}>Rename scene</button><button onClick={duplicateScene}>Duplicate scene</button><button disabled={project.scenes.length < 2} onClick={() => { setModal('delete-scene'); setShowMenu(false) }}>Delete scene</button></div>}
          </div></div>}>
            <div className="scene-list">{project.scenes.map(sceneChoose)}</div>
          </Panel>
          <Panel title="Sources" icon={PanelTop} action={<IconButton icon={Plus} label="Add source" onClick={() => setModal('source')}/>}>
            <div className="source-list">
              {selectedScene.sources.length ? [...selectedScene.sources].reverse().map(item => {
                const Icon = sourceIcons[item.kind]
                const inactive = !['slate', 'text'].includes(item.kind) && !connected.has(item.id)
                return <div className={'source-row ' + (layer?.id === item.id ? 'selected-source' : '')} key={item.id}>
                  <button className="source-name" onClick={() => setSelectedLayer(item.id)} onDoubleClick={() => { setSelectedLayer(item.id); setModal('layer') }}><GripVertical size={14}/><Icon size={16}/><span title={item.name}>{item.name}</span>{inactive && <span className="dot amber" title="Disconnected"/>}</button>
                  <IconButton icon={item.visible ? Eye : EyeOff} label={(item.visible ? 'Hide ' : 'Show ') + item.name} onClick={() => changeLayer(item.id, { visible: !item.visible })}/>
                </div>
              }) : <div className="empty"><Monitor size={22}/><strong>No sources</strong><span>Add a camera, screen, or media.</span></div>}
            </div>
            <div className="source-toolbar"><IconButton icon={SlidersHorizontal} label="Source properties" disabled={!layer} onClick={() => setModal('layer')}/>
              <IconButton icon={ArrowUp} label="Raise source" disabled={!layer} onClick={() => changeScene(selectedScene.id, item => ({ ...item, sources: move(item.sources, item.sources.findIndex(entry => entry.id === layer.id), 1) }))}/>
              <IconButton icon={ArrowDown} label="Lower source" disabled={!layer} onClick={() => changeScene(selectedScene.id, item => ({ ...item, sources: move(item.sources, item.sources.findIndex(entry => entry.id === layer.id), -1) }))}/>
              <IconButton icon={Trash2} label="Remove source" disabled={!layer} onClick={() => { disconnectSource(layer); changeScene(selectedScene.id, current => ({ ...current, sources: current.sources.filter(item => item.id !== layer.id) })); setSelectedLayer(null) }}/>
            </div>
          </Panel>
        </div>
        <div className="stack studio-center">
          <Panel title="Monitor" icon={Monitor} className="monitor-panel" action={<div className="tabs small monitor-tabs"><button className={mode === 'program' ? 'selected' : ''} onClick={() => { setMode('program'); setSelectedLayer(null) }}>Program</button><button className={mode === 'preview' ? 'selected' : ''} onClick={() => { setMode('preview'); setStaged(project.active); setSelectedLayer(null) }}>Preview</button></div>}>
            <div className={'monitor-frame ' + (mode === 'preview' ? 'previewing' : '')} style={{ '--aspect': project.width + '/' + project.height }}>
              <canvas ref={canvas} aria-label="Program feed" hidden={mode === 'preview'}/>
              <canvas ref={draftCanvas} aria-label="Preview feed" hidden={mode !== 'preview'}/>
              <div className="monitor-badge"><span className={'dot ' + (mode === 'preview' ? 'amber' : liveState === 'live' || recordState === 'recording' ? 'red' : 'purple')}/>{mode === 'preview' ? 'PREVIEW' : 'PROGRAM'}</div>
              <IconButton icon={Maximize2} label="Fullscreen monitor" onClick={event => event.currentTarget.parentElement.requestFullscreen?.().catch(error => notify(errorText(error), true))}/>
            </div>
            <div className="monitor-footer"><div className="row tight"><span className="dot purple"/><strong>{(mode === 'preview' ? selectedScene : program).name}</strong></div>
              {mode === 'preview' ? <button className="active-button" onClick={take}><ArrowLeftRight size={15}/> Take to program</button> : <div className="monitor-stats mono"><span>{project.width}×{project.height}</span><span>{project.fps} FPS</span></div>}
            </div>
          </Panel>
          <Panel title="Audio mixer" icon={AudioLines} action={<button className="quiet" onClick={() => { if (project.active !== selectedScene.id) { setMode('program'); setSelectedLayer(null) }; attach(source('mic'), program.id, false) }}><Plus size={15}/> Add mic</button>}>
            <div className="mixer">
              {audio.length ? audio.map(item => <div className="mixer-channel" key={item.id}>
                <div className="mixer-title"><Mic size={16}/><strong>{item.name}</strong><span>{connected.has(item.id) ? 'Input' : 'Disconnected'}</span></div>
                <div className="meter"><div style={{ width: Math.round((levels[item.id] || 0) * 100) + '%' }}/></div>
                <div className="row tight mixer-gain"><IconButton icon={item.muted ? VolumeX : Volume2} label={item.muted ? 'Unmute ' + item.name : 'Mute ' + item.name} onClick={() => changeScene(program.id, current => ({ ...current, sources: current.sources.map(entry => entry.id === item.id ? { ...entry, muted: !entry.muted } : entry) }))}/>
                  <input aria-label={item.name + ' volume'} type="range" min="0" max="1.5" step=".01" value={item.gain} onChange={event => changeScene(program.id, current => ({ ...current, sources: current.sources.map(entry => entry.id === item.id ? { ...entry, gain: Number(event.target.value) } : entry) }))}/>
                  <span className="mono">{Math.round(item.gain * 100)}%</span>
                </div>
              </div>) : <div className="mixer-idle"><div className="mixer-icon"><AudioLines size={21}/></div><div><strong>No audio inputs</strong><p>Add a microphone, guest, or media source to mix audio.</p></div></div>}
            </div>
          </Panel>
        </div>
        <div className="stack studio-right">
          <Panel title="Show controls" icon={Radio}>
            <div className="panel-body controls stack">
              <div className="rec-display"><div><span className={recordState === 'recording' ? 'dot red' : 'dot muted'}/>{recordState === 'recording' ? 'RECORDING' : recordState === 'paused' ? 'PAUSED' : 'RECORD TIMER'}</div><strong>{timecode(seconds)}</strong></div>
              <button className="primary record-button" onClick={toggleRecord} disabled={['starting', 'saving'].includes(recordState)}>
                {recordState === 'idle' || recordState === 'starting' ? <Circle size={16} fill="currentColor"/> : <Square size={15} fill="currentColor"/>}
                {({ idle: 'Start recording', starting: 'Starting…', recording: 'Stop recording', paused: 'Stop recording', saving: 'Saving…' })[recordState]}
              </button>
              {['recording', 'paused'].includes(recordState) && <button onClick={pauseRecord}>{recordState === 'paused' ? <Play size={16}/> : <Pause size={16}/>} {recordState === 'paused' ? 'Resume recording' : 'Pause recording'}</button>}
              <button onClick={() => liveState === 'idle' ? setModal('live') : liveStop.current?.()} disabled={liveState === 'connecting' && !liveStop.current}><Radio size={17}/>{liveState === 'live' ? 'End live stream' : liveState === 'connecting' ? 'Cancel connection' : 'Go live'}</button>
              <button className="quiet marker-button" onClick={mark}><Bookmark size={17}/> Add highlight marker{markerCount > 0 && <span className="chip">{markerCount}</span>}</button>
              {project.scheduled && <div className="premiere-status"><Flag size={16}/><span>Premiere at {new Date(project.scheduled.at).toLocaleString()}</span><IconButton icon={X} label="Cancel scheduled premiere" onClick={() => change({ scheduled: null })}/></div>}
            </div>
          </Panel>
          <Panel title="Audience" icon={MessageCircle} action={<IconButton icon={ArrowRight} label="Open audience workspace" onClick={() => navigate('audience')}/>}>
            <AudienceQueue events={events} pin={pin} setPin={setPin} listen={listen} compact/>
            <div className="panel-foot"><button className="quiet" onClick={() => navigate('audience')}>Manage audience <ArrowRight size={15}/></button></div>
          </Panel>
        </div>
      </div>
      {editorOpen && <div hidden={tab !== 'editor'}><EditorPage visible={tab === 'editor'} recordings={recents} pick={setChosen} chosen={chosen} ready={auth?.connections || []} settings={() => navigate('settings')} notify={notify} refresh={refreshLibrary} premiere={cuePremiere} service={service}/></div>}
      {tab === 'guests' && <GuestsPage room={room} guests={guests.map(guest => ({ ...guest, onStage: program.sources.some(item => item.id === guest.id) }))} host={openRoom} invite={url => room.invite(url)} take={toggleGuest} remove={key => room.remove(key)} close={() => room.close()} report={notify}/>}
      {tab === 'audience' && <AudiencePage events={events} pin={pin} setPin={setPin} listen={listen} notify={notify} refresh={refreshAudience} paymentLink={support.paymentLink} stripe={support.stripe} sandbox={service?.local} twitch={support.twitch} connected={Boolean(youtube)} connect={(chatId, token) => setYouTube({ chatId, token })} disconnect={() => setYouTube(null)}/>}
      {tab === 'extensions' && <ExtensionsPage status={obs} inspect={inspectObs} changeStatus={setObs} startCamera={startCamera} stopCamera={stopCamera} capture={captureExtension} notify={notify} local={service?.local} sceneName={selectedScene.name} linuxCamera={service?.v4l2} linuxState={linuxState} toggleLinuxCamera={toggleLinuxCamera}/>}
      {tab === 'settings' && <SettingsPage project={project} change={change} service={service} auth={auth} refresh={async () => { await refresh(); refreshAi(); refreshAudience() }} refreshAi={refreshAi} notify={notify} importProject={importProject} exportProject={exportProject} exportSettings={() => saveFile(new Blob([JSON.stringify(project, null, 2)], { type: 'application/json' }), 'signal-project.json')} projectTransfer={projectTransfer} busyOutputs={busyOutputs}/>}
    </main>
    <footer className="statusbar"><span><span className={'dot ' + (liveState === 'live' || recordState === 'recording' ? 'red' : 'green')}/>{liveState === 'live' ? 'Broadcasting' : recordState === 'recording' ? 'Recording' : 'Studio ready'}</span><span><span className="mono">{project.width}×{project.height} · {project.fps} FPS</span><i/> AGPL-3.0</span></footer>
    <input ref={filePicker} hidden type="file" onChange={event => {
      const file = event.target.files?.[0]
      const pending = pendingFile.current
      if (file && pending) attach(pending.item, pending.key, pending.existing, file)
      event.target.value = ''
    }}/>
    {toast && <div className={'toast ' + (toast.error ? 'toast-error' : '')} role={toast.error ? 'alert' : 'status'}>{toast.error ? <Activity size={17}/> : <Check size={17}/>}<span>{toast.message}</span><IconButton icon={X} label="Dismiss message" onClick={() => setToast(null)}/></div>}
    {['scene', 'project', 'rename'].includes(modal) && <Modal title={{ scene: 'Add scene', project: 'Show name', rename: 'Rename scene' }[modal]} onClose={() => setModal(null)}>
      <form className="stack" onSubmit={modal === 'scene' ? addScene : event => {
        event.preventDefault()
        if (modal === 'project') change({ name: name.trim() || 'Untitled broadcast' })
        else changeScene(selectedScene.id, item => ({ ...item, name: name.trim() || item.name }))
        setModal(null)
      }}><Field label="Name"><input autoFocus required maxLength={120} value={name} onChange={event => setName(event.target.value)} placeholder={modal === 'scene' ? 'e.g. Interview' : 'Show name'}/></Field><div className="row right"><button type="button" onClick={() => setModal(null)}>Cancel</button><button className="primary">{modal === 'scene' ? 'Add scene' : 'Save name'}</button></div></form>
    </Modal>}
    {modal === 'delete-scene' && <Modal title="Delete this scene?" onClose={() => setModal(null)}><p>{selectedScene.name} and its source settings will be removed.</p><div className="row right"><button onClick={() => setModal(null)}>Cancel</button><button className="danger" onClick={removeScene}>Delete scene</button></div></Modal>}
    {modal === 'source' && <Modal title="Add a source" onClose={() => setModal(null)}>
      <div className="source-grid">{Object.entries(sourceNames).filter(([key]) => key !== 'guest').map(([key, label]) => { const Icon = sourceIcons[key]; return <button key={key} onClick={() => addSource(key)}><Icon size={22}/>{label}</button> })}</div>
    </Modal>}
    {modal === 'screens' && <Modal title="Choose a screen or window" wide onClose={() => setModal(null)}><div className="screen-grid">{desktopScreens.map(item => <button key={item.id} onClick={async () => {
      if (await window.signalDesktop.selectScreen(item.id)) attach(screenSource.item, screenSource.key, screenSource.existing, null, true)
    }}>{item.image && <img src={item.image} alt=""/>}<span>{item.name}</span></button>)}</div></Modal>}
    {modal === 'layer' && layer && <Modal title="Source properties" onClose={() => setModal(null)}>
      <div className="stack"><Field label="Name"><input value={layer.name} onChange={event => changeLayer(layer.id, { name: event.target.value })}/></Field>
        {['text', 'slate'].includes(layer.kind) && <Field label="Text"><input value={layer.text} onChange={event => changeLayer(layer.id, { text: event.target.value })}/></Field>}
        {layer.kind === 'slate' && <Field label="Artwork"><select value={layer.artwork === featuredSlateArtwork ? featuredSlateArtwork : ''} onChange={event => changeLayer(layer.id, { artwork: event.target.value })}><option value="">Signal Foundry gradient</option><option value={featuredSlateArtwork}>Danks and Jesse ON FIRE</option></select></Field>}
        {layer.kind === 'text' && <div className="trim-grid"><Field label="Font size"><input type="number" min="10" max="400" value={layer.size} onChange={event => changeLayer(layer.id, { size: Number(event.target.value) })}/></Field><Field label="Text color"><input type="color" value={layer.color} onChange={event => changeLayer(layer.id, { color: event.target.value })}/></Field></div>}
        {layer.kind !== 'mic' && <div className="transform-grid">{Object.entries({ x: 'X %', y: 'Y %', width: 'Width %', height: 'Height %' }).map(([key, label]) => <Field key={key} label={label}><input type="number" min={['x', 'y'].includes(key) ? -100 : 1} max="200" value={layer[key]} onChange={event => changeLayer(layer.id, { [key]: Number(event.target.value) })}/></Field>)}</div>}
        {!['mic', 'text', 'slate'].includes(layer.kind) && <div className="trim-grid"><Field label="Fit"><select value={layer.fit} onChange={event => changeLayer(layer.id, { fit: event.target.value })}><option value="contain">Contain</option><option value="cover">Fill</option></select></Field><Field label="Color filter"><select value={layer.filter} onChange={event => changeLayer(layer.id, { filter: event.target.value })}><option value="none">None</option><option value="grayscale(1)">Greyscale</option><option value="sepia(1)">Sepia</option><option value="contrast(1.3)">Contrast</option></select></Field></div>}
        {['mic', 'screen', 'game', 'obs', 'camera', 'video', 'guest'].includes(layer.kind) && <Field label="Audio processing"><select value={layer.audioFilter} onChange={event => changeLayer(layer.id, { audioFilter: event.target.value })}><option value="none">Standard</option><option value="voice">Voice · low-cut and compression</option></select></Field>}
        {!['text', 'slate', 'guest'].includes(layer.kind) && <button onClick={() => addSource(layer.kind, layer)}>{connected.has(layer.id) ? 'Replace source connection' : 'Reconnect source'}</button>}
        <div className="row right"><button className="primary" onClick={() => setModal(null)}>Done</button></div>
      </div>
    </Modal>}
    {modal === 'live' && <Modal title="Go live" onClose={() => setModal(null)}><form className="stack" onSubmit={goLive}>
      <p className="subtle">The program feed is sent to the RTMP or RTMPS destination you enter.</p>
      {!service?.ffmpeg && <p className="inline-error">FFmpeg is required on the studio service before you can go live.</p>}
      <Field label="RTMP destination and stream key"><input required type="password" autoComplete="off" placeholder="rtmps://ingest.example.com/live/KEY" value={liveURL} onChange={event => setLiveURL(event.target.value)}/></Field>
      <div className="row right"><button type="button" onClick={() => setModal(null)}>Cancel</button><button className="primary" disabled={!service?.ffmpeg}><Radio size={16}/> Start stream</button></div>
    </form></Modal>}
    {modal === 'premiere' && <Modal title="Premiere a video" onClose={() => setModal(null)}><form className="stack" onSubmit={preparePremiere}>
      <p>Play {premiereMedia.label} on the program feed. Leave the time empty to play immediately.</p>
      <Field label="Local premiere time (optional)"><input type="datetime-local" value={premiereAt} onChange={event => setPremiereAt(event.target.value)}/></Field>
      <div className="row right"><button type="button" onClick={() => setModal(null)}>Cancel</button><button className="primary"><Play size={16}/> {premiereAt ? 'Schedule cue' : 'Play in studio'}</button></div>
    </form></Modal>}
  </div>
}

createRoot(document.getElementById('root')).render(location.pathname === '/guest' ? <GuestPage/> : location.pathname === '/program-feed' ? <ProgramFeed/> : location.pathname === '/stripe-test-return' ? <StripeTestReturn/> : <StudioApp/>)
