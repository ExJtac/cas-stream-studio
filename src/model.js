export const id = () => crypto.randomUUID()
export const featuredSlateArtwork = 'danks-and-jesse-on-fire'
export const hasLocalMedia = layer => layer.kind === 'image' || layer.kind === 'video'
export const mediaSources = project => project.scenes.flatMap(scene => scene.sources.filter(hasLocalMedia))
export const assetKey = layer => layer.assetKey || layer.id

export const sourceNames = {
  screen: 'Screen share', game: 'Game window', obs: 'OBS source', camera: 'Camera', mic: 'Microphone', image: 'Image',
  video: 'Video', text: 'Text overlay', guest: 'Guest', slate: 'Show slate',
}

export function source(kind, name = sourceNames[kind]) {
  return {
    id: id(), kind, name, visible: true, muted: false, gain: 0.85,
    x: 0, y: 0, width: 100, height: 100, fit: kind === 'camera' ? 'cover' : 'contain',
    text: 'Your title', color: '#ffffff', size: 62, filter: 'none', audioFilter: 'none',
  }
}

export function scene(name, sources = []) {
  return { id: id(), name, sources }
}

export function freshProject() {
  const scenes = [
    scene('Starting Soon', [source('slate')]),
    scene('Main Show'),
    scene('Break', [{ ...source('slate'), text: 'Taking a break' }]),
    scene('Danks Live', [{ ...source('slate'), text: 'Danks Live', artwork: featuredSlateArtwork }]),
  ]
  return { version: 1, name: 'Untitled broadcast', scenes, active: scenes[0].id, width: 1920, height: 1080, fps: 30, bitrate: 8, transition: 'cut' }
}

export function readProject(json) {
  return readProjectSettings(JSON.parse(json))
}

export function readProjectSettings(data) {
  const modes = new Set(Object.keys(sourceNames))
  if (!data || data.version !== 1 || !Array.isArray(data.scenes) || !data.scenes.length)
    throw new Error('Choose a Signal Foundry project file.')
  const seen = new Set()
  const scenes = data.scenes.map(item => {
    if (!item || typeof item.id !== 'string' || seen.has(item.id) || !Array.isArray(item.sources))
      throw new Error('A scene is missing its identity or sources.')
    seen.add(item.id)
    return { id: item.id, name: String(item.name ?? 'Scene').slice(0, 120), sources: item.sources.map(layer => {
      if (!layer || typeof layer.id !== 'string' || seen.has(layer.id) || !modes.has(layer.kind))
        throw new Error('A source is invalid or appears twice.')
      seen.add(layer.id)
      const next = { ...source(layer.kind), ...layer }
      if (!hasLocalMedia(next) || typeof next.assetKey !== 'string' || !next.assetKey) delete next.assetKey
      for (const field of ['x', 'y', 'width', 'height', 'gain', 'size'])
        if (typeof next[field] !== 'number' || !Number.isFinite(next[field])) throw new Error('A source contains an invalid value.')
      if (next.width < 0 || next.height < 0 || next.size < 0 || next.gain < 0 || next.gain > 1.5)
        throw new Error('A source has an invalid size or volume.')
      return {
        ...next, name: String(next.name || sourceNames[next.kind]).slice(0, 120),
        text: String(next.text || '').slice(0, 1000), visible: next.visible !== false, muted: next.muted === true,
      }
    }) }
  })
  const fallback = freshProject()
  return {
    ...fallback, ...data, scenes, name: String(data.name ?? fallback.name).slice(0, 120),
    active: scenes.some(entry => entry.id === data.active) ? data.active : scenes[0].id,
    width: [1280, 1920, 2560, 3840, 1080].includes(data.width) ? data.width : 1920,
    height: [720, 1080, 1440, 2160, 1920].includes(data.height) ? data.height : 1080,
    fps: [24, 25, 30, 50, 60].includes(data.fps) ? data.fps : 30,
    bitrate: Number.isFinite(data.bitrate) ? Math.max(1, Math.min(60, data.bitrate)) : 8,
    transition: data.transition === 'fade' ? 'fade' : 'cut',
    ...(data.scheduled ? { scheduled: Number.isFinite(data.scheduled.at) && scenes.some(item => item.id === data.scheduled.scene) ? { at: data.scheduled.at, scene: data.scheduled.scene } : null } : {}),

  }
}

export function loadProject() {
  try { return readProject(localStorage.getItem('signal-project')) } catch { return freshProject() }
}

export function saveProject(project) {
  localStorage.setItem('signal-project', JSON.stringify(project))
}

export function timecode(seconds = 0) {
  return [Math.floor(seconds / 3600), Math.floor(seconds / 60) % 60, Math.floor(seconds) % 60]
    .map(value => String(value).padStart(2, '0')).join(':')
}

export function saveFile(blob, name) {
  const url = URL.createObjectURL(blob)
  const anchor = Object.assign(document.createElement('a'), { href: url, download: name })
  anchor.click()
  setTimeout(() => URL.revokeObjectURL(url), 60_000)
}

export function errorText(error) {
  if (error?.name === 'NotAllowedError') return 'Capture permission was declined or the selection was canceled.'
  if (error?.name === 'NotReadableError') return 'The selected device could not be opened. Check system permissions and other apps.'
  return error?.message || 'The operation could not be completed.'
}

export async function request(path, options) {
  const headers = new Headers(options?.headers)
  const token = sessionStorage.getItem('signal-admin')
  if (token && path.startsWith('/api/')) headers.set('Authorization', 'Bearer ' + token)
  const response = await fetch(path, { ...options, headers })
  if (!response.ok) {
    const detail = await response.json().catch(() => ({}))
    throw new Error(detail.error || `Studio service returned ${response.status}.`)
  }
  return response
}

export function json(value, method = 'POST') {
  return { method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(value) }
}
