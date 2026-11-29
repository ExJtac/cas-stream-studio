import { hasLocalMedia, id, mediaSources, readProject, readProjectSettings } from './model.js'

export const projectExtension = '.signal-project'
const signature = new TextEncoder().encode('SFOUND01')
const headerLength = signature.length + 4
const maxManifestLength = 16 * 1024 * 1024

function mapMedia(project, map) {
  return {
    ...project,
    scenes: project.scenes.map(scene => ({ ...scene, sources: scene.sources.map(layer => hasLocalMedia(layer) ? map(layer) : layer) })),
  }
}

export function makeProjectFile(project, files) {
  const sources = mediaSources(project)
  const assets = []
  const payload = []
  for (const source of sources) {
    const file = files.get(source.id)
    if (!file?.size) continue
    assets.push({ source: source.id, size: file.size, type: file.type, ...(file.name ? { name: file.name } : {}) })
    payload.push(file)
  }
  const manifest = new TextEncoder().encode(JSON.stringify({
    project: mapMedia(project, ({ assetKey, ...source }) => source), assets,
  }))
  if (manifest.length > maxManifestLength) throw new Error('The project settings are too large to export.')
  const header = new Uint8Array(headerLength)
  header.set(signature)
  new DataView(header.buffer).setUint32(signature.length, manifest.length)
  return { file: new Blob([header, manifest, ...payload], { type: 'application/x-signal-foundry-project' }), missing: sources.length - assets.length }
}

export async function readProjectFile(file) {
  const header = new Uint8Array(await file.slice(0, headerLength).arrayBuffer())
  if (!signature.every((byte, index) => byte === header[index])) {
    if (file.name?.toLowerCase().endsWith(projectExtension)) throw new Error('The project bundle header is missing or damaged.')
    if (file.size > maxManifestLength) throw new Error('The project settings file is too large to import.')
    return { project: readProject(await file.text()), assets: new Map() }
  }
  if (header.length !== headerLength) throw new Error('The project bundle header is incomplete.')
  const length = new DataView(header.buffer).getUint32(signature.length)
  let offset = headerLength + length
  if (length > maxManifestLength || offset > file.size) throw new Error('The project bundle has invalid settings data.')
  const manifest = JSON.parse(await file.slice(headerLength, offset).text())
  if (!Array.isArray(manifest?.assets)) throw new Error('The project bundle is missing its media list.')
  const project = readProjectSettings(manifest.project)
  const remaining = new Set(mediaSources(project).map(source => source.id))
  const assets = new Map()
  for (const entry of manifest.assets) {
    if (!entry || !remaining.delete(entry.source) || !Number.isSafeInteger(entry.size) || entry.size <= 0 || entry.size > file.size - offset || typeof entry.type !== 'string')
      throw new Error('The project bundle has an invalid or incomplete media entry.')
    const blob = file.slice(offset, offset + entry.size, entry.type)
    assets.set(entry.source, typeof entry.name === 'string' && entry.name ? new File([blob], entry.name, { type: entry.type }) : blob)
    offset += entry.size
  }
  if (offset !== file.size) throw new Error('The project bundle has data outside its media list.')

  const local = new Map()
  const restored = mapMedia(project, source => {
    const assetKey = id()
    if (assets.has(source.id)) local.set(assetKey, assets.get(source.id))
    return { ...source, assetKey }
  })
  return { project: restored, assets: local }
}
