import assert from 'node:assert/strict'
import {test} from 'node:test'
import {
  MB,
  assertSaved,
  codeOf,
  cutConnection,
  makeFile,
  newDevice,
  phase,
  rowState,
  send,
  waitForProgress
} from './harness.js'

const protect = async (page, password) => {
  await page.getByLabel('Protéger par un mot de passe').check()
  await page.fill('#host-password', password)
}
const unlock = async (page, password) => {
  await phase(page, 'locked')
  await page.fill('#unlock-password', password)
  await page.getByRole('button', {name: 'Valider'}).click()
}
const bothConnected = (...pages) => Promise.all(pages.map(page => phase(page, 'connected')))

/** Un intrus qui a le code, mais parle directement le protocole. */
const attack = async (code, run) => {
  const page = await newDevice()
  await page.evaluate(async displayedCode => {
    const {joinRoom} = await import('/vendor/trystero.js')
    const {cleanCode, deriveRoom} = await import('/js/code.js')
    const {APP_ID, RELAYS} = await import('/js/config.js')
    const {roomId, roomKey} = await deriveRoom(cleanCode(displayedCode))
    const room = joinRoom(
      {appId: APP_ID, password: roomKey, maxUsers: 2, identity: 'none', relayConfig: {urls: RELAYS}},
      roomId
    )
    window.received = []
    window.lock = room.makeAction('lock')
    window.hello = room.makeAction('hello')
    lock.onMessage(message => received.push(['lock', message]))
    hello.onMessage(message => received.push(['hello', message]))
    await new Promise(resolve => {
      room.onPeerJoin(({peerId}) => {
        const {connection} = room.getPeers()[peerId]
        window.channel = connection.createDataChannel('files', {negotiated: true, id: 100})
        channel.onmessage = ({data}) => received.push(['files', data])
        channel.onopen = resolve
      })
    })
  }, code)
  await page.evaluate(run)
  return page
}

test('mauvais puis bon mot de passe ; rien ne circule en clair', async () => {
  // Enregistre tout ce que l'hôte envoie sur le canal de fichiers.
  const recordWire = () => {
    window.wire = []
    const {send} = RTCDataChannel.prototype
    RTCDataChannel.prototype.send = function (data) {
      if (this.label === 'files') {
        wire.push(typeof data === 'string' ? data : new TextDecoder('latin1').decode(data))
      }
      return send.call(this, data)
    }
  }
  const host = await newDevice({init: recordWire})
  await protect(host, 'crème brûlée')
  const file = await makeFile('contrat-secret.bin', 3 * MB + 5)
  await send(host, file)
  const guest = await newDevice()
  await guest.fill('#join-code', await codeOf(host))

  await unlock(guest, 'creme brulee')
  await guest.getByText('Mot de passe incorrect').waitFor()
  assert.equal(await guest.locator('li').count(), 0)
  assert.equal(await host.evaluate(() => wire.length), 0)

  await unlock(guest, 'crème brûlée')
  await bothConnected(host, guest)
  for (const page of [host, guest]) await page.getByText('chiffrés avec le mot de passe').waitFor()
  await assertSaved(guest, file)
  const back = await makeFile('retour-secret.bin', MB)
  await send(guest, back)
  await assertSaved(host, back)

  const {frames, leaks} = await host.evaluate(() => ({
    frames: wire.length,
    leaks: wire.filter(data => /secret|offer|"t":/.test(data)).length
  }))
  assert.ok(frames > 10)
  assert.equal(leaks, 0)
})

test('sans mot de passe, le contrôle est positif : le nom circule bien sur le canal', async () => {
  // Vérifie que le test précédent sait voir une fuite.
  const host = await newDevice({
    init: () => {
      window.wire = []
      const {send} = RTCDataChannel.prototype
      RTCDataChannel.prototype.send = function (data) {
        if (this.label === 'files' && typeof data === 'string') wire.push(data)
        return send.call(this, data)
      }
    }
  })
  const file = await makeFile('visible-secret.bin', 10)
  await send(host, file)
  const guest = await newDevice()
  await guest.fill('#join-code', await codeOf(host))
  await rowState(guest, file.name, 'done')
  assert.ok(await host.evaluate(() => wire.some(data => data.includes('secret'))))
})

