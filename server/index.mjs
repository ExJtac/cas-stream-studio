import { createServer } from 'node:http'
import { createReadStream } from 'node:fs'
import { stat } from 'node:fs/promises'
import { randomBytes } from 'node:crypto'
import { extname, join, resolve, sep } from 'node:path'
import { homedir } from 'node:os'
import { fileURLToPath } from 'node:url'
import { WebSocketServer } from 'ws'
import { createAudience } from './audience.mjs'
import { createAi } from './ai.mjs'
import { createChatGPT } from './chatgpt.mjs'
import { body, equal, HttpError, reply } from './http.mjs'
import { cameraOutput, edit, ffmpegReady, liveDemuxer, liveDestinations, liveOutput, liveOutputLimit, streamServices } from './media.mjs'
import { createRooms } from './rooms.mjs'
import { voice } from './voice.mjs'
import { transcribe } from './transcript.mjs'
import { createObs } from './obs.mjs'
import { createStripeTest } from './stripe-test.mjs'

const mime = { '.html': 'text/html; charset=utf-8', '.css': 'text/css', '.js': 'application/javascript', '.json': 'application/json', '.svg': 'image/svg+xml', '.woff2': 'font/woff2', '.png': 'image/png', '.webp': 'image/webp' }
const dist = fileURLToPath(new URL('../dist/', import.meta.url))
const localDomains = new Set(['localhost', '127.0.0.1', '[::1]'])

