import assert from 'node:assert/strict'
import {test} from 'node:test'
import {
  MB,
  assertSaved,
  baseUrl,
  makeFile,
  newDevice,
  pair,
  phase,
  rowState,
  send,
  waitForProgress
} from './harness.js'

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

test('langue du navigateur, anglais par défaut', async () => {
  const [host, guest] = await pair({host: {locale: 'en-GB'}, guest: {locale: 'de-DE'}})
  for (const page of [host, guest]) {
    assert.equal(await page.getAttribute('html', 'lang'), 'en')
    await page.getByText('Connected to').waitFor()
    await page.getByRole('button', {name: 'Choose files'}).waitFor()
  }
  const french = await newDevice()
  assert.equal(await french.getAttribute('html', 'lang'), 'fr')
  await french.getByRole('button', {name: 'Choisir des fichiers'}).waitFor()
})

test('un site qui a ouvert la page ne peut pas détourner les fichiers en attente', async () => {
  const thief = await newDevice()
  const {hash} = new URL(thief.url())
  const context = (await newDevice()).context()
  await context.route('http://evil.test/', route =>
    route.fulfill({contentType: 'text/html', body: '<button>Ouvrir</button>'})
  )
  const evil = await context.newPage()
  await evil.goto('http://evil.test/')
  await evil.evaluate(url => {
    document.querySelector('button').onclick = () => (window.opened = window.open(url))
  }, baseUrl)
  const [victim] = await Promise.all([context.waitForEvent('page'), evil.click('button')])
  await phase(victim, 'host')
  const file = await makeFile('prive.bin', MB)
  await send(victim, file)
  await evil.evaluate(url => (opened.location = url), baseUrl + hash)
  await phase(thief, 'connected')
  await rowState(victim, file.name, 'cancelled')
  await thief.waitForTimeout(500)
  assert.equal(await thief.locator('li').count(), 0)
})

test('intégrée dans un autre site, la page ne se connecte pas', async () => {
  const thief = await newDevice()
  const {hash} = new URL(thief.url())
  const page = await newDevice()
  await page.route('**/piege', route =>
    route.fulfill({contentType: 'text/html', body: `<iframe src="${baseUrl}${hash}"></iframe>`})
  )
  await page.goto(baseUrl + 'piege')
  const frame = page.frameLocator('iframe')
  await frame.getByText("ne fonctionne pas à l'intérieur d'un autre site").waitFor()
  assert.equal(await frame.locator('main').isVisible(), false)
  // Changer l'adresse du cadre ne doit pas la réveiller.
  await page.evaluate(url => (document.querySelector('iframe').src = url), `${baseUrl}#ABCDEFGH`)
  await page.evaluate(url => (document.querySelector('iframe').src = url), baseUrl + hash)
  await page.waitForTimeout(2500)
  assert.equal(await thief.getAttribute('body', 'data-phase'), 'host')
})

test('versions différentes : signalé, rien ne part', async () => {
  const host = await newDevice()
  const file = await makeFile('version.bin', 10)
  await send(host, file)
  const guest = await newDevice()
  await guest.route('**/js/transfer.js', async route => {
    const response = await route.fetch()
    const body = (await response.text()).replace(/PROTOCOL = \d+/, 'PROTOCOL = 1')
    await route.fulfill({response, body})
  })
  await guest.goto(host.url())
  await guest.reload()
  for (const page of [host, guest]) await page.getByText('Rechargez la page sur chacun').waitFor()
  await guest.waitForTimeout(300)
  assert.equal(await guest.locator('li').count(), 0)
})
