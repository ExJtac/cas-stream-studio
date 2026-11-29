import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createObs } from '../server/obs.mjs'
import { createStripeTest } from '../server/stripe-test.mjs'
import { fakeObs } from './obs-fixture.mjs'

test('OBS enumerates native plugins and scopes virtual camera creation and cleanup to the relay', async () => {
  const fixture = await fakeObs()
  const obs = createObs()
  try {
    const state = await obs.connect({ port: fixture.port })
    const original = state.program
    assert.equal(state.game, true)
    assert.equal(state.camera, true)
    assert.ok(state.inputKinds.includes('example_capture'))
    const game = await obs.input({ name: 'Game fixture', scene: original, kind: 'game_capture' })
    await obs.projector({ source: game.id })
    assert.deepEqual(fixture.state.opened, [game.id])
    await assert.rejects(obs.input({ name: 'Unknown', scene: original, kind: 'unknown' }), /unavailable/)
    fixture.state.failCamera = true
    await assert.rejects(obs.start('http://127.0.0.1:4182/program-feed#test', 'relay'), /could not start/)
    assert.equal(fixture.state.scenes.length, 1)
    assert.equal(fixture.state.program, original)
    assert.equal(fixture.state.inputs.length, 2)
    fixture.state.failCamera = false
    fixture.state.streaming = true
    await assert.rejects(obs.start('http://127.0.0.1:4182/program-feed#test', 'relay'), /recording, or stream/)
    fixture.state.streaming = false
    const running = await obs.start('http://127.0.0.1:4182/program-feed#test', 'relay')
    assert.equal(running.managedCamera, true)
    assert.equal(fixture.state.camera, true)
    assert.equal(fixture.state.scenes.length, 2)
    fixture.state.streaming = true
    await assert.rejects(obs.stop(), /using the relay scene/)
    assert.equal((await obs.status()).cleanupPending, true)
    assert.equal(fixture.state.scenes.length, 2)
    fixture.state.streaming = false
    await obs.roomClosed('different room')
    assert.equal(fixture.state.scenes.length, 2)
    await obs.roomClosed('relay')
    assert.equal(fixture.state.camera, false)
    assert.equal(fixture.state.scenes.length, 1)
    assert.equal(fixture.state.program, original)
    assert.ok(fixture.state.inputs.some(item => item.inputUuid === game.id))
  } finally {
    await obs.close()
    await fixture.close()
  }
})

test('OBS capture works when the virtual camera is unavailable', async () => {
  const fixture = await fakeObs()
  const obs = createObs()
  try {
    fixture.state.cameraAvailable = false
    const state = await obs.connect({ port: fixture.port })
    assert.equal(state.connected, true)
    assert.equal(state.game, true)
    assert.equal(state.camera, false)
    assert.equal(state.cameraActive, false)
    const game = await obs.input({ name: 'Game without virtual camera', scene: state.program, kind: 'game_capture' })
    await obs.projector({ source: game.id })
    assert.deepEqual(fixture.state.opened, [game.id])
    fixture.state.cameraAvailable = true
    assert.equal((await obs.status()).camera, true)
  } finally {
    await obs.close()
    await fixture.close()
  }
})

test('Stripe Checkout sandbox verifies receipt, rejects live keys, and publishes one labeled donation', async () => {
  const ledger = []
  const requests = []
  let paid = false
  const stripe = createStripeTest(async event => ledger.push(event), async (endpoint, options) => {
    requests.push({ endpoint, options })
    if (options.method === 'POST') return Response.json({ id: 'cs_test_ABC123', livemode: false, url: 'https://checkout.stripe.com/c/pay/cs_test_ABC123' })
    return Response.json({ id: 'cs_test_ABC123', livemode: false, payment_status: paid ? 'paid' : 'unpaid', amount_total: 100, currency: 'usd' })
  })
  await assert.rejects(stripe.start('sk_live_fixturedontuse', 'http://127.0.0.1:4182'), /test-mode/)
  assert.equal(requests.length, 0)
  const { sessionId } = await stripe.start('sk_test_fixtureOnly', 'http://127.0.0.1:4182')
  assert.equal(requests[0].options.body.get('line_items[0][price_data][unit_amount]'), '100')
  assert.match(requests[0].options.body.get('success_url'), /stripe-test-return/)
  await assert.rejects(stripe.confirm(sessionId), /has not confirmed/)
  paid = true
  assert.equal((await stripe.confirm(sessionId)).event.amount, '$1.00')
  assert.equal((await stripe.confirm(sessionId)).event.id, 'stripe:cs_test_ABC123')
  assert.equal(ledger.length, 1)
  assert.equal(ledger[0].sandbox, true)
})
