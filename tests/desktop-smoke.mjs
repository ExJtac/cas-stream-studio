import { _electron, expect } from '@playwright/test'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { ffmpegReady } from '../server/media.mjs'
import { verifyMultistream } from './live-fixture.mjs'

const profile = await mkdtemp(join(tmpdir(), 'signal-desktop-'))
const executablePath = process.env.STUDIO_DESKTOP_BINARY
const flags = ['--user-data-dir=' + profile, '--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream']
if (process.platform === 'linux' && process.getuid?.() === 0) flags.push('--no-sandbox')
let app
try {
  app = await _electron.launch({ executablePath, args: executablePath ? flags : ['.', ...flags], timeout: 30_000 })
  const page = await app.firstWindow()
  page.setDefaultTimeout(20_000)
  await page.getByRole('heading', { name: 'Production studio' }).waitFor()
  await expect(page).toHaveTitle('CAS Stream Studio | Free OBS-style recording and streaming')
  await page.getByRole('button', { name: 'Start recording' }).click()
  await page.getByRole('button', { name: 'Stop recording' }).waitFor()
  await expect.poll(() => page.evaluate(() => new Promise(resolve => {
    const request = indexedDB.open('signal-foundry')
    request.onerror = () => resolve(0)
    request.onsuccess = () => {
      const db = request.result
      const transaction = db.transaction('chunks', 'readonly')
      const chunks = transaction.objectStore('chunks').getAll()
      chunks.onsuccess = () => resolve(chunks.result.reduce((total, chunk) => total + chunk.blob.size, 0))
      chunks.onerror = () => resolve(0)
      transaction.oncomplete = () => db.close()
    }
  })), { timeout: 20_000 }).toBeGreaterThan(500)
  await page.getByRole('button', { name: 'Stop recording' }).click()
  await page.getByRole('status').filter({ hasText: 'Recording saved to Clips' }).waitFor()
  await page.getByRole('button', { name: 'Clips', exact: true }).click()
  await page.getByRole('button', { name: 'Open Untitled broadcast' }).click()
  await page.locator('.edit-monitor video').evaluate(async video => {
    video.muted = true
    await video.play()
  })
  await page.waitForFunction(() => document.querySelector('.edit-monitor video')?.currentTime > 0)
  console.log(`Electron ${process.platform}/${process.arch} launched, recorded, and opened a saved take.`)
  if (await ffmpegReady()) {
    await page.getByRole('button', { name: 'Studio', exact: true }).click()
    await verifyMultistream(page, profile)
    console.log(`Electron ${process.platform}/${process.arch} delivered decodable audio and video to two RTMP destinations with a third destination failing independently.`)
  } else if (process.env.CI) throw new Error('FFmpeg is required for the desktop multistream check.')
  else console.log('Desktop multistream check requires FFmpeg.')
} finally {
  await app?.close()
  await rm(profile, { recursive: true, force: true })
}
