import creatorArtwork from './assets/danks-and-jesse-on-fire.webp'
import { featuredSlateArtwork } from './model.js'

const theme = { ink: '#eae5ff', purple: '#a482ff' }
const MIME = ['video/webm;codecs=vp8,opus', 'video/webm;codecs=vp9,opus', 'video/webm', 'video/mp4']
let creatorImage

function fit(context, media, x, y, w, h, mode) {
  const mw = media.videoWidth || media.naturalWidth
  const mh = media.videoHeight || media.naturalHeight
  if (!mw || !mh || (media instanceof HTMLVideoElement && media.readyState < 2)) return
  const scale = (mode === 'cover' ? Math.max : Math.min)(w / mw, h / mh)
  const dw = mw * scale
  const dh = mh * scale
  context.save()
  context.beginPath()
  context.rect(x, y, w, h)
  context.clip()
  context.drawImage(media, x + (w - dw) / 2, y + (h - dh) / 2, dw, dh)
  context.restore()
}

function drawFeaturedSlate(g, w, h, title) {
  const tall = h > w
  const left = w * 0.09
  const titleWidth = w * (tall ? 0.82 : 0.3)
  g.fillStyle = '#12101d'
  g.fillRect(0, 0, w, h)
  if (tall) {
    const cropWidth = creatorImage.naturalWidth * 0.63
    const imageHeight = creatorImage.naturalHeight * w / cropWidth
    const artworkTop = h * 0.34
    const artworkBottom = artworkTop + imageHeight
    g.drawImage(creatorImage, creatorImage.naturalWidth - cropWidth, 0, cropWidth, creatorImage.naturalHeight, 0, artworkTop, w, imageHeight)
    const fade = g.createLinearGradient(0, artworkBottom - imageHeight * 0.19, 0, artworkBottom)
    fade.addColorStop(0, '#12101d00')
    fade.addColorStop(1, '#12101d')
    g.fillStyle = fade
    g.fillRect(0, artworkBottom - imageHeight * 0.19, w, imageHeight * 0.19)
  } else fit(g, creatorImage, 0, 0, w, h, 'contain')
  g.textAlign = 'left'
  g.fillStyle = '#ffbd8e'
  g.font = `600 ${Math.min(w * (tall ? 0.034 : 0.02), h * 0.036)}px monospace`
  g.fillText('SIGNAL FOUNDRY', left, h * (tall ? 0.14 : 0.33), titleWidth)
  g.fillStyle = '#f9f3ff'
  g.font = `800 ${Math.min(w * (tall ? 0.14 : 0.074), h * 0.16)}px system-ui, sans-serif`
  g.fillText(title, left, h * (tall ? 0.235 : 0.52), titleWidth)
  g.fillStyle = '#e2d7ec'
  g.font = `700 ${Math.min(w * (tall ? 0.042 : 0.026), h * 0.047)}px system-ui, sans-serif`
  g.fillText('WITH JESSE ON FIRE', left, h * (tall ? 0.295 : 0.61), titleWidth)
}

function slate(g, x, y, w, h, { text: title, artwork }) {
  g.save()
  g.translate(x, y)
  g.beginPath()
  g.rect(0, 0, w, h)
  g.clip()
  if (artwork === featuredSlateArtwork) {
    creatorImage ??= Object.assign(new Image(), { src: creatorArtwork })
    if (creatorImage.naturalWidth) {
      drawFeaturedSlate(g, w, h, title)
      g.restore()
      return
    }
  }
  const gradient = g.createRadialGradient(w * 0.55, h * 0.85, 0, w * 0.55, h * 0.7, w * 0.7)
  gradient.addColorStop(0, '#6337b8')
  gradient.addColorStop(0.44, '#2d1a60')
  gradient.addColorStop(1, '#0c0b1d')
  g.fillStyle = gradient
  g.fillRect(0, 0, w, h)
  g.strokeStyle = '#9d7ee627'
  g.lineWidth = Math.max(1, w / 1400)
  for (let i = 1; i < 13; i++) {
    g.beginPath()
    g.ellipse(w * 0.56, h * 1.07, w * (0.07 + i * 0.064), h * (0.17 + i * 0.049), -0.28, 0, 2 * Math.PI)
    g.stroke()
  }
  g.fillStyle = '#ad96e236'
  for (let i = 0; i < 31; i++) for (let j = 0; j < 15; j++) {
    g.fillRect(w * (i + 1) / 32, h * (j + 1) / 16, w / 1100, w / 1100)
  }
  const accent = g.createLinearGradient(w * 0.1, 0, w * 0.7, 0)
  accent.addColorStop(0, '#f7f4ff')
  accent.addColorStop(1, '#b59cf9')
  g.fillStyle = accent
  g.textAlign = 'left'
  const size = Math.min(w * 0.12, h * 0.25)
  g.font = `800 ${size}px system-ui, sans-serif`
  const lines = title === 'Your title' ? ['Starting', 'soon.'] : [title]
  lines.forEach((line, i) => g.fillText(line, w * 0.105, h * (0.51 + i * 0.23), w * 0.8))
  g.fillStyle = theme.ink
  g.font = `600 ${Math.min(w * 0.014, h * 0.035)}px monospace`
  g.fillText('◈  SIGNAL FOUNDRY', w * 0.107, h * 0.24)
  g.restore()
}

