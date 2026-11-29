import { randomBytes } from 'node:crypto'
import OBSWebSocket from 'obs-websocket-js/json'
import { field, HttpError } from './http.mjs'

const needed = ['GetInputKindList', 'GetInputList', 'GetSceneList', 'GetVideoSettings', 'OpenSourceProjector']
const cameraOperations = ['GetVirtualCamStatus', 'StartVirtualCam', 'StopVirtualCam', 'GetRecordStatus', 'GetStreamStatus', 'CreateScene', 'CreateInput', 'SetCurrentProgramScene', 'GetSceneItemList', 'RemoveInput', 'RemoveScene']
const gameKind = 'game_capture'
const invalidResourceState = 604
const versionedBrowser = kinds => kinds.find(kind => kind === 'browser_source') || kinds.find(kind => kind.startsWith('browser_source_v'))
const tag = () => randomBytes(5).toString('hex')

function identity(name, uuid) {
  return { name, id: uuid || name, uuid }
}

function reference(item, kind) {
  return item.uuid ? { [kind + 'Uuid']: item.uuid } : { [kind + 'Name']: item.name }
}

function conflict(message) { return new HttpError(409, message) }

export function createObs(createClient = () => new OBSWebSocket()) {
  let connection
  let session
  let work = Promise.resolve()

  function serialize(action) {
    const task = work.then(action)
    work = task.catch(() => {})
    return task
  }

  async function call(request, input) {
    if (!connection?.online) throw new HttpError(409, 'Connect to the local OBS WebSocket first.')
    if (!connection.requests.has(request)) throw new HttpError(422, 'The connected OBS version does not offer this operation.')
    try { return await connection.client.call(request, input) }
    catch (error) {
      if (request === 'GetVirtualCamStatus' && error?.code === invalidResourceState) return null
      if (request === 'StartVirtualCam')
        throw new HttpError(422, 'OBS could not start its virtual camera. Check the camera driver and system approval in OBS.')
      throw new HttpError(502, `OBS could not complete ${request}. Check the selected scene or source in OBS.`)
    }
  }

  async function inspect() {
    if (!connection?.online) return { connected: false, managedCamera: Boolean(session), cleanupPending: Boolean(session) }
    const [kinds, sources, scenes] = await Promise.all([
      call('GetInputKindList'), call('GetInputList'), call('GetSceneList'),
    ])
    const canProbeCamera = cameraOperations.every(name => connection.requests.has(name)) && scenes.currentProgramSceneUuid && versionedBrowser(kinds.inputKinds)
    const camera = canProbeCamera ? await call('GetVirtualCamStatus') : null
    return {
      connected: true, obsVersion: connection.version, inputKinds: kinds.inputKinds.toSorted(),
      sources: sources.inputs.map(item => ({ ...identity(item.inputName, item.inputUuid), kind: item.inputKind })),
      scenes: scenes.scenes.map(item => identity(item.sceneName, item.sceneUuid)),
      program: scenes.currentProgramSceneUuid || scenes.currentProgramSceneName,
      game: kinds.inputKinds.includes(gameKind), camera: Boolean(camera), cameraActive: camera?.outputActive ?? false,
      managedCamera: Boolean(session), cleanupPending: Boolean(session?.cleanupPending),
    }
  }

  async function outputsActive() {
    const [stream, record] = await Promise.all([call('GetStreamStatus'), call('GetRecordStatus')])
    return stream.outputActive || record.outputActive
  }

  async function connect(input) {
    if (session && connection?.online) throw conflict('Stop the managed virtual camera before changing the OBS connection.')
    const port = Number(input.port ?? 4455)
    if (!Number.isInteger(port) || port < 1 || port > 65535) throw new HttpError(400, 'Enter a valid local OBS WebSocket port.')
    if (session && session.port !== port) throw conflict('Reconnect to the original OBS port to finish camera cleanup.')
    await disconnectClient()
    const client = createClient()
    const next = { client, port, online: false, requests: new Set() }
    connection = next
    client.on('ConnectionClosed', () => { next.online = false; if (session) session.cleanupPending = true })
    let deadline
    try {
      await Promise.race([
        client.connect(`ws://127.0.0.1:${port}`, field(input.password, 1024), { rpcVersion: 1, eventSubscriptions: 0 }),
        new Promise((_, reject) => { deadline = setTimeout(() => reject(new Error('OBS handshake expired')), 4_000) }),
      ])
      next.online = true
      const version = await client.call('GetVersion')
      next.requests = new Set(version.availableRequests)
      next.version = version.obsVersion
      if (!needed.every(name => next.requests.has(name))) throw new Error('Required OBS API support is unavailable')
      if (session?.cleanupPending) {
        try { await stopCamera() } catch { /* surface the pending cleanup in status */ }
      }
      return await inspect()
    } catch (error) {
      await disconnectClient()
      if (error instanceof HttpError) throw error
      throw new HttpError(502, error?.code === 4009
        ? 'OBS rejected the WebSocket password.'
        : 'Could not connect to OBS WebSocket 5. Enable its server in OBS Tools and confirm the port and password.')
    } finally { clearTimeout(deadline) }
  }

  async function disconnectClient() {
    const previous = connection
    connection = undefined
    await previous?.client.disconnect().catch(() => {})
  }

  async function createInput(input) {
    const info = await inspect()
    const kind = field(input.kind, 180)
    if (!info.connected) throw conflict('Connect to the local OBS WebSocket first.')
    if (!info.inputKinds.includes(kind)) throw new HttpError(422, 'That OBS input kind is unavailable on this host.')
    const target = info.scenes.find(scene => scene.id && scene.id === input.scene)
    const name = field(input.name, 100)
    if (!name || !target) throw new HttpError(400, 'Enter a source name and choose an OBS scene.')
    if (session?.scene === target.id) throw conflict('Choose an OBS scene outside the virtual camera relay.')
    const item = await call('CreateInput', { ...reference(target, 'scene'), inputName: name, inputKind: kind, sceneItemEnabled: false })
    return { ...identity(name, item.inputUuid), kind }
  }

  async function openProjector(id) {
    const { sources } = await inspect()
    const item = sources?.find(item => item.id && item.id === id)
    if (!item) throw new HttpError(404, 'This OBS source is no longer available.')
    if (id === session?.input) throw conflict('Choose a source other than the virtual camera relay.')
    await call('OpenSourceProjector', { ...reference(item, 'source'), monitorIndex: -1 })
  }

  async function startCamera(url, room) {
    if (session) throw conflict('Stop or clean up the existing virtual camera first.')
    const info = await inspect()
    if (!info.camera || !info.program) throw new HttpError(422, 'The OBS virtual camera requires a version with Browser Source, Virtual Camera, and scene UUID support.')
    if (info.cameraActive || await outputsActive()) throw conflict('Stop the existing OBS virtual camera, recording, or stream before routing the program feed.')
    const format = await call('GetVideoSettings')
    const entry = { room, port: connection.port, previous: info.program, cleanupPending: false, cameraStarted: false }
    const suffix = tag()
    session = entry
    try {
      const scene = await call('CreateScene', { sceneName: 'Signal Foundry Camera ' + suffix })
      entry.scene = scene.sceneUuid
      const source = await call('CreateInput', {
        sceneUuid: entry.scene, inputName: 'Signal Foundry Program ' + suffix, inputKind: versionedBrowser(info.inputKinds),
        inputSettings: { url, width: format.baseWidth, height: format.baseHeight, shutdown: true },
      })
      entry.input = source.inputUuid
      await call('SetCurrentProgramScene', { sceneUuid: entry.scene })
      await call('StartVirtualCam')
      entry.cameraStarted = true
      return await inspect()
    } catch (error) {
      const failed = error
      try { await stopCamera() } catch {
        throw new HttpError(502, failed.message + ' OBS cleanup is pending. Reconnect and stop the managed camera to retry.')
      }
      throw failed
    }
  }

  async function stopCamera() {
    if (!session) return
    const entry = session
    entry.cleanupPending = true
    if (entry.cameraStarted) {
      if ((await call('GetVirtualCamStatus'))?.outputActive) await call('StopVirtualCam')
      entry.cameraStarted = false
    }
    if (entry.scene) {
      const state = await call('GetSceneList')
      if (state.currentProgramSceneUuid === entry.scene) {
        if (await outputsActive()) throw conflict('OBS is using the relay scene in a recording or stream. End that output or select a different OBS scene, then retry cleanup.')
        const other = state.scenes.find(scene => scene.sceneUuid === entry.previous) || state.scenes.find(scene => scene.sceneUuid !== entry.scene)
        if (!other) throw conflict('Create or select another OBS scene before removing the relay.')
        await call('SetCurrentProgramScene', { sceneUuid: other.sceneUuid })
      }
      const found = state.scenes.some(scene => scene.sceneUuid === entry.scene)
      if (entry.input) {
        const { inputs } = await call('GetInputList')
        if (inputs.some(input => input.inputUuid === entry.input)) await call('RemoveInput', { inputUuid: entry.input })
        entry.input = undefined
      }
      if (found) {
        const { sceneItems } = await call('GetSceneItemList', { sceneUuid: entry.scene })
        if (!sceneItems.length) await call('RemoveScene', { sceneUuid: entry.scene })
      }
    }
    session = undefined
  }

  return {
    status: () => serialize(inspect),
    connect: input => serialize(() => connect(input)),
    disconnect: () => serialize(async () => { await stopCamera(); await disconnectClient() }),
    projector: input => serialize(() => openProjector(input.source)),
    input: input => serialize(() => createInput(input)),
    start: (url, room) => serialize(() => startCamera(url, room)),
    stop: () => serialize(async () => { await stopCamera(); return inspect() }),
    roomClosed: room => serialize(async () => { if (session?.room === room) await stopCamera() }),
    close: () => serialize(async () => { try { await stopCamera() } finally { await disconnectClient() } }),
  }
}
