import {joinRoom} from '../vendor/trystero.js'
import {deriveRoom} from './code.js'
import {APP_ID, ICE_SERVERS, RELAYS} from './config.js'
import {SealedChannel, createNonce, deriveSession} from './lock.js'

// Numéro fixe du canal de transfert : les deux côtés l'ouvrent sans négociation.
const CHANNEL_ID = 100
const MAX_ATTEMPTS = 5

/**
 * Met en relation les deux pages qui partagent `code`, et les reconnecte tant
 * que le lien n'est pas fermé.
 *
 * `password` protège l'accès côté hôte : `null` pour aucun, une chaîne vide tant
 * qu'il n'est pas encore choisi (personne n'entre). `setPassword` le change.
 *
 * - `onConnect({channel, early, maxMessageSize, remote, isProtected})` : `channel`
 *   est ouvert des deux côtés, `early` contient les messages déjà arrivés dessus,
 *   `remote` est le `self` donné par l'autre page.
 * - `onLocked({remote, isRetry, unlock})` : l'hôte demande un mot de passe ; appeler
 *   `unlock(password)`. Rappelé avec `isRetry` si le mot de passe est faux.
 * - `onTooManyAttempts()` : côté hôte, trop de mots de passe faux.
 * - `onDisconnect()`
 * - `onError(code)` : codes d'erreur de Trystero (voir `RoomError`).
 */
