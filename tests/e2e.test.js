import assert from 'node:assert/strict'
import {createHash, randomBytes} from 'node:crypto'
import {mkdtemp, open, readFile, rm} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {after, afterEach, before, beforeEach, test} from 'node:test'
import {chromium} from 'playwright'
import {createFakeRelay} from './relay.js'
import {serve} from './serve.js'

let baseUrl
const MB = 1024 * 1024
let server, browser, dir, useRelay, contexts

before(async () => {
  server = await serve(0)
  baseUrl = `http://localhost:${server.address().port}/`
  // Sans locale UTF-8, Chromium n'ouvre pas les fichiers aux noms accentués.
  browser = await chromium.launch({env: {...process.env, LC_ALL: 'C.UTF-8'}})
  dir = await mkdtemp(join(tmpdir(), 'peerdrop-'))
})
after(async () => {
  await browser.close()
  server.close()
  await rm(dir, {recursive: true})
})
beforeEach(() => {
  useRelay = createFakeRelay()
  contexts = []
})
afterEach(async () => {
  for (const context of contexts) await context.close()
})

const newDevice = async ({hash = '', init} = {}) => {
  const context = await browser.newContext()
  contexts.push(context)
  await useRelay(context)
  // Garde les connexions sous la main pour pouvoir les couper.
  await context.addInitScript(() => {
    const Native = RTCPeerConnection
    window.connections = []
    window.RTCPeerConnection = class extends Native {
      constructor(...args) {
        super(...args)
        window.connections.push(this)
      }
    }
  })
  if (init) await context.addInitScript(init)
  const page = await context.newPage()
  page.on('pageerror', error => assert.fail(error))
  await page.goto(baseUrl + hash)
  return page
}

const phase = (page, name) => page.waitForSelector(`body[data-phase=${name}]`)
const codeOf = page => page.locator('#code').textContent()
const row = (page, name) => page.locator('li', {hasText: name})
const rowState = (page, name, state, timeout = 30_000) =>
  page.locator(`li[data-state=${state}]`, {hasText: name}).waitFor({timeout})

const pair = async (options = {}) => {
  const host = await newDevice(options.host)
  const guest = await newDevice(options.guest)
  await guest.fill('#join-code', await codeOf(host))
  await Promise.all([phase(host, 'connected'), phase(guest, 'connected')])
  return [host, guest]
}

const makeFile = async (name, bytes) => {
  const path = join(dir, name)
  const file = await open(path, 'w')
  const hash = createHash('sha256')
  for (let left = bytes; left > 0; left -= MB) {
    const block = randomBytes(Math.min(left, MB))
    hash.update(block)
    await file.write(block)
  }
  await file.close()
  return {path, name, sha256: hash.digest('hex')}
}

const send = (page, ...files) => page.setInputFiles('#file-input', files.map(({path}) => path))

const assertSaved = async (page, file) => {
  await rowState(page, file.name, 'done')
  const [download] = await Promise.all([
    page.waitForEvent('download'),
    row(page, file.name).getByRole('button', {name: 'Enregistrer'}).click()
  ])
  assert.equal(download.suggestedFilename(), file.name)
  const saved = await readFile(await download.path())
  assert.equal(createHash('sha256').update(saved).digest('hex'), file.sha256)
}

const waitForProgress = (page, name) =>
  page.waitForFunction(
    name =>
      [...document.querySelectorAll('li')].some(
        li => li.textContent.includes(name) && li.querySelector('progress').value > 5e6
      ),
    name
  )

const cutConnection = page =>
  page.evaluate(() => window.connections.forEach(connection => connection.close()))

test('envoi dans les deux sens, fichier vide compris', async () => {
  const [host, guest] = await pair()
  const files = [
    await makeFile('été & co.bin', 3 * MB + 17),
    await makeFile('vide.txt', 0),
    await makeFile('petit.txt', 5)
  ]
  const back = await makeFile('retour.bin', 2 * MB)
  await Promise.all([send(host, ...files), send(guest, back)])
  for (const file of files) await assertSaved(guest, file)
  await assertSaved(host, back)
  for (const file of files) await rowState(host, file.name, 'done')
})

test('fichiers choisis avant la connexion, arrivée par le lien', async () => {
  const host = await newDevice()
  const file = await makeFile('avant.bin', MB)
  await send(host, file)
  const guest = await newDevice({hash: new URL(host.url()).hash})
  await assertSaved(guest, file)
})

test('offre reçue avant que la page ait vu le canal ouvert', async () => {
  // Reproduit à coup sûr une course réelle : ici, la page ne voit l'ouverture du
  // canal que 300 ms après avoir commencé à recevoir des messages.
  const delayOpen = () => {
    const create = RTCPeerConnection.prototype.createDataChannel
    const {get} = Object.getOwnPropertyDescriptor(RTCDataChannel.prototype, 'readyState')
    RTCPeerConnection.prototype.createDataChannel = function (label, options) {
      const channel = create.call(this, label, options)
      if (label !== 'files') return channel
      let seen = false
      Object.defineProperty(channel, 'readyState', {
        get: () => (seen ? get.call(channel) : 'connecting')
      })
      channel.addEventListener('open', event => {
        if (seen) return
        event.stopImmediatePropagation()
        setTimeout(() => {
          seen = true
          channel.dispatchEvent(new Event('open'))
        }, 300)
      })
      return channel
    }
  }
  const host = await newDevice()
  const file = await makeFile('course.bin', MB)
  await send(host, file)
  const guest = await newDevice({hash: new URL(host.url()).hash, init: delayOpen})
  await assertSaved(guest, file)
})

