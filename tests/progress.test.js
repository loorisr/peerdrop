import assert from 'node:assert/strict'
import {test} from 'node:test'
import {MB, cutConnection, makeFile, newDevice, pair, phase, row, rowState, send, waitForProgress} from './harness.js'

const plain = text => text.replace(/\s/g, ' ') // Espaces insécables compris.
const textOf = async (page, selector) => plain(await page.locator(selector).innerText())
const PROGRESS = String.raw`[\d,.]+ [KMG]o sur [\d,.]+ Mo · [\d,.]+ [KMG]o/s · \d+ s restantes?`

/** Laisse la page qui reçoit figer ses écritures : plus rien n'avance des deux côtés. */
const freezable = () => {
  const {write} = FileSystemWritableFileStream.prototype
  let gate = Promise.resolve()
  let open = () => {}
  window.freeze = () => {
    gate = new Promise(resolve => (open = resolve))
  }
  window.unfreeze = () => open()
  FileSystemWritableFileStream.prototype.write = async function (...args) {
    await gate
    return write.apply(this, args)
  }
}

test('vitesse, temps restant et total des deux côtés ; blocage signalé puis reprise', async () => {
  const [host, guest] = await pair({guest: {init: freezable}})
  const files = [
    await makeFile('a.bin', MB),
    await makeFile('b.bin', 200 * MB),
    await makeFile('c.bin', 100 * MB)
  ]
  await send(host, ...files)
  const total = {out: 'Envoi', in: 'Réception'}
  for (const [page, way] of [[host, 'out'], [guest, 'in']]) {
    await page.waitForFunction(
      ([way, pattern]) => new RegExp(pattern).test(document.querySelector(`#total-${way}`).innerText.replace(/\s/g, ' ')),
      [way, `^${total[way]} du fichier 2 sur 3 · ${PROGRESS}`]
    )
    assert.match(plain(await row(page, 'b.bin').locator('.detail').innerText()), new RegExp(`^${PROGRESS}$`))
    assert.match(await textOf(page, `#total-${way}`), /sur 316 Mo/)
  }

  await guest.evaluate(() => freeze())
  for (const page of [host, guest]) {
    await row(page, 'b.bin').getByText('en attente du réseau').waitFor()
    assert.doesNotMatch(await row(page, 'b.bin').locator('.detail').innerText(), /\/s/)
  }
  assert.match(await textOf(host, '#total-out'), /en attente du réseau/)

  await guest.evaluate(() => unfreeze())
  await rowState(guest, 'c.bin', 'done')
  await rowState(host, 'c.bin', 'done')
  for (const page of [host, guest]) assert.equal(await page.locator('.total:visible').count(), 0)
})

test('un fichier annulé sort du total ; pas de total pour un seul fichier', async () => {
  const [host, guest] = await pair({guest: {init: freezable}})
  await guest.evaluate(() => freeze())
  await send(host, await makeFile('un.bin', 30 * MB), await makeFile('deux.bin', 30 * MB), await makeFile('trois.bin', 30 * MB))
  await host.getByText(/fichier 1 sur 3 · .*\ssur\s94,4\sMo/).waitFor()
  await row(host, 'trois.bin').getByRole('button', {name: 'Annuler'}).click()
  await host.getByText(/fichier 1 sur 2 · .*\ssur\s62,9\sMo/).waitFor()
  await guest.getByText(/Réception du fichier 1 sur 2/).waitFor()
  await row(host, 'deux.bin').getByRole('button', {name: 'Annuler'}).click()
  await rowState(guest, 'deux.bin', 'cancelled')
  for (const page of [host, guest]) assert.equal(await page.locator('.total:visible').count(), 0)
})

test('après une longue coupure, la mesure repart de zéro', async () => {
  const [host, guest] = await pair({guest: {init: freezable}})
  await send(host, await makeFile('d.bin', 150 * MB), await makeFile('e.bin', 30 * MB))
  await waitForProgress(guest, 'd.bin')
  await guest.waitForTimeout(600) // Au moins un relevé.
  await guest.evaluate(() => freeze())
  await cutConnection(guest)
  await phase(guest, 'lost')
  await guest.evaluate(() => {
    const now = performance.now.bind(performance)
    performance.now = () => now() + 60_000
  })
  await phase(guest, 'connected')
  await guest.waitForTimeout(1500)
  assert.match(await textOf(guest, '#total-in'), /^Réception du fichier 1 sur 2 · [^·]* sur 189 Mo$/)
  await guest.evaluate(() => unfreeze())
  await rowState(guest, 'e.bin', 'done')
})

test('réseau lent : la progression avance sans attendre un lot complet', async () => {
  const page = await newDevice()
  const written = await page.evaluate(async () => {
    const {createSink} = await import('/js/storage.js')
    const written = []
    const sink = await createSink(1e6, bytes => written.push(bytes), console.error)
    for (let i = 0; i < 3; i++) {
      await new Promise(resolve => setTimeout(resolve, 300))
      sink.push(new Uint8Array(1000))
    }
    await new Promise(resolve => setTimeout(resolve, 200))
    return written
  })
  assert.deepEqual(written, [2000])
})

test('plus de mille fichiers aux noms longs d’un seul coup', async () => {
  const [host, guest] = await pair()
  await host.evaluate(() => {
    const list = new DataTransfer()
    for (let i = 0; i < 1200; i++) list.items.add(new File([], `${String(i).padStart(4, '0')}-${'x'.repeat(230)}`))
    const input = document.querySelector('#file-input')
    input.files = list.files
    input.dispatchEvent(new Event('change'))
  })
  await guest.waitForFunction(() => document.querySelectorAll('li[data-state=done]').length === 1200)
})