export const openLink = ({
  code,
  self,
  password = null,
  onConnect,
  onLocked,
  onTooManyAttempts,
  onDisconnect,
  onError
}) => {
  let room = null
  let hello = null
  let closed = false
  let attempts = 0
  // Côté invité : le mot de passe qui a déjà fonctionné, pour les reconnexions.
  let provenPassword = null
  const peers = new Map()

  const peerState = peerId => {
    if (!peers.has(peerId)) {
      peers.set(peerId, {
        connection: null,
        channel: null,
        early: [],
        remote: null,
        nonce: createNonce(),
        attempt: null, // côté invité : {password, session} en cours de vérification
        challenged: false,
        connected: false
      })
    }
    return peers.get(peerId)
  }

  const sayHello = peerId => {
    const lock = password === null ? null : peerState(peerId).nonce
    hello.send({...self, lock}, {target: peerId}).catch(() => {})
  }

  const finish = (peer, sealed = null) => {
    peer.connected = true
    const {connection, channel, early, remote} = peer
    const {maxMessageSize} = connection.sctp ?? {}
    if (!sealed) return onConnect({channel, early, maxMessageSize, remote, isProtected: false})
    onConnect({
      channel: new SealedChannel({channel, early, ...sealed, onBroken: () => connection.close()}),
      early: [],
      maxMessageSize: SealedChannel.maxMessageSize(maxMessageSize),
      remote,
      isProtected: true
    })
  }

  const start = async () => {
    const {roomId, roomKey} = await deriveRoom(code)
    if (closed) return
    room = joinRoom(
      {
        appId: APP_ID,
        password: roomKey,
        maxUsers: 2,
        identity: 'none',
        rtcConfig: {iceServers: ICE_SERVERS},
        relayConfig: {urls: RELAYS, warnOnRelayFailure: false}
      },
      roomId
    )
    const lock = room.makeAction('lock')

    // --- Côté invité ---

    const tryUnlock = async (peerId, candidate) => {
      const peer = peers.get(peerId)
      if (!peer || peer.connected) return
      const nonce = createNonce()
      const session = await deriveSession({
        code,
        password: candidate,
        hostNonce: peer.remote.lock,
        guestNonce: nonce
      })
      if (closed || peers.get(peerId) !== peer || peer.connected) return
      peer.attempt = {password: candidate, session}
      lock.send({nonce, proof: session.guestProof}, {target: peerId}).catch(() => {})
    }
    const askPassword = (peerId, isRetry) =>
      onLocked({
        remote: peers.get(peerId).remote,
        isRetry,
        unlock: candidate => tryUnlock(peerId, candidate)
      })
    const onVerdict = (peerId, {proof}) => {
      const peer = peers.get(peerId)
      if (!peer?.attempt || peer.connected) return
      const {session, password: candidate} = peer.attempt
      peer.attempt = null
      // L'hôte doit prouver lui aussi qu'il a le mot de passe.
      if (proof !== session.hostProof) return askPassword(peerId, true)
      provenPassword = candidate
      finish(peer, {sendKey: session.guestKey, receiveKey: session.hostKey})
    }

    // --- Côté hôte ---

    const verify = async (peerId, {nonce, proof}) => {
      const peer = peers.get(peerId)
      if (!peer || peer.connected || attempts >= MAX_ATTEMPTS) return
      if (typeof nonce !== 'string' || typeof proof !== 'string') return
      attempts++
      const session =
        password && (await deriveSession({code, password, hostNonce: peer.nonce, guestNonce: nonce}))
      if (closed || peers.get(peerId) !== peer || peer.connected) return
      if (!session || proof !== session.guestProof) {
        lock.send({proof: null}, {target: peerId}).catch(() => {})
        if (attempts >= MAX_ATTEMPTS) onTooManyAttempts()
        return
      }
      attempts = 0
      lock.send({proof: session.hostProof}, {target: peerId}).catch(() => {})
      finish(peer, {sendKey: session.hostKey, receiveKey: session.guestKey})
    }

    lock.onMessage((message, {peerId}) =>
      password === null ? onVerdict(peerId, message ?? {}) : verify(peerId, message ?? {})
    )

    // --- Commun ---

    // Chaque côté annonce « hello » après avoir créé son canal : une fois le
    // « hello » reçu, le canal existe en face. L'autre page peut être prête avant
    // nous et déjà envoyer ; `early` garde ses messages d'ici à `onConnect`.
    const connectIfReady = peerId => {
      const peer = peers.get(peerId)
      if (!peer?.remote || peer.channel?.readyState !== 'open' || peer.connected) return
      if (password !== null) return // Attend la preuve de l'invité.
      if (typeof peer.remote.lock === 'string') {
        if (peer.challenged) return
        peer.challenged = true
        if (provenPassword === null) askPassword(peerId, false)
        else tryUnlock(peerId, provenPassword)
        return
      }
      // Un hôte protégé ne revient jamais sans protection : celui-ci est un intrus.
      if (provenPassword === null) finish(peer)
    }

    hello = room.makeAction('hello')
    hello.onMessage((remote, {peerId}) => {
      peerState(peerId).remote = remote
      connectIfReady(peerId)
    })
    room.onPeerJoin(({peerId}) => {
      const {connection} = room.getPeers()[peerId]
      const channel = connection.createDataChannel('files', {negotiated: true, id: CHANNEL_ID})
      const {early} = peerState(peerId)
      channel.binaryType = 'arraybuffer'
      channel.onmessage = ({data}) => early.push(data)
      channel.addEventListener('open', () => connectIfReady(peerId))
      Object.assign(peerState(peerId), {connection, channel})
      sayHello(peerId)
    })
    room.onPeerLeave(({peerId}) => {
      const {connected, challenged} = peers.get(peerId) ?? {}
      peers.delete(peerId)
      if ((connected || challenged) && !closed) onDisconnect()
    })
    room.onError(({code}) => {
      if (!closed) onError(code)
    })

    // Si le mot de passe est activé ou retiré alors qu'un invité attend déjà.
    refresh = () => {
      for (const [peerId, {connected}] of peers) {
        if (connected) continue
        sayHello(peerId)
        connectIfReady(peerId)
      }
    }
  }

  let refresh = () => {}

  start().catch(error => {
    console.error(error)
    if (!closed) onError('setup-failed')
  })

  return {
    setPassword(next) {
      const wasProtected = password !== null
      password = next
      if (wasProtected !== (next !== null)) refresh()
    },
    close() {
      closed = true
      room?.leave().catch(() => {})
    }
  }
}