test('coupure : reprise sans redemander le mot de passe', async () => {
  const host = await newDevice()
  await protect(host, 'abc')
  const guest = await newDevice({hash: new URL(host.url()).hash})
  await unlock(guest, 'abc')
  await bothConnected(host, guest)
  const file = await makeFile('coupure-chiffree.bin', 200 * MB)
  await send(host, file)
  await waitForProgress(guest, file.name)
  await cutConnection(guest)
  await phase(guest, 'lost')
  await phase(guest, 'connected')
  await assertSaved(guest, file)
})

test("rechargement de l'hôte : la protection reste en place", async () => {
  const host = await newDevice()
  await protect(host, 'abc')
  const code = await codeOf(host)
  await host.reload()
  assert.equal(await codeOf(host), code)
  assert.equal(await host.inputValue('#host-password'), 'abc')
  const guest = await newDevice({hash: new URL(host.url()).hash})
  await unlock(guest, 'abc')
  await bothConnected(host, guest)
})

test('protection activée ou retirée pendant que quelqu’un attend', async () => {
  const host = await newDevice()
  await host.getByLabel('Protéger par un mot de passe').check()
  await host.getByText('Choisissez un mot de passe').waitFor()
  const guest = await newDevice({hash: new URL(host.url()).hash})
  await phase(guest, 'locked')
  await host.getByLabel('Protéger par un mot de passe').uncheck()
  await bothConnected(host, guest)
})

test('cinq mots de passe faux : le code est remplacé', async () => {
  const host = await newDevice()
  await protect(host, 'abc')
  const code = await codeOf(host)
  const guest = await newDevice({hash: new URL(host.url()).hash})
  for (const wrong of ['1', '2', '3', '4']) {
    await unlock(guest, wrong)
    await guest.waitForSelector('#unlock-button:enabled')
  }
  await unlock(guest, '5')
  await host.getByText('le code a été remplacé').waitFor()
  await phase(host, 'host')
  assert.notEqual(await codeOf(host), code)
  assert.equal(await host.inputValue('#host-password'), 'abc')
  await phase(guest, 'joining')
})

for (const password of ['abc', '']) {
  test(`intrus sans preuve refusé (mot de passe ${password ? 'choisi' : 'pas encore choisi'})`, async () => {
    const host = await newDevice()
    await protect(host, password)
    const file = await makeFile(`intrus${password}.bin`, MB)
    await send(host, file)
    const intruder = await attack(await codeOf(host), async () => {
      await hello.send({session: 'x', device: {}, lock: null})
      for (const message of [null, {}, {nonce: 'x'}, {nonce: 'x', proof: null}, {nonce: 'x', proof: ''}]) {
        await lock.send(message)
      }
      channel.send(JSON.stringify({t: 'offer', files: [{id: 'x', name: 'virus.exe', type: '', size: 1}]}))
      channel.send(JSON.stringify({t: 'pull', id: 'x', from: 0}))
    })
    await intruder.waitForTimeout(1500)
    const received = await intruder.evaluate(() => received)
    assert.ok(received.some(([kind]) => kind === 'hello'))
    assert.equal(received.filter(([kind]) => kind === 'files').length, 0)
    assert.ok(received.every(([kind, message]) => kind !== 'lock' || message.proof === null))
    assert.equal(await host.getAttribute('body', 'data-phase'), 'host')
    assert.equal(await host.getByText('virus.exe').count(), 0)
  })
}

test("un faux hôte sans protection ne peut pas prendre la place de l'hôte", async () => {
  const host = await newDevice()
  await protect(host, 'abc')
  const code = await codeOf(host)
  const guest = await newDevice({hash: new URL(host.url()).hash})
  await unlock(guest, 'abc')
  await bothConnected(host, guest)
  await host.context().close()
  await phase(guest, 'lost')
  const file = await makeFile('pour-le-vrai-hote.bin', MB)
  await send(guest, file)
  const impostor = await attack(code, () => hello.send({session: 'x', device: {}, lock: null}))
  await impostor.waitForTimeout(1500)
  assert.equal(await guest.getAttribute('body', 'data-phase'), 'lost')
  assert.deepEqual(
    await impostor.evaluate(() => received.filter(([kind]) => kind === 'files')),
    []
  )
})
