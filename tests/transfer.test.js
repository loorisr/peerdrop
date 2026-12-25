import assert from 'node:assert/strict'
import {test} from 'node:test'
import {
  MB,
  assertSaved,
  baseUrl,
  cutConnection,
  makeFile,
  newDevice,
  pair,
  phase,
  row,
  rowState,
  send,
  waitForProgress
} from './harness.js'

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

test('réception en mémoire quand le navigateur ne sait pas écrire sur disque', async () => {
  const [host, guest] = await pair({
    guest: {init: () => delete FileSystemFileHandle.prototype.createWritable}
  })
  const file = await makeFile('memoire.bin', 5 * MB + 3)
  await send(host, file)
  await assertSaved(guest, file)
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

test('nom trompeur et type actif neutralisés', async () => {
  const [host, guest] = await pair()
  // Avec ce caractère invisible, « exe.pdf » s'afficherait à la place de « fdp.exe ».
  await host.setInputFiles('#file-input', {
    name: 'facture\u202Efdp.exe',
    mimeType: 'image/SVG+xml',
    buffer: Buffer.from('<svg/>')
  })
  await rowState(guest, 'facturefdp.exe', 'done')
  await guest.evaluate(() => {
    const create = URL.createObjectURL
    URL.createObjectURL = file => {
      window.savedType = file.type
      return create.call(URL, file)
    }
  })
  await Promise.all([
    guest.waitForEvent('download'),
    row(guest, 'facturefdp.exe').getByRole('button', {name: 'Enregistrer'}).click()
  ])
  assert.equal(await guest.evaluate(() => savedType), 'application/octet-stream')
})