export class StudioEngine {
  constructor(canvas, onSourceEnded, visualOnly = false) {
    this.canvas = canvas
    this.g = canvas.getContext('2d', { alpha: false })
    this.media = new Map()
    this.returns = new Map()
    this.onSourceEnded = onSourceEnded
    this.visualOnly = visualOnly
    this.frame = 0
    this.draw = this.draw.bind(this)
    this.animation = requestAnimationFrame(this.draw)
  }

  configure(project, overlay) {
    const next = project.scenes.find(scene => scene.id === project.active)
    if (this.scene && next?.id !== this.scene.id && project.transition === 'fade') {
      this.previous = document.createElement('canvas')
      this.previous.width = this.canvas.width
      this.previous.height = this.canvas.height
      this.previous.getContext('2d').drawImage(this.canvas, 0, 0)
      this.transitionStart = performance.now()
    }
    this.project = project
    this.scene = next
    this.overlay = overlay
    if (!this.visualOnly) this.syncAudio()
  }

  async unlock() {
    if (!this.audio || this.audio.state === 'closed') {
      this.audio = new AudioContext()
      this.mix = this.audio.createMediaStreamDestination()
      this.silence = this.audio.createConstantSource()
      this.silence.offset.value = 0
      this.silence.connect(this.mix)
      this.silence.start()
      for (const current of this.media.values()) this.attachAudio(current)
    }
    await this.audio.resume()
    this.syncAudio(true)
  }

  attachAudio(current) {
    if (!this.audio || current.gain) return
    if (current.stream?.getAudioTracks().length)
      current.node = this.audio.createMediaStreamSource(current.stream)
    else if (!current.stream && current.element instanceof HTMLVideoElement)
      current.node = this.audio.createMediaElementSource(current.element)
    else return
    current.highpass = this.audio.createBiquadFilter()
    current.highpass.type = 'highpass'
    current.compressor = this.audio.createDynamicsCompressor()
    current.compressor.attack.value = 0.004
    current.compressor.release.value = 0.18
    current.gain = this.audio.createGain()
    current.analyser = this.audio.createAnalyser()
    current.analyser.fftSize = 256
    current.samples = new Float32Array(256)
    current.node.connect(current.highpass).connect(current.compressor).connect(current.gain)
    current.gain.connect(current.analyser).connect(this.mix)
    for (const [guest, output] of this.returns) if (guest !== current.key) current.gain.connect(output)
  }

  syncAudio(retryPlayback = false) {
    const active = new Map(this.scene?.sources.map(layer => [layer.id, layer]))
    for (const [key, current] of this.media) {
      const layer = active.get(key)
      if (current.gain) {
        current.gain.gain.setTargetAtTime(layer?.visible && !layer.muted ? layer.gain : 0, this.audio.currentTime, 0.012)
        current.highpass.frequency.value = layer?.audioFilter === 'voice' ? 86 : 5
        current.compressor.threshold.value = layer?.audioFilter === 'voice' ? -23 : -1
        current.compressor.ratio.value = layer?.audioFilter === 'voice' ? 4 : 1
      }
      if (current.file && current.element instanceof HTMLVideoElement) {
        const visible = Boolean(layer?.visible)
        if (visible && (!current.active || retryPlayback && current.element.paused && !current.element.ended)) {
          if (!current.active && layer.playOnce) current.element.currentTime = 0
          current.element.play().catch(() => {})
        } else if (!visible && current.active) current.element.pause()
        current.active = visible
      }
    }
  }

