import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createHmac } from 'node:crypto'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { startStudio } from '../server/index.mjs'
import { createChatGPT } from '../server/chatgpt.mjs'
import { stripeEvent, verifyStripe, youtubeEvents } from '../server/audience.mjs'
import { destination, exportPlan, liveDestinations, liveOutputLimit } from '../server/media.mjs'
import { parseClips } from '../server/ai.mjs'
import { candidates, parseTranscript } from '../src/clips.js'
import { freshProject, readProject, source } from '../src/model.js'
import { makeProjectFile, readProjectFile } from '../src/project-file.js'

const scratch = () => mkdtemp(join(tmpdir(), 'signal-test-'))

test('project round trip retains source identity and rejects duplicate IDs', () => {
  const project = freshProject()
  assert.deepEqual(readProject(JSON.stringify(project)), project)
  project.scenes[1].id = project.scenes[0].id
  assert.throws(() => readProject(JSON.stringify(project)), /identity/)
})

test('portable projects preserve the original file bytes and isolate imported media from local keys', async () => {
  const project = freshProject()
  const slide = { ...source('image'), assetKey: 'original-image-key', x: 15 }
  const missing = source('video')
  project.scenes[0].sources.push(slide, missing)
  const original = new File([Uint8Array.of(2, 0, 255, 1)], 'slide.png', { type: 'image/png' })
  const exported = makeProjectFile(project, new Map([[slide.id, original]]))
  assert.equal(exported.missing, 1)
  const { project: imported, assets } = await readProjectFile(exported.file)
  assert.equal(imported.active, project.active)
  const [, image, video] = imported.scenes[0].sources
  assert.equal(image.id, slide.id)
  assert.equal(image.x, 15)
  assert.notEqual(image.assetKey, slide.assetKey)
  assert.notEqual(video.assetKey, missing.id)
  assert.equal(assets.has(video.assetKey), false)
  const restored = assets.get(image.assetKey)
  assert.equal(restored.name, original.name)
  assert.equal(restored.type, original.type)
  assert.deepEqual(await restored.bytes(), await original.bytes())

  const legacy = await readProjectFile(new File([JSON.stringify(project)], 'legacy.json'))
  assert.deepEqual(legacy.project, project)
  assert.equal(legacy.assets.size, 0)
})

test('caption timestamps, editorial markers, and AI ranges are validated', () => {
  const cues = parseTranscript('WEBVTT\n\n00:01.000 --> 00:12.000\nWhat if you start with the answer?\n\n00:12.000 --> 00:30.000\nThen tell viewers how it happened.')
  assert.equal(cues[0].start, 1)
  assert.equal(candidates(cues, [], 30)[0].end, 30)
  assert.equal(candidates(cues, [{ at: 11, label: 'Highlight' }], 25)[0].title, 'Highlight')
  assert.deepEqual(parseClips('{"clips":[{"start":2,"end":50,"score":300},{"start":-1,"end":18}]}', 30), [{ title: 'Suggested clip', start: 2, end: 30, score: 100, reason: '' }])
  assert.throws(() => parseClips('err', 30), /unreadable/)
})

test('live destination and MP4 crop parameters preserve caller choices', () => {
  assert.equal(destination('rtmps://example.org/live/key?channel=alpha'), 'rtmps://example.org/live/key?channel=alpha')
  assert.throws(() => destination('file:///tmp/recording'), /RTMP/)
  const args = exportPlan(new URLSearchParams({ start: '5', end: '12', shape: 'vertical', crop: '70' }))
  assert.deepEqual(args.slice(0, 4), ['-ss', '5', '-t', '7'])
  assert.match(args[5], /crop=1080:1920:\(in_w-out_w\)\*0.7/)
  assert.throws(() => exportPlan(new URLSearchParams({ start: 10, end: 2 })), /valid clip/)
})

test('stream setup validates the batch and joins keys without losing URL options', () => {
  const config = { destinations: [
    { provider: 'youtube', key: 'test-youtube' },
    { provider: 'kick', server: 'rtmps://example.org:443/app/?route=a%2Bb', key: 'test-kick?option=1' },
    { provider: 'twitch', key: 'test-twitch?bandwidthtest=true' },
    { provider: 'custom', server: 'rtmp://127.0.0.1/live/test-custom' },
  ] }
  assert.deepEqual(liveDestinations(config).map(item => item.url), [
    'rtmps://a.rtmps.youtube.com:443/live2/test-youtube',
    'rtmps://example.org:443/app/test-kick?route=a%2Bb&option=1',
    'rtmp://live.twitch.tv/app/test-twitch?bandwidthtest=true',
    'rtmp://127.0.0.1/live/test-custom',
  ])
  assert.equal(liveDestinations({ url: 'rtmp://localhost/live/legacy' })[0].url, 'rtmp://localhost/live/legacy')
  assert.throws(() => liveDestinations({ destinations: Array(liveOutputLimit + 1).fill(config.destinations[0]) }), /Choose between/)
  assert.throws(() => liveDestinations({ destinations: [config.destinations[0], config.destinations[0]] }), /Destination 2.*already/)
  assert.throws(() => liveDestinations({ destinations: [{ provider: 'rumble', server: 'rtmp://example.org/live', key: '' }] }), /Enter the stream key/)
  assert.throws(() => liveDestinations({ destinations: [{ provider: 'kick', server: 'rtmps://example.org/app', key: 'rtmps://example.org/app/private-value' }] }), { message: 'Destination 1. Enter the stream key by itself.' })
})