export async function startStudio({
  host = process.env.STUDIO_HOST || '127.0.0.1',
  port = Number(process.env.STUDIO_PORT || 4173),
  admin = process.env.STUDIO_ADMIN_TOKEN,
  origin = process.env.STUDIO_PUBLIC_ORIGIN,
  directory = process.env.STUDIO_DATA || join(homedir(), '.signal-foundry'),
  iceServers = JSON.parse(process.env.STUDIO_ICE_SERVERS || '[]'),
  v4l2 = process.env.STUDIO_V4L2_CAMERA,
  youtubeFetch, stripeFetch,
} = {}) {
  const local = ['127.0.0.1', '::1', 'localhost'].includes(host) && !origin
  if (!local && (!admin || admin.length < 24 || !origin || new URL(origin).protocol !== 'https:'))
    throw new Error('Remote service requires STUDIO_ADMIN_TOKEN of at least 24 characters and an HTTPS STUDIO_PUBLIC_ORIGIN.')
  const chatgpt = await createChatGPT(directory, local)
  const ai = createAi(chatgpt, { local })
  const audience = createAudience(join(directory, 'audience.jsonl'), {
    stripeSecret: process.env.STUDIO_STRIPE_WEBHOOK_SECRET, paymentLink: process.env.STUDIO_DONATION_LINK || '',
    paymentLinkId: process.env.STUDIO_STRIPE_PAYMENT_LINK_ID, twitchSecret: process.env.STUDIO_TWITCH_WEBHOOK_SECRET, youtubeFetch,
  })
  const stripeTest = createStripeTest(audience.publish, stripeFetch)
  const obs = createObs()
  const rooms = createRooms(iceServers, id => { obs.roomClosed(id).catch(() => {}) })
  const tickets = new Map()
  const relays = new Set()
  let availableOutputs = liveOutputLimit
  const socketServer = new WebSocketServer({ noServer: true, maxPayload: 64 * 1024 })
  const liveServer = new WebSocketServer({ noServer: true, maxPayload: 16 * 1024 ** 2 })
  const peers = new WeakSet()
  const heartbeat = setInterval(() => {
    for (const socket of socketServer.clients) {
      if (peers.has(socket)) { socket.terminate(); continue }
      peers.add(socket)
      socket.ping()
      socket.once('pong', () => peers.delete(socket))
    }
  }, 25_000)
  heartbeat.unref()
  const v4l2Device = local && process.platform === 'linux' && /^\/dev\/video[0-9]+$/.test(v4l2 || '') ? v4l2 : null
  let nativeCamera = false
  let exportsInFlight = 0
  let voicesInFlight = 0
  let transcriptionInFlight = false

  function reserveOutput(item, count) {
    if (availableOutputs < count) throw new HttpError(429, 'The studio has no room for this many outputs. End another output or choose fewer destinations.')
    availableOutputs -= count
    const ticket = randomBytes(24).toString('base64url')
    const timeout = setTimeout(() => {
      tickets.delete(ticket)
      availableOutputs += count
      if (item.camera) nativeCamera = false
    }, 15_000)
    timeout.unref()
    tickets.set(ticket, { ...item, timeout })
    return { ticket }
  }

  function fromStudio(req) {
    const requestOrigin = req.headers.origin
    if (origin) return !requestOrigin || requestOrigin === origin
    try {
      if (!localDomains.has(new URL('http://' + req.headers.host).hostname)) return false
      return !requestOrigin || localDomains.has(new URL(requestOrigin).hostname)
    } catch { return false }
  }

  async function route(req, res) {
    const url = new URL(req.url, 'http://127.0.0.1')
    const path = url.pathname
    const method = req.method
    if (path === '/api/stripe' && method === 'POST') return audience.stripe(req, res)
    if (path === '/api/twitch' && method === 'POST') return audience.twitch(req, res)
    if (!fromStudio(req)) throw new HttpError(403, 'Open CAS Stream Studio from its configured studio address.')
    if (path === '/api/rooms/join' && method === 'POST') {
      const input = await body(req)
      return reply(res, 200, rooms.describe(input.room, input.key))
    }
    if (path.startsWith('/api/')) {
      if (admin && !equal(req.headers.authorization, 'Bearer ' + admin)) throw new HttpError(401, 'Enter the studio access token in Settings.')
      if (path === '/api/status' && method === 'GET') return reply(res, 200, { ffmpeg: await ffmpegReady(), local, auth: Boolean(admin), v4l2: Boolean(v4l2Device), whisper: Boolean(process.env.STUDIO_WHISPER_MODEL), liveOutputLimit, streamServices })
      if (path === '/api/rooms' && method === 'POST') {
        const input = await body(req)
        if (input.program === true && !local) throw new HttpError(403, 'The OBS program relay is available on the local studio host.')
        return reply(res, 201, rooms.create(input.program === true))
      }
      if (path.startsWith('/api/obs/')) {
        if (!local) throw new HttpError(403, 'OBS can be controlled from a local studio.')
        if (path === '/api/obs/status' && method === 'GET') return reply(res, 200, await obs.status())
        if (path === '/api/obs/connect' && method === 'POST') return reply(res, 200, await obs.connect(await body(req)))
        if (path === '/api/obs/connect' && method === 'DELETE') { await obs.disconnect(); return reply(res, 200, { connected: false }) }
        if (path === '/api/obs/input' && method === 'POST') return reply(res, 201, await obs.input(await body(req)))
        if (path === '/api/obs/projector' && method === 'POST') { await obs.projector(await body(req)); return reply(res, 200, { opened: true }) }
        if (path === '/api/obs/camera' && method === 'POST') {
          const input = await body(req)
          const hash = rooms.program(input.room, input.hostKey)
          const url = new URL('/program-feed', `http://127.0.0.1:${server.address().port}`)
          url.hash = hash.toString()
          return reply(res, 200, await obs.start(url.href, input.room))
        }
        if (path === '/api/obs/camera' && method === 'DELETE') return reply(res, 200, await obs.stop())
        throw new HttpError(404, 'OBS operation not found.')
      }
      if (path === '/api/audience' && method === 'GET') return reply(res, 200, await audience.read())
      if (path === '/api/audience/export' && method === 'GET') return reply(res, 200, { events: await audience.export() })
      if (path === '/api/audience' && method === 'POST') return reply(res, 201, await audience.manual(await body(req)))
      if (path === '/api/voice' && method === 'POST') {
        if (voicesInFlight >= 2) throw new HttpError(429, 'The studio voice is busy.')
        voicesInFlight++
        try {
          const audio = await voice(await body(req))
          res.writeHead(200, { 'Content-Type': 'audio/wav', 'Content-Length': audio.length, 'Cache-Control': 'no-store' })
          res.end(audio)
          return
        } finally { voicesInFlight-- }
      }
      if (path === '/api/stripe/test/checkout' && method === 'POST') {
        if (!local) throw new HttpError(403, 'Open a local studio to create a Stripe sandbox checkout.')
        const input = await body(req)
        return reply(res, 201, await stripeTest.start(input.key, `http://${req.headers.host}`))
      }
      if (path === '/api/stripe/test/confirm' && method === 'POST') {
        if (!local) throw new HttpError(403, 'Open the local studio that started this sandbox checkout.')
        return reply(res, 200, await stripeTest.confirm((await body(req)).id))
      }
      if (path === '/api/youtube/discover' && method === 'POST') return reply(res, 200, await audience.discoverYouTube(await body(req)))
      if (path === '/api/youtube/poll' && method === 'POST') return reply(res, 200, await audience.youtube(await body(req)))
      if (path === '/api/ai' && method === 'GET') return reply(res, 200, { connections: ai.connections(), chatgpt: chatgpt.status() })
      if (path === '/api/ai/suggest' && method === 'POST') return reply(res, 200, { clips: await ai.suggest(await body(req)) })
      if (path === '/api/ai/chatgpt/start' && method === 'POST') return reply(res, 200, await chatgpt.start())
      if (path === '/api/ai/chatgpt/models' && method === 'GET') return reply(res, 200, { models: await chatgpt.models() })
      if (path === '/api/ai/chatgpt' && method === 'DELETE') return reply(res, 200, await chatgpt.signOut())
      const provider = path.match(/^\/api\/ai\/([a-z]+)$/)?.[1]
      if (provider && method === 'PUT') { ai.configure(provider, await body(req)); return reply(res, 200, { saved: true }) }
      if (provider && method === 'DELETE') { ai.remove(provider); return reply(res, 200, { removed: true }) }
      if (path === '/api/transcribe' && method === 'POST') {
        if (transcriptionInFlight) throw new HttpError(429, 'A transcription is already running.')
        const provider = url.searchParams.get('provider')
        if (!['local', 'openai'].includes(provider)) throw new HttpError(400, 'Choose a transcription provider.')
        transcriptionInFlight = true
        try {
          return await transcribe(req, res, { model: provider === 'local' && process.env.STUDIO_WHISPER_MODEL, key: provider === 'openai' && ai.transcriptionKey() })
        } finally { transcriptionInFlight = false }
      }
      if (path === '/api/export' && method === 'POST') {
        if (exportsInFlight >= 2) throw new HttpError(429, 'Two exports are already running.')
        exportsInFlight++
        try { return await edit(req, res, url.searchParams) } finally { exportsInFlight-- }
      }
      if (path === '/api/camera/linux' && method === 'POST') {
        if (!v4l2Device || !(await stat(v4l2Device).catch(() => null))?.isCharacterDevice())
          throw new HttpError(503, 'Configure STUDIO_V4L2_CAMERA with an available v4l2loopback camera device.')
        const demuxer = liveDemuxer((await body(req))?.format)
        if (nativeCamera)
          throw new HttpError(409, 'The Linux camera or relay is already in use.')
        const ticket = reserveOutput({ camera: v4l2Device, demuxer }, 1)
        nativeCamera = true
        return reply(res, 200, ticket)
      }
      if (path === '/api/live' && method === 'POST') {
        const input = await body(req)
        const demuxer = liveDemuxer(input?.format)
        const destinations = liveDestinations(input)
        const bitrate = Number(input?.bitrate)
        const settings = { fps: [24, 25, 30, 50, 60].includes(input?.fps) ? input.fps : 30, bitrate: Number.isFinite(bitrate) ? Math.max(1, Math.min(60, bitrate)) : 6 }
        return reply(res, 200, reserveOutput({ destinations, settings, demuxer }, destinations.length))
      }
      throw new HttpError(404, 'Studio endpoint not found.')
    }

    if (!['GET', 'HEAD'].includes(method)) throw new HttpError(405, 'Method not allowed.')
    const relative = decodeURIComponent(path)
    const asset = resolve(dist, '.' + relative)
    if (asset !== resolve(dist) && !asset.startsWith(resolve(dist) + sep)) throw new HttpError(404, 'File not found.')
    const resolved = ['/', '/guest', '/program-feed', '/stripe-test-return'].includes(relative) ? join(dist, 'index.html') : asset
    let file
    try { file = await stat(resolved) } catch { throw new HttpError(404, 'Build the studio with npm run build before starting the server.') }
    if (!file.isFile()) throw new HttpError(404, 'File not found.')
    res.writeHead(200, { 'Content-Type': mime[extname(resolved)] || 'application/octet-stream', 'Content-Length': file.size })
    if (method === 'HEAD') return res.end()
    const stream = createReadStream(resolved)
    stream.once('error', () => res.destroy())
    res.once('close', () => stream.destroy())
    stream.pipe(res)
  }

  const server = createServer((req, res) => {
    res.setHeader('X-Content-Type-Options', 'nosniff')
    res.setHeader('Referrer-Policy', 'no-referrer')
    res.setHeader('Content-Security-Policy', "default-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' blob: data:; media-src 'self' blob:; connect-src 'self' ws: wss:; frame-ancestors 'none'; object-src 'none'; base-uri 'none'")
    route(req, res).catch(error => {
      if (res.headersSent || res.destroyed) return res.destroy()
      reply(res, error.status || 500, { error: error.status ? error.message : 'Studio service could not complete the request.' })
    })
  })
  server.on('upgrade', (req, socket, head) => {
    if (!req.headers.origin || !fromStudio(req)) return socket.destroy()
    const url = new URL(req.url, 'http://127.0.0.1')
    if (url.pathname === '/room-socket' && socketServer.clients.size < 288)
      return socketServer.handleUpgrade(req, socket, head, rooms.attach)
    if (url.pathname === '/live-socket') {
      const ticket = url.searchParams.get('ticket')
      const item = tickets.get(ticket)
      if (!item) return socket.destroy()
      return liveServer.handleUpgrade(req, socket, head, ws => {
        clearTimeout(item.timeout)
        tickets.delete(ticket)
        const release = () => { availableOutputs++ }
        const done = item.camera ? cameraOutput(ws, item.camera, item.demuxer, () => { release(); nativeCamera = false }) : liveOutput(ws, item.destinations, item.settings, item.demuxer, release)
        relays.add(done)
        done.then(() => relays.delete(done))
      })
    }
    socket.destroy()
  })
  await new Promise((ready, reject) => { server.once('error', reject); server.listen(port, host, ready) })
  const address = server.address()
  async function close() {
    clearInterval(heartbeat)
    chatgpt.close()
    socketServer.clients.forEach(ws => ws.terminate())
    liveServer.clients.forEach(ws => ws.terminate())
    for (const item of tickets.values()) clearTimeout(item.timeout)
    tickets.clear()
    const stopped = new Promise((ready, reject) => server.close(error => error ? reject(error) : ready()))
    server.closeAllConnections()
    await Promise.all([obs.close(), stopped, ...relays])
  }
  return { address, close }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const studio = await startStudio()
  console.log(`CAS Stream Studio at http://${studio.address.address}:${studio.address.port}`)
  for (const signal of ['SIGINT', 'SIGTERM']) process.once(signal, () => studio.close().catch(() => { process.exitCode = 1 }))
}
