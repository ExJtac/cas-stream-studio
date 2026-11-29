import { spawn } from 'node:child_process'
import { createReadStream, createWriteStream, existsSync } from 'node:fs'
import { mkdtemp, rm, stat } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pipeline } from 'node:stream/promises'
import { Transform } from 'node:stream'
import { HttpError } from './http.mjs'

function ffmpeg() {
  if (process.env.STUDIO_FFMPEG) return process.env.STUDIO_FFMPEG
  if (process.platform === 'darwin')
    return ['/opt/homebrew/bin/ffmpeg', '/usr/local/bin/ffmpeg'].find(existsSync) || 'ffmpeg'
  return 'ffmpeg'
}

export function launch(args, stdio = ['ignore', 'ignore', 'pipe']) {
  return spawn(ffmpeg(), ['-hide_banner', '-nostdin', '-loglevel', 'error', ...args], { stdio, windowsHide: true })
}

export async function ffmpegReady() {
  return new Promise(resolve => {
    const child = launch(['-version'])
    child.stderr.resume()
    child.once('error', () => resolve(false))
    child.once('close', code => resolve(code === 0))
  })
}

const form = {
  horizontal: [1920, 1080], vertical: [1080, 1920], square: [1080, 1080],
}

export function exportPlan(params) {
  const start = Number(params.get('start') || 0)
  const end = params.get('end') ? Number(params.get('end')) : null
  const shape = params.get('shape') || 'original'
  const crop = Number(params.get('crop') ?? 50)
  if (!Number.isFinite(start) || start < 0 || end !== null && (!Number.isFinite(end) || end <= start))
    throw new HttpError(400, 'Set a valid clip start and end.')
  if (!Object.hasOwn(form, shape) && shape !== 'original') throw new HttpError(400, 'Choose a supported aspect ratio.')
  if (!Number.isFinite(crop) || crop < 0 || crop > 100) throw new HttpError(400, 'Set the crop position from 0 to 100.')
  const args = ['-ss', String(start)]
  if (end !== null) args.push('-t', String(end - start))
  if (form[shape]) {
    const [width, height] = form[shape]
    args.push('-vf', `scale=${width}:${height}:force_original_aspect_ratio=increase,crop=${width}:${height}:(in_w-out_w)*${crop / 100}:(in_h-out_h)/2,setsar=1`)
  } else args.push('-vf', 'scale=trunc(iw/2)*2:trunc(ih/2)*2,setsar=1')
  return args
}

export async function withUpload(req, res, work) {
  const limit = 10 * 1024 ** 3
  if (Number(req.headers['content-length']) > limit) {
    req.resume()
    throw new HttpError(413, 'Video exceeds the 10 GiB upload limit.')
  }
  const dir = await mkdtemp(join(tmpdir(), 'signal-foundry-'))
  const source = join(dir, 'source.media')
  const abort = new AbortController()
  const onClose = () => { if (!res.writableEnded) abort.abort() }
  res.once('close', onClose)
  let size = 0
  try {
    await pipeline(req, new Transform({ transform(chunk, _encoding, callback) {
      size += chunk.length
      callback(size > limit ? new HttpError(413, 'Video exceeds the 10 GiB upload limit.') : null, chunk)
    } }), createWriteStream(source), { signal: abort.signal })
    return await work({ dir, source, signal: abort.signal })
  } finally {
    res.off('close', onClose)
    await rm(dir, { recursive: true, force: true })
  }
}

export function runFFmpeg(args, signal, invalid) {
  return new Promise((resolve, reject) => {
    const worker = launch(args)
    worker.stderr.resume()
    const stop = () => worker.kill('SIGKILL')
    const timeout = setTimeout(stop, 45 * 60_000)
    signal.addEventListener('abort', stop, { once: true })
    if (signal.aborted) stop()
    worker.once('error', error => reject(new HttpError(503, error.code === 'ENOENT' ? 'Install FFmpeg or set STUDIO_FFMPEG.' : 'FFmpeg could not start.')))
    worker.once('close', code => {
      clearTimeout(timeout)
      signal.removeEventListener('abort', stop)
      if (code === 0) resolve()
      else reject(new HttpError(422, invalid))
    })
  })
}

export async function edit(req, res, params) {
  const args = exportPlan(params)
  await withUpload(req, res, async ({ dir, source, signal }) => {
    const output = join(dir, 'clip.mp4')
    await runFFmpeg(['-abort_on', 'empty_output', '-protocol_whitelist', 'file,pipe', '-i', source, ...args, '-map', '0:v:0', '-map', '0:a:0?', '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '20', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-movflags', '+faststart', output], signal, 'FFmpeg could not export this video. Verify the format and clip range.')
    const file = await stat(output)
    if (!file.size) throw new HttpError(422, 'The requested clip contains no media.')
    res.writeHead(200, { 'Content-Type': 'video/mp4', 'Content-Length': file.size, 'Content-Disposition': 'attachment; filename="signal-clip.mp4"' })
    await pipeline(createReadStream(output), res, { signal })
  })
}

