function timestamp(value) {
  const pieces = value.replace(',', '.').split(':').map(Number)
  return pieces.reduce((total, piece) => total * 60 + piece, 0)
}

export function parseTranscript(text) {
  const lines = text.replace(/\r/g, '').trim().split('\n')
  const cues = []
  for (let i = 0; i < lines.length; i++) {
    const time = lines[i].match(/((?:\d{1,3}:)?\d{2}:\d{2}[.,]\d{3})\s*-->\s*((?:\d{1,3}:)?\d{2}:\d{2}[.,]\d{3})/)
    if (!time) continue
    const start = timestamp(time[1])
    const end = timestamp(time[2])
    const words = []
    while (i + 1 < lines.length && lines[i + 1].trim() && !lines[i + 1].includes('-->')) words.push(lines[++i].trim().replace(/<[^>]*>/g, ''))
    if (start >= 0 && end > start && words.length) cues.push({ start, end, text: words.join(' ') })
  }
  return cues.sort((a, b) => a.start - b.start)
}

export function candidates(cues, markers, duration) {
  const suggestions = markers.map(marker => ({
    title: marker.label || 'Show marker', start: Math.max(0, marker.at - 8), end: Math.min(duration, marker.at + 22),
    score: 85, reason: 'Marked during the recording.',
  }))
  for (let i = 0; i < cues.length; i++) {
    const cue = cues[i]
    const hasHook = /\?|\b(here’s|here's|what if|why|how to|biggest|finally|never|surpris\w*|mistake|secret|best)\b/i.test(cue.text)
    if (!hasHook) continue
    const start = cue.start
    let end = cue.end
    for (let n = i + 1; n < cues.length && cues[n].end - start <= 45; n++) {
      end = cues[n].end
      if (end - start >= 22 && /[.!?]$/.test(cues[n].text)) break
    }
    if (end - start < 8) continue
    suggestions.push({ title: cue.text.slice(0, 92), start, end: Math.min(end, duration || end), score: /\?/.test(cue.text) ? 72 : 61, reason: 'The transcript opens with a question or a strong hook.' })
  }
  return suggestions.filter(item => item.end > item.start).sort((a, b) => b.score - a.score)
    .filter((item, index, items) => !items.slice(0, index).some(previous => Math.abs(previous.start - item.start) < 12))
    .slice(0, 10)
}
