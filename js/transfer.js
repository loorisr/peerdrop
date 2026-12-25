import {createSink} from './storage.js'

// Protocole, sur un unique canal ordonné et fiable. Texte = JSON, binaire = données.
//
//   émetteur → receveur   {t:'offer', files:[{id,name,size,type}]}
//   receveur → émetteur   {t:'pull', id, from}      « envoie à partir de cet octet »
//   émetteur → receveur   {t:'data', id, from}      les blocs binaires suivants sont à lui
//   receveur → émetteur   {t:'ack', id, bytes}      octets écrits sur le disque
//   receveur → émetteur   {t:'done', id}
//   les deux              {t:'cancel', id}  {t:'fail', id, reason}
//
// C'est le receveur qui demande : après une coupure, il redemande simplement la
// suite à partir de ce qu'il a déjà.

const READ_BYTES = 1024 * 1024
// Tous les navigateurs acceptent des messages de 64 Ko, chiffrement compris.
const CHUNK_BYTES = 60 * 1024
// Fichiers annoncés par message, pour rester sous 64 Ko même avec des noms très longs.
const OFFER_FILES = 30
const SEND_BUFFER_HIGH = 4 * 1024 * 1024
const SEND_BUFFER_LOW = 1024 * 1024
// Données en vol, pas encore écrites en face. Partir d'un coup avec beaucoup fait
// perdre des paquets et bloque l'envoi une à trois secondes : la fenêtre commence
// donc petite et grandit avec ce qui arrive. Son maximum borne la RAM du receveur.
// Le minimum doit remplir un lot d'écriture (`BATCH_BYTES`), sinon rien n'est confirmé.
const MIN_WINDOW_BYTES = 1024 * 1024
const MAX_WINDOW_BYTES = 16 * 1024 * 1024
const WINDOW_GROWTH = 1 / 8

const FINAL_STATES = new Set(['done', 'cancelled', 'failed'])
export const isFinal = item => FINAL_STATES.has(item.state)

// Caractères invisibles qui inversent l'affichage : « fdp.exe » s'afficherait « exe.pdf ».
const BIDI_CONTROLS = /[\u200e\u200f\u202a-\u202e\u2066-\u2069]/g

const isValidOffer = file =>
  typeof file?.id === 'string' &&
  typeof file.name === 'string' &&
  typeof file.type === 'string' &&
  Number.isSafeInteger(file.size) &&
  file.size >= 0

/**
 * Files d'envoi et de réception. Survit aux déconnexions : `attach` reprend où
 * on en était si c'est bien la même page qui revient en face.
 *
 * Un élément : {id, direction: 'out'|'in', name, size, type, bytes, state, reason, result}
 * `state` : 'waiting' | 'active' | 'finishing' | 'done' | 'cancelled' | 'failed'
 */
export class Transfers {
  #onUpdate
  #outgoing = new Map()
  #incoming = new Map()
  #channel = null
  #remoteSession = null
  #sending = null // {id, acked, wake}
  #window = MIN_WINDOW_BYTES
  #receiving = null // {item, started}

  constructor(onUpdate) {
    this.#onUpdate = onUpdate
  }

