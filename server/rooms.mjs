import { randomBytes, randomUUID } from 'node:crypto'
import { equal, field, HttpError } from './http.mjs'

const token = () => randomBytes(24).toString('base64url')
const send = (socket, value) => { if (socket?.readyState === 1) socket.send(JSON.stringify(value)) }

export function createRooms(iceServers = [], onClosed = () => {}) {
  const rooms = new Map()
  function describe(id, key) {
    const room = rooms.get(id)
    if (!room || !equal(room.invite, key) || !room.host) throw new HttpError(404, 'This guest invitation is closed or invalid.')
    return { iceServers: room.program ? [] : iceServers }
  }

  function program(id, key) {
    const room = rooms.get(id)
    if (!room?.program || !room.host || !equal(room.hostKey, key)) throw new HttpError(404, 'Open the program relay before starting the virtual camera.')
    return new URLSearchParams({ room: id, key: room.invite })
  }

  function create(program = false) {
    if (rooms.size >= 32) throw new HttpError(429, 'The room limit has been reached.')
    const id = randomUUID()
    const room = { invite: token(), hostKey: token(), host: null, guests: new Map(), program }
    rooms.set(id, room)
    const waitForHost = setTimeout(() => { if (!room.host) rooms.delete(id) }, 30_000)
    waitForHost.unref()
    return { id, invite: room.invite, hostKey: room.hostKey, iceServers: program ? [] : iceServers }
  }

  function attach(socket) {
    let room, id, role, member
    const deadline = setTimeout(() => socket.close(1008, 'Join timed out'), 5000)
    function remove(entry) {
      if (!room.guests.delete(entry.id)) return
      send(room.host, { type: 'guest-left', id: entry.id })
      entry.socket.close(1000, 'Left room')
    }
    socket.on('message', (data, binary) => {
      if (binary) return socket.close(1003)
      let msg
      try { msg = JSON.parse(data.toString()) } catch { return socket.close(1007) }
      if (!msg || typeof msg !== 'object') return
      if (!role) {
        if (msg.type !== 'join') return socket.close(1008)
        id = msg.room
        room = rooms.get(id)
        if (!room) return socket.close(1008, 'Room unavailable')
        if (equal(room.hostKey, msg.key) && !room.host) {
          role = 'host'
          room.host = socket
          clearTimeout(deadline)
          send(socket, { type: 'joined', role })
        } else if (equal(room.invite, msg.key) && room.host && (room.program ? msg.program && room.guests.size === 0 : !msg.program && room.guests.size < 8)) {
          role = 'guest'
          member = { id: randomUUID(), socket, name: field(msg.name, 48, 'Guest'), admitted: false }
          room.guests.set(member.id, member)
          clearTimeout(deadline)
          send(socket, { type: 'joined', role })
          send(room.host, { type: 'guest-waiting', id: member.id, name: member.name })
        } else socket.close(1008, 'Room unavailable')
        return
      }
      if (role === 'host') {
        const entry = room.guests.get(msg.id)
        if (!entry) return
        if (msg.type === 'admit' && !entry.admitted) {
          entry.admitted = true
          send(entry.socket, { type: 'admitted' })
        }
        if (msg.type === 'remove') remove(entry)
        if (msg.type === 'signal' && entry.admitted) send(entry.socket, { type: 'signal', signal: msg.signal })
      } else if (msg.type === 'signal' && member.admitted) {
        send(room.host, { type: 'signal', id: member.id, signal: msg.signal })
      }
    })
    socket.once('close', () => {
      clearTimeout(deadline)
      if (role === 'host') {
        rooms.delete(id)
        if (room.program) onClosed(id)
        for (const entry of room.guests.values()) {
          send(entry.socket, { type: 'room-closed' })
          entry.socket.close(1000)
        }
      } else if (role === 'guest') remove(member)
    })
  }

  return { create, describe, attach, program }
}
