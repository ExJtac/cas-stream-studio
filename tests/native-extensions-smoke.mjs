import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { _electron } from '@playwright/test'
import OBSWebSocket from 'obs-websocket-js/json'

const execute = promisify(execFile)
const profile = await mkdtemp(join(tmpdir(), 'signal-native-extension-'))
const port = Number(process.env.STUDIO_OBS_TEST_PORT)
const password = process.env.STUDIO_OBS_TEST_PASSWORD
const device = process.env.STUDIO_V4L2_CAMERA
const executablePath = process.env.STUDIO_DESKTOP_BINARY
const runningWindows = process.platform === 'win32'
const gameTitle = 'Signal Foundry Direct3D Fixture'
assert(port && password, 'Use an isolated OBS test instance and its credentials.')
if (!runningWindows) assert(device, 'Configure a test v4l2loopback device.')

const obs = new OBSWebSocket()
let app
let owned
try {
  await retry(async () => {
    await obs.connect(`ws://127.0.0.1:${port}`, password, { eventSubscriptions: 0 })
    return true
  }, 'OBS did not start its test WebSocket server')
  const { obsVersion } = await obs.call('GetVersion')
  const { inputKinds } = await retry(() => obs.call('GetInputKindList'), 'OBS connected before its input kinds were ready')
  const color = inputKinds.filter(kind => /^color_source(?:_v[0-9]+)?$/.test(kind)).sort().at(-1)
  const inputKind = runningWindows ? 'game_capture' : color
  assert(inputKinds.includes(inputKind), 'The test OBS host does not expose ' + inputKind)
  const flags = ['--user-data-dir=' + profile, '--disable-dev-shm-usage']
  app = await _electron.launch({ executablePath, args: executablePath ? flags : ['.', ...flags] })
  const page = await app.firstWindow()
  page.setDefaultTimeout(25_000)
  await page.getByRole('button', { name: 'Settings', exact: true }).click()
  await page.getByRole('combobox', { name: 'Output canvas' }).selectOption('1280×720')
  await page.getByRole('button', { name: 'Extensions', exact: true }).click()
  if (!runningWindows) {
    await page.getByRole('button', { name: 'Start Linux virtual camera' }).click()
    try { await page.getByRole('button', { name: 'Stop Linux virtual camera' }).waitFor() }
    catch (error) { throw new Error('Linux camera startup. ' + (await page.getByRole('alert').allTextContents()).join(' '), { cause: error }) }
    const { stdout } = await execute(process.env.STUDIO_FFMPEG || 'ffmpeg', [
      '-hide_banner', '-loglevel', 'error', '-f', 'v4l2', '-i', device, '-frames:v', '1',
      '-vf', 'scale=1:1', '-pix_fmt', 'rgb24', '-f', 'rawvideo', 'pipe:1',
    ], { encoding: 'buffer', timeout: 15_000 })
    assert(stdout.length === 3 && stdout[2] > 30 && stdout[2] > stdout[0] + 10, `Virtual camera did not contain the program slate (${[...stdout]})`)
    await page.getByRole('button', { name: 'Stop Linux virtual camera' }).click()
    await page.getByRole('button', { name: 'Start Linux virtual camera' }).waitFor()
    console.log('Linux v4l2loopback: a separate FFmpeg reader decoded the program video from the native camera device.')
  }

  await page.getByLabel('OBS WebSocket port').fill(String(port))
  await page.getByLabel('OBS WebSocket password').fill(password)
  await page.getByRole('button', { name: 'Connect OBS', exact: true }).click()
  await page.getByRole('button', { name: 'Disconnect OBS' }).or(page.getByRole('alert').filter({ hasText: 'OBS' })).first().waitFor()
  const connectError = await page.getByRole('alert').allTextContents()
  assert.equal(await page.getByRole('button', { name: 'Disconnect OBS' }).isVisible(), true, connectError.join(' '))
  await page.getByText('OBS ' + obsVersion, { exact: true }).waitFor()
  await page.getByText('Create a source in OBS', { exact: true }).click()
  await page.getByRole('combobox', { name: 'Installed OBS input kind' }).selectOption(inputKind)
  const name = 'Signal Foundry native fixture ' + Date.now()
  await page.getByLabel('New OBS source name').fill(name)
  await page.getByRole('button', { name: 'Create OBS source' }).click()
  await page.getByText('OBS source created.', { exact: false }).waitFor()
  const { inputs } = await obs.call('GetInputList')
  owned = inputs.find(item => item.inputName === name)
  assert(owned?.inputName, 'OBS did not create the test source.')
  const input = owned.inputUuid ? { inputUuid: owned.inputUuid } : { inputName: owned.inputName }
  if (runningWindows) {
    await obs.call('SetInputSettings', { ...input, inputSettings: { capture_mode: 'window' }, overlay: true })
    const window = await retry(async () => {
      const { propertyItems } = await obs.call('GetInputPropertiesListPropertyItems', { ...input, propertyName: 'window' })
      return propertyItems.find(item => item.itemEnabled && item.itemName.includes(gameTitle))
    }, 'OBS Game Capture did not find the Direct3D fixture window')
    await obs.call('SetInputSettings', { ...input, inputSettings: { window: window.itemValue }, overlay: true })
  } else {
    await obs.call('SetInputSettings', { ...input, inputSettings: { color: 0xff0000ff, width: 640, height: 360 }, overlay: true })
  }
  await page.getByRole('button', { name: 'Open OBS projector' }).click()
  if (runningWindows) {
    await retry(async () => {
      const { imageData } = await obs.call('GetSourceScreenshot', {
        sourceName: name, imageFormat: 'png', imageWidth: 32,
      })
      return page.evaluate(async encoded => {
        const image = new Image()
        image.src = encoded
        await image.decode()
        const canvas = document.createElement('canvas')
        const context = canvas.getContext('2d')
        context.drawImage(image, 0, 0)
        const [r, g, b] = context.getImageData(12, 8, 1, 1).data
        return r > 150 && g < 80 && b < 80
      }, imageData)
    }, 'OBS Game Capture did not decode the Direct3D fixture frame')
    console.log(`OBS ${obsVersion} Game Capture decoded the Direct3D 11 fixture on Windows.`)
  }
  await page.getByRole('button', { name: 'Share projector window' }).click()
  const dialog = page.getByRole('dialog', { name: 'Choose a screen or window' })
  const button = dialog.getByRole('button', { name: new RegExp(name) })
  try { await button.click() }
  catch (error) {
    throw new Error('Projector selection. ' + (await dialog.allTextContents()).join(' ') + ' ' + (await page.getByRole('alert').allTextContents()).join(' '), { cause: error })
  }
  await page.getByRole('button', { name: 'Hide ' + name }).waitFor()
  await page.waitForFunction(() => {
    const canvas = document.querySelector('canvas[aria-label="Program feed"]')
    const [r, g, b] = canvas.getContext('2d').getImageData(canvas.width / 2, canvas.height / 2, 1, 1).data
    return r > 150 && g < 80 && b < 80
  })
  console.log(`OBS ${obsVersion} ${inputKind} projector: Signal Foundry decoded its red frame on ${process.platform}.`)

} finally {
  await app?.close()
  if (owned) await obs.call('RemoveInput', owned.inputUuid ? { inputUuid: owned.inputUuid } : { inputName: owned.inputName }).catch(() => {})
  await obs.disconnect().catch(() => {})
  await rm(profile, { recursive: true, force: true })
}

async function retry(probe, message) {
  const deadline = Date.now() + 45_000
  let lastError
  while (Date.now() < deadline) {
    try {
      const result = await probe()
      if (result) return result
    } catch (error) {
      lastError = error
    }
    await new Promise(resolve => setTimeout(resolve, 600))
  }
  throw new Error(message, { cause: lastError })
}
