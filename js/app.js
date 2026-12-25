import {encode} from '../vendor/uqr.js'
import {CODE_LENGTH, cleanCode, formatCode, generateCode} from './code.js'
import {locale, t, translatePage} from './i18n.js'
import {openLink} from './link.js'
import {SpeedMeter} from './speed.js'
import {removeLeftovers} from './storage.js'
import {PROTOCOL, Transfers, isFinal} from './transfer.js'

const $ = id => document.getElementById(id)
// Trystero met 23 s à conclure qu'un réseau bloque la connexion : on lui laisse le
// temps de le dire avant de mettre en cause le code.
const SLOW_CONNECT_MS = 26_000

const describeDevice = () => {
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
  return {browser, system}
}

// `session` identifie cette page : elle change au rechargement, ce qui permet à
// l'autre côté de savoir s'il peut reprendre un transfert interrompu.
const self = {session: crypto.randomUUID(), device: describeDevice(), protocol: PROTOCOL}

const deviceName = ({browser, system} = {}) =>
  browser && system ? t('device', {browser, system}) : browser || system || t('unknownDevice')

// --- Affichage des tailles et des durées ---

const number = new Intl.NumberFormat(locale, {maximumSignificantDigits: 3})
const formatBytes = bytes => {
  const units = t('units').split(' ')
  const power = bytes < 1000 ? 0 : Math.min(Math.floor(Math.log10(bytes) / 3), units.length - 1)
  return `${number.format(bytes / 1000 ** power)} ${units[power]}`
}
const formatRemaining = seconds => {
  const minutes = Math.round(seconds / 60)
  const [count, time] =
    seconds < 59.5
      ? [Math.max(1, Math.round(seconds)), 's']
      : minutes < 60
        ? [minutes, 'min']
        : [Math.floor(minutes / 60), minutes % 60 ? `h ${minutes % 60} min` : 'h']
  const isOne = count === 1 && !time.includes(' ')
  return t(isOne ? 'remainingOne' : 'remaining', {time: `${count} ${time}`})
}
/** « 12 Mo sur 40 Mo · 5 Mo/s · 6 s restantes » */
const formatProgress = (bytes, size, meter) => {
  const parts = [t('partial', {done: formatBytes(bytes), total: formatBytes(size)})]
  if (meter.isStalled) parts.push(t('stalled'))
  else if (meter.speed) {
    parts.push(`${formatBytes(meter.speed)}/s`, formatRemaining((size - bytes) / meter.speed))
  }
  // Sur un écran étroit, passe à la ligne entre les parties et non avant une unité.
  return parts.map(part => part.replaceAll(' ', '\u00a0')).join(' · ')
}

// --- Liste des fichiers ---

// Motifs d'échec qui ont leur propre message ; `reason` peut venir de l'autre page.
const FAILURES = new Set(['read', 'write', 'quota', 'too-big', 'gone', 'refused'])

const rows = new Map()
const dirty = new Set()

// Fichiers partis ensemble, dans chaque sens : du premier en attente au dernier fini.
const batches = {
  out: {items: new Set(), meter: new SpeedMeter()},
  in: {items: new Set(), meter: new SpeedMeter()}
}
const updateBatch = item => {
  const batch = batches[item.direction]
  if (!isFinal(item)) batch.items.add(item)
  else if ([...batch.items].every(isFinal)) {
    batch.items.clear()
    batch.meter.reset()
  }
}

