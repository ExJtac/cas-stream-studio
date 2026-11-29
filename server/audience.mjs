import { appendFile, mkdir, readFile } from 'node:fs/promises'
import { dirname } from 'node:path'
import { createHmac, randomUUID } from 'node:crypto'
import { bytes, equal, field, HttpError, reply, upstream } from './http.mjs'

export function youtubeEvents(items) {
  return (Array.isArray(items) ? items : []).flatMap(item => {
    const snippet = item?.snippet
    if (typeof item?.id !== 'string' || !snippet) return []
    const paid = snippet.superChatDetails || snippet.superStickerDetails
    if (!paid && snippet.type !== 'textMessageEvent') return []
    return [{
      id: `youtube:${item.id}`, platform: 'YouTube', type: paid ? 'superchat' : 'chat',
      author: field(item.authorDetails?.displayName, 120, 'YouTube viewer'),
      message: field(paid?.userComment || snippet.displayMessage, 800, paid ? 'Sent a Super Sticker' : ''),
      currency: field(paid?.currency, 3), amountMinor: paid && /^\d{1,25}$/.test(String(paid.amountMicros)) ? String(paid.amountMicros) : undefined, scale: paid ? 6 : undefined,
      amount: field(paid?.amountDisplayString, 50), at: Date.parse(snippet.publishedAt) || Date.now(),
    }]
  })
}

export function verifyStripe(body, signature, secret, now = Date.now()) {
  if (typeof signature !== 'string' || !secret) return false
  const entries = signature.split(',').map(item => item.trim().split('='))
  const stamp = Number(entries.find(([kind]) => kind === 't')?.[1])
  if (!Number.isSafeInteger(stamp) || Math.abs(now / 1000 - stamp) > 300) return false
  const digest = createHmac('sha256', secret).update(`${stamp}.`).update(body).digest('hex')
  return entries.some(([kind, value]) => kind === 'v1' && equal(digest, value))
}

export function stripeEvent(event) {
  if (!['checkout.session.completed', 'checkout.session.async_payment_succeeded'].includes(event?.type)) return null
  const payload = event.data?.object
  if (!payload || payload.payment_status !== 'paid' || typeof payload.id !== 'string' || !Number.isSafeInteger(payload.amount_total)) return null
  const currency = typeof payload.currency === 'string' ? payload.currency.toUpperCase() : ''
  if (!/^[A-Z]{3}$/.test(currency)) return null
  const display = new Intl.NumberFormat('en', { style: 'currency', currency })
  const minor = ['ISK', 'UGX'].includes(currency) ? 2 : display.resolvedOptions().maximumFractionDigits
  return {
    id: `stripe:${payload.id}`, platform: 'Stripe', type: 'donation', at: Number(event.created) * 1000 || Date.now(),
    author: field(payload.custom_fields?.find(item => item.key === 'display_name')?.text?.value, 120, 'Supporter'),
    message: field(payload.custom_fields?.find(item => item.key === 'message')?.text?.value, 800, 'Thanks for the show!'),
    ...(payload.livemode === false ? { sandbox: true } : {}),
    amount: display.format(payload.amount_total / 10 ** minor), currency, amountMinor: String(payload.amount_total), scale: minor,
  }
}

export function verifyTwitch(headers, raw, secret, now = Date.now()) {
  const id = headers['twitch-eventsub-message-id']
  const timestamp = headers['twitch-eventsub-message-timestamp']
  const signature = headers['twitch-eventsub-message-signature']
  const at = Date.parse(timestamp)
  if (!secret || typeof id !== 'string' || typeof timestamp !== 'string' || !Number.isFinite(at) || Math.abs(now - at) > 600_000) return false
  const digest = createHmac('sha256', secret).update(id).update(timestamp).update(raw).digest('hex')
  return equal(signature, 'sha256=' + digest)
}

export function twitchEvent(data, id, at) {
  const event = data?.event
  if (data?.subscription?.type !== 'channel.cheer' || !event || !Number.isSafeInteger(event.bits) || event.bits <= 0) return null
  return {
    id: `twitch:${id}`, platform: 'Twitch', type: 'cheer', at,
    author: event.is_anonymous ? 'Anonymous supporter' : field(event.user_name, 120, 'Twitch viewer'),
    message: field(event.message, 800, 'Cheered on the show!'),
    amount: `${event.bits.toLocaleString('en')} Bits`, currency: 'Bits', amountMinor: String(event.bits), scale: 0,
  }
}