  get items() {
    return [...this.#outgoing.values(), ...this.#incoming.values()]
  }

  attach({channel, early, remoteSession}) {
    this.detach()
    if (this.#remoteSession && this.#remoteSession !== remoteSession) this.#forgetRemote()
    this.#remoteSession = remoteSession
    this.#channel = channel
    this.#window = MIN_WINDOW_BYTES
    channel.bufferedAmountLowThreshold = SEND_BUFFER_LOW
    channel.onbufferedamountlow = () => this.#sending?.wake?.()
    const receive = data => {
      if (this.#channel !== channel) return
      if (typeof data === 'string') this.#onMessage(JSON.parse(data))
      else this.#onChunk(data instanceof ArrayBuffer ? new Uint8Array(data) : data)
    }
    channel.onmessage = ({data}) => receive(data)
    early.forEach(receive)
    this.#offer([...this.#outgoing.values()].filter(item => !isFinal(item)))
    this.#pullNext()
  }

  detach() {
    this.#channel = null
    this.#stopSending()
    this.#receiving = null
    for (const item of this.items) if (item.state === 'active') this.#update(item, {state: 'waiting'})
  }

  send(files) {
    const items = [...files].map(file => ({
      id: crypto.randomUUID(),
      direction: 'out',
      name: file.name,
      size: file.size,
      type: file.type,
      bytes: 0,
      state: 'waiting',
      file
    }))
    for (const item of items) {
      this.#outgoing.set(item.id, item)
      this.#onUpdate(item)
    }
    this.#offer(items)
  }

  cancel(item) {
    if (isFinal(item)) return
    this.#post({t: 'cancel', id: item.id})
    this.#end(item, {state: 'cancelled'})
  }

  /** Abandonne tout ce qui n'est pas terminé (changement de code). */
  cancelAll() {
    const pending = this.items.filter(item => !isFinal(item))
    for (const {id} of pending) this.#post({t: 'cancel', id})
    this.detach()
    for (const item of pending) this.#end(item, {state: 'cancelled'})
    this.#remoteSession = null
  }

  // --- commun ---

  #update(item, changes) {
    Object.assign(item, changes)
    this.#onUpdate(item)
  }

  #post(message) {
    if (this.#channel?.readyState === 'open') this.#channel.send(JSON.stringify(message))
  }

  #end(item, changes) {
    if (isFinal(item)) return
    this.#update(item, changes)
    if (item.direction === 'out') {
      item.file = null
      if (this.#sending?.id === item.id) this.#stopSending()
    } else {
      if (item.state !== 'done') item.sink?.discard()
      item.sink = null
      if (this.#receiving?.item === item) {
        this.#receiving = null
        this.#pullNext()
      }
    }
  }

  // La page d'en face a été rechargée : elle ne peut plus finir ses envois,
  // et ne sait plus rien des nôtres.
  #forgetRemote() {
    for (const item of this.#incoming.values()) {
      if (item.state !== 'finishing') this.#end(item, {state: 'failed', reason: 'gone'})
    }
    for (const item of this.#outgoing.values()) if (!isFinal(item)) this.#update(item, {bytes: 0})
  }

  #onMessage(message) {
    if (message.t === 'offer') return this.#onOffer(message.files)
    const item = this.#outgoing.get(message.id) ?? this.#incoming.get(message.id)
    if (!item) return
    if (message.t === 'cancel') return this.#end(item, {state: 'cancelled'})
    if (message.t === 'fail') return this.#end(item, {state: 'failed', reason: message.reason})
    if (item.direction === 'in') {
      if (message.t === 'data' && this.#receiving?.item === item) this.#receiving.started = true
      return
    }
    if (message.t === 'pull') {
      if (isFinal(item)) this.#post({t: 'cancel', id: item.id})
      else this.#stream(item, message.from)
    } else if (message.t === 'ack') {
      if (this.#sending?.id !== item.id) return
      const written = message.bytes - this.#sending.acked
      this.#window = Math.min(MAX_WINDOW_BYTES, this.#window + written * WINDOW_GROWTH)
      this.#sending.acked = message.bytes
      this.#update(item, {bytes: message.bytes})
      this.#sending.wake?.()
    } else if (message.t === 'done') {
      this.#end(item, {state: 'done', bytes: item.size})
    }
  }

  // --- émission ---

  #offer(items) {
    const files = items.map(({id, name, size, type}) => ({id, name, size, type}))
    for (let start = 0; start < files.length; start += OFFER_FILES) {
      this.#post({t: 'offer', files: files.slice(start, start + OFFER_FILES)})
    }
  }

  #stopSending() {
    const run = this.#sending
    this.#sending = null
    run?.wake?.()
  }

  async #stream(item, from) {
    this.#stopSending()
    const channel = this.#channel
    const run = {id: item.id, acked: from, wake: null}
    this.#sending = run
    const {file} = item
    const read = start => file.slice(start, start + READ_BYTES).arrayBuffer()
    const isLive = () => this.#sending === run && channel.readyState === 'open'
    const mustWait = offset =>
      channel.bufferedAmount > SEND_BUFFER_HIGH || offset - run.acked > this.#window

    this.#update(item, {state: 'active', bytes: from})
    this.#post({t: 'data', id: item.id, from})
    try {
      let offset = from
      let next = read(offset)
      while (offset < file.size) {
        const block = await next
        if (!isLive()) return
        if (!block.byteLength) throw new Error('empty read')
        // Lit le bloc suivant pendant que celui-ci part.
        next = read(offset + block.byteLength)
        next.catch(() => {})
        for (let start = 0; start < block.byteLength; start += CHUNK_BYTES) {
          while (mustWait(offset + start)) {
            await new Promise(resolve => (run.wake = resolve))
            run.wake = null
            if (!isLive()) return
          }
          channel.send(new Uint8Array(block, start, Math.min(CHUNK_BYTES, block.byteLength - start)))
        }
        offset += block.byteLength
      }
    } catch (error) {
      if (!isLive()) return
      console.error(error)
      this.#post({t: 'fail', id: item.id, reason: 'read'})
      this.#end(item, {state: 'failed', reason: 'read'})
    }
  }

