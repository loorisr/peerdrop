// Stockage des fichiers en cours de réception.
//
// Par défaut on écrit dans l'espace disque privé du navigateur (OPFS), pour ne
// pas garder les gros fichiers en RAM. À défaut (navigation privée, Safari < 26),
// on accumule des Blobs en mémoire.

const BATCH_BYTES = 1024 * 1024
// Sur un réseau lent, écrit sans attendre un lot plein : la progression suit.
const BATCH_MS = 500
const MEMORY_LIMIT = 2 * 1024 ** 3
// L'origine xxx.github.io est partagée entre tous les sites du compte : tout
// reste dans ce dossier, et le ménage ne touche à rien d'autre.
const ROOT_NAME = 'peerdrop'
const SESSION = crypto.randomUUID()
const lockName = session => `peerdrop-${session}`

const supportsDisk = () =>
  'locks' in navigator &&
  'getDirectory' in (navigator.storage ?? {}) &&
  'createWritable' in (globalThis.FileSystemFileHandle?.prototype ?? {})

const openRoot = async () =>
  (await navigator.storage.getDirectory()).getDirectoryHandle(ROOT_NAME, {create: true})

let sessionDir = null
const openSessionDir = () =>
  (sessionDir ??= (async () => {
    // Verrou gardé toute la vie de la page : il signale aux autres onglets que
    // ce dossier est encore utilisé.
    await new Promise((resolve, reject) => {
      navigator.locks
        .request(lockName(SESSION), () => {
          resolve()
          return new Promise(() => {})
        })
        .catch(reject)
    })
    return (await openRoot()).getDirectoryHandle(SESSION, {create: true})
  })())

/** Supprime les fichiers laissés par les onglets fermés. */
export const removeLeftovers = async () => {
  if (!supportsDisk()) return
  const root = await openRoot()
  for await (const session of root.keys()) {
    if (session === SESSION) continue
    await navigator.locks.request(lockName(session), {ifAvailable: true}, async lock => {
      if (lock) await root.removeEntry(session, {recursive: true})
    })
  }
}

const createDiskBackend = async size => {
  const {quota = 0, usage = 0} = await navigator.storage.estimate()
  if (size > quota - usage) throw new Error('not enough disk quota')
  const dir = await openSessionDir()
  const name = crypto.randomUUID()
  const handle = await dir.getFileHandle(name, {create: true})
  const writable = await handle.createWritable()
  return {
    write: bytes => writable.write(bytes),
    async close() {
      await writable.close()
      return handle.getFile()
    },
    async discard() {
      await writable.abort().catch(() => {})
      await dir.removeEntry(name).catch(() => {})
    }
  }
}

const createMemoryBackend = size => {
  if (size > MEMORY_LIMIT) throw Object.assign(new Error('file too big'), {name: 'TooBigError'})
  let parts = []
  return {
    write: async bytes => void parts.push(new Blob([bytes])),
    close: async () => new Blob(parts),
    discard: async () => void (parts = [])
  }
}

/**
 * Prépare la réception d'un fichier de `size` octets.
 * `onWritten(total)` donne le nombre d'octets réellement écrits, dans l'ordre.
 */
export const createSink = async (size, onWritten, onError) => {
  const backend = await (supportsDisk() ? createDiskBackend(size) : Promise.reject())
    .catch(() => createMemoryBackend(size))
  let pushed = 0
  // Pas plus grand que nécessaire : beaucoup de petits fichiers s'ouvrent à la fois.
  const createBatch = () => new Uint8Array(Math.min(BATCH_BYTES, size - pushed))
  let batch = createBatch()
  let filled = 0
  let flushedAt = performance.now()
  let written = 0
  let discarded = false
  let queue = Promise.resolve()

  const flush = () => {
    if (!filled) return
    const bytes = batch.subarray(0, filled)
    batch = createBatch()
    filled = 0
    flushedAt = performance.now()
    queue = queue.then(async () => {
      if (discarded) return
      await backend.write(bytes)
      written += bytes.byteLength
      if (!discarded) onWritten(written)
    })
    queue.catch(error => {
      if (!discarded) onError(error)
    })
  }

  return {
    /** `bytes` : Uint8Array, copié avant le retour. Jamais plus de `size` en tout. */
    push(bytes) {
      while (bytes.byteLength) {
        const part = bytes.subarray(0, batch.byteLength - filled)
        batch.set(part, filled)
        filled += part.byteLength
        pushed += part.byteLength
        bytes = bytes.subarray(part.byteLength)
        if (filled === batch.byteLength) flush()
      }
      if (performance.now() - flushedAt >= BATCH_MS) flush()
    },
    async finish() {
      flush()
      await queue
      return backend.close()
    },
    discard() {
      discarded = true
      queue = queue.catch(() => {}).then(() => backend.discard())
    }
  }
}
