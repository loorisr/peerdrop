import assert from 'node:assert/strict'
import {test} from 'node:test'
import {
  MB,
  assertSaved,
  cutConnection,
  makeFile,
  newDevice,
  pair,
  phase,
  row,
  rowState,
  send
} from './harness.js'

const plain = text => text.replace(/\s/g, ' ')
const pairAsking = () => pair({guest: {autoAccept: false}})
const click = (page, name) => page.getByRole('button', {name, exact: true}).click()

const storedFiles = page =>
  page.evaluate(async () => {
    const count = async dir => {
      let total = 0
      for await (const handle of dir.values()) total += handle.kind === 'file' ? 1 : await count(handle)
      return total
    }
    return count(await navigator.storage.getDirectory())
  })

test('rien n’est reçu avant l’accord, demandé une seule fois', async () => {
  const [host, guest] = await pairAsking()
  const files = [await makeFile('un.bin', 2 * MB), await makeFile('deux.bin', MB), await makeFile('vide.bin', 0)]
  await send(host, ...files)
  await guest.locator('#request').waitFor()
  assert.equal(plain(await guest.innerText('#request-text')), 'Recevoir 3 fichiers (3,15 Mo) ?')
  assert.equal(await guest.title(), 'À accepter – peerdrop')
  await row(host, 'un.bin').getByText("à accepter sur l'autre appareil").waitFor()
  await guest.waitForTimeout(500)
  assert.equal(await storedFiles(guest), 0)
  assert.equal(await host.locator('.total:visible').count(), 0)

  await click(guest, 'Accepter')
  for (const file of files) await assertSaved(guest, file)
  const next = await makeFile('suivant.bin', MB)
  await send(host, next)
  await assertSaved(guest, next)

  // La même page qui revient après une coupure reste acceptée…
  await cutConnection(guest)
  await phase(guest, 'lost')
  await phase(guest, 'connected')
  const after = await makeFile('apres-coupure.bin', MB)
  await send(host, after)
  await assertSaved(guest, after)

  // … mais pas une page rechargée.
  await host.reload()
  await phase(guest, 'lost')
  await phase(guest, 'connected')
  await send(host, await makeFile('rechargee.bin', MB))
  await guest.getByText('Recevoir un fichier').waitFor()
})

test('refus : signalé à l’autre page, et redemandé la fois suivante', async () => {
  const [host, guest] = await pairAsking()
  await send(host, await makeFile('non.bin', MB), await makeFile('non-plus.bin', MB))
  await click(guest, 'Refuser')
  for (const name of ['non.bin', 'non-plus.bin']) {
    await rowState(guest, name, 'cancelled')
    await rowState(host, name, 'failed')
    await row(host, name).getByText("Refusé par l'autre appareil").waitFor()
  }
  assert.equal(await guest.locator('#request').isVisible(), false)
  const file = await makeFile('oui.bin', MB)
  await send(host, file)
  await click(guest, 'Accepter')
  await assertSaved(guest, file)
  assert.equal(await storedFiles(guest), 1)
})

test('titre de l’onglet : progression, puis retour à la normale', async () => {
  const [host, guest] = await pair()
  for (const page of [host, guest]) {
    await page.evaluate(() => {
      window.titles = []
      new MutationObserver(() => titles.push(document.title)).observe(document.querySelector('title'), {childList: true})
    })
  }
  await send(host, await makeFile('titre.bin', 150 * MB))
  for (const page of [host, guest]) {
    await rowState(page, 'titre.bin', 'done')
    await page.waitForFunction(() => document.title === 'peerdrop')
    const values = (await page.evaluate(() => titles))
      .map(title => /^(\d+)\s% – peerdrop$/.exec(title)?.[1])
      .filter(Boolean)
      .map(Number)
    assert.ok(values.length > 3 && values.some(value => value > 0 && value < 100), String(values))
    assert.deepEqual(values, values.toSorted((a, b) => a - b))
  }
})

/** Pilote `Transfers` avec un faux canal, pour jouer le rôle de la page d'en face. */
const drive = (page, run) =>
  page.evaluate(`(async () => {
    const {Transfers} = await import('/js/transfer.js')
    const sent = []
    const channel = {
      readyState: 'open',
      bufferedAmount: 0,
      send: data => sent.push(typeof data === 'string' ? JSON.parse(data) : data)
    }
    const transfers = new Transfers(() => {})
    transfers.attach({channel, early: [], remoteSession: 'x'})
    const receive = data => channel.onmessage({data: data.buffer ?? JSON.stringify(data)})
    const wait = ms => new Promise(resolve => setTimeout(resolve, ms))
    return (${run})({transfers, sent, receive, wait})
  })()`)

test('petits fichiers demandés d’avance, gros fichiers un par un', async () => {
  const page = await newDevice()
  const pulls = await drive(page, async ({transfers, sent, receive, wait}) => {
    const offer = (prefix, count, size) =>
      receive({t: 'offer', files: Array.from({length: count}, (_, i) => ({id: prefix + i, name: 'x', type: '', size}))})
    const count = async () => {
      await wait(1500)
      return sent.splice(0).filter(({t}) => t === 'pull').length
    }
    offer('petit', 100, 1000)
    const before = await count()
    transfers.accept()
    const small = await count()
    transfers.cancelAll()
    return {before, small}
  })
  assert.deepEqual(pulls, {before: 0, small: 64})
  const other = await newDevice()
  const big = await drive(other, async ({transfers, sent, receive, wait}) => {
    receive({t: 'offer', files: [1, 2, 3].map(i => ({id: `gros${i}`, name: 'x', type: '', size: 20e6}))})
    transfers.accept()
    await wait(500)
    return sent.filter(({t}) => t === 'pull').map(({id}) => id)
  })
  assert.deepEqual(big, ['gros1'])
})

test('une page qui envoie sans accord n’écrit rien', async () => {
  const page = await newDevice()
  const state = await drive(page, async ({transfers, sent, receive, wait}) => {
    receive({t: 'offer', files: [{id: 'a', name: 'virus.exe', type: '', size: 3}]})
    receive({t: 'data', id: 'a', from: 0})
    receive(new Uint8Array([1, 2, 3]))
    await wait(500)
    const [{state, received}] = transfers.items
    return {state, received, sent}
  })
  assert.deepEqual(state, {state: 'waiting', received: 0, sent: []})
  assert.equal(await storedFiles(page), 0)
})
