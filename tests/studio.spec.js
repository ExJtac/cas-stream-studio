import { expect, test } from '@playwright/test'
import { execFile, spawn } from 'node:child_process'
import { createServer } from 'node:net'
import { mkdtemp, rm, stat } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { promisify } from 'node:util'
import { startStudio } from '../server/index.mjs'
import { ffmpegReady } from '../server/media.mjs'

const exec = promisify(execFile)
let base
let dir
let server
let ffmpeg
const command = process.env.STUDIO_FFMPEG || 'ffmpeg'

test.beforeAll(async () => {
  dir = await mkdtemp(join(tmpdir(), 'signal-browser-'))
  server = await startStudio({ port: 0, directory: dir })
  base = `http://127.0.0.1:${server.address.port}`
  ffmpeg = await ffmpegReady()
})

test.afterAll(async () => {
  await server?.close()
  await rm(dir, { recursive: true, force: true })
})

async function studio(page) {
  await page.goto(base)
  await expect(page.getByRole('heading', { name: 'Production studio' })).toBeVisible()
}

test('scenes can be staged and taken, and audience messages can be shown on the program feed', async ({ page }) => {
  await studio(page)
  await page.getByRole('button', { name: 'Add scene', exact: true }).click()
  await page.getByLabel('Name', { exact: true }).fill('Interview')
  await page.getByRole('dialog').getByRole('button', { name: 'Add scene' }).click()
  await page.getByRole('button', { name: 'Preview', exact: true }).click()
  await page.getByRole('button', { name: 'Starting Soon', exact: true }).click()
  await expect(page.locator('.monitor-badge')).toHaveText('PREVIEW')
  await page.getByRole('button', { name: 'Take to program' }).click()
  await page.getByRole('button', { name: 'Program', exact: true }).click()
  await expect(page.locator('.monitor-footer strong')).toHaveText('Starting Soon')
  await page.getByRole('button', { name: 'Audience', exact: true }).click()
  await page.getByLabel('Display name').fill('Ari')
  await page.getByLabel('Message', { exact: true }).fill('This is a browser test message.')
  await page.getByLabel('Amount (optional)').fill('$10.00')
  await page.getByRole('button', { name: 'Add manual message' }).click()
  const event = page.getByRole('article').filter({ hasText: 'This is a browser test message.' })
  await expect(event).toContainText('$10.00')
  await event.getByRole('button', { name: 'Show on air' }).click()
  await expect(event.getByRole('button', { name: 'Remove from show' })).toBeVisible()
  await page.getByRole('button', { name: 'Studio', exact: true }).click()
  await expect(page.getByRole('article')).toContainText('Ari')
})

test('camera and microphone recording survives reload, suggests a marked clip, and exports vertical MP4', async ({ page }) => {
  await studio(page)
  await page.getByRole('button', { name: 'Settings', exact: true }).click()
  await page.getByLabel('Output canvas').selectOption('1280×720')
  await page.getByRole('button', { name: 'Studio', exact: true }).click()
  await page.getByRole('button', { name: 'Add source', exact: true }).click()
  await page.getByRole('button', { name: 'Camera', exact: true }).click()
  await expect(page.getByRole('button', { name: 'Hide Camera' })).toBeVisible()
  await page.getByRole('button', { name: 'Add mic' }).click()
  await expect(page.getByRole('slider', { name: 'Microphone volume' })).toBeVisible()
  await page.getByRole('button', { name: 'Start recording' }).click()
  await expect(page.getByRole('button', { name: 'Stop recording' })).toBeVisible()
  await expect(page.locator('.rec-display strong')).toHaveText('00:00:01')
  await page.getByRole('button', { name: 'Add highlight marker' }).click()
  await page.getByRole('button', { name: 'Pause recording' }).click()
  await page.getByRole('button', { name: 'Resume recording' }).click()
  await expect(page.locator('.rec-display strong')).toHaveText('00:00:02')
  await page.getByRole('button', { name: 'Stop recording' }).click()
  await expect(page.getByRole('status')).toContainText('Recording saved to Clips')
  await page.reload()
  await page.getByRole('button', { name: 'Clips', exact: true }).click()
  await page.getByRole('button', { name: 'Open Untitled broadcast' }).click()
  await expect(page.locator('.edit-monitor video')).toHaveAttribute('src', /^blob:/)
  await page.getByRole('button', { name: 'Find clip candidates' }).click()
  await expect(page.getByText('Show highlight 1')).toBeVisible()
  const [recording] = await Promise.all([page.waitForEvent('download'), page.getByRole('button', { name: 'Download Untitled broadcast' }).click()])
  const raw = join(dir, 'recorded.webm')
  await recording.saveAs(raw)
  expect((await stat(raw)).size).toBeGreaterThan(1000)
  if (!ffmpeg) return
  const [download] = await Promise.all([page.waitForEvent('download'), page.getByRole('button', { name: 'Export MP4', exact: true }).click()])
  const cut = join(dir, 'recorded-clip.mp4')
  await download.saveAs(cut)
  const scan = await exec(command, ['-hide_banner', '-i', cut, '-f', 'null', '-'])
  expect(scan.stderr).toContain('1080x1920')
  expect(scan.stderr).toContain('Audio: aac')
})