export const liveOutputLimit = 4
const liveDemuxers = { webm: 'webm', mp4: 'mov' }
export const streamServices = {
  youtube: { name: 'YouTube', server: 'rtmps://a.rtmps.youtube.com:443/live2', help: 'https://support.google.com/youtube/answer/10364924?hl=en', instructions: 'Copy the stream key from YouTube Live Control Room. For a different ingest, copy its RTMPS server URL too.' },
  kick: { name: 'Kick', help: 'https://help.kick.com/en/articles/7066931-how-to-stream-on-kick-com', instructions: 'In the Kick dashboard, open Channel → Stream URL and Key. Copy both values. Kick output is limited to 1080p and 8 Mbps.', maxBitrate: 8, maxSize: [1920, 1080], cbr: true },
  rumble: { name: 'Rumble', help: 'https://rumble.support/help/how-to-setup-a-livestream', instructions: 'Create a livestream in Rumble, then open Get the Streamer Configuration and copy both values.' },
  twitch: { name: 'Twitch', server: 'rtmp://live.twitch.tv/app', help: 'https://help.twitch.tv/s/article/twitch-stream-key-faq?language=en_US', instructions: 'Copy your primary stream key from the Twitch Creator Dashboard. Use a different ingest server if needed.' },
  facebook: { name: 'Facebook Live', help: 'https://www.facebook.com/help/1534561009906955', instructions: 'In Facebook Live Producer, select Streaming software and copy the server URL and stream key.' },
  custom: { name: 'Custom RTMP', instructions: 'Paste a server URL and key, or paste the complete publish URL and leave the key blank.' },
}

function rtmpUrl(value) {
  if (typeof value !== 'string' || value.length > 4096 || /[\s\u0000-\u001f\u007f\\]/.test(value))
    throw new HttpError(400, 'Enter a valid RTMP or RTMPS URL.')
  let url
  try { url = new URL(value) } catch { throw new HttpError(400, 'Enter a complete RTMP or RTMPS destination.') }
  if (!['rtmp:', 'rtmps:'].includes(url.protocol) || !url.hostname || url.username || url.password || value.includes('#'))
    throw new HttpError(400, 'Enter a valid RTMP or RTMPS URL.')
  return url
}

export function destination(value) {
  const url = rtmpUrl(value)
  if (url.pathname.length < 2)
    throw new HttpError(400, 'Enter an RTMP or RTMPS URL with its stream path and key.')
  return url.href
}

export function liveDemuxer(format = 'webm') {
  if (typeof format !== 'string' || !Object.hasOwn(liveDemuxers, format))
    throw new HttpError(400, 'Live output needs WebM or MP4 input.')
  return liveDemuxers[format]
}

