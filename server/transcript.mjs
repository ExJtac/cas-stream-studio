import { execFile } from 'node:child_process'
import { readdir, readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { HttpError, reply, upstream } from './http.mjs'
import { runFFmpeg, withUpload } from './media.mjs'
import { parseTranscript } from '../src/clips.js'

const execute = promisify(execFile)
const pieceSeconds = 300

export function captionTime(seconds) {
  const millis = Math.round(seconds * 1000)
  const parts = [Math.floor(millis / 3_600_000), Math.floor(millis / 60_000) % 60, Math.floor(millis / 1000) % 60]
  return parts.map(part => String(part).padStart(2, '0')).join(':') + ',' + String(millis % 1000).padStart(3, '0')
}

function srt(cues) {
  return cues.map((cue, index) => `${index + 1}\n${captionTime(cue.start)} --> ${captionTime(cue.end)}\n${cue.text}\n`).join('\n')
}

async function fromOpenAI(key, audio, signal) {
  signal.throwIfAborted()
  const data = new FormData()
  data.append('file', new Blob([audio], { type: 'audio/wav' }), 'sound.wav')
  data.append('model', 'whisper-1')
  data.append('response_format', 'srt')
  return (await upstream('https://api.openai.com/v1/audio/transcriptions', {
    method: 'POST', body: data, headers: { Authorization: 'Bearer ' + key }, signal,
  })).text()
}

async function fromWhisper(model, wav, outfile, signal) {
  try {
    await execute(process.env.STUDIO_WHISPER || 'whisper-cli', ['-m', model, '-f', wav, '-osrt', '-of', outfile], { signal, timeout: 30 * 60_000, windowsHide: true, maxBuffer: 8 * 1024 ** 2 })
    return readFile(outfile + '.srt', 'utf8')
  } catch {
    throw new HttpError(503, 'Local transcription failed. Check the whisper.cpp executable and model path.')
  }
}

export async function transcribe(req, res, { model, key }) {
  if (!model && !key) {
    req.resume()
    throw new HttpError(400, 'Configure a local whisper.cpp model or add an OpenAI API key.')
  }
  await withUpload(req, res, async ({ dir, source, signal }) => {
    const pattern = join(dir, 'audio-%06d.wav')
    await runFFmpeg(['-protocol_whitelist', 'file,pipe', '-i', source, '-map', '0:a:0', '-ac', '1', '-ar', '16000', '-c:a', 'pcm_s16le', '-f', 'segment', '-segment_time', String(pieceSeconds), '-segment_format', 'wav', pattern], signal, 'Could not extract audio from this video. Confirm that it has an audio track.')
    const parts = (await readdir(dir)).filter(name => /^audio-\d{6}\.wav$/.test(name)).sort()
    const cues = []
    for (const [index, name] of parts.entries()) {
      signal.throwIfAborted()
      const file = join(dir, name)
      const text = model ? await fromWhisper(model, file, join(dir, 'captions'), signal) : await fromOpenAI(key, await readFile(file), signal)
      const offset = index * pieceSeconds
      for (const cue of parseTranscript(text)) cues.push({ start: cue.start + offset, end: cue.end + offset, text: cue.text })
    }
    reply(res, 200, { transcript: srt(cues), cues: cues.length })
  })
}