test('two guests can join, be admitted, send camera media, and go on air', async ({ browser, page }) => {
  await studio(page)
  await page.getByRole('button', { name: 'Invite guests' }).click()
  await page.getByRole('button', { name: 'Open green room' }).click()
  await page.getByRole('button', { name: 'Copy guest invitation' }).click()
  await expect(page.getByRole('status')).toContainText('Guest invitation copied')
  const invite = await page.evaluate(() => navigator.clipboard.readText())
  expect(invite).toMatch(/\/guest#room=/)
  const visitors = await Promise.all(['Avery', 'Jordan'].map(async name => {
    const context = await browser.newContext({ permissions: ['camera', 'microphone'] })
    const guest = await context.newPage()
    await guest.goto(invite)
    await guest.getByLabel('Your display name').fill(name)
    await guest.getByRole('button', { name: 'Join with camera and mic' }).click()
    return { name, context, guest }
  }))
  try {
    for (const visitor of visitors) {
      const row = page.locator('.guest-row').filter({ hasText: visitor.name })
      await row.getByRole('button', { name: 'Admit', exact: true }).click()
      await expect(visitor.guest.locator('.guest-video video').first()).toBeVisible()
      await row.getByRole('button', { name: 'On stage', exact: true }).click()
    }
    await page.getByRole('button', { name: 'Studio', exact: true }).click()
    await expect(page.getByRole('button', { name: 'Hide Avery' })).toBeVisible()
    await expect(page.getByRole('button', { name: 'Hide Jordan' })).toBeVisible()
  } finally { await Promise.all(visitors.map(visitor => visitor.context.close())) }
})

test('program sends real video to a local RTMP receiver and can end cleanly', async ({ page }) => {
  test.skip(!ffmpeg, 'FFmpeg is required to verify RTMP')
  const listener = createServer()
  await new Promise(resolve => listener.listen(0, '127.0.0.1', resolve))
  const port = listener.address().port
  await new Promise(resolve => listener.close(resolve))
  const endpoint = `rtmp://127.0.0.1:${port}/live/test`
  const output = join(dir, 'ingested.flv')
  const sink = spawn(command, ['-hide_banner', '-loglevel', 'warning', '-listen', '1', '-i', endpoint, '-c', 'copy', '-y', output], { stdio: ['ignore', 'ignore', 'pipe'] })
  const closed = new Promise(resolve => sink.once('close', resolve))
  let trace = ''
  sink.stderr.on('data', chunk => { trace += chunk })
  try {
    await studio(page)
    await expect(page.locator('.header-state')).toHaveText('Local workspace')
    await page.getByRole('button', { name: 'Go live', exact: true }).click()
    await page.getByLabel('RTMP destination and stream key').fill(endpoint)
    await page.getByRole('button', { name: 'Start stream' }).click()
    await expect(page.getByRole('button', { name: 'End live stream' })).toBeVisible({ timeout: 25_000 })
    await page.getByRole('button', { name: 'End live stream' }).click()
    await expect(page.getByRole('button', { name: 'Go live', exact: true })).toBeVisible({ timeout: 15_000 })
    await closed
    expect((await stat(output)).size, trace).toBeGreaterThan(1000)
  } finally { sink.kill(); await closed }
})

test('interrupted recording still offers a playable recovery download', async ({ context, page }) => {
  await studio(page)
  await page.getByRole('button', { name: 'Start recording' }).click()
  await page.getByRole('button', { name: 'Stop recording' }).waitFor()
  await expect(page.locator('.rec-display strong')).toHaveText('00:00:03')
  await page.close({ runBeforeUnload: false })
  const reopened = await context.newPage()
  await studio(reopened)
  await reopened.getByRole('button', { name: 'Clips', exact: true }).click()
  await expect(reopened.getByText(/Recovery available/)).toBeVisible()
  const [download] = await Promise.all([reopened.waitForEvent('download'), reopened.getByRole('button', { name: 'Download Untitled broadcast' }).click()])
  const raw = join(dir, 'recovery.webm')
  await download.saveAs(raw)
  expect((await stat(raw)).size).toBeGreaterThan(500)
  if (ffmpeg) {
    const scan = await exec(command, ['-hide_banner', '-i', raw, '-frames:v', '3', '-f', 'null', '-'])
    expect(scan.stderr).toContain('Video: vp8')
  }
})

test('spoken supporter messages reach the recorded program audio', async ({ page }) => {
  test.skip(!ffmpeg, 'FFmpeg is required to inspect the program audio')
  const voice = await fetch(base + '/api/voice', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ text: 'Signal Foundry voice verification.' }) })
  test.skip(!voice.ok, 'System voice or eSpeak NG is required')
  await voice.arrayBuffer()
  await studio(page)
  await page.getByRole('button', { name: 'Start recording' }).click()
  await page.getByRole('button', { name: 'Stop recording' }).waitFor()
  await page.getByRole('button', { name: 'Audience', exact: true }).click()
  await page.getByLabel('Display name').fill('Jordan')
  await page.getByLabel('Message', { exact: true }).fill('Here is my donation for the show.')
  await page.getByRole('button', { name: 'Add manual message' }).click()
  await page.getByRole('article').filter({ hasText: 'Here is my donation for the show.' }).getByRole('button', { name: 'Read message aloud' }).click()
  await expect(page.getByRole('status')).toContainText('Reading the message into the program audio')
  await page.getByRole('button', { name: 'Studio', exact: true }).click()
  await expect(page.locator('.rec-display strong')).toHaveText('00:00:03')
  await page.getByRole('button', { name: 'Stop recording' }).click()
  await expect(page.getByRole('status')).toContainText('Recording saved to Clips')
  await page.getByRole('button', { name: 'Clips', exact: true }).click()
  const [download] = await Promise.all([page.waitForEvent('download'), page.getByRole('button', { name: 'Download Untitled broadcast' }).click()])
  const raw = join(dir, 'voice.webm')
  await download.saveAs(raw)
  const scan = await exec(command, ['-hide_banner', '-i', raw, '-af', 'volumedetect', '-vn', '-f', 'null', '-'])
  const match = scan.stderr.match(/max_volume: (-?[\d.]+) dB/)
  expect(match).toBeTruthy()
  expect(Number(match[1])).toBeGreaterThan(-40)
})

test('a prerecorded premiere routes decoded video into the program canvas', async ({ page }) => {
  test.skip(!ffmpeg, 'FFmpeg generates the test video')
  const sample = join(dir, 'premiere.mp4')
  await exec(command, ['-hide_banner', '-loglevel', 'error', '-f', 'lavfi', '-i', 'color=c=red:s=320x180:d=4', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', sample])
  await studio(page)
  await page.getByRole('button', { name: 'Clips', exact: true }).click()
  await page.getByLabel('Import video').setInputFiles(sample)
  await expect(page.locator('.edit-monitor video')).toHaveAttribute('src', /^blob:/)
  await page.getByRole('button', { name: 'Play in studio' }).click()
  await page.getByRole('dialog').getByRole('button', { name: 'Play in studio' }).click()
  await expect(page.getByRole('heading', { name: 'Production studio' })).toBeVisible()
  await expect(page.locator('.monitor-footer strong')).toHaveText('premiere')
  await expect.poll(() => page.locator('canvas[aria-label="Program feed"]').evaluate(canvas => {
    const [red, green, blue] = canvas.getContext('2d').getImageData(canvas.width / 2, canvas.height / 2, 1, 1).data
    return red > 180 && green < 70 && blue < 70
  })).toBe(true)
})
