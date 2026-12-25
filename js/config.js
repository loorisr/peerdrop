// Isole ce site des autres applis qui utilisent les mêmes relais.
export const APP_ID = 'loorisr/peerdrop'

// Relais Nostr publics : ils servent uniquement à la mise en relation (messages
// chiffrés de quelques Ko), jamais aux fichiers. Les deux pages doivent en avoir
// au moins un en commun ; un seul qui répond suffit.
export const RELAYS = [
  'wss://nos.lol',
  'wss://relay.primal.net',
  'wss://relay.snort.social',
  'wss://relay.ditto.pub',
  'wss://relay.mostro.network',
  'wss://relay.nostrhub.fr',
  'wss://nostr.overmind.lol',
  'wss://bucket.coracle.social'
]

// STUN : permet à chaque navigateur de connaître son adresse publique.
// Pour traverser les réseaux qui bloquent le P2P, ajouter ici un serveur TURN :
// {urls: 'turn:…', username: '…', credential: '…'}
export const ICE_SERVERS = [
  {urls: 'stun:stun.cloudflare.com:3478'},
  {urls: 'stun:stun.l.google.com:19302'}
]
