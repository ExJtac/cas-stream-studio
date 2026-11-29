import { errorText, id } from './model.js'
import { library } from './library.js'

export async function record(engine, name, report, done) {
  const encoder = await engine.encoder()
  const recording = { id: id(), title: name, mime: encoder.mimeType, started: Date.now(), duration: 0, status: 'interrupted', markers: [] }
  let chunks = Promise.resolve()
  let count = 0
  let bytesSaved = 0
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
  encoder.ondataavailable = event => {
    if (!event.data.size || fault) return
    const index = count++
    chunks = chunks.then(async () => {
      await library.chunk(recording.id, index, event.data)
      bytesSaved += event.data.size
    }).catch(error => {
      fault = error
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
    await chunks
    const result = { ...recording, duration: elapsed, bytesSaved, status: fault || !bytesSaved ? 'interrupted' : 'ready' }
    try { await library.put(result) } catch (error) { report(errorText(error)) }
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
      const marker = { at: time(), label }
      recording.markers.push(marker)
      library.put({ ...recording, duration: time() }).catch(error => report(errorText(error)))
      return marker
    },
  }
}
