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

export function destination(value) {
  let url
  try { url = new URL(value) } catch { throw new HttpError(400, 'Enter a complete RTMP or RTMPS destination.') }
  if (!['rtmp:', 'rtmps:'].includes(url.protocol) || !url.hostname || url.pathname.length < 2 || url.username || url.password || url.hash)
    throw new HttpError(400, 'Enter an RTMP or RTMPS URL with its stream path and key.')
  return url.href
}

export function liveOutput(socket, url, settings) {
  relayOutput(socket, [
    '-map', '0:v:0', '-map', '0:a:0?',
    '-c:v', 'libx264', '-preset', 'veryfast', '-tune', 'zerolatency', '-pix_fmt', 'yuv420p',
    '-g', String(settings.fps * 2), '-b:v', `${settings.bitrate}M`, '-maxrate', `${settings.bitrate}M`, '-bufsize', `${settings.bitrate * 2}M`,
    '-c:a', 'aac', '-b:a', '160k', '-flvflags', 'no_duration_filesize', '-f', 'flv', url,
  ], 'The live encoder stopped. Check the destination and stream key.')
}

export function cameraOutput(socket, device, closed) {
  relayOutput(socket, ['-map', '0:v:0', '-an', '-c:v', 'rawvideo', '-pix_fmt', 'yuv420p', '-f', 'v4l2', device],
    'The Linux camera stopped. Check the v4l2loopback device and its write permissions.', closed)
}

function relayOutput(socket, output, failure, onClosed = () => {}) {
  const worker = launch([
    '-probesize', '32768', '-analyzeduration', '1000000', '-f', 'webm', '-i', 'pipe:0', '-progress', 'pipe:1', ...output,
  ], ['pipe', 'pipe', 'pipe'])
  let finished = false
  let flowing = false
  let forced
  let progress = ''
  const send = (type, message) => { if (socket.readyState === 1) socket.send(JSON.stringify({ type, message })) }
  const startup = setTimeout(() => worker.kill('SIGKILL'), 30_000)
  worker.stdout.setEncoding('utf8')
  worker.stdout.on('data', chunk => {
    if (flowing) return
    progress = (progress + chunk).slice(-4096)
    if (!/frame=\s*[1-9]\d*/.test(progress)) return
    flowing = true
    clearTimeout(startup)
    send('live')
  })
  worker.stderr.resume()
  worker.stdin.on('error', () => {})
  worker.on('error', error => send('error', error.code === 'ENOENT' ? 'FFmpeg is required to start this output.' : 'The encoder could not start.'))
  worker.on('close', code => {
    clearTimeout(startup)
    clearTimeout(forced)
    if (code === 0 && finished && flowing) send('ended')
    else send('error', failure)
    socket.close()
    onClosed()
  })
  function finish() {
    if (finished) return
    finished = true
    worker.stdin.end()
    forced = setTimeout(() => worker.kill('SIGKILL'), 12_000)
  }
  socket.on('message', (data, binary) => {
    if (!binary) {
      if (data.toString() === 'stop') finish()
      return
    }
    if (finished) return
    if (worker.stdin.writableLength + data.length > 16 * 1024 ** 2) {
      send('error', 'The destination is too slow for this bitrate.')
      finish()
      return
    }
    worker.stdin.write(data)
  })
  socket.once('close', finish)
  send('ready')
}