  async connect(layer, stream, file) {
    const current = { stream, file, key: layer.id }
    if (stream && (stream.getVideoTracks().length || layer.kind === 'guest') || file && layer.kind === 'video') {
      current.element = document.createElement('video')
      current.element.playsInline = true
      current.element.autoplay = Boolean(stream)
      current.element.loop = Boolean(file && !layer.playOnce)
      current.element.muted = Boolean(stream)
      if (stream) current.element.srcObject = stream
      else current.element.src = current.url = URL.createObjectURL(file)
    }
    if (file && layer.kind === 'image') {
      current.element = new Image()
      current.element.src = current.url = URL.createObjectURL(file)
      try { await current.element.decode() } catch (error) { URL.revokeObjectURL(current.url); throw error }
    }
    this.disconnect(layer.id)
    this.media.set(layer.id, current)
    this.attachAudio(current)
    if (stream && current.element) current.element.play().catch(() => {})
    if (stream && layer.kind !== 'guest') {
      stream.getTracks().forEach(track => track.addEventListener('ended', () => {
        if (this.media.get(layer.id) === current) {
          this.disconnect(layer.id)
          this.onSourceEnded(layer)
        }
      }, { once: true }))
    }
    this.syncAudio()
  }

  disconnect(key) {
    const current = this.media.get(key)
    if (!current) return
    this.media.delete(key)
    current.stream?.getTracks().forEach(track => track.stop())
    current.node?.disconnect()
    current.highpass?.disconnect()
    current.compressor?.disconnect()
    current.gain?.disconnect()
    current.analyser?.disconnect()
    if (current.element instanceof HTMLVideoElement) {
      current.element.pause()
      current.element.srcObject = null
      current.element.removeAttribute('src')
      current.element.load()
    }
    if (current.url) URL.revokeObjectURL(current.url)
  }

  levels() {
    return Object.fromEntries([...this.media].filter(([, current]) => current.analyser).map(([key, current]) => {
      current.analyser.getFloatTimeDomainData(current.samples)
      const rms = Math.sqrt(current.samples.reduce((sum, sample) => sum + sample ** 2, 0) / current.samples.length)
      return [key, Math.max(0, Math.min(1, (20 * Math.log10(rms || 1e-6) + 60) / 60))]
    }))
  }

  draw(now) {
    this.animation = requestAnimationFrame(this.draw)
    if (!this.project || now - this.frame < 1000 / this.project.fps - 2) return
    this.frame = now
    const { canvas, g, project } = this
    if (canvas.width !== project.width) canvas.width = project.width
    if (canvas.height !== project.height) canvas.height = project.height
    const { width, height } = canvas
    g.fillStyle = '#100f1b'
    g.fillRect(0, 0, width, height)
    for (const layer of this.scene?.sources || []) {
      if (!layer.visible || layer.kind === 'mic') continue
      const x = layer.x * width / 100
      const y = layer.y * height / 100
      const w = layer.width * width / 100
      const h = layer.height * height / 100
      if (layer.kind === 'slate') slate(g, x, y, w, h, layer)
      else if (layer.kind === 'text') {
        g.save()
        g.fillStyle = layer.color
        g.textBaseline = 'middle'
        g.font = `700 ${layer.size * width / 1920}px system-ui`
        g.fillText(layer.text, x + w * 0.05, y + h * 0.5, w * 0.9)
        g.restore()
      } else {
        const media = this.media.get(layer.id)?.element
        if (!media) continue
        g.filter = ['grayscale(1)', 'sepia(1)', 'contrast(1.3)'].includes(layer.filter) ? layer.filter : 'none'
        fit(g, media, x, y, w, h, layer.fit)
        g.filter = 'none'
      }
    }
    if (this.previous) {
      const alpha = Math.max(0, 1 - (now - this.transitionStart) / 380)
      if (alpha) {
        g.globalAlpha = alpha
        g.drawImage(this.previous, 0, 0, width, height)
        g.globalAlpha = 1
      } else this.previous = null
    }
    if (this.overlay) {
      const cardW = width * 0.87
      const cardH = height * 0.15
      const x = width * 0.065
      const y = height * 0.79
      g.fillStyle = '#1b142deb'
      g.beginPath()
      g.roundRect(x, y, cardW, cardH, height * 0.018)
      g.fill()
      g.fillStyle = theme.purple
      g.fillRect(x, y + cardH * 0.13, width * 0.004, cardH * 0.74)
      g.fillStyle = '#cfb9ff'
      g.font = `700 ${height * 0.032}px system-ui`
      g.fillText([this.overlay.author, this.overlay.amount].filter(Boolean).join('  ·  '), x + width * 0.026, y + cardH * 0.38, cardW * 0.92)
      g.fillStyle = '#ffffff'
      g.font = `500 ${height * 0.032}px system-ui`
      g.fillText(this.overlay.message, x + width * 0.026, y + cardH * 0.75, cardW * 0.92)
    }
  }

