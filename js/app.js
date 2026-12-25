import {encode} from '../vendor/uqr.js'
import {CODE_LENGTH, cleanCode, formatCode, generateCode} from './code.js'
import {openLink} from './link.js'
import {removeLeftovers} from './storage.js'
import {Transfers, isFinal} from './transfer.js'

const $ = id => document.getElementById(id)
// Trystero met 23 s à conclure qu'un réseau bloque la connexion : on lui laisse le
// temps de le dire avant de mettre en cause le code.
const SLOW_CONNECT_MS = 26_000

const deviceName = () => {
  const ua = navigator.userAgent
  const first = pairs => pairs.find(([pattern]) => pattern.test(ua))?.[1]
  const browser = first([
    [/Edg/, 'Edge'],
    [/OPR/, 'Opera'],
    [/SamsungBrowser/, 'Samsung Internet'],
    [/Firefox|FxiOS/, 'Firefox'],
    [/Chrome|CriOS/, 'Chrome'],
    [/Safari/, 'Safari']
  ])
  const system = first([
    [/iPhone/, 'iPhone'],
    [/iPad/, 'iPad'],
    [/Android/, 'Android'],
    [/Windows/, 'Windows'],
    // iPadOS se présente comme un Mac, mais tactile.
    [/Mac/, navigator.maxTouchPoints > 1 ? 'iPad' : 'Mac'],
    [/CrOS/, 'ChromeOS'],
    [/Linux/, 'Linux']
  ])
  return [browser, system].filter(Boolean).join(' sur ') || 'un navigateur'
}

// `session` identifie cette page : elle change au rechargement, ce qui permet à
// l'autre côté de savoir s'il peut reprendre un transfert interrompu.
const self = {session: crypto.randomUUID(), device: deviceName()}

// --- Affichage des tailles et des durées ---

const number = new Intl.NumberFormat('fr', {maximumSignificantDigits: 3})
const formatBytes = bytes => {
  const units = ['o', 'Ko', 'Mo', 'Go', 'To']
  const power = bytes < 1000 ? 0 : Math.min(Math.floor(Math.log10(bytes) / 3), units.length - 1)
  return `${number.format(bytes / 1000 ** power)} ${units[power]}`
}
const formatDuration = seconds => {
  if (seconds < 60) return `${Math.max(1, Math.round(seconds))} s`
  if (seconds < 3600) return `${Math.round(seconds / 60)} min`
  return `${Math.floor(seconds / 3600)} h ${Math.round((seconds % 3600) / 60)} min`
}

// --- Liste des fichiers ---

const FAILURES = {
  read: 'Lecture impossible : le fichier a été modifié ou déplacé',
  write: "Écriture impossible sur l'appareil qui reçoit",
  quota: "Pas assez de place dans le navigateur qui reçoit. S'il est en navigation privée, essayez une fenêtre normale",
  'too-big': 'Trop gros pour le navigateur qui reçoit',
  gone: "Interrompu : l'autre page a été rechargée"
}

const rows = new Map()
const dirty = new Set()

const transfers = new Transfers(item => {
  if (!dirty.size) requestAnimationFrame(renderDirty)
  dirty.add(item)
  updateWakeLock()
})

const createRow = item => {
  const element = document.createElement('li')
  element.className = item.direction
  const name = document.createElement('span')
  name.className = 'name'
  name.textContent = item.name
  const detail = document.createElement('span')
  detail.className = 'detail'
  const progress = document.createElement('progress')
  progress.max = item.size || 1
  progress.setAttribute('aria-label', `Progression de ${item.name}`)
  const button = document.createElement('button')
  button.type = 'button'
  button.addEventListener('click', () =>
    item.state === 'done' ? save(item) : transfers.cancel(item)
  )
  element.append(name, detail, button, progress)
  $('list').prepend(element)
  return {element, detail, progress, button, speed: 0, sampledAt: 0, sampledBytes: 0}
}

const measureSpeed = (row, item) => {
  const now = performance.now()
  const elapsed = (now - row.sampledAt) / 1000
  if (item.state !== 'active' || !row.sampledAt || item.bytes < row.sampledBytes) {
    Object.assign(row, {speed: 0, sampledAt: now, sampledBytes: item.bytes})
  } else if (elapsed >= 0.5) {
    const speed = (item.bytes - row.sampledBytes) / elapsed
    row.speed = row.speed ? row.speed * 0.7 + speed * 0.3 : speed
    Object.assign(row, {sampledAt: now, sampledBytes: item.bytes})
  }
}

const describe = (item, {speed}) => {
  const size = formatBytes(item.size)
  if (item.state === 'done') {
    if (item.direction === 'out') return `${size} · envoyé`
    return `${size} · ${item.saved ? 'enregistré' : 'reçu'}`
  }
  if (item.state === 'cancelled') return `${size} · annulé`
  if (item.state === 'failed') return FAILURES[item.reason] ?? 'Échec du transfert'
  if (item.state === 'waiting') return `${size} · en attente`
  const parts = [`${formatBytes(item.bytes)} sur ${size}`]
  if (speed) {
    parts.push(`${formatBytes(speed)}/s`, formatDuration((item.size - item.bytes) / speed))
  }
  return parts.join(' · ')
}

