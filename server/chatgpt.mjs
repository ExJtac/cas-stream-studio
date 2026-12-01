import { createServer } from 'node:http'
import { randomBytes, randomUUID, createHash } from 'node:crypto'
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { createRemoteJWKSet, jwtVerify } from 'jose'
import { equal, HttpError, upstream } from './http.mjs'

const issuer = 'https://auth.openai.com'
const resource = 'https://api.openai.com/v1'
const scopes = 'openid profile email offline_access resource.invoke chatgpt.tokens.use.direct'
const shared = 'chatgpt.tokens.use.direct'
const jwk = createRemoteJWKSet(new URL(issuer + '/.well-known/jwks.json'))
const random = () => randomBytes(32).toString('base64url')
const form = values => ({ method: 'POST', body: new URLSearchParams(values) })

async function exchange(values) {
  return (await upstream(issuer + '/api/accounts/oauth/token', form({ ...values, resource }))).json()
}

function withTokens(profile, result) {
  return {
    ...profile, access: result.access_token, refresh: result.refresh_token || profile.refresh,
    expires: Date.now() + Number(result.expires_in || 0) * 1000,
    scopes: typeof result.scope === 'string' ? result.scope.split(/\s+/) : profile.scopes || [],
  }
}

async function readJSON(path) {
  try { return JSON.parse(await readFile(path, 'utf8')) } catch (error) { if (error.code === 'ENOENT') return null; throw error }
}

async function atomicJSON(path, value) {
  const scratch = `${path}.${randomUUID()}.tmp`
  try {
    await writeFile(scratch, JSON.stringify(value), { mode: 0o600, flag: 'wx' })
    await rename(scratch, path)
  } finally { await rm(scratch, { force: true }) }
}

