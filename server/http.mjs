import { timingSafeEqual } from 'node:crypto'

export class HttpError extends Error {
  constructor(status, message) { super(message); this.status = status }
}

export function equal(left, right) {
  if (typeof left !== 'string' || typeof right !== 'string') return false
  const a = Buffer.from(left)
  const b = Buffer.from(right)
  return a.length === b.length && timingSafeEqual(a, b)
}

export function reply(res, status, value) {
  res.writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' })
  res.end(JSON.stringify(value))
}

export async function bytes(req, limit = 512 * 1024) {
  let total = 0
  const chunks = []
  for await (const chunk of req.iterator({ destroyOnReturn: false })) {
    total += chunk.length
    if (total > limit) {
      req.resume()
      throw new HttpError(413, 'The request is too large.')
    }
    chunks.push(chunk)
  }
  return Buffer.concat(chunks)
}

export async function body(req) {
  try { return JSON.parse(await bytes(req)) } catch (error) {
    if (error instanceof HttpError) throw error
    throw new HttpError(400, 'Expected a JSON request.')
  }
}

export function field(value, limit = 120, fallback = '') {
  return typeof value === 'string' ? value.trim().slice(0, limit) || fallback : fallback
}

export async function upstream(url, options = {}) {
  let result
  const deadline = AbortSignal.timeout(90_000)
  const signal = options.signal ? AbortSignal.any([options.signal, deadline]) : deadline
  try { result = await fetch(url, { ...options, signal, redirect: 'error' }) }
  catch { throw new HttpError(502, 'The provider could not be reached.') }
  if (!result.ok) {
    await result.body?.cancel()
    const guidance = { 401: 'Check the credential or sign in again.', 403: 'Check the account permissions and model access.', 429: 'Check the provider usage limit and billing.' }
    throw new HttpError(502, `Provider returned ${result.status}. ${guidance[result.status] || 'Check the selected model and provider settings.'}`)
  }
  return result
}