const transfers = new Transfers(item => {
  // Pas requestAnimationFrame : il s'arrête quand l'onglet est caché, et c'est
  // justement là que le titre sert.
  if (!dirty.size) setTimeout(renderDirty, 30)
  dirty.add(item)
  updateBatch(item)
  updateTicker()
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
  progress.setAttribute('aria-label', t('progress', {name: item.name}))
  const button = document.createElement('button')
  button.type = 'button'
  button.addEventListener('click', () =>
    item.state === 'done' ? save(item) : transfers.cancel(item)
  )
  element.append(name, detail, button, progress)
  $('list').prepend(element)
  return {element, detail, progress, button, meter: new SpeedMeter()}
}

const describe = (item, meter) => {
  const size = formatBytes(item.size)
  if (item.state === 'done') {
    if (item.direction === 'out') return `${size} · ${t('sent')}`
    return `${size} · ${t(item.saved ? 'saved' : 'received')}`
  }
  if (item.state === 'cancelled') return `${size} · ${t('cancelled')}`
  if (item.state === 'failed') return t(FAILURES.has(item.reason) ? `failed-${item.reason}` : 'failed')
  if (item.state === 'waiting') {
    const isBlocked = item.direction === 'out' && phase === 'connected' && !transfers.isWelcome
    return `${size} · ${t(isBlocked ? 'toAccept' : 'queued')}`
  }
  return formatProgress(item.bytes, item.size, meter)
}

const renderDirty = () => {
  for (const item of dirty) {
    if (!rows.has(item.id)) rows.set(item.id, createRow(item))
    const row = rows.get(item.id)
    if (item.state !== 'active') row.meter.reset()
    else if (row.meter.isEmpty) row.meter.sample(item.bytes, performance.now())
    row.element.dataset.state = item.state
    row.detail.textContent = describe(item, row.meter)
    row.progress.value = item.state === 'done' ? row.progress.max : item.bytes
    row.progress.hidden = isFinal(item)
    const canSave = item.state === 'done' && item.direction === 'in'
    row.button.hidden = isFinal(item) && !canSave
    row.button.textContent = t(canSave ? 'save' : 'cancel')
    row.button.classList.toggle('primary', canSave && !item.saved)
  }
  dirty.clear()
  renderTotal('out')
  renderTotal('in')
  renderRequest()
  renderTitle()
  $('transfers').hidden = !rows.size
  $('save-all').hidden = unsaved().length < 2
}

const batchFiles = direction =>
  [...batches[direction].items].filter(({state}) => state !== 'cancelled' && state !== 'failed')
const sum = (items, key) => items.reduce((total, item) => total + item[key], 0)

/** Rien à compter tant que la personne qui reçoit n'a pas accepté. */
const startedFiles = direction => {
  const isAllowed = direction === 'in' ? transfers.isAccepted : transfers.isWelcome
  return phase === 'connected' && isAllowed ? batchFiles(direction) : []
}

const renderTotal = direction => {
  const items = startedFiles(direction)
  const box = $(`total-${direction}`)
  box.hidden = items.length < 2
  if (box.hidden) return
  const [text, progress] = box.children
  const [bytes, size] = [sum(items, 'bytes'), sum(items, 'size')]
  const done = items.filter(({state}) => state === 'done').length
  const index = Math.min(done + 1, items.length)
  text.textContent = [
    t(`total-${direction}`, {index, count: items.length}),
    formatProgress(bytes, size, batches[direction].meter)
  ].join(' · ')
  progress.max = size || 1
  progress.value = bytes
}

const renderRequest = () => {
  const {offers} = transfers
  $('request').hidden = phase !== 'connected' || !offers.length
  if ($('request').hidden) return
  const values = {count: offers.length, size: formatBytes(sum(offers, 'size'))}
  const text = t(offers.length === 1 ? 'requestOne' : 'request', values)
  // Réécrire le même texte le ferait relire par les lecteurs d'écran.
  if ($('request-text').textContent !== text) $('request-text').textContent = text
}

const percent = new Intl.NumberFormat(locale, {style: 'percent'})
const renderTitle = () => {
  const items = [...startedFiles('out'), ...startedFiles('in')]
  let status = ''
  if (!$('request').hidden) status = t('requestTitle')
  else if (items.length) {
    const ratio = sum(items, 'bytes') / (sum(items, 'size') || 1)
    status = percent.format(Math.floor(ratio * 100) / 100)
  }
  document.title = status ? `${status} – peerdrop` : 'peerdrop'
}

// La vitesse se mesure à intervalle fixe, et non à l'arrivée des données : c'est ce
// qui permet de voir que plus rien n'arrive.
const TICK_MS = 500
let ticker = 0
const tick = () => {
  const now = performance.now()
  for (const item of transfers.items) {
    if (item.state !== 'active') continue
    rows.get(item.id)?.meter.sample(item.bytes, now)
    dirty.add(item)
  }
  for (const direction of ['out', 'in']) {
    const items = batchFiles(direction)
    if (items.some(({state}) => state === 'active')) {
      batches[direction].meter.sample(sum(items, 'bytes'), now)
    }
  }
  renderDirty()
}
const updateTicker = () => {
  const isActive = transfers.items.some(({state}) => state === 'active')
  if (isActive && !ticker) ticker = setInterval(tick, TICK_MS)
  if (!isActive && ticker) ticker = clearInterval(ticker)
}

const unsaved = () =>
  transfers.items.filter(item => item.direction === 'in' && item.state === 'done' && !item.saved)

const save = item => {
  // Un type actif (HTML, SVG…) ouvert depuis une URL blob s'exécuterait avec
  // l'origine du site : seuls les médias gardent leur type.
  const isMedia = /^(image|video|audio)\/(?!svg)/i.test(item.type)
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

const LINK_ERRORS = new Set(['relay-failed', 'peer-connect-failed', 'room-full', 'setup-failed'])

let link = null
let code = ''
let phase = '' // 'host' | 'joining' | 'locked' | 'connected' | 'lost'
// Un appareil a été connecté avec ce code : les fichiers en cours lui sont destinés.
let isPaired = false
let unlock = null // Répond à la demande de mot de passe en cours.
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
    'aria-label': t('qrLabel'),
    'shape-rendering': 'crispEdges'
  })
  svg.append(create('path', {d: path}))
  $('qr').replaceChildren(svg)
}

