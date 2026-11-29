import { expect } from '@playwright/test'
import { execFile, spawn } from 'node:child_process'
import { mkdtemp } from 'node:fs/promises'
import { createServer } from 'node:net'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { promisify } from 'node:util'

const ffmpeg = process.env.STUDIO_FFMPEG || 'ffmpeg'
const exec = promisify(execFile)

async function listen(server) {
  await new Promise((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', resolve)
  })
  return `rtmp://127.0.0.1:${server.address().port}/live`
}

function close(server) {
  return new Promise(resolve => server.close(resolve))
}

export async function receiver(directory, name) {
  const reservation = createServer()
  const server = await listen(reservation)
  await close(reservation)
  const key = name + '-fixture-key'
  const file = join(directory, name + '.flv')
  const sink = spawn(ffmpeg, ['-hide_banner', '-loglevel', 'warning', '-listen', '1', '-i', `${server}/${key}`, '-c', 'copy', '-y', file], { stdio: ['ignore', 'ignore', 'pipe'] })
  let trace = ''
  sink.stderr.on('data', chunk => { trace += chunk })
  sink.once('error', error => { trace += error.message })
  const closed = new Promise(resolve => sink.once('close', resolve))
  return {
    server, key,
    async verify() {
      try {
        const finished = await Promise.race([closed.then(() => true), delay(10_000, false, { ref: false })])
        if (!finished) throw new Error('The RTMP receiver did not close after the stream ended.')
        await exec(ffmpeg, ['-hide_banner', '-v', 'error', '-xerror', '-abort_on', 'empty_output_stream', '-i', file, '-map', '0:v:0', '-map', '0:a:0', '-f', 'null', '-'], { timeout: 10_000 })
      } catch (error) { throw new Error(`The RTMP receiver did not decode video and audio.\n${trace}`, { cause: error }) }
    },
    async stop() { sink.kill(); await closed },
  }
}

export async function verifyMultistream(page, directory) {
  const captureDir = await mkdtemp(join(directory, 'multistream-'))
  const refused = createServer(socket => socket.destroy())
  const unavailable = await listen(refused)
  const receivers = []
  try {
    const kick = await receiver(captureDir, 'kick')
    receivers.push(kick)
    const rumble = await receiver(captureDir, 'rumble')
    receivers.push(rumble)
    await page.getByRole('button', { name: 'Go live', exact: true }).click()
    const dialog = page.getByRole('dialog', { name: 'Go live' })
    const first = dialog.getByRole('group', { name: 'Destination 1' })
    await expect(first.getByLabel('Server URL')).toHaveValue('rtmps://a.rtmps.youtube.com:443/live2')
    await expect(first.getByRole('link', { name: 'YouTube setup guide' })).toBeVisible()
    await first.getByLabel('Platform').selectOption('kick')
    await first.getByLabel('Server URL').fill(kick.server)
    await first.getByLabel('Stream key').fill(kick.key)
    await dialog.getByRole('button', { name: 'Add destination' }).click()
    const second = dialog.getByRole('group', { name: 'Destination 2' })
    await second.getByLabel('Platform').selectOption('rumble')
    await second.getByLabel('Server URL').fill(rumble.server)
    await second.getByLabel('Stream key').fill(rumble.key)
    await dialog.getByRole('button', { name: 'Add destination' }).click()
    const third = dialog.getByRole('group', { name: 'Destination 3' })
    await third.getByLabel('Platform').selectOption('custom')
    await third.getByLabel('RTMP destination').fill(unavailable + '/reject')
    await dialog.getByRole('button', { name: 'Start stream' }).click()

    const statuses = page.getByRole('list', { name: 'Streaming destinations' })
    const kickStatus = statuses.getByRole('listitem').filter({ hasText: 'Kick' })
    const rumbleStatus = statuses.getByRole('listitem').filter({ hasText: 'Rumble' })
    const customStatus = statuses.getByRole('listitem').filter({ hasText: 'Custom RTMP' })
    await expect(customStatus).toContainText('Failed', { timeout: 20_000 })
    await expect(kickStatus).toContainText('Sending', { timeout: 20_000 })
    await expect(rumbleStatus).toContainText('Sending', { timeout: 20_000 })
    await expect(statuses).not.toContainText('fixture-key')
    await page.getByRole('button', { name: 'End live stream' }).click()
    await expect(page.getByRole('button', { name: 'Go live', exact: true })).toBeVisible({ timeout: 15_000 })
    await expect(kickStatus).toContainText('Ended')
    await expect(rumbleStatus).toContainText('Ended')
    await Promise.all(receivers.map(output => output.verify()))
  } finally {
    await Promise.all([close(refused), ...receivers.map(output => output.stop())])
  }
}
