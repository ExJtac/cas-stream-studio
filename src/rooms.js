import { json, request } from './model.js'

function wsUrl(path) {
  const url = new URL(path, location.href)
  url.protocol = url.protocol === 'https:' ? 'wss:' : 'ws:'
  return url
}

function signal(socket, message) {
  if (socket.readyState === WebSocket.OPEN) socket.send(JSON.stringify(message))
}

function peer(iceServers, send, onTrack, onState) {
  const pc = new RTCPeerConnection({ iceServers })
  const remote = new MediaStream()
  const candidates = []
  pc.onicecandidate = event => { if (event.candidate) send({ candidate: event.candidate }) }
  pc.ontrack = event => {
    remote.addTrack(event.track)
    onTrack(remote)
  }
  pc.onconnectionstatechange = () => onState(pc.connectionState)
  async function receive(message) {
    if (message.description) {
      await pc.setRemoteDescription(message.description)
      for (const candidate of candidates.splice(0)) await pc.addIceCandidate(candidate)
      if (message.description.type === 'offer') {
        await pc.setLocalDescription(await pc.createAnswer())
        send({ description: pc.localDescription })
      }
    } else if (message.candidate) {
      if (pc.remoteDescription) await pc.addIceCandidate(message.candidate)
      else candidates.push(message.candidate)
    }
  }
  return { pc, receive, tail: Promise.resolve() }
}

export async function hostRoom(engine, handlers, { program = false } = {}) {
  await engine.unlock()
  const room = await (await request('/api/rooms', json({ program }))).json()
  const socket = new WebSocket(wsUrl('/room-socket'))
  const guests = new Map()
  const send = msg => signal(socket, msg)
  const ticket = new Promise((resolve, reject) => {
    socket.onopen = () => send({ type: 'join', room: room.id, key: room.hostKey })
    socket.onerror = () => reject(new Error('Could not connect the guest room.'))
    socket.onclose = () => {
      reject(new Error('The guest room closed.'))
      for (const entry of guests.values()) { entry.peer?.pc.close(); entry.output?.close() }
      guests.clear()
      handlers.closed()
    }
    socket.onmessage = event => {
      const msg = JSON.parse(event.data)
      if (msg.type === 'joined') resolve()
      if (msg.type === 'guest-waiting') {
        const entry = { id: msg.id, name: msg.name }
        guests.set(msg.id, entry)
        if (program) admit(entry.id).catch(handlers.error)
        else handlers.waiting(entry)
      }
      if (msg.type === 'guest-left') {
        const entry = guests.get(msg.id)
        entry?.peer?.pc.close()
        entry?.output?.close()
        guests.delete(msg.id)
        handlers.left?.(msg.id)
      }
      if (msg.type === 'signal') {
        const connection = guests.get(msg.id)?.peer
        if (connection) connection.tail = connection.tail.then(() => connection.receive(msg.signal)).catch(handlers.error)
      }
    }
  })
  async function admit(key) {
    const entry = guests.get(key)
    if (!entry || entry.peer) return
    const connection = peer(room.iceServers, value => send({ type: 'signal', id: key, signal: value }),
      stream => handlers.track?.(entry, stream), state => handlers.state?.(key, state))
    entry.peer = connection
    try {
      entry.output = await engine.guestOutput(key, !program)
      if (!guests.has(key)) return entry.output.close()
      for (const track of entry.output.stream.getTracks()) connection.pc.addTrack(track, entry.output.stream)
      await connection.pc.setLocalDescription(await connection.pc.createOffer())
      send({ type: 'admit', id: key })
      send({ type: 'signal', id: key, signal: { description: connection.pc.localDescription } })
    } catch (error) {
      connection.pc.close()
      entry.output?.close()
      entry.peer = null
      throw error
    }
  }
  await ticket
  return {
    invite(publicUrl) {
      const target = new URL('/guest', publicUrl || location.origin)
      target.hash = new URLSearchParams({ room: room.id, key: room.invite })
      return target.href
    },
    admit,
    programAccess: () => ({ room: room.id, hostKey: room.hostKey }),
    remove: key => send({ type: 'remove', id: key }),
    close: () => socket.close(),
  }
}

export async function joinRoom(invite, name, local, handlers) {
  const { iceServers } = await (await request('/api/rooms/join', json(invite))).json()
  const socket = new WebSocket(wsUrl('/room-socket'))
  const send = msg => signal(socket, msg)
  let connection
  await new Promise((resolve, reject) => {
    socket.onopen = () => send({ type: 'join', ...invite, name, program: !local })
    socket.onerror = () => reject(new Error('Could not connect to the guest room.'))
    socket.onclose = () => {
      reject(new Error('The guest room is unavailable.'))
      connection?.pc.close()
      handlers.closed()
    }
    socket.onmessage = event => {
      const msg = JSON.parse(event.data)
      if (msg.type === 'joined') { handlers.state('Waiting for host approval'); resolve() }
      if (msg.type === 'admitted') {
        connection = peer(iceServers, value => send({ type: 'signal', signal: value }), handlers.track, value => handlers.state(value === 'connected' ? 'In the green room' : value))
        for (const track of local?.getTracks() || []) connection.pc.addTrack(track, local)
        handlers.state('Connecting to the studio')
      }
      if (msg.type === 'signal' && connection) connection.tail = connection.tail.then(() => connection.receive(msg.signal)).catch(handlers.error)
    }
  })
  return () => socket.close()
}

export function startLive(engine, url, project, onState, onError) {
  return startOutput(engine, '/api/live', { url, fps: project.fps, bitrate: project.bitrate }, true, onState, onError)
}

export function startLinuxCamera(engine, onState, onError) {
  return startOutput(engine, '/api/camera/linux', {}, false, onState, onError)
}

async function startOutput(engine, endpoint, input, audio, onState, onError) {
  const encoder = await engine.encoder({ webm: true, audio })
  const stopTracks = () => encoder.stream.getTracks().forEach(track => track.stop())
  let socket
  try {
    const { ticket } = await (await request(endpoint, json(input))).json()
    socket = new WebSocket(wsUrl('/live-socket?ticket=' + encodeURIComponent(ticket)))
  } catch (error) { stopTracks(); throw error }
  let receivedError = false
  encoder.ondataavailable = event => {
    if (socket.readyState !== WebSocket.OPEN) return
    if (socket.bufferedAmount > 16 * 1024 ** 2) {
      onError('Live upload cannot keep up. Try a lower bitrate.')
      receivedError = true
      socket.close()
    } else if (event.data.size) socket.send(event.data)
  }
  encoder.onstop = () => { stopTracks(); if (socket.readyState === WebSocket.OPEN) socket.send('stop') }
  encoder.onerror = () => { onError('The browser live encoder stopped.'); receivedError = true; socket.close() }
  socket.onmessage = event => {
    const msg = JSON.parse(event.data)
    if (msg.type === 'ready' && encoder.state === 'inactive') {
      try { encoder.start(500) } catch (error) { onError(error.message); receivedError = true; socket.close() }
    }
    if (msg.type === 'live') onState('live')
    if (msg.type === 'error') { receivedError = true; onError(msg.message) }
  }
  socket.onclose = event => {
    if (encoder.state !== 'inactive') encoder.stop()
    stopTracks()
    if (!event.wasClean && !receivedError) onError('The live relay connection closed unexpectedly.')
    onState('idle')
  }
  return () => {
    if (encoder.state !== 'inactive') encoder.stop()
    else socket.close()
  }
}
