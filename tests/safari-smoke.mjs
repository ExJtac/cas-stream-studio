import assert from 'node:assert/strict'

const driver = process.env.STUDIO_SAFARI_DRIVER_URL || 'http://127.0.0.1:47651'
const studio = process.env.STUDIO_SAFARI_URL || 'http://127.0.0.1:4181'
const elementId = 'element-6066-11e4-a52e-4f735466cecf'

async function rpc(path, input, method = input === undefined ? 'GET' : 'POST') {
  const response = await fetch(driver + path, {
    method,
    ...(input === undefined ? {} : { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(input) }),
    signal: AbortSignal.timeout(20_000),
  })
  const { value } = await response.json()
  if (!response.ok) throw new Error(value?.message || `Safari WebDriver returned ${response.status}.`)
  return value
}

const opened = await rpc('/session', { capabilities: { alwaysMatch: { browserName: 'safari' } } })
const base = '/session/' + opened.sessionId
const script = source => rpc(base + '/execute/sync', { script: source, args: [] })
async function click(selector) {
  const element = await rpc(base + '/element', { using: 'css selector', value: selector })
  await rpc(base + '/element/' + element[elementId] + '/click', {})
}

async function until(check, expected) {
  for (let attempt = 0; attempt < 60; attempt++) {
    if (await check()) return
    await new Promise(resolve => setTimeout(resolve, 250))
  }
  throw new Error('Safari did not reach ' + expected + '.')
}

try {
  await rpc(base + '/url', { url: studio })
  await until(() => script('return document.querySelector("h1")?.textContent === "Production studio"'), 'the production studio')
  await click('button.record-button')
  await until(() => script('return document.querySelector(".rec-display strong")?.textContent >= "00:00:01"'), 'one second of recorded program video')
  await click('button.record-button')
  await until(() => script('return document.querySelector("[role=status]")?.textContent.includes("Recording saved")'), 'a saved recording')
  await click('aside button[title="Clips"]')
  await until(() => script('return Boolean(document.querySelector(".recording-row"))'), 'the recording library')
  await click('.recording-row button[aria-label^="Open "]')
  await until(() => script('return document.querySelector(".edit-monitor video")?.readyState >= 2'), 'a decoded frame')
  assert(opened.capabilities.browserName === 'safari')
  console.log(`Native Safari ${opened.capabilities.browserVersion} recorded and decoded a saved program video.`)
} finally {
  await rpc(base, undefined, 'DELETE')
}
