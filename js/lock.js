import {stretch} from './code.js'

// Mot de passe facultatif. WebRTC chiffre déjà le trajet ; ici on chiffre en plus
// le contenu avec une clé que seuls connaissent ceux qui ont le mot de passe, même
// si quelqu'un d'autre a obtenu le code.
//
// L'invité prouve en premier qu'il connaît le mot de passe. Un curieux qui n'a que
// le code n'obtient donc rien à attaquer hors ligne auprès de l'hôte, seulement
// quelques essais en direct.

const TAG_BYTES = 16
const TYPE_BYTES = 1
const TYPE_TEXT = 0
const TYPE_BINARY = 1
const SAFE_MESSAGE_BYTES = 64 * 1024

const encode = text => new TextEncoder().encode(text)
const toHex = bytes => [...new Uint8Array(bytes)].map(b => b.toString(16).padStart(2, '0')).join('')

export const createNonce = () => toHex(crypto.getRandomValues(new Uint8Array(16)))

const masterKeys = new Map()
const masterKey = (code, password) => {
  const id = JSON.stringify([code, password])
  if (!masterKeys.has(id)) {
    // Selon le clavier, « é » se code de deux façons : NFKC les rend identiques.
    const bits = stretch(password.normalize('NFKC'), `password ${code}`)
    masterKeys.set(
      id,
      bits.then(raw => crypto.subtle.importKey('raw', raw, 'HKDF', false, ['deriveKey', 'deriveBits']))
    )
  }
  return masterKeys.get(id)
}

/**
 * Clés d'une connexion. Les deux nonces les rendent uniques à chaque fois, ce qui
 * permet de numéroter les messages à partir de zéro sans jamais réutiliser un IV.
 */
export const deriveSession = async ({code, password, hostNonce, guestNonce}) => {
  const master = await masterKey(code, password)
  const salt = encode(JSON.stringify([hostNonce, guestNonce]))
  const params = info => ({name: 'HKDF', hash: 'SHA-256', salt, info: encode(info)})
  const cipher = info =>
    crypto.subtle.deriveKey(params(info), master, {name: 'AES-GCM', length: 256}, false, ['encrypt', 'decrypt'])
  const proof = async info => toHex(await crypto.subtle.deriveBits(params(info), master, 256))
  const [hostKey, guestKey, hostProof, guestProof] = await Promise.all([
    cipher('host key'),
    cipher('guest key'),
    proof('host proof'),
    proof('guest proof')
  ])
  return {hostKey, guestKey, hostProof, guestProof}
}

/**
 * Canal chiffré, avec la partie de l'interface de RTCDataChannel dont
 * `Transfers` a besoin. Chaque message porte son type et son numéro d'ordre (dans
 * l'IV) : tout message modifié, rejoué ou manquant fait échouer le déchiffrement
 * et appelle `onBroken`.
 */
export class SealedChannel {
  onmessage = null
  onbufferedamountlow = null
  #channel
  #sendKey
  #receiveKey
  #onBroken
  #broken = false
  #sent = 0
  #received = 0
  #sendQueue = Promise.resolve()
  #receiveQueue = Promise.resolve()
  #sealing = 0 // octets en cours de chiffrement, pas encore remis au canal

  constructor({channel, early, sendKey, receiveKey, onBroken}) {
    this.#channel = channel
    this.#sendKey = sendKey
    this.#receiveKey = receiveKey
    this.#onBroken = onBroken
    channel.onbufferedamountlow = () => this.onbufferedamountlow?.()
    channel.onmessage = ({data}) => this.#open(data)
    early.forEach(data => this.#open(data))
  }

  static maxMessageSize = channelLimit =>
    (channelLimit || SAFE_MESSAGE_BYTES) - TAG_BYTES - TYPE_BYTES

  get readyState() {
    return this.#channel.readyState
  }

  get bufferedAmount() {
    return this.#channel.bufferedAmount + this.#sealing
  }

  set bufferedAmountLowThreshold(bytes) {
    this.#channel.bufferedAmountLowThreshold = bytes
  }

  send(data) {
    const isText = typeof data === 'string'
    const bytes = isText ? encode(data) : data
    const message = new Uint8Array(TYPE_BYTES + bytes.byteLength)
    message[0] = isText ? TYPE_TEXT : TYPE_BINARY
    message.set(bytes, TYPE_BYTES)
    this.#sealing += message.byteLength
    const sealed = crypto.subtle.encrypt(this.#params(this.#sent++), this.#sendKey, message)
    this.#sendQueue = this.#sendQueue.then(async () => {
      const result = await sealed
      this.#sealing -= message.byteLength
      if (this.readyState !== 'open') return
      this.#channel.send(result)
      // Le canal ne signale que ses propres baisses, pas la fin du chiffrement.
      if (this.bufferedAmount <= this.#channel.bufferedAmountLowThreshold) this.onbufferedamountlow?.()
    })
  }

  #params(count) {
    const iv = new Uint8Array(12)
    new DataView(iv.buffer).setBigUint64(4, BigInt(count))
    return {name: 'AES-GCM', iv}
  }

  #open(data) {
    const opened = (async () =>
      crypto.subtle.decrypt(this.#params(this.#received++), this.#receiveKey, data))()
    this.#receiveQueue = this.#receiveQueue.then(async () => {
      if (this.#broken) return
      let message
      try {
        message = new Uint8Array(await opened)
      } catch (error) {
        this.#broken = true
        console.error('Message chiffré invalide', error)
        this.#onBroken()
        return
      }
      const body = message.subarray(TYPE_BYTES)
      this.onmessage?.({data: message[0] === TYPE_TEXT ? new TextDecoder().decode(body) : body})
    })
    // Évite un « unhandled rejection » si un message précédent a déjà échoué.
    opened.catch(() => {})
  }
}
