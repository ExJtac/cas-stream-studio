import assert from 'node:assert/strict'
import { expect, test } from '@playwright/test'
import { execFile, spawn } from 'node:child_process'
import { createServer } from 'node:net'
import { mkdtemp, readFile, rm, stat } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { promisify } from 'node:util'
import { startStudio } from '../server/index.mjs'
import { ffmpegReady } from '../server/media.mjs'
import { verifyMultistream } from './live-fixture.mjs'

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

async function waitForRecordedTime(page, seconds) {
  await expect.poll(() => page.locator('.rec-display strong').evaluate(element => {
    return element.textContent.split(':').reduce((total, part) => total * 60 + Number(part), 0)
  })).toBeGreaterThanOrEqual(seconds)
}

async function studio(page) {
  await page.goto(base)
  await expect(page.getByRole('heading', { name: 'Production studio' })).toBeVisible()
}

test('scenes can be staged and taken, and audience messages can be shown on the program feed', async ({ page }) => {
  await studio(page)
  await expect(page).toHaveTitle('Signal Foundry Studio | OBS-style recording and streaming')
  await expect(page.locator('.monitor-footer strong')).toHaveText('Starting Soon')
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
  await waitForRecordedTime(page, 1)
  await page.getByRole('button', { name: 'Add highlight marker' }).click()
  await page.getByRole('button', { name: 'Pause recording' }).click()
  await page.getByRole('button', { name: 'Resume recording' }).click()
  await waitForRecordedTime(page, 2)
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

test('a project restores its settings and media in a fresh profile', async ({ browser, page }) => {
  const projectTitle = 'Portable studio'
  async function addMedia(kind, file) {
    await page.getByRole('button', { name: 'Add source', exact: true }).click()
    const [choose] = await Promise.all([page.waitForEvent('filechooser'), page.getByRole('button', { name: kind, exact: true }).click()])
    await choose.setFiles(file)
    await expect(page.getByRole('button', { name: `Hide ${kind}`, exact: true })).toBeVisible()
  }
  async function waitForColor(page, channel) {
    await page.waitForFunction(channel => {
      const canvas = document.querySelector('canvas[aria-label="Program feed"]')
      const pixel = canvas.getContext('2d').getImageData(canvas.width / 2, canvas.height / 2, 1, 1).data
      return pixel[channel] > 180 && pixel[(channel + 1) % 3] < 80 && pixel[(channel + 2) % 3] < 80
    }, channel, { timeout: 7000 })
  }

  await studio(page)
  const encoded = await page.evaluate(() => {
    const image = document.createElement('canvas')
    image.width = 64; image.height = 36
    const context = image.getContext('2d')
    context.fillStyle = '#ee2626'; context.fillRect(0, 0, 64, 36)
    return image.toDataURL('image/png').split(',')[1]
  })
  await addMedia('Image', { name: 'portable-slide.png', mimeType: 'image/png', buffer: Buffer.from(encoded, 'base64') })
  await page.getByRole('button', { name: 'Image', exact: true }).dblclick()
  const properties = page.getByRole('dialog', { name: 'Source properties' })
  await properties.getByLabel('Name', { exact: true }).fill('Red slide')
  await properties.getByLabel('Width %').fill('75')
  await properties.getByRole('button', { name: 'Done' }).click()
  if (ffmpeg) {
    const video = join(dir, 'portable-reel.webm')
    await exec(command, ['-hide_banner', '-loglevel', 'error', '-f', 'lavfi', '-i',
      'color=c=green:s=320x180:r=15:d=1[a];color=c=blue:s=320x180:r=15:d=1[b];[a][b]concat=n=2:v=1:a=0',
      '-c:v', 'libvpx', '-deadline', 'realtime', '-pix_fmt', 'yuv420p', '-y', video])
    await page.getByRole('button', { name: 'Add scene', exact: true }).click()
    const dialog = page.getByRole('dialog')
    await dialog.getByLabel('Name', { exact: true }).fill('Portable reel')
    await dialog.getByRole('button', { name: 'Add scene', exact: true }).click()
    await addMedia('Video', video)
  }
  await page.getByRole('button', { name: 'Settings', exact: true }).click()
  await page.getByLabel('Show name').fill(projectTitle)
  await page.getByLabel('Output canvas').selectOption('1280×720')
  await page.getByLabel('Frames per second').selectOption('25')
  await page.getByLabel('Scene switch').selectOption('fade')
  const [download] = await Promise.all([page.waitForEvent('download'), page.getByRole('button', { name: 'Export project', exact: true }).click()])
  expect(download.suggestedFilename()).toMatch(/\.signal-project$/)
  const backup = join(dir, download.suggestedFilename())
  await download.saveAs(backup)

  const fresh = await browser.newContext()
  try {
    const restored = await fresh.newPage()
    await studio(restored)
    await restored.getByRole('button', { name: 'Settings', exact: true }).click()
    await restored.getByLabel('Import project', { exact: true }).setInputFiles(backup)
    await expect(restored.getByLabel('Show name')).toHaveValue(projectTitle)
    await expect(restored.getByLabel('Output canvas')).toHaveValue('1280×720')
    await expect(restored.getByLabel('Frames per second')).toHaveValue('25')
    await expect(restored.getByLabel('Scene switch')).toHaveValue('fade')
    await restored.getByRole('button', { name: 'Studio', exact: true }).click()
    await expect(restored.locator('.monitor-footer strong')).toHaveText(ffmpeg ? 'Portable reel' : 'Starting Soon')
    if (ffmpeg) await waitForColor(restored, 2)
    await restored.getByRole('button', { name: 'Starting Soon', exact: true }).click()
    await waitForColor(restored, 0)
    await restored.getByRole('button', { name: 'Red slide', exact: true }).dblclick()
    const imageProperties = restored.getByRole('dialog', { name: 'Source properties' })
    await expect(imageProperties.getByLabel('Width %')).toHaveValue('75')
    await imageProperties.getByRole('button', { name: 'Done' }).click()

    await restored.reload()
    await waitForColor(restored, 0)
    if (ffmpeg) {
      await restored.getByRole('button', { name: 'Portable reel', exact: true }).click()
      await waitForColor(restored, 2)
    }

    await restored.getByRole('button', { name: 'Settings', exact: true }).click()
    await restored.getByLabel('Show name').fill('Keep this project')
    const bytes = await readFile(backup)
    await restored.getByLabel('Import project', { exact: true }).setInputFiles({ name: 'truncated.signal-project', mimeType: 'application/octet-stream', buffer: bytes.subarray(0, -1) })
    await expect(restored.getByRole('alert')).toContainText('invalid or incomplete media entry')
    await expect(restored.getByLabel('Show name')).toHaveValue('Keep this project')
    await restored.getByRole('button', { name: 'Studio', exact: true }).click()
    await restored.getByRole('button', { name: 'Starting Soon', exact: true }).click()
    await waitForColor(restored, 0)
  } finally { await fresh.close() }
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
    await page.getByLabel('Platform').selectOption('custom')
    await page.getByLabel('RTMP destination', { exact: true }).fill(endpoint)
    await page.getByRole('button', { name: 'Start stream' }).click()
    await expect(page.getByRole('button', { name: 'End live stream' })).toBeVisible({ timeout: 25_000 })
    await page.getByRole('button', { name: 'End live stream' }).click()
    await expect(page.getByRole('button', { name: 'Go live', exact: true })).toBeVisible({ timeout: 15_000 })
    await closed
    expect((await stat(output)).size, trace).toBeGreaterThan(1000)
  } finally { sink.kill(); await closed }
})

test('multistream delivers audio and video to two receivers while an unavailable destination fails independently', async ({ page }) => {
  test.skip(!ffmpeg, 'FFmpeg is required to verify RTMP')
  await studio(page)
  await expect(page.locator('.header-state')).toHaveText('Local workspace')
  await verifyMultistream(page, dir)
})

test('a browser with only MP4 encoding can send the program to RTMP before stopping', async ({ page }) => {
  test.skip(!ffmpeg, 'FFmpeg is required to verify RTMP')
  await page.addInitScript(() => {
    const supports = MediaRecorder.isTypeSupported.bind(MediaRecorder)
    MediaRecorder.isTypeSupported = type => type.startsWith('video/mp4') && supports(type)
  })
  await studio(page)
  await expect(page.locator('.header-state')).toHaveText('Local workspace')
  await verifyMultistream(page, dir)
})

test('interrupted recordings retain a usable timeline and a playable recovery download', async ({ context, page }) => {
  await studio(page)
  await page.getByRole('button', { name: 'Start recording' }).click()
  await page.getByRole('button', { name: 'Stop recording' }).waitFor()
  await waitForRecordedTime(page, 3)
  await expect.poll(() => page.evaluate(() => new Promise((resolve, reject) => {
    const open = indexedDB.open('signal-foundry')
    open.onerror = () => reject(open.error)
    open.onsuccess = () => {
      const db = open.result
      const tx = db.transaction('chunks', 'readonly')
      const count = tx.objectStore('chunks').count()
      count.onsuccess = () => resolve(count.result)
      count.onerror = () => reject(count.error)
      tx.oncomplete = () => db.close()
    }
  })), { timeout: 12_000 }).toBeGreaterThanOrEqual(2)
  await page.close({ runBeforeUnload: false })
  const reopened = await context.newPage()
  await studio(reopened)
  await reopened.getByRole('button', { name: 'Clips', exact: true }).click()
  const recovered = reopened.locator('.recording-row').filter({ hasText: 'Recovery available' })
  await expect(recovered).toBeVisible()
  await expect(recovered).not.toContainText('00:00:00 · Recovery available')
  await recovered.getByRole('button', { name: 'Open Untitled broadcast' }).click()
  const timeline = reopened.getByRole('slider', { name: 'Timeline' })
  await expect.poll(async () => Number(await timeline.getAttribute('max'))).toBeGreaterThan(1)
  await timeline.press('ArrowRight')
  await expect.poll(() => reopened.locator('.edit-monitor video').evaluate(element => element.currentTime)).toBeGreaterThan(0)
  const [download] = await Promise.all([reopened.waitForEvent('download'), reopened.getByRole('button', { name: 'Download Untitled broadcast' }).click()])
  const raw = join(dir, 'recovery.webm')
  await download.saveAs(raw)
  expect((await stat(raw)).size).toBeGreaterThan(500)
  if (ffmpeg) {
    const scan = await exec(command, ['-hide_banner', '-i', raw, '-frames:v', '3', '-f', 'null', '-'])
    expect(scan.stderr).toContain('Video: vp8')
    await reopened.getByLabel('Aspect ratio').selectOption('original')
    const [clip] = await Promise.all([reopened.waitForEvent('download'), reopened.getByRole('button', { name: 'Export MP4' }).click()])
    const output = join(dir, 'recovered-clip.mp4')
    await clip.saveAs(output)
    const exported = await exec(command, ['-hide_banner', '-i', output, '-frames:v', '3', '-f', 'null', '-'])
    expect(exported.stderr).toContain('Video: h264')
    const invalid = await fetch(base + '/api/export?start=36000&end=36001', { method: 'POST', body: await readFile(raw) })
    expect(invalid.status).toBe(422)
    expect(await invalid.json()).toMatchObject({ error: expect.stringContaining('clip range') })
  }
})

test('legacy takes without any stored chunks are labeled as empty', async ({ page }) => {
  await studio(page)
  await expect.poll(() => page.evaluate(async () => (await indexedDB.databases()).some(database => database.name === 'signal-foundry'))).toBe(true)
  await page.evaluate(() => new Promise((resolve, reject) => {
    const open = indexedDB.open('signal-foundry')
    open.onerror = () => reject(open.error)
    open.onsuccess = () => {
      const db = open.result
      const tx = db.transaction('recordings', 'readwrite')
      const store = tx.objectStore('recordings')
      for (const status of ['interrupted', 'ready']) {
        store.put({ id: `legacy-${status}`, title: `Legacy ${status} take`, started: Date.now(), duration: 0, mime: 'video/webm', status, markers: [] })
      }
      tx.oncomplete = () => { db.close(); resolve() }
      tx.onabort = () => { db.close(); reject(tx.error) }
    }
  }))
  await page.reload()
  await page.getByRole('button', { name: 'Clips', exact: true }).click()
  for (const status of ['interrupted', 'ready']) {
    const title = `Legacy ${status} take`
    const empty = page.locator('.recording-row').filter({ hasText: title })
    await expect(empty).toContainText('No saved media')
    await expect(empty.getByRole('button', { name: `Open ${title}` })).toBeDisabled()
    await expect(empty.getByRole('button', { name: `Download ${title}` })).toBeDisabled()
  }
})

test('a failed chunk write preserves only the committed recording prefix', async ({ page }) => {
  await page.addInitScript(() => {
    const put = IDBObjectStore.prototype.put
    IDBObjectStore.prototype.put = function (value, ...args) {
      const written = put.call(this, value, ...args)
      if (this.name === 'chunks' && value.index === 1) written.addEventListener('success', () => this.transaction.abort())
      return written
    }
  })
  await studio(page)
  await page.getByRole('button', { name: 'Start recording' }).click()
  await expect(page.getByRole('alert')).toContainText('Recording interrupted. Recover saved media in Clips.', { timeout: 12_000 })
  const saved = await page.evaluate(() => new Promise((resolve, reject) => {
    const open = indexedDB.open('signal-foundry')
    open.onerror = () => reject(open.error)
    open.onsuccess = () => {
      const db = open.result
      const tx = db.transaction(['recordings', 'chunks'], 'readonly')
      const recordings = tx.objectStore('recordings').getAll()
      const chunks = tx.objectStore('chunks').getAll()
      tx.oncomplete = () => {
        db.close()
        resolve({ take: recordings.result[0], chunks: chunks.result.map(({ index, blob }) => ({ index, bytes: blob.size })) })
      }
      tx.onabort = () => { db.close(); reject(tx.error) }
    }
  }))
  expect(saved.chunks.map(chunk => chunk.index)).toEqual([0])
  expect(saved.take.bytesSaved).toBe(saved.chunks[0].bytes)
  expect(saved.take.duration).toBeGreaterThan(0)
  await page.getByRole('button', { name: 'Clips', exact: true }).click()
  await expect(page.getByRole('button', { name: 'Open Untitled broadcast' })).toBeEnabled()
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
  const spokenAt = await page.locator('.rec-display strong').evaluate(element => {
    return element.textContent.split(':').reduce((total, part) => total * 60 + Number(part), 0)
  })
  await waitForRecordedTime(page, spokenAt + 2)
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

test('OBS extension routes a decoded program frame and cleans its owned OBS scene', async ({ page, browser }) => {
  const { fakeObs } = await import('./obs-fixture.mjs')
  const fixture = await fakeObs()
  try {
    await studio(page)
    const original = fixture.state.program
    await page.getByRole('button', { name: 'Extensions', exact: true }).click()
    await page.getByLabel('OBS WebSocket port').fill(String(fixture.port))
    await page.getByRole('button', { name: 'Connect OBS', exact: true }).click()
    await expect(page.getByText('OBS 33.0.1')).toBeVisible()
    await page.getByRole('button', { name: 'Set up OBS Game Capture' }).click()
    await page.getByLabel('New OBS source name').fill('Game fixture')
    await page.getByRole('button', { name: 'Create OBS source' }).click()
    await expect(page.getByRole('combobox', { name: 'OBS source', exact: true }).locator('option:checked')).toHaveText('Game fixture · game_capture')
    await page.getByRole('button', { name: 'Open OBS projector' }).click()
    await expect(page.getByRole('button', { name: 'Share projector window' })).toBeEnabled()
    await page.getByRole('button', { name: 'Start virtual camera' }).click()
    await expect(page.getByRole('button', { name: 'Stop virtual camera' })).toBeVisible()
    const browserSource = await browser.newPage()
    try {
      await browserSource.goto(fixture.state.browserURL)
      const output = browserSource.getByLabel('Signal Foundry program output')
      await expect.poll(() => output.evaluate(video => video.readyState)).toBeGreaterThanOrEqual(2)
      const pixel = await output.evaluate(video => {
        const canvas = document.createElement('canvas')
        canvas.height = canvas.width = 20
        const context = canvas.getContext('2d')
        context.drawImage(video, 0, 0, 20, 20)
        return [...context.getImageData(10, 10, 1, 1).data]
      })
      expect(pixel[2]).toBeGreaterThan(35)
      await page.getByRole('button', { name: 'Stop virtual camera' }).click()
      await expect(page.getByRole('button', { name: 'Start virtual camera' })).toBeVisible()
      expect(fixture.state.program).toBe(original)
      expect(fixture.state.scenes).toHaveLength(1)
    } finally { await browserSource.close() }
  } finally { await fixture.close() }
})

test('YouTube discovery and Super Chat reach the on-air projection from a provider fixture', async ({ page }) => {
  const requests = []
  const local = await startStudio({
    port: 0, directory: join(dir, 'youtube-case'),
    async youtubeFetch(url, options) {
      assert.equal(options.headers.Authorization, 'Bearer fixture-youtube')
      requests.push(url.pathname)
      if (url.pathname.endsWith('/videos')) return Response.json({ items: [{ liveStreamingDetails: { activeLiveChatId: 'fixture-chat' } }] })
      return Response.json({
        items: [{ id: 'fixture-super-chat', snippet: { type: 'superChatEvent', superChatDetails: { amountDisplayString: '$12.00', amountMicros: '12000000', currency: 'USD', userComment: 'Verified highlight fixture' } }, authorDetails: { displayName: 'Riley' } }],
        pollingIntervalMillis: 5000, nextPageToken: 'next-fixture',
      })
    },
  })
  try {
    await page.goto(`http://127.0.0.1:${local.address.port}/#audience`)
    await page.getByLabel('YouTube OAuth access token').fill('fixture-youtube')
    await page.getByLabel('YouTube live video link (optional)').fill('https://www.youtube.com/watch?v=abcdefghijk')
    await page.getByRole('button', { name: 'Find live chat ID' }).click()
    await expect(page.getByLabel('Live chat ID')).toHaveValue('fixture-chat')
    await page.getByRole('button', { name: 'Connect YouTube', exact: true }).click()
    const item = page.getByRole('article').filter({ hasText: 'Verified highlight fixture' })
    await expect(item).toContainText('$12.00')
    await item.getByRole('button', { name: 'Show on air' }).click()
    await expect(item.getByRole('button', { name: 'Remove from show' })).toBeVisible()
    expect(requests).toEqual(['/youtube/v3/videos', '/youtube/v3/liveChat/messages'])
    await page.getByRole('button', { name: 'Disconnect YouTube' }).click()
  } finally { await local.close() }
})

test('Stripe Checkout return verifies a sandbox donation and displays the test label', async ({ page }) => {
  let success
  const local = await startStudio({
    port: 0, directory: join(dir, 'stripe-case'),
    async stripeFetch(url, options) {
      assert.equal(options.headers.Authorization, 'Bearer sk_test_fixtureOnly')
      if (options.method === 'POST') {
        success = options.body.get('success_url').replace('{CHECKOUT_SESSION_ID}', 'cs_test_ABC123')
        return Response.json({ id: 'cs_test_ABC123', livemode: false, url: 'https://checkout.stripe.com/c/pay/cs_test_ABC123' })
      }
      assert.match(url, /cs_test_ABC123$/)
      return Response.json({ id: 'cs_test_ABC123', livemode: false, payment_status: 'paid', amount_total: 100, currency: 'usd' })
    },
  })
  try {
    await page.goto(`http://127.0.0.1:${local.address.port}/#audience`)
    await page.getByLabel('Stripe sandbox API key').fill('sk_test_fixtureOnly')
    await page.getByRole('button', { name: 'Create test checkout' }).click()
    await expect(page.getByRole('button', { name: 'Open Stripe test checkout' })).toBeVisible()
    await page.goto(success)
    await expect(page.getByRole('heading', { name: 'Test donation confirmed' })).toBeVisible()
    await page.getByRole('link', { name: 'Open audience queue' }).click()
    await expect(page.getByRole('article').filter({ hasText: 'Test donation confirmed by Stripe' })).toContainText('$1.00 · Test')
  } finally { await local.close() }
})

test('stopping before the encoder saves media does not advertise a playable recording', async ({ page }) => {
  await page.addInitScript(() => {
    class EmptyRecorder {
      static isTypeSupported() { return true }
      constructor(stream, options) {
        this.stream = stream
        this.mimeType = options.mimeType
        this.state = 'inactive'
      }
      start() { this.state = 'recording' }
      stop() {
        this.state = 'inactive'
        queueMicrotask(() => this.onstop())
      }
    }
    window.MediaRecorder = EmptyRecorder
  })
  await studio(page)
  await page.getByRole('button', { name: 'Start recording' }).click()
  await page.getByRole('button', { name: 'Stop recording' }).click()
  await expect(page.getByRole('alert')).toContainText('Recording stopped before any media was saved.')
  await page.getByRole('button', { name: 'Clips', exact: true }).click()
  const recording = page.locator('.recording-row').filter({ hasText: 'Untitled broadcast' })
  await expect(recording).toContainText('No saved media')
  await expect(recording.getByRole('button', { name: 'Open Untitled broadcast' })).toBeDisabled()
})