  async output() {
    await this.unlock()
    const video = this.canvas.captureStream(this.project.fps)
    return new MediaStream([...video.getVideoTracks(), ...this.mix.stream.getAudioTracks().map(track => track.clone())])
  }

  async speak(wav) {
    await this.unlock()
    const buffer = await this.audio.decodeAudioData(wav)
    this.voice?.stop()
    const node = this.audio.createBufferSource()
    this.voice = node
    node.buffer = buffer
    node.connect(this.mix)
    node.connect(this.audio.destination)
    for (const output of this.returns.values()) node.connect(output)
    node.onended = () => {
      if (this.voice === node) this.voice = null
      node.disconnect()
    }
    node.start()
  }

  videoOutput() {
    return this.canvas.captureStream(this.project.fps)
  }

  async guestOutput(guest, audioEnabled = true) {
    if (!audioEnabled) {
      const stream = this.videoOutput()
      return { stream, close: () => stream.getTracks().forEach(track => track.stop()) }
    }
    await this.unlock()
    const audio = this.audio.createMediaStreamDestination()
    this.returns.set(guest, audio)
    this.silence.connect(audio)
    for (const [key, current] of this.media) if (key !== guest) current.gain?.connect(audio)
    const video = this.canvas.captureStream(this.project.fps)
    const stream = new MediaStream([...video.getVideoTracks(), ...audio.stream.getAudioTracks()])
    return { stream, close: () => {
      if (this.returns.get(guest) !== audio) return
      this.returns.delete(guest)
      this.silence.disconnect(audio)
      for (const [key, current] of this.media) if (key !== guest) current.gain?.disconnect(audio)
      stream.getTracks().forEach(track => track.stop())
    } }
  }

  async encoder({ stream, bitrate = this.project.bitrate, webm = false, audio = true } = {}) {
    if (!globalThis.MediaRecorder) throw new Error('Video recording is unavailable in this browser.')
    const mimeType = MIME.find(mime => (!webm || mime.startsWith('video/webm')) && MediaRecorder.isTypeSupported(mime))
    if (webm && !mimeType) throw new Error('Live output needs a browser with WebM encoding, such as Chromium.')
    const owned = stream ?? (audio ? await this.output() : this.videoOutput())
    try {
      return new MediaRecorder(owned, { ...(mimeType ? { mimeType } : {}), videoBitsPerSecond: bitrate * 1_000_000 })
    } catch (error) {
      owned.getTracks().forEach(track => track.stop())
      throw error
    }
  }

  destroy() {
    cancelAnimationFrame(this.animation)
    for (const key of this.media.keys()) this.disconnect(key)
    this.audio?.close()
  }
}

export async function acquire(kind) {
  if (!navigator.mediaDevices) throw new Error('Camera and screen capture need localhost or HTTPS.')
  if (['screen', 'game', 'obs'].includes(kind)) {
    if (!navigator.mediaDevices.getDisplayMedia) throw new Error('Screen and game sharing require a browser with display capture support.')
    return navigator.mediaDevices.getDisplayMedia(kind === 'screen' ? { video: true, audio: true } : { video: { displaySurface: 'window' }, audio: true })
  }
  return navigator.mediaDevices.getUserMedia(kind === 'mic' ? { audio: true } : { video: { width: { ideal: 1920 }, height: { ideal: 1080 } }, audio: false })
}
