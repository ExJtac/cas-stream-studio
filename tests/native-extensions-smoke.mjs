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
assert(port && password, 'Use an isolated OBS test instance and its credentials.')
assert(device, 'Configure a test v4l2loopback device.')

const obs = new OBSWebSocket()
let app
let owned
try {
  await obs.connect(`ws://127.0.0.1:${port}`, password, { eventSubscriptions: 0 })
  const { obsVersion } = await obs.call('GetVersion')
  const { inputKinds } = await obs.call('GetInputKindList')
  const color = inputKinds.filter(kind => /^color_source(?:_v[0-9]+)?$/.test(kind)).sort().at(-1)
  assert(color, 'The test OBS host needs a Color Source.')
  app = await _electron.launch({ args: ['.', '--user-data-dir=' + profile, '--disable-dev-shm-usage'] })
  const page = await app.firstWindow()
  page.setDefaultTimeout(25_000)
  await page.getByRole('button', { name: 'Settings', exact: true }).click()
  await page.getByRole('combobox', { name: 'Output canvas' }).selectOption('1280×720')
  await page.getByRole('button', { name: 'Extensions', exact: true }).click()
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

  await page.getByLabel('OBS WebSocket port').fill(String(port))
  await page.getByLabel('OBS WebSocket password').fill(password)
  await page.getByRole('button', { name: 'Connect OBS', exact: true }).click()
  await page.getByText('OBS ' + obsVersion).waitFor()
  await page.getByText('Create a source in OBS', { exact: true }).click()
  await page.getByRole('combobox', { name: 'Installed OBS input kind' }).selectOption(color)
  const name = 'Signal Foundry native fixture ' + Date.now()
  await page.getByLabel('New OBS source name').fill(name)
  await page.getByRole('button', { name: 'Create OBS source' }).click()
  await page.getByText('OBS source created.', { exact: false }).waitFor()
  const { inputs } = await obs.call('GetInputList')
  owned = inputs.find(item => item.inputName === name)
  assert(owned?.inputName, 'OBS did not create the test source.')
  await obs.call('SetInputSettings', { ...(owned.inputUuid ? { inputUuid: owned.inputUuid } : { inputName: owned.inputName }), inputSettings: { color: 0xff0000ff, width: 640, height: 360 }, overlay: true })
  await page.getByRole('button', { name: 'Open OBS projector' }).click()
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
  console.log(`OBS ${obsVersion} plugin projector: native desktop capture decoded its red test frame.`)

} finally {
  await app?.close()
  if (owned) await obs.call('RemoveInput', owned.inputUuid ? { inputUuid: owned.inputUuid } : { inputName: owned.inputName }).catch(() => {})
  await obs.disconnect().catch(() => {})
  await rm(profile, { recursive: true, force: true })
}
