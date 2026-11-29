import { errorText, id } from './model.js'
import { library } from './library.js'

export async function record(engine, name, report, done) {
  const encoder = await engine.encoder()
  const recording = { id: id(), title: name, mime: encoder.mimeType, started: Date.now(), duration: 0, bytesSaved: 0, status: 'interrupted', markers: [] }
  let writes = Promise.resolve()
  let count = 0
  let chunkFailed = false
  let fault
  try { await library.put(recording) } catch (error) {
    encoder.stream.getTracks().forEach(track => track.stop())
    throw error
  }
  let elapsed = 0
  let resumed = performance.now()
  function time() {
    return elapsed + (encoder.state === 'recording' ? (performance.now() - resumed) / 1000 : 0)
  }
  function end() {
    if (encoder.state === 'inactive') return
    elapsed = time()
    encoder.stop()
  }
  encoder.ondataavailable = ({ data }) => {
    if (!data.size || fault) return
    const index = count++
    const captured = time()
    writes = writes.then(async () => {
      if (chunkFailed) return
      const duration = Math.max(recording.duration, captured)
      const bytesSaved = recording.bytesSaved + data.size
      await library.append({ ...recording, duration, bytesSaved }, index, data)
      recording.duration = duration
      recording.bytesSaved = bytesSaved
    }).catch(error => {
      chunkFailed = true
      fault ??= error
      report(errorText(error))
      end()
    })
  }
  encoder.onerror = event => {
    fault = event.error || new Error('The media encoder stopped.')
    report(errorText(fault))
    end()
  }
  encoder.onstop = async () => {
    encoder.stream.getTracks().forEach(track => track.stop())
    await writes
    const result = { ...recording, status: fault || !recording.bytesSaved ? 'interrupted' : 'ready' }
    try { await library.put(result) } catch (error) {
      result.status = 'interrupted'
      report(errorText(error))
    }
    done(result)
  }
  try { encoder.start(1000) } catch (error) {
    encoder.stream.getTracks().forEach(track => track.stop())
    await library.remove(recording.id)
    throw error
  }
  return {
    time, end,
    pause() { if (encoder.state === 'recording') { elapsed = time(); encoder.pause() } },
    resume() { if (encoder.state === 'paused') { resumed = performance.now(); encoder.resume() } },
    mark(label) {
      if (encoder.state === 'inactive') return null
      const marker = { at: time(), label }
      recording.markers.push(marker)
      writes = writes.then(() => library.put(recording)).catch(error => report(errorText(error)))
      return marker
    },
  }
}
