import {joinRoom} from '../vendor/trystero.js'
import {deriveRoom} from './code.js'
import {APP_ID, ICE_SERVERS, RELAYS} from './config.js'

// Numéro fixe du canal de transfert : les deux côtés l'ouvrent sans négociation.
const CHANNEL_ID = 100

/**
 * Met en relation les deux pages qui partagent `code`, et les reconnecte tant
 * que le lien n'est pas fermé.
 *
 * `onConnect({channel, early, maxMessageSize, remote})` : `channel` est un
 * RTCDataChannel ouvert des deux côtés, `early` les messages déjà arrivés dessus,
 * `remote` le `self` donné par l'autre page.
 * `onError(code)` relaie les codes d'erreur de Trystero (voir `RoomError`).
 */
export const openLink = (code, self, {onConnect, onDisconnect, onError}) => {
  let room = null
  let closed = false
  const peers = new Map()

  const start = async () => {
    const {roomId, password} = await deriveRoom(code)
    if (closed) return
    room = joinRoom(
      {
        appId: APP_ID,
        password,
        maxUsers: 2,
        identity: 'none',
        rtcConfig: {iceServers: ICE_SERVERS},
        relayConfig: {urls: RELAYS, warnOnRelayFailure: false}
      },
      roomId
    )

    // Chaque côté annonce « hello » après avoir créé son canal : une fois le
    // « hello » reçu, le canal existe en face. L'autre page peut être prête avant
    // nous et déjà envoyer ; `early` garde ses messages d'ici à `onConnect`.
    const hello = room.makeAction('hello')
    const connectIfReady = peerId => {
      const peer = peers.get(peerId)
      if (!peer?.remote || peer.channel?.readyState !== 'open' || peer.connected) return
      peer.connected = true
      const {maxMessageSize} = peer.connection.sctp ?? {}
      onConnect({channel: peer.channel, early: peer.early, maxMessageSize, remote: peer.remote})
    }
    const peerState = peerId => {
      if (!peers.has(peerId)) {
        peers.set(peerId, {connection: null, channel: null, early: [], remote: null, connected: false})
      }
      return peers.get(peerId)
    }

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
      hello.send(self, {target: peerId}).catch(() => {})
    })
    room.onPeerLeave(({peerId}) => {
      const wasConnected = peers.get(peerId)?.connected
      peers.delete(peerId)
      if (wasConnected && !closed) onDisconnect()
    })
    room.onError(({code}) => {
      if (!closed) onError(code)
    })
  }

  start().catch(error => {
    console.error(error)
    if (!closed) onError('setup-failed')
  })

  return {
    close() {
      closed = true
      room?.leave().catch(() => {})
    }
  }
}
