import { _electron } from '@playwright/test'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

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
  await page.getByRole('button', { name: 'Start recording' }).click()
  await page.getByRole('button', { name: 'Stop recording' }).waitFor()
  await page.locator('.rec-display strong').filter({ hasText: '00:00:01' }).waitFor()
  await page.getByRole('button', { name: 'Stop recording' }).click()
  await page.getByRole('status').filter({ hasText: 'Recording saved to Clips' }).waitFor()
  await page.getByRole('button', { name: 'Clips', exact: true }).click()
  await page.getByRole('button', { name: 'Open Untitled broadcast' }).click()
  await page.locator('.edit-monitor video').waitFor()
  console.log(`Electron ${process.platform}/${process.arch} launched, recorded, and opened a saved take.`)
} finally {
  await app?.close()
  await rm(profile, { recursive: true, force: true })
}