const renderDirty = () => {
  for (const item of dirty) {
    if (!rows.has(item.id)) rows.set(item.id, createRow(item))
    const row = rows.get(item.id)
    measureSpeed(row, item)
    row.element.dataset.state = item.state
    row.detail.textContent = describe(item, row)
    row.progress.value = item.state === 'done' ? row.progress.max : item.bytes
    row.progress.hidden = isFinal(item)
    const canSave = item.state === 'done' && item.direction === 'in'
    row.button.hidden = isFinal(item) && !canSave
    row.button.textContent = canSave ? 'Enregistrer' : 'Annuler'
    row.button.classList.toggle('primary', canSave && !item.saved)
  }
  dirty.clear()
  $('transfers').hidden = !rows.size
  $('save-all').hidden = unsaved().length < 2
}

const unsaved = () =>
  transfers.items.filter(item => item.direction === 'in' && item.state === 'done' && !item.saved)

const save = item => {
  // Un type actif (HTML, SVG…) ouvert depuis une URL blob s'exécuterait avec
  // l'origine du site : seuls les médias gardent leur type.
  const isMedia = /^(image|video|audio)\/(?!svg)/.test(item.type)
  const type = isMedia ? item.type : 'application/octet-stream'
  item.url ??= URL.createObjectURL(new File([item.result], item.name, {type}))
  const link = document.createElement('a')
  link.href = item.url
  link.download = item.name
  link.click()
  item.saved = true
  dirty.add(item)
  renderDirty()
}

$('save-all').addEventListener('click', async () => {
  for (const item of unsaved()) {
    save(item)
    // Les navigateurs ignorent les téléchargements déclenchés en rafale.
    await new Promise(resolve => setTimeout(resolve, 300))
  }
})

// --- Mise en relation ---

const LINK_ERRORS = {
  'relay-failed': 'Impossible de joindre les relais de mise en relation. Vérifiez votre connexion à Internet, puis rechargez la page.',
  'peer-connect-failed': "L'autre appareil a été trouvé, mais un des deux réseaux bloque la connexion directe. Essayez avec les deux appareils sur le même Wi-Fi.",
  'room-full': 'Deux appareils utilisent déjà ce code. Créez-en un nouveau.',
  'setup-failed': 'Ce navigateur ne permet pas la connexion directe. Essayez avec une version récente de Firefox, Chrome ou Safari.'
}

let link = null
let code = ''
let phase = '' // 'host' | 'joining' | 'connected' | 'lost'
let slowTimer = 0

const setNotice = text => ($('notice').textContent = text)

const drawQr = text => {
  const {data, size} = encode(text, {ecc: 'M', border: 1})
  const path = data
    .flatMap((row, y) => row.map((dark, x) => (dark ? `M${x} ${y}h1v1h-1z` : '')))
    .join('')
  const create = (tag, attributes) => {
    const element = document.createElementNS('http://www.w3.org/2000/svg', tag)
    for (const [key, value] of Object.entries(attributes)) element.setAttribute(key, value)
    return element
  }
  const svg = create('svg', {
    viewBox: `0 0 ${size} ${size}`,
    role: 'img',
    'aria-label': 'QR code du lien',
    'shape-rendering': 'crispEdges'
  })
  svg.append(create('path', {d: path}))
  $('qr').replaceChildren(svg)
}

const setPhase = (next, device = '') => {
  phase = next
  clearTimeout(slowTimer)
  document.body.dataset.phase = phase
  updateWakeLock()
  $('host-view').hidden = phase !== 'host'
  $('link-view').hidden = phase === 'host'
  $('drop-text').textContent =
    phase === 'connected'
      ? 'Déposez vos fichiers ici'
      : "Déposez vos fichiers ici, ils partiront dès que l'autre appareil sera là"
  if (phase === 'host') {
    $('code').textContent = formatCode(code)
    drawQr(location.href)
    setNotice("En attente de l'autre appareil…")
    return
  }
  $('link-label').textContent = {
    joining: 'Connexion en cours',
    connected: 'Connecté à',
    lost: 'Connexion perdue'
  }[phase]
  $('link-title').textContent = phase === 'connected' ? device : formatCode(code)
  $('leave').textContent = {joining: 'Annuler', connected: 'Déconnecter', lost: 'Nouveau code'}[phase]
  setNotice(
    phase === 'lost' ? "Si l'autre appareil revient avec ce code, les transferts reprendront." : ''
  )
  if (phase === 'joining') {
    slowTimer = setTimeout(
      () => setNotice("Pas de réponse. Vérifiez le code, et que la page est toujours ouverte sur l'autre appareil."),
      SLOW_CONNECT_MS
    )
  }
}