  // --- réception ---

  #onOffer(files) {
    if (!Array.isArray(files)) return
    for (const {id, name, size, type} of files.filter(isValidOffer)) {
      const known = this.#incoming.get(id)
      if (known) {
        // Nouvelle offre après une coupure : rappelle à l'émetteur ce qu'il a pu rater.
        if (known.state === 'done') this.#post({t: 'done', id})
        else if (isFinal(known)) this.#post({t: 'cancel', id})
        continue
      }
      const item = {
        id,
        direction: 'in',
        name: name.replace(BIDI_CONTROLS, ''),
        size,
        type,
        bytes: 0,
        received: 0,
        state: 'waiting',
        opening: null,
        sink: null
      }
      this.#incoming.set(id, item)
      this.#onUpdate(item)
    }
    this.#pullNext()
  }

  async #pullNext() {
    if (this.#receiving || !this.#channel) return
    const item = [...this.#incoming.values()].find(({state}) => state === 'waiting')
    if (!item) return
    const slot = {item, started: false}
    this.#receiving = slot
    this.#update(item, {state: 'active'})
    try {
      item.opening ??= createSink(
        item.size,
        bytes => {
          this.#update(item, {bytes})
          this.#post({t: 'ack', id: item.id, bytes})
        },
        error => this.#failIncoming(item, error)
      )
      item.sink = await item.opening
    } catch (error) {
      return this.#failIncoming(item, error)
    }
    if (isFinal(item)) {
      // Annulé pendant l'ouverture du stockage.
      item.sink?.discard()
      item.sink = null
      return
    }
    if (this.#receiving !== slot) return
    if (item.received === item.size) this.#finishIncoming(item)
    else this.#post({t: 'pull', id: item.id, from: item.received})
  }

  #onChunk(chunk) {
    // Restes d'un fichier annulé entre-temps : rien ne les attend.
    if (!this.#receiving?.started) return
    const {item} = this.#receiving
    item.received += chunk.byteLength
    if (item.received > item.size) return this.#failIncoming(item, new Error('size mismatch'))
    item.sink.push(chunk)
    if (item.received === item.size) this.#finishIncoming(item)
  }

  async #finishIncoming(item) {
    this.#receiving = null
    this.#update(item, {state: 'finishing'})
    this.#pullNext()
    try {
      const blob = await item.sink.finish()
      if (isFinal(item)) return
      this.#end(item, {state: 'done', bytes: item.size, result: blob})
      this.#post({t: 'done', id: item.id})
    } catch (error) {
      this.#failIncoming(item, error)
    }
  }

  #failIncoming(item, error) {
    if (isFinal(item)) return
    console.error(error)
    const reason = {QuotaExceededError: 'quota', TooBigError: 'too-big'}[error.name] ?? 'write'
    this.#post({t: 'fail', id: item.id, reason})
    this.#end(item, {state: 'failed', reason})
  }
}