export function liveDestinations(input) {
  if (input?.destinations === undefined) return [{ url: destination(typeof input?.url === 'string' ? input.url.trim() : ''), service: streamServices.custom }]
  if (!Array.isArray(input.destinations) || input.destinations.length < 1 || input.destinations.length > liveOutputLimit)
    throw new HttpError(400, `Choose between 1 and ${liveOutputLimit} stream destinations.`)

  const seen = new Set()
  return input.destinations.map((entry, index) => {
    try {
      if (!entry || typeof entry.provider !== 'string' || !Object.hasOwn(streamServices, entry.provider))
        throw new HttpError(400, 'Choose a streaming platform.')
      const service = streamServices[entry.provider]
      const server = typeof entry.server === 'string' && entry.server.trim() || service.server || ''
      const key = typeof entry.key === 'string' ? entry.key.trim() : ''
      if (!key && entry.provider !== 'custom') throw new HttpError(400, 'Enter the stream key.')
      let url
      if (key) {
        if (key.length > 2048 || /[\s#\u0000-\u001f\u007f\\]/.test(key) || key.includes('://') || key.startsWith('/') || key.startsWith('?'))
          throw new HttpError(400, 'Enter the stream key by itself.')
        const target = rtmpUrl(server)
        const query = key.indexOf('?')
        const path = query < 0 ? key : key.slice(0, query)
        if (path.split('/').some(segment => /^(?:\.|%2e){1,2}$/i.test(segment)))
          throw new HttpError(400, 'Enter a valid stream key.')
        target.pathname = target.pathname.replace(/\/+$/, '') + '/' + path
        if (query >= 0) target.search = [target.search.slice(1), key.slice(query + 1)].filter(Boolean).join('&')
        url = destination(target.href)
      } else url = destination(server)
      if (seen.has(url)) throw new HttpError(400, 'This publish URL is already in the destination list.')
      seen.add(url)
      return { url, service }
    } catch (error) {
      if (!(error instanceof HttpError)) throw error
      throw new HttpError(400, `Destination ${index + 1}. ${error.message}`)
    }
  })
}

function liveArguments({ url, service }, { fps, bitrate }) {
  const rate = Math.min(bitrate, service.maxBitrate ?? bitrate)
  return [
    '-map', '0:v:0', '-map', '0:a:0?',
    ...(service.maxSize ? ['-vf', `scale=w='min(iw,${service.maxSize[0]})':h='min(ih,${service.maxSize[1]})':force_original_aspect_ratio=decrease:force_divisible_by=2,setsar=1`] : []),
    '-c:v', 'libx264', '-preset', 'veryfast', '-tune', 'zerolatency', '-pix_fmt', 'yuv420p',
    '-r', String(fps), '-g', String(fps * 2), '-sc_threshold', '0',
    '-b:v', `${rate}M`, '-maxrate', `${rate}M`, '-bufsize', `${rate * 2}M`,
    ...(service.cbr ? ['-profile:v', 'main', '-x264-params', 'nal-hrd=cbr'] : []),
    '-c:a', 'aac', '-b:a', '160k', '-flvflags', 'no_duration_filesize', '-f', 'flv', url,
  ]
}

export function liveOutput(socket, destinations, settings, demuxer, release) {
  return relayOutput(socket, demuxer, destinations.map(item => liveArguments(item, settings)),
    'The stream stopped. Check the server URL, stream key, and provider dashboard.', release, true)
}

export function cameraOutput(socket, device, demuxer, release) {
  return relayOutput(socket, demuxer, [['-map', '0:v:0', '-an', '-c:v', 'rawvideo', '-pix_fmt', 'yuv420p', '-f', 'v4l2', device]],
    'The Linux camera stopped. Check the v4l2loopback device and its write permissions.', release)
}

function relayOutput(socket, demuxer, outputs, failure, release, showDestinations = false) {
  return new Promise(resolve => {
    let stopping = false
    let active = 0
    let remaining = outputs.length
    const send = (type, fields) => {
      if (socket.readyState === 1) socket.send(JSON.stringify({ type, ...fields }))
    }
    const workers = outputs.map((output, index) => {
      let live = false
      return relayWorker(demuxer, output, failure, () => {
        if (stopping) return
        live = true
        if (showDestinations) send('destination', { index, status: 'live' })
        if (++active === 1) send('live')
      }, (status, message) => {
        release()
        if (live) active--
        if (showDestinations) send('destination', { index, status, message })
        if (--remaining === 0) {
          if (status === 'failed' && (!stopping || !showDestinations))
            send('error', { message: showDestinations ? 'No streaming destination is still connected.' : message })
          else send('ended')
          socket.close()
          resolve()
        } else if (live && active === 0 && !stopping) send('connecting')
      })
    })
    socket.on('message', (data, binary) => {
      if (stopping) return
      if (binary) {
        for (const worker of workers) worker.write(data)
      } else if (data.toString() === 'stop') {
        stopping = true
        for (const worker of workers) worker.finish()
      }
    })
    socket.once('close', () => {
      for (const worker of workers) worker.abort()
    })
    send('ready')
  })
}

function relayWorker(demuxer, output, failure, onLive, onClose) {
  const worker = launch([
    '-protocol_whitelist', 'pipe', '-probesize', '32768', '-analyzeduration', '1000000', '-f', demuxer, '-i', 'pipe:0', '-progress', 'pipe:1', ...output,
  ], ['pipe', 'pipe', 'pipe'])
  let finished = false
  let flowing = false
  let closed = false
  let errorMessage
  let forced
  let progress = ''
  function abort(message) {
    if (closed) return
    errorMessage ||= message
    worker.kill('SIGKILL')
  }
  const startup = setTimeout(() => abort(failure), 30_000)
  worker.stdout.setEncoding('utf8')
  worker.stdout.on('data', chunk => {
    if (flowing) return
    progress = (progress + chunk).slice(-4096)
    if (!/frame=\s*[1-9]\d*/.test(progress)) return
    flowing = true
    clearTimeout(startup)
    onLive()
  })
  worker.stderr.resume()
  worker.stdin.on('error', () => {})
  worker.once('error', error => { errorMessage ||= error.code === 'ENOENT' ? 'FFmpeg is required to start this output.' : 'The encoder could not start.' })
  worker.once('close', code => {
    closed = true
    clearTimeout(startup)
    clearTimeout(forced)
    if (errorMessage) onClose('failed', errorMessage)
    else if (finished && !flowing) onClose('canceled')
    else if (finished && code === 0) onClose('ended')
    else onClose('failed', failure)
  })
  return {
    write(data) {
      if (closed || finished || errorMessage || worker.stdin.destroyed) return
      if (worker.stdin.writableLength + data.length > 16 * 1024 ** 2) {
        abort('The destination could not keep up. Try a lower bitrate.')
        return
      }
      worker.stdin.write(data)
    },
    finish() {
      if (closed || finished) return
      finished = true
      clearTimeout(startup)
      worker.stdin.end()
      forced = setTimeout(() => abort('The encoder did not finish closing in time.'), 12_000)
    },
    abort,
  }
}