const connect = (nextCode, nextPhase) => {
  // Les fichiers restants étaient destinés à l'ancien appareil, pas au suivant. Avant
  // toute connexion, au contraire, ils attendent justement le prochain.
  if (phase === 'connected' || phase === 'lost') transfers.cancelAll()
  link?.close()
  code = nextCode
  history.replaceState(null, '', `#${code}`)
  // Pour réafficher son propre code, et non « Connexion en cours », au rechargement.
  if (nextPhase === 'host') sessionStorage.setItem('hosted-code', code)
  setPhase(nextPhase)
  link = openLink(code, self, {
    onConnect({remote, ...connection}) {
      setPhase('connected', remote.device)
      transfers.attach({...connection, remoteSession: remote.session})
    },
    onDisconnect() {
      transfers.detach()
      setPhase('lost')
    },
    onError(error) {
      if (phase !== 'connected' && LINK_ERRORS[error]) {
        clearTimeout(slowTimer)
        setNotice(LINK_ERRORS[error])
      }
    }
  })
}

const connectFromUrl = () => {
  const fromUrl = cleanCode(location.hash)
  if (fromUrl.length !== CODE_LENGTH) return connect(generateCode(), 'host')
  if (fromUrl === code) return
  connect(fromUrl, sessionStorage.getItem('hosted-code') === fromUrl ? 'host' : 'joining')
}

$('join-code').addEventListener('input', ({target}) => {
  const typed = cleanCode(target.value)
  // Ne reformate pas pendant une correction au milieu du texte.
  if (target.selectionStart === target.value.length) target.value = formatCode(typed)
  if (typed.length !== CODE_LENGTH) return
  if (typed === code) return setNotice("C'est le code de cette page : saisissez-le sur l'autre appareil.")
  target.value = ''
  connect(typed, 'joining')
})
$('join-form').addEventListener('submit', event => {
  event.preventDefault()
  setNotice(`Un code comporte ${CODE_LENGTH} lettres.`)
})

$('leave').addEventListener('click', () => {
  const pending = transfers.items.some(item => !isFinal(item))
  if (phase === 'connected' && pending && !confirm('Interrompre les transferts en cours ?')) return
  connect(generateCode(), 'host')
})

$('copy-link').addEventListener('click', async ({target}) => {
  await navigator.clipboard.writeText(location.href)
  target.textContent = 'Lien copié'
  setTimeout(() => (target.textContent = 'Copier le lien'), 2000)
})
$('share-link').hidden = !navigator.share
$('share-link').addEventListener('click', () => {
  // Rejette si la personne referme le menu de partage : rien à signaler.
  navigator.share({title: 'peerdrop', url: location.href}).catch(() => {})
})

// --- Choix des fichiers ---

$('pick').addEventListener('click', () => $('file-input').click())
$('file-input').addEventListener('change', ({target}) => {
  transfers.send(target.files)
  target.value = ''
})

const hasFiles = event => event.dataTransfer?.types.includes('Files')
addEventListener('dragover', event => {
  if (!hasFiles(event)) return
  event.preventDefault()
  document.body.classList.add('dragging')
})
addEventListener('dragleave', event => {
  if (!event.relatedTarget) document.body.classList.remove('dragging')
})
addEventListener('drop', event => {
  if (!hasFiles(event)) return
  event.preventDefault()
  document.body.classList.remove('dragging')
  const items = [...event.dataTransfer.items].filter(({kind}) => kind === 'file')
  const isFolder = item => item.webkitGetAsEntry?.()?.isDirectory
  const files = items.filter(item => !isFolder(item)).map(item => item.getAsFile())
  if (files.length < items.length) {
    setNotice('Les dossiers ne peuvent pas être envoyés tels quels : compressez-les en .zip.')
  }
  transfers.send(files)
})
addEventListener('paste', event => {
  if (event.clipboardData?.files.length) transfers.send(event.clipboardData.files)
})

// --- Vie de la page ---

const isBusy = () => phase === 'connected' && transfers.items.some(item => !isFinal(item))

// Empêche l'écran de se verrouiller : sur mobile, cela couperait le transfert.
let wakeLock = null
const updateWakeLock = async () => {
  if (!('wakeLock' in navigator)) return
  if (isBusy() && !wakeLock && document.visibilityState === 'visible') {
    wakeLock = navigator.wakeLock.request('screen').catch(() => null)
    const lock = await wakeLock
    if (!lock) wakeLock = null
    else lock.addEventListener('release', () => (wakeLock = null))
  } else if (!isBusy() && wakeLock) {
    const lock = await wakeLock
    lock?.release()
  }
}
document.addEventListener('visibilitychange', updateWakeLock)

addEventListener('beforeunload', event => {
  if (!isBusy() && !unsaved().length) return
  event.preventDefault()
  // Trystero quitte le salon sur cet événement, même si la personne choisit de
  // rester. Cet écouteur est inscrit avant le sien et l'en empêche.
  event.stopImmediatePropagation()
})
addEventListener('pagehide', () => link?.close())
addEventListener('pageshow', event => {
  if (event.persisted) location.reload()
})
addEventListener('hashchange', connectFromUrl)

connectFromUrl()
removeLeftovers().catch(console.warn)
