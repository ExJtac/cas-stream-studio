import { once } from 'node:events'
import { randomUUID } from 'node:crypto'
import { WebSocketServer } from 'ws'

export async function fakeObs() {
  const ws = new WebSocketServer({ host: '127.0.0.1', port: 0 })
  await once(ws, 'listening')
  const scenes = [{ sceneName: 'Original scene', sceneUuid: randomUUID() }]
  const inputs = [{ inputName: 'Capture plugin', inputUuid: randomUUID(), inputKind: 'example_capture' }]
  const players = new Map()
  let program = scenes[0].sceneUuid
  let camera = false
  const state = {
    streaming: false,
    cameraAvailable: true,
    failCamera: false,
    opened: [],
    get program() { return program },
    get camera() { return camera },
    get browserURL() { return inputs.find(item => item.inputKind === 'browser_source')?.url },
    get inputs() { return inputs.slice() },
    get scenes() { return scenes.slice() },
  }
  const handlers = {
    GetVersion: () => ({ obsVersion: '33.0.1', availableRequests: Object.keys(handlers) }),
    GetInputKindList: () => ({ inputKinds: ['game_capture', 'browser_source', 'example_capture'] }),
    GetInputList: () => ({ inputs }),
    GetSceneList: () => ({ scenes, currentProgramSceneUuid: program }),
    GetVideoSettings: () => ({ baseWidth: 1280, baseHeight: 720 }),
    OpenSourceProjector: ({ sourceUuid }) => { state.opened.push(sourceUuid) },
    GetVirtualCamStatus: () => {
      if (!state.cameraAvailable) throw Object.assign(new Error('VirtualCam is not available.'), { code: 604 })
      return { outputActive: camera }
    },
    GetRecordStatus: () => ({ outputActive: false }),
    GetStreamStatus: () => ({ outputActive: state.streaming }),
    CreateScene: ({ sceneName }) => {
      const sceneUuid = randomUUID()
      scenes.push({ sceneName, sceneUuid })
      return { sceneUuid }
    },
    CreateInput: request => {
      const { inputName, inputKind, inputSettings, sceneUuid } = request
      const inputUuid = randomUUID()
      inputs.push({ inputName, inputKind, inputUuid, ...inputSettings })
      players.set(inputUuid, sceneUuid)
      return { inputUuid }
    },
    GetSceneItemList: ({ sceneUuid }) => ({ sceneItems: [...players.values()].filter(value => value === sceneUuid) }),
    SetCurrentProgramScene: ({ sceneUuid }) => { program = sceneUuid },
    StartVirtualCam: () => { if (state.failCamera) throw new Error('Virtual camera unavailable'); camera = true },
    StopVirtualCam: () => { camera = false },
    RemoveInput: ({ inputUuid }) => {
      const index = inputs.findIndex(item => item.inputUuid === inputUuid)
      if (index < 0) throw new Error('missing input')
      inputs.splice(index, 1)
      players.delete(inputUuid)
    },
    RemoveScene: ({ sceneUuid }) => {
      const index = scenes.findIndex(item => item.sceneUuid === sceneUuid)
      if (index < 0) throw new Error('missing scene')
      scenes.splice(index, 1)
    },
  }

  ws.on('connection', socket => {
    const send = (op, d) => socket.send(JSON.stringify({ op, d }))
    send(0, { obsWebSocketVersion: '5.6.0', rpcVersion: 1 })
    socket.on('message', message => {
      const { op, d } = JSON.parse(message.toString())
      if (op === 1) return send(2, { negotiatedRpcVersion: 1 })
      if (op !== 6) return
      const identity = { requestId: d.requestId, requestType: d.requestType }
      try {
        const responseData = handlers[d.requestType](d.requestData || {})
        send(7, { ...identity, requestStatus: { result: true, code: 100 }, responseData })
      } catch (error) {
        send(7, { ...identity, requestStatus: { result: false, code: error.code || 700, comment: error.message } })
      }
    })
  })
  return { state, port: ws.address().port, close() {
    ws.clients.forEach(socket => socket.terminate())
    return new Promise(resolve => ws.close(resolve))
  } }
}
