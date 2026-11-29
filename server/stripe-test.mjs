import { randomUUID } from 'node:crypto'
import { field, HttpError, upstream } from './http.mjs'
import { stripeEvent } from './audience.mjs'

const endpoint = 'https://api.stripe.com/v1/checkout/sessions'
const lifetime = 60 * 60 * 1000

export function createStripeTest(publish, send = upstream) {
  const pending = new Map()
  let creating = 0

  async function start(rawKey, origin) {
    const apiKey = field(rawKey, 1024)
    if (!/^(?:sk|rk)_test_[a-zA-Z0-9]+$/.test(apiKey)) throw new HttpError(400, 'Enter a Stripe test-mode secret or restricted key.')
    const now = Date.now()
    for (const [id, entry] of pending) if (now > entry.expires) pending.delete(id)
    if (pending.size + creating >= 5) throw new HttpError(429, 'Complete or cancel a pending test checkout first.')
    creating++
    try {
      const success = origin + '/stripe-test-return?session_id={CHECKOUT_SESSION_ID}'
      const fields = new URLSearchParams({
        mode: 'payment', success_url: success, cancel_url: origin + '/stripe-test-return?canceled=1',
        expires_at: String(Math.round((now + lifetime) / 1000)),
        'payment_method_types[0]': 'card',
        'line_items[0][quantity]': '1', 'line_items[0][price_data][currency]': 'usd',
        'line_items[0][price_data][unit_amount]': '100',
        'line_items[0][price_data][product_data][name]': 'Signal Foundry sandbox donation',
      })
      const response = await send(endpoint, { method: 'POST', headers: { Authorization: 'Bearer ' + apiKey, 'Idempotency-Key': randomUUID() }, body: fields })
      const session = await response.json()
      const url = typeof session.url === 'string' ? new URL(session.url) : null
      if (session.livemode !== false || !/^cs_test_[A-Za-z0-9]+$/.test(session.id || '') || url?.origin !== 'https://checkout.stripe.com')
        throw new HttpError(502, 'Stripe did not return a test Checkout session on its verified domain.')
      pending.set(session.id, { apiKey, expires: now + lifetime })
      return { url: url.href, sessionId: session.id }
    } finally { creating-- }
  }

  async function confirm(id) {
    const entry = pending.get(id)
    if (!entry || Date.now() > entry.expires) {
      pending.delete(id)
      throw new HttpError(404, 'This test checkout expired or belongs to a different studio session.')
    }
    if (entry.complete) return { event: entry.complete }
    const session = await (await send(endpoint + '/' + encodeURIComponent(id), {
      headers: { Authorization: 'Bearer ' + entry.apiKey },
    })).json()
    if (session.id !== id || session.livemode !== false || session.payment_status !== 'paid')
      throw new HttpError(422, 'Stripe has not confirmed payment for this sandbox checkout.')
    const event = stripeEvent({ type: 'checkout.session.completed', data: { object: session } })
    if (!event) throw new HttpError(422, 'Stripe returned incomplete payment details.')
    Object.assign(event, { sandbox: true, author: 'Stripe sandbox supporter', message: 'Test donation confirmed by Stripe Checkout.' })
    await publish(event)
    entry.complete = { id: event.id, amount: event.amount }
    delete entry.apiKey
    return { event: entry.complete }
  }

  return { start, confirm }
}
