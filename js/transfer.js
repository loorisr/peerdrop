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
// C'est le receveur qui demande, une fois que la personne a accepté : après une
// coupure, il redemande simplement la suite à partir de ce qu'il a déjà. Il demande
// plusieurs petits fichiers d'avance, pour ne pas payer un aller-retour par fichier.

/** À augmenter si deux versions ne se comprennent plus : elles se le signalent. */
export const PROTOCOL = 2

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

// Demandes d'avance : de quoi remplir la plus grande fenêtre, sans ouvrir trop de
// fichiers à la fois.
const AHEAD_BYTES = MAX_WINDOW_BYTES
const AHEAD_FILES = 64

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
  #link = null // Connexion en cours, voir `attach`.
  #remoteSession = null
  #isAccepted = false
  #isWelcome = false

  constructor(onUpdate) {
    this.#onUpdate = onUpdate
  }

  get items() {
    return [...this.#outgoing.values(), ...this.#incoming.values()]
  }

  /** La personne a accepté les fichiers de la page d'en face. */
  get isAccepted() {
    return this.#isAccepted
  }

  /** La page d'en face a accepté les nôtres. */
  get isWelcome() {
    return this.#isWelcome
  }

  /** Fichiers proposés, en attente d'une réponse : `accept` ou `refuse`. */
  get offers() {
    if (this.#isAccepted) return []
    return [...this.#incoming.values()].filter(({state}) => state === 'waiting')
  }

  /** Vaut aussi pour les fichiers suivants, tant que la même page est en face. */
  accept() {
    this.#isAccepted = true
    this.#pullMore()
  }

  refuse() {
    for (const item of this.offers) {
      this.#post({t: 'fail', id: item.id, reason: 'refused'})
      this.#end(item, {state: 'cancelled'})
    }
  }

  attach({channel, early, remoteSession}) {
    this.detach()
    if (this.#remoteSession && this.#remoteSession !== remoteSession) this.#forgetRemote()
    this.#remoteSession = remoteSession
    const link = {
      channel,
      // Émission
      queue: [], // {item, from} demandés, pas encore commencés
      flights: new Map(), // id → {sent, acked}, en octets, des fichiers commencés
      window: MIN_WINDOW_BYTES,
      isSending: false,
      wake: null,
      // Réception
      pulled: new Set(), // demandés, pas encore reçus en entier
      current: null // celui auquel appartiennent les blocs qui arrivent
    }
    this.#link = link
    channel.bufferedAmountLowThreshold = SEND_BUFFER_LOW
    channel.onbufferedamountlow = () => link.wake?.()
    const receive = data => {
      if (this.#link !== link) return
      if (typeof data === 'string') this.#onMessage(link, JSON.parse(data))
      else this.#onChunk(link, data instanceof ArrayBuffer ? new Uint8Array(data) : data)
    }
    channel.onmessage = ({data}) => receive(data)
    early.forEach(receive)
    this.#offer([...this.#outgoing.values()].filter(item => !isFinal(item)))
    this.#pullMore()
  }

  detach() {
    const link = this.#link
    this.#link = null
    link?.wake?.()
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
    this.#isAccepted = false
    this.#isWelcome = false
  }

  // --- commun ---

  #update(item, changes) {
    Object.assign(item, changes)
    this.#onUpdate(item)
  }

  #post(message) {
    const channel = this.#link?.channel
    if (channel?.readyState === 'open') channel.send(JSON.stringify(message))
  }

  #end(item, changes) {
    if (isFinal(item)) return
    this.#update(item, changes)
    const link = this.#link
    if (item.direction === 'out') {
      item.file = null
      link?.flights.delete(item.id)
      link?.wake?.()
    } else {
      if (item.state !== 'done') item.sink?.discard()
      item.sink = null
      this.#release(item)
    }
  }

  // La page d'en face a été rechargée, ou c'en est une autre : elle ne peut plus
  // finir ses envois, ne sait plus rien des nôtres, et doit être acceptée à nouveau.
  #forgetRemote() {
    this.#isAccepted = false
    this.#isWelcome = false
    for (const item of this.#incoming.values()) {
      if (item.state !== 'finishing') this.#end(item, {state: 'failed', reason: 'gone'})
    }
    for (const item of this.#outgoing.values()) if (!isFinal(item)) this.#update(item, {bytes: 0})
  }

  #onMessage(link, message) {
    if (message.t === 'offer') return this.#onOffer(message.files)
    const item = this.#outgoing.get(message.id) ?? this.#incoming.get(message.id)
    if (!item) return
    if (message.t === 'cancel') return this.#end(item, {state: 'cancelled'})
    if (message.t === 'fail') return this.#end(item, {state: 'failed', reason: message.reason})
    if (item.direction === 'in') {
      if (message.t === 'data') this.#onData(link, item, message.from)
      return
    }
    if (message.t === 'pull') {
      this.#onWelcome()
      if (isFinal(item)) return this.#post({t: 'cancel', id: item.id})
      link.queue.push({item, from: message.from})
      this.#sendQueue(link)
    } else if (message.t === 'ack') {
      if (!link.flights.has(item.id)) return
      this.#onWritten(link, item, message.bytes)
      this.#update(item, {bytes: message.bytes})
    } else if (message.t === 'done') {
      this.#onWelcome()
      this.#onWritten(link, item, item.size)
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

  #onWelcome() {
    if (this.#isWelcome) return
    this.#isWelcome = true
    for (const item of this.#outgoing.values()) if (!isFinal(item)) this.#onUpdate(item)
  }

  #onWritten(link, {id}, bytes) {
    const flight = link.flights.get(id)
    if (!flight) return
    const growth = (bytes - flight.acked) * WINDOW_GROWTH
    link.window = Math.min(MAX_WINDOW_BYTES, link.window + growth)
    flight.acked = bytes
    link.wake?.()
  }

  async #sendQueue(link) {
    if (link.isSending) return
    link.isSending = true
    while (link.queue.length && this.#link === link) {
      const {item, from} = link.queue.shift()
      if (!isFinal(item)) await this.#stream(link, item, from)
    }
    link.isSending = false
  }

  async #stream(link, item, from) {
    const {channel, flights} = link
    const {file} = item
    const flight = {sent: from, acked: from}
    flights.set(item.id, flight)
    const read = start => file.slice(start, start + READ_BYTES).arrayBuffer()
    const isLive = () =>
      this.#link === link && channel.readyState === 'open' && flights.get(item.id) === flight
    const mustWait = () => {
      if (channel.bufferedAmount > SEND_BUFFER_HIGH) return true
      let inFlight = 0
      for (const {sent, acked} of flights.values()) inFlight += sent - acked
      return inFlight > link.window
    }

    this.#update(item, {state: 'active', bytes: from})
    this.#post({t: 'data', id: item.id, from})
    try {
      let next = read(from)
      while (flight.sent < file.size) {
        const block = await next
        if (!isLive()) return
        if (!block.byteLength) throw new Error('empty read')
        // Lit le bloc suivant pendant que celui-ci part.
        next = read(flight.sent + block.byteLength)
        next.catch(() => {})
        for (let start = 0; start < block.byteLength; start += CHUNK_BYTES) {
          while (mustWait()) {
            await new Promise(resolve => (link.wake = resolve))
            link.wake = null
            if (!isLive()) return
          }
          const chunk = new Uint8Array(block, start, Math.min(CHUNK_BYTES, block.byteLength - start))
          channel.send(chunk)
          flight.sent += chunk.byteLength
        }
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
    this.#pullMore()
  }

  /** Demande les fichiers suivants, dans la limite de ce qu'on veut d'avance. */
  #pullMore() {
    const link = this.#link
    if (!link || !this.#isAccepted) return
    let ahead = 0
    for (const {size, received} of link.pulled) ahead += size - received
    for (const item of this.#incoming.values()) {
      if (link.pulled.size >= AHEAD_FILES || ahead >= AHEAD_BYTES) return
      if (item.state !== 'waiting' || link.pulled.has(item)) continue
      link.pulled.add(item)
      ahead += item.size - item.received
      this.#pull(link, item)
    }
  }

  async #pull(link, item) {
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
    if (this.#link !== link) return
    if (item.received === item.size) this.#finishIncoming(item)
    else this.#post({t: 'pull', id: item.id, from: item.received})
  }

  /** Libère la place d'un fichier reçu ou abandonné. */
  #release(item) {
    const link = this.#link
    if (!link) return
    link.pulled.delete(item)
    // Les blocs déjà en route d'un fichier annulé n'iront nulle part.
    if (link.current === item) link.current = null
    this.#pullMore()
  }

  #onData(link, item, from) {
    const isExpected = link.pulled.has(item) && item.sink && from === item.received
    link.current = isExpected ? item : null
    if (isExpected) this.#update(item, {state: 'active'})
  }

  #onChunk({current: item}, chunk) {
    if (!item) return
    item.received += chunk.byteLength
    if (item.received > item.size) return this.#failIncoming(item, new Error('size mismatch'))
    item.sink.push(chunk)
    if (item.received === item.size) this.#finishIncoming(item)
  }

  async #finishIncoming(item) {
    this.#update(item, {state: 'finishing'})
    this.#release(item)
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