test('coupure en plein transfert : reprise sans repartir de zéro', async () => {
  const [host, guest] = await pair()
  const file = await makeFile('coupure.bin', 200 * MB)
  await send(host, file)
  await waitForProgress(guest, file.name)
  await cutConnection(guest)
  await phase(guest, 'lost')
  const kept = await row(guest, file.name).locator('progress').evaluate(({value}) => value)
  assert.ok(kept >= 5e6 && kept < 200 * MB, `coupé trop tard : ${kept}`)
  await phase(guest, 'connected')
  await assertSaved(guest, file)
  await rowState(host, file.name, 'done')
})

test("rechargement du receveur : l'envoi repart, celui de l'autre page échoue", async () => {
  const [host, guest] = await pair()
  const file = await makeFile('recharge.bin', 200 * MB)
  const lost = await makeFile('perdu.bin', 200 * MB)
  await send(host, file)
  await send(guest, lost)
  await waitForProgress(guest, file.name)
  await waitForProgress(host, lost.name)
  guest.on('dialog', dialog => dialog.accept())
  await guest.reload()
  await assertSaved(guest, file)
  await rowState(host, lost.name, 'failed')
})

test('annulation de chaque côté sans bloquer le fichier suivant', async () => {
  const [host, guest] = await pair()
  const first = await makeFile('un.bin', 200 * MB)
  const second = await makeFile('deux.bin', 200 * MB)
  const third = await makeFile('trois.bin', 2 * MB)
  await send(host, first, second, third)
  await waitForProgress(guest, first.name)
  await row(guest, first.name).getByRole('button', {name: 'Annuler'}).click()
  await waitForProgress(guest, second.name)
  await row(host, second.name).getByRole('button', {name: 'Annuler'}).click()
  await assertSaved(guest, third)
  for (const page of [host, guest]) {
    await rowState(page, first.name, 'cancelled')
    await rowState(page, second.name, 'cancelled')
  }
})

test('changer de code ne donne pas les fichiers restants au nouvel appareil', async () => {
  const [host, guest] = await pair()
  const file = await makeFile('confidentiel.bin', 200 * MB)
  await send(host, file)
  await waitForProgress(guest, file.name)
  const stranger = await newDevice()
  await host.evaluate(hash => (location.hash = hash), new URL(stranger.url()).hash)
  await phase(stranger, 'connected')
  const next = await makeFile('suivant.bin', MB)
  await send(host, next)
  await assertSaved(stranger, next)
  assert.equal(await stranger.locator('li').count(), 1)
  await rowState(host, file.name, 'cancelled')
})

test('troisième appareil refusé', async () => {
  const [host, guest] = await pair()
  const intruder = await newDevice({hash: new URL(host.url()).hash})
  await intruder.getByText('Deux appareils utilisent déjà ce code').waitFor()
  const file = await makeFile('prive.bin', MB)
  await send(host, file)
  await assertSaved(guest, file)
  assert.equal(await intruder.locator('li').count(), 0)
})

test('réception en mémoire quand le navigateur ne sait pas écrire sur disque', async () => {
  const [host, guest] = await pair({
    guest: {init: () => delete FileSystemFileHandle.prototype.createWritable}
  })
  const file = await makeFile('memoire.bin', 5 * MB + 3)
  await send(host, file)
  await assertSaved(guest, file)
})

test('fermer puis choisir de rester ne coupe pas la connexion', async () => {
  const [host, guest] = await pair()
  const file = await makeFile('garde.bin', MB)
  await send(host, file)
  await rowState(guest, file.name, 'done')
  const dialog = guest.waitForEvent('dialog')
  await guest.close({runBeforeUnload: true})
  await (await dialog).dismiss()
  const next = await makeFile('ensuite.bin', MB)
  await send(host, next)
  await assertSaved(guest, next)
})

test('le ménage efface les fichiers des onglets fermés, pas ceux des onglets ouverts', async () => {
  const [host, guest] = await pair()
  const file = await makeFile('menage.bin', MB)
  await send(host, file)
  await rowState(guest, file.name, 'done')
  const sessions = page =>
    page.evaluate(async () => {
      const root = await (await navigator.storage.getDirectory()).getDirectoryHandle('peerdrop')
      const names = []
      for await (const name of root.keys()) names.push(name)
      return names.length
    })
  const other = await guest.context().newPage()
  await other.goto(baseUrl)
  await phase(other, 'host')
  await other.waitForTimeout(500)
  assert.equal(await sessions(other), 1)
  await guest.close()
  await other.reload()
  await other.waitForTimeout(500)
  assert.equal(await sessions(other), 0)
})