test('live tickets reserve encoder capacity for the whole batch and keep accepting a legacy single URL', async () => {
  const directory = await scratch()
  const studio = await startStudio({ port: 0, directory })
  const create = input => fetch(`http://127.0.0.1:${studio.address.port}/api/live`, {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(input),
  })
  const group = count => ({ destinations: Array.from({ length: count }, (_, index) => ({ provider: 'custom', server: `rtmp://localhost/live/test-${index}` })) })
  try {
    const bulk = await create(group(liveOutputLimit - 1))
    assert.equal(bulk.status, 200)
    assert.deepEqual(Object.keys(await bulk.json()), ['ticket'])
    assert.equal((await create(group(2))).status, 429)
    assert.equal((await create({ url: 'rtmp://localhost/live/single' })).status, 200)
    assert.equal((await create(group(1))).status, 429)
    assert.equal((await create({ ...group(1), format: 'file' })).status, 400)
  } finally {
    await studio.close()
    await rm(directory, { recursive: true, force: true })
  }
})

test('Stripe payloads are authenticated and YouTube Super Chats retain display amounts', () => {
  const now = Date.now()
  const stamp = Math.floor(now / 1000)
  const event = { type: 'checkout.session.completed', data: { object: { id: 'cs_test', payment_status: 'paid', amount_total: 325, currency: 'usd', custom_fields: [{ key: 'display_name', text: { value: 'Riley' } }] } } }
  const bytes = Buffer.from(JSON.stringify(event))
  const signature = createHmac('sha256', 'test-key').update(stamp + '.').update(bytes).digest('hex')
  assert.equal(verifyStripe(bytes, `t=${stamp},v1=${signature}`, 'test-key', now), true)
  assert.equal(verifyStripe(Buffer.from('{}'), `t=${stamp},v1=${signature}`, 'test-key', now), false)
  assert.equal(verifyStripe(bytes, `t=${stamp},v1=${signature}`, 'test-key', now + 600_000), false)
  assert.equal(stripeEvent(event).amount, '$3.25')
  const paid = youtubeEvents([{ id: 'paid-one', snippet: { superChatDetails: { amountDisplayString: '€5.00', userComment: 'Great show!' } }, authorDetails: { displayName: 'Riley' } }])
  assert.deepEqual(paid.map(({ type, author, amount, message }) => [type, author, amount, message]), [['superchat', 'Riley', '€5.00', 'Great show!']])
})

test('ChatGPT login binds state and PKCE, stores a verified account, refreshes and signs out', async () => {
  const dir = await scratch()
  let authUrl, codeExchange, refreshes = 0
  const account = await createChatGPT(dir, true, {
    async verify(_token, audience) {
      assert.equal(audience, 'oaiapp_test')
      return { sub: 'verified-account', nonce: authUrl.searchParams.get('nonce'), email: 'test@example.org' }
    },
    async exchange(input) {
      if (input.grant_type === 'refresh_token') {
        refreshes++
        assert.equal(input.client_id, 'oaiapp_test')
        return { access_token: 'refreshed', expires_in: 3600 }
      }
      codeExchange = input
      return { id_token: 'fixture-id', access_token: 'fixture-access', refresh_token: 'fixture-refresh', expires_in: 1, scope: 'openid chatgpt.tokens.use.direct' }
    },
    async revoke() {},
  })
  try {
    authUrl = new URL((await account.start()).url)
    assert.equal(authUrl.origin, 'https://auth.openai.com')
    assert.equal(authUrl.searchParams.get('client_id'), 'dynamic_agent_client')
    assert.equal(authUrl.searchParams.get('code_challenge_method'), 'S256')
    const callback = new URL(authUrl.searchParams.get('redirect_uri'))
    assert.equal(callback.hostname, '127.0.0.1')
    callback.search = 'state=wrong&code=fixture&client_id=oaiapp_test'
    assert.equal((await fetch(callback)).status, 400)
    assert.equal(codeExchange, undefined)
    callback.searchParams.set('state', authUrl.searchParams.get('state'))
    assert.equal((await fetch(callback)).status, 200)
    assert.equal(codeExchange.code, 'fixture')
    assert.ok(codeExchange.code_verifier.length >= 43)
    assert.equal(account.status().email, 'test@example.org')
    assert.equal(account.status().connected, true)
    assert.deepEqual(await Promise.all([account.token(), account.token()]), ['refreshed', 'refreshed'])
    assert.equal(refreshes, 1)
    const profile = JSON.parse(await readFile(join(dir, 'chatgpt-account.json'), 'utf8'))
    assert.equal(profile.subject, 'verified-account')
    assert.equal((await account.signOut()).signedIn, false)
  } finally { account.close(); await rm(dir, { recursive: true, force: true }) }
})