export function createAudience(path, { stripeSecret, paymentLink, paymentLinkId, twitchSecret, youtubeFetch = upstream }) {
  const events = new Map()
  const loaded = readFile(path, 'utf8').then(text => {
    for (const line of text.split('\n')) {
      if (!line) continue
      try { const event = JSON.parse(line); if (event.id) events.set(event.id, event) } catch { /* retain other complete journal lines */ }
    }
  }).catch(error => { if (error.code !== 'ENOENT') throw error })
  let tail = Promise.resolve()
  function add(batch) {
    const operation = tail.then(async () => {
      await loaded
      const fresh = [...new Map(batch.map(event => [event.id, event])).values()].filter(event => !events.has(event.id))
      if (!fresh.length) return
      await mkdir(dirname(path), { recursive: true, mode: 0o700 })
      await appendFile(path, fresh.map(event => JSON.stringify(event)).join('\n') + '\n', { mode: 0o600 })
      fresh.forEach(event => events.set(event.id, event))
    })
    tail = operation.catch(() => {})
    return operation
  }
  return {
    publish: event => add([event]),
    async export() { await loaded; return [...events.values()] },
    async read() { await loaded; return { events: [...events.values()].slice(-300).reverse(), paymentLink, stripe: Boolean(stripeSecret), twitch: Boolean(twitchSecret) } },
    async stripe(req, res) {
      if (!stripeSecret) throw new HttpError(404, 'Stripe donations are not configured.')
      const raw = await bytes(req, 1024 * 1024)
      if (!verifyStripe(raw, req.headers['stripe-signature'], stripeSecret)) throw new HttpError(400, 'Invalid Stripe signature.')
      let parsed
      try { parsed = JSON.parse(raw) } catch { throw new HttpError(400, 'Invalid Stripe event.') }
      const event = !paymentLinkId || parsed?.data?.object?.payment_link === paymentLinkId ? stripeEvent(parsed) : null
      if (event) await add([event])
      reply(res, 200, { received: true })
    },
    async twitch(req, res) {
      if (!twitchSecret) throw new HttpError(404, 'Twitch EventSub is not configured.')
      const raw = await bytes(req, 1024 * 1024)
      if (!verifyTwitch(req.headers, raw, twitchSecret)) throw new HttpError(403, 'Invalid Twitch EventSub signature.')
      let data
      try { data = JSON.parse(raw) } catch { throw new HttpError(400, 'Invalid Twitch event.') }
      const type = req.headers['twitch-eventsub-message-type']
      if (type === 'webhook_callback_verification' && typeof data.challenge === 'string') {
        res.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8' })
        res.end(data.challenge)
        return
      }
      if (type === 'notification') {
        const event = twitchEvent(data, req.headers['twitch-eventsub-message-id'], Date.parse(req.headers['twitch-eventsub-message-timestamp']))
        if (event) await add([event])
      }
      res.writeHead(204)
      res.end()
    },
    async manual(input) {
      const message = field(input.message, 800)
      if (!message) throw new HttpError(400, 'Enter a message for the audience queue.')
      const event = { id: randomUUID(), platform: 'Manual', type: input.amount ? 'donation' : 'chat', author: field(input.author, 120, 'Viewer'), message, amount: field(input.amount, 50), at: Date.now() }
      await add([event])
      return event
    },
    async discoverYouTube(input) {
      const token = field(input.token, 2048)
      const video = field(input.video, 300)
      if (!token) throw new HttpError(400, 'Enter an authorized YouTube access token.')
      let id = video
      if (video.includes('/')) {
        try {
          const url = new URL(video)
          if (['www.youtube.com', 'youtube.com', 'm.youtube.com'].includes(url.hostname)) {
            id = url.pathname.startsWith('/live/') ? url.pathname.split('/')[2] : url.searchParams.get('v')
          } else if (url.hostname === 'youtu.be') id = url.pathname.slice(1)
          else id = null
        } catch { id = null }
      }
      if (!id || !/^[a-zA-Z0-9_-]{11}$/.test(id)) throw new HttpError(400, 'Enter a YouTube live video link or its 11-character ID.')
      const endpoint = new URL('https://www.googleapis.com/youtube/v3/videos')
      endpoint.search = new URLSearchParams({ part: 'liveStreamingDetails', id })
      const result = await (await youtubeFetch(endpoint, { headers: { Authorization: `Bearer ${token}` } })).json()
      const chatId = result.items?.[0]?.liveStreamingDetails?.activeLiveChatId
      if (!chatId) throw new HttpError(404, 'YouTube did not report an active chat for this video. Verify that the broadcast is live with chat enabled.')
      return { chatId }
    },
    async youtube(input) {
      const token = field(input.token, 2048)
      const chatId = field(input.chatId, 256)
      if (!chatId || !token) throw new HttpError(400, 'Enter a live chat ID and a YouTube OAuth access token.')
      const endpoint = new URL('https://www.googleapis.com/youtube/v3/liveChat/messages')
      endpoint.search = new URLSearchParams({ part: 'id,snippet,authorDetails', liveChatId: chatId, maxResults: '200' })
      if (input.cursor) endpoint.searchParams.set('pageToken', input.cursor)
      const response = await youtubeFetch(endpoint, { headers: { Authorization: `Bearer ${token}` } })
      const page = await response.json()
      await add(youtubeEvents(page.items))
      return { cursor: page.nextPageToken, nextMs: Math.max(page.pollingIntervalMillis || 5000, 2000), ended: Boolean(page.offlineAt) }
    },
  }
}
