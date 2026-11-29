let database

function open() {
  if (!database) database = new Promise((resolve, reject) => {
    const query = indexedDB.open('signal-foundry', 1)
    query.onupgradeneeded = () => {
      query.result.createObjectStore('recordings', { keyPath: 'id' })
      query.result.createObjectStore('chunks', { keyPath: ['recording', 'index'] })
      query.result.createObjectStore('assets')
    }
    query.onsuccess = () => resolve(query.result)
    query.onerror = () => { database = undefined; reject(query.error) }
  })
  return database
}

async function transaction(names, mode, work) {
  const db = await open()
  return new Promise((resolve, reject) => {
    const tx = db.transaction(names, mode)
    const result = work(...names.map(name => tx.objectStore(name)))
    tx.oncomplete = () => resolve(result?.result)
    tx.onabort = tx.onerror = () => reject(tx.error || new Error('Storage transaction failed.'))
  })
}

const range = id => IDBKeyRange.bound([id, 0], [id, Number.MAX_SAFE_INTEGER])

export const library = {
  put: item => transaction(['recordings'], 'readwrite', store => store.put(item)),
  list: () => transaction(['recordings', 'chunks'], 'readonly', (recordings, chunks) => {
    const list = recordings.getAll()
    list.onsuccess = () => {
      for (const item of list.result) {
        if (item.bytesSaved !== undefined) continue
        const count = chunks.count(range(item.id))
        count.onsuccess = () => { if (!count.result) item.bytesSaved = 0 }
      }
    }
    return list
  }),
  append: (item, index, blob) => transaction(['recordings', 'chunks'], 'readwrite', (recordings, chunks) => {
    chunks.put({ recording: item.id, index, blob })
    recordings.put(item)
  }),
  asset: key => transaction(['assets'], 'readonly', store => store.get(key)),
  saveAsset: (key, file) => transaction(['assets'], 'readwrite', store => store.put(file, key)),
  removeAsset: key => transaction(['assets'], 'readwrite', store => store.delete(key)),
  importAssets: assets => transaction(['assets'], 'readwrite', store => {
    for (const [key, file] of assets) store.add(file, key)
  }),
  removeAssets: keys => transaction(['assets'], 'readwrite', store => {
    for (const key of keys) store.delete(key)
  }),
  async file(item) {
    const rows = await transaction(['chunks'], 'readonly', store => store.getAll(range(item.id)))
    if (!rows.length) throw new Error('This recording has no saved media.')
    return new Blob(rows.map(row => row.blob), { type: item.mime })
  },
  remove: id => transaction(['recordings', 'chunks'], 'readwrite', (recordings, chunks) => {
    recordings.delete(id)
    chunks.delete(range(id))
  }),
}
