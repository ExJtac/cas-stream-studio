import { execFile } from 'node:child_process'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { field, HttpError } from './http.mjs'

const execute = promisify(execFile)

export async function voice(input) {
  const text = field(input.text, 1100)
  if (!text) throw new HttpError(400, 'Enter a message to read aloud.')
  const dir = await mkdtemp(join(tmpdir(), 'signal-voice-'))
  const wav = join(dir, 'voice.wav')
  try {
    const mac = process.platform === 'darwin' && !process.env.STUDIO_ESPEAK
    const program = mac ? '/usr/bin/say' : process.env.STUDIO_ESPEAK || 'espeak-ng'
    const args = mac ? ['-o', wav, '--file-format=WAVE', '--data-format=LEI16@22050', '--', text] : ['-w', wav, '--', text]
    await execute(program, args, { timeout: 25_000, windowsHide: true })
    return await readFile(wav)
  } catch {
    throw new HttpError(503, 'Program voice is unavailable. Check that the system voice or eSpeak NG is installed on the studio host.')
  } finally { await rm(dir, { recursive: true, force: true }) }
}