/** Mot de passe de mon code : `null` si désactivé, vide s'il reste à choisir. */
const hostPassword = () => ($('protect').checked ? $('host-password').value : null)

const showHostNotice = () => setNotice(t(hostPassword() === '' ? 'passwordMissing' : 'waiting'))

const setPhase = (next, {device, isProtected = false} = {}) => {
  phase = next
  clearTimeout(slowTimer)
  document.body.dataset.phase = phase
  updateWakeLock()
  // Le temps passé déconnecté ne compte pas dans la vitesse.
  for (const {meter} of Object.values(batches)) meter.reset()
  for (const item of transfers.items) if (!isFinal(item)) dirty.add(item)
  renderDirty()
  $('host-view').hidden = phase !== 'host'
  $('link-view').hidden = phase === 'host'
  $('unlock-form').hidden = phase !== 'locked'
  $('drop-text').textContent = t(phase === 'connected' ? 'drop' : 'dropEarly')
  if (phase === 'host') {
    $('code').textContent = formatCode(code)
    drawQr(location.href)
    showHostNotice()
    return
  }
  $('link-label').textContent = t(phase)
  $('link-title').textContent = device ? deviceName(device) : formatCode(code)
  $('leave').textContent = t({connected: 'disconnect', lost: 'newCode'}[phase] ?? 'cancel')
  setNotice(phase === 'lost' ? t('lostHelp') : isProtected ? t('protected') : '')
  if (phase === 'joining') slowTimer = setTimeout(() => setNotice(t('slow')), SLOW_CONNECT_MS)
}

// Pour retrouver son propre code, et sa protection, si on recharge la page.
const HOSTED_KEY = 'peerdrop-hosted'
const rememberHosted = () =>
  sessionStorage.setItem(HOSTED_KEY, JSON.stringify({code, password: hostPassword()}))
const recallHosted = () => JSON.parse(sessionStorage.getItem(HOSTED_KEY) ?? 'null')