test('studio rejects cross-origin API access and persists manual audience events across restarts', async () => {
  const dir = await scratch()
  const options = { port: 0, directory: dir }
  let local = await startStudio(options)
  const url = () => `http://127.0.0.1:${local.address.port}/api/audience`
  const post = { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ author: 'Mira', amount: '$12', message: 'Well done.' }) }
  try {
    assert.equal((await fetch(url(), { ...post, headers: { ...post.headers, Origin: 'https://outside.example' } })).status, 403)
    assert.equal((await fetch(url(), post)).status, 201)
    await local.close()
    local = await startStudio(options)
    const { events } = await (await fetch(url())).json()
    assert.deepEqual(events.map(event => [event.author, event.amount]), [['Mira', '$12']])
  } finally { await local.close(); await rm(dir, { recursive: true, force: true }) }
})

test('signed Stripe and Twitch events enter the audience queue only once', async () => {
  const dir = await scratch()
  const keys = { STUDIO_STRIPE_WEBHOOK_SECRET: 'local-stripe-fixture', STUDIO_TWITCH_WEBHOOK_SECRET: 'local-twitch-fixture', STUDIO_STRIPE_PAYMENT_LINK_ID: 'plink_show' }
  const previous = Object.fromEntries(Object.keys(keys).map(key => [key, process.env[key]]))
  Object.assign(process.env, keys)
  const studio = await startStudio({ port: 0, directory: dir })
  for (const [key, value] of Object.entries(previous)) {
    if (value === undefined) delete process.env[key]
    else process.env[key] = value
  }
  const base = `http://127.0.0.1:${studio.address.port}`
  const timestamp = new Date().toISOString()
  const stripeTime = Math.floor(Date.now() / 1000)
  const stripe = JSON.stringify({ type: 'checkout.session.completed', data: { object: { id: 'cs_fixture', payment_status: 'paid', amount_total: 505, currency: 'usd', payment_link: 'plink_show' } } })
  const stripeSignature = createHmac('sha256', keys.STUDIO_STRIPE_WEBHOOK_SECRET).update(`${stripeTime}.${stripe}`).digest('hex')
  const twitch = JSON.stringify({ subscription: { type: 'channel.cheer' }, event: { user_name: 'Ari', bits: 100, message: 'Great show' } })
  const twitchSignature = createHmac('sha256', keys.STUDIO_TWITCH_WEBHOOK_SECRET).update('fixture-id' + timestamp + twitch).digest('hex')
  const stripePost = { method: 'POST', headers: { 'Stripe-Signature': `t=${stripeTime},v1=${stripeSignature}` }, body: stripe }
  const twitchPost = { method: 'POST', headers: { 'Twitch-Eventsub-Message-Id': 'fixture-id', 'Twitch-Eventsub-Message-Timestamp': timestamp, 'Twitch-Eventsub-Message-Signature': 'sha256=' + twitchSignature, 'Twitch-Eventsub-Message-Type': 'notification' }, body: twitch }
  try {
    assert.equal((await fetch(base + '/api/stripe', { ...stripePost, body: '{}' })).status, 400)
    assert.equal((await fetch(base + '/api/twitch', { ...twitchPost, body: '{}' })).status, 403)
    for (let i = 0; i < 2; i++) {
      assert.equal((await fetch(base + '/api/stripe', stripePost)).status, 200)
      assert.equal((await fetch(base + '/api/twitch', twitchPost)).status, 204)
    }
    const { events } = await (await fetch(base + '/api/audience/export')).json()
    assert.deepEqual(events.map(({ platform, amount, currency }) => [platform, amount, currency]), [['Stripe', '$5.05', 'USD'], ['Twitch', '100 Bits', 'Bits']])
  } finally { await studio.close(); await rm(dir, { recursive: true, force: true }) }
})