export async function createChatGPT(directory, local, injected = {}) {
  const accountFile = join(directory, 'chatgpt-account.json')
  const hostFile = join(directory, 'chatgpt-host.json')
  let profile = local ? await readJSON(accountFile) : null
  let attempt
  let refreshing
  let failure = ''
  const verify = injected.verify || (async (token, audience) => (await jwtVerify(token, jwk, { issuer, audience })).payload)
  const tokenExchange = injected.exchange || exchange

  function status() {
    return { available: local, connected: Boolean(profile?.access && profile.scopes?.includes(shared)), email: profile?.email || '', signedIn: Boolean(profile), pending: Boolean(attempt), failure }
  }

  async function start() {
    if (!local) throw new HttpError(403, 'ChatGPT plan sign-in is available on desktop and the local browser studio.')
    if (attempt) {
      if (!attempt.url) throw new HttpError(409, 'ChatGPT sign-in is starting.')
      return { url: attempt.url }
    }
    const run = { state: random(), nonce: random(), verifier: random(), selected: profile }
    attempt = run
    failure = ''
    try {
      await mkdir(directory, { recursive: true, mode: 0o700 })
      let hostId = await readJSON(hostFile)
      if (!hostId) {
        hostId = 'urn:uuid:' + randomUUID()
        await atomicJSON(hostFile, hostId)
      }
      if (attempt !== run) throw new HttpError(409, 'ChatGPT sign-in was canceled.')
      const callback = createServer(async (req, res) => {
        const query = new URL(req.url, run.redirect)
        const respond = (code, message) => {
          res.writeHead(code, { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer' })
          res.end(message)
        }
        if (req.method !== 'GET' || query.pathname !== '/auth/callback') return respond(404, 'Unknown route.')
        if (!equal(query.searchParams.get('state'), run.state) || run.used || attempt !== run)
          return respond(400, 'This sign-in response does not match the current attempt.')
        run.used = true
        let settled
        run.completion = new Promise(resolve => { settled = resolve })
        try {
          if (query.searchParams.has('error')) throw new Error('ChatGPT sign-in was denied or canceled.')
          const returnedId = query.searchParams.get('client_id')
          const clientId = run.selected?.clientId || returnedId
          const code = query.searchParams.get('code')
          if (!code || !clientId || clientId === 'dynamic_agent_client' || returnedId && returnedId !== clientId)
            throw new Error('ChatGPT returned an incomplete registration. Start sign-in again.')
          const result = await tokenExchange({
            grant_type: 'authorization_code', client_id: clientId, code, code_verifier: run.verifier, redirect_uri: run.redirect,
          })
          const identity = await verify(result.id_token, clientId)
          if (typeof identity.sub !== 'string' || !equal(identity.nonce, run.nonce) || run.selected && identity.sub !== run.selected.subject)
            throw new Error('ChatGPT returned a different identity or an invalid sign-in response.')
          if (attempt !== run) throw new Error('This sign-in attempt expired.')
          const next = withTokens({ clientId, subject: identity.sub, email: identity.email || '', idToken: result.id_token }, result)
          await atomicJSON(accountFile, next)
          profile = next
          respond(200, 'ChatGPT is connected. Return to CAS Stream Studio.')
        } catch (error) {
          failure = error instanceof HttpError ? error.message : 'ChatGPT sign-in did not complete. Check the selected account and try again.'
          respond(400, failure)
        } finally { finish(run); settled() }
      })
      run.server = callback
      await new Promise((resolve, reject) => {
        callback.once('error', reject)
        callback.listen(0, '127.0.0.1', resolve)
      })
      run.redirect = `http://127.0.0.1:${callback.address().port}/auth/callback`
      const url = new URL(issuer + '/api/accounts/authorize')
      url.search = new URLSearchParams({
        client_id: run.selected?.clientId || 'dynamic_agent_client',
        ...(run.selected ? { id_token_hint: run.selected.idToken } : { agent_name_hint: 'CAS Stream Studio' }),
        ext_agent_host_id: hostId, response_type: 'code', redirect_uri: run.redirect, scope: scopes, resource,
        state: run.state, nonce: run.nonce, code_challenge_method: 'S256',
        code_challenge: createHash('sha256').update(run.verifier).digest('base64url'),
      })
      run.url = url.href
      run.timeout = setTimeout(() => {
        failure = 'ChatGPT sign-in expired. Start again when you are ready.'
        finish(run)
      }, 360_000)
      run.timeout.unref()
      return { url: run.url }
    } catch (error) { finish(run); throw error }
  }

  function finish(run) {
    if (!run) return
    clearTimeout(run.timeout)
    run.server?.close()
    if (attempt === run) attempt = null
  }

  async function token() {
    if (!status().connected) throw new HttpError(401, 'Connect ChatGPT and grant plan usage for CAS Stream Studio.')
    if (profile.expires > Date.now() + 30_000) return profile.access
    if (!profile.refresh) throw new HttpError(401, 'The ChatGPT session expired. Sign in again.')
    if (!refreshing) {
      const previous = profile
      refreshing = (async () => {
        const result = await tokenExchange({ grant_type: 'refresh_token', client_id: previous.clientId, refresh_token: previous.refresh })
        if (profile !== previous) throw new HttpError(409, 'The ChatGPT connection changed.')
        const next = withTokens(previous, result)
        await atomicJSON(accountFile, next)
        profile = next
        if (!status().connected) throw new HttpError(401, 'ChatGPT plan usage permission was revoked.')
        return next.access
      })().finally(() => { refreshing = null })
    }
    return refreshing
  }

  async function models() {
    const response = await upstream(resource + '/models', { headers: { Authorization: 'Bearer ' + await token() } })
    return (await response.json()).models?.filter(model => model.visibility === 'list' && model.slug)
      .map(model => ({ id: model.slug, label: model.display_name || model.slug })) || []
  }

  const revokeGrant = injected.revoke || (async previous => {
    const discovery = await (await upstream(issuer + '/.well-known/openid-configuration')).json()
    const revoke = new URL(discovery.revocation_endpoint)
    if (revoke.origin !== issuer) throw new Error('Unexpected revocation endpoint')
    await upstream(revoke, form({ token: previous.refresh, token_type_hint: 'refresh_token', client_id: previous.clientId }))
  })

  async function signOut() {
    const pending = attempt
    finish(pending)
    if (pending?.completion) await pending.completion
    if (refreshing) await refreshing.catch(() => {})
    const previous = profile
    profile = null
    failure = ''
    await rm(accountFile, { force: true })
    if (previous?.refresh) {
      try {
        await revokeGrant(previous)
      } catch { failure = 'Signed out locally. Remove CAS Stream Studio from ChatGPT connected apps to revoke the remote grant.' }
    }
    return status()
  }

  return { status, start, token, models, signOut, close: () => finish(attempt) }
}