const connect = (nextCode, nextPhase) => {
  // Les fichiers restants étaient destinés à l'ancien appareil, pas au suivant. Avant
  // toute connexion, au contraire, ils attendent justement le prochain.
  if (isPaired) transfers.cancelAll()
  isPaired = false
  link?.close()
  code = nextCode
  history.replaceState(null, '', `#${code}`)
  if (nextPhase === 'host') rememberHosted()
  setPhase(nextPhase)
  link = openLink({
    code,
    self,
    password: nextPhase === 'host' ? hostPassword() : null,
    onConnect({remote, isProtected, ...connection}) {
      isPaired = true
      $('unlock-password').value = ''
      setPhase('connected', {device: remote.device, isProtected})
      if (remote.protocol !== PROTOCOL) return setNotice(t('outdated'))
      transfers.attach({...connection, remoteSession: remote.session})
    },
    onLocked({remote, isRetry, unlock: answer}) {
      setPhase('locked', {device: remote.device})
      if (isRetry) setNotice(t('wrongPassword'))
      unlock = answer
      $('unlock-button').disabled = false
      $('unlock-password').select()
    },
    onTooManyAttempts() {
      connect(generateCode(), 'host')
      setNotice(t('tooManyAttempts'))
    },
    onDisconnect() {
      transfers.detach()
      setPhase(isPaired ? 'lost' : 'joining')
    },
    onError(error) {
      if (phase === 'connected' || phase === 'locked' || !LINK_ERRORS.has(error)) return
      clearTimeout(slowTimer)
      setNotice(t(error))
    }
  })
}

const connectFromUrl = () => {
  const fromUrl = cleanCode(location.hash)
  if (code && fromUrl === code) return
  // Un site qui a ouvert cette page peut en changer l'adresse à tout moment : les
  // fichiers déjà choisis ne doivent pas partir vers le code qu'il impose.
  transfers.cancelAll()
  if (fromUrl.length !== CODE_LENGTH) return connect(generateCode(), 'host')
  const hosted = recallHosted()
  if (hosted?.code !== fromUrl) return connect(fromUrl, 'joining')
  setProtection(hosted.password)
  connect(fromUrl, 'host')
}

const setProtection = password => {
  $('protect').checked = password !== null
  $('host-password').value = password ?? ''
  $('protection').hidden = password === null
}

$('protect').addEventListener('change', () => {
  setProtection(hostPassword())
  if ($('protect').checked) $('host-password').focus()
  updateProtection()
})
$('host-password').addEventListener('input', () => updateProtection())
const updateProtection = () => {
  link.setPassword(hostPassword())
  rememberHosted()
  showHostNotice()
}

$('unlock-form').addEventListener('submit', event => {
  event.preventDefault()
  const password = $('unlock-password').value
  if (!password) return
  $('unlock-button').disabled = true
  setNotice(t('unlocking'))
  unlock(password)
})

$('join-code').addEventListener('input', ({target}) => {
  const typed = cleanCode(target.value)
  // Ne reformate pas pendant une correction au milieu du texte.
  if (target.selectionStart === target.value.length) target.value = formatCode(typed)
  if (typed.length !== CODE_LENGTH) return
  if (typed === code) return setNotice(t('ownCode'))
  target.value = ''
  connect(typed, 'joining')
})
$('join-form').addEventListener('submit', event => {
  event.preventDefault()
  setNotice(t('codeLength', {length: CODE_LENGTH}))
})

$('leave').addEventListener('click', () => {
  const pending = transfers.items.some(item => !isFinal(item))
  if (phase === 'connected' && pending && !confirm(t('confirmLeave'))) return
  connect(generateCode(), 'host')
})

$('copy-link').addEventListener('click', async ({target}) => {
  await navigator.clipboard.writeText(location.href)
  target.textContent = t('linkCopied')
  setTimeout(() => (target.textContent = t('copyLink')), 2000)
})
$('share-link').hidden = !navigator.share
$('share-link').addEventListener('click', () => {
  // Rejette si la personne referme le menu de partage : rien à signaler.
  navigator.share({title: 'peerdrop', url: location.href}).catch(() => {})
})

$('accept').addEventListener('click', () => {
  transfers.accept()
  renderDirty()
})
$('refuse').addEventListener('click', () => {
  transfers.refuse()
  renderDirty()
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
    setNotice(t('noFolders'))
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

translatePage()
if (window.top === window) {
  addEventListener('hashchange', connectFromUrl)
  connectFromUrl()
  removeLeftovers().catch(console.warn)
} else {
  // Un site qui intègre la page pourrait la connecter à son propre code et la
  // recouvrir pour faire envoyer un fichier à l'insu de la personne.
  document.querySelector('main').hidden = true
  $('framed').hidden = false
}
