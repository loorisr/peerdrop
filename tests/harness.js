// Pages de test : chaque « appareil » est un profil de navigateur isolé.
import assert from 'node:assert/strict'
import {createHash, randomBytes} from 'node:crypto'
import {mkdtemp, open, readFile, rm} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {after, afterEach, before, beforeEach} from 'node:test'
import {chromium} from 'playwright'
import {createFakeRelay} from './relay.js'
import {serve} from './serve.js'

export let baseUrl
export const MB = 1024 * 1024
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

/** `autoAccept` : accepte les fichiers dès que la page le demande. */
export const newDevice = async ({path = '', hash = '', init, locale = 'fr-FR', autoAccept = true} = {}) => {
  const context = await browser.newContext({locale})
  contexts.push(context)
  context.setDefaultTimeout(15_000)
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
  if (autoAccept) {
    await context.addInitScript(() => {
      const accept = () => document.querySelector('#request:not([hidden]) #accept')?.click()
      new MutationObserver(accept).observe(document, {subtree: true, childList: true, attributes: true})
    })
  }
  if (init) await context.addInitScript(init)
  const page = await context.newPage()
  page.on('pageerror', error => assert.fail(error))
  await page.goto(baseUrl + path + hash)
  return page
}

export const phase = (page, name) => page.waitForSelector(`body[data-phase=${name}]`)
export const codeOf = page => page.locator('#code').textContent()
export const row = (page, name) => page.locator('li', {hasText: name})
export const rowState = (page, name, state, timeout = 25_000) =>
  page.locator(`li[data-state=${state}]`, {hasText: name}).waitFor({timeout})

export const pair = async (options = {}) => {
  const host = await newDevice(options.host)
  const guest = await newDevice(options.guest)
  await guest.fill('#join-code', await codeOf(host))
  await Promise.all([phase(host, 'connected'), phase(guest, 'connected')])
  return [host, guest]
}

export const makeFile = async (name, bytes) => {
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

export const send = (page, ...files) => page.setInputFiles('#file-input', files.map(({path}) => path))

export const assertSaved = async (page, file) => {
  await rowState(page, file.name, 'done')
  const [download] = await Promise.all([
    page.waitForEvent('download'),
    row(page, file.name).getByRole('button', {name: 'Enregistrer'}).click()
  ])
  assert.equal(download.suggestedFilename(), file.name)
  const saved = await readFile(await download.path())
  assert.equal(createHash('sha256').update(saved).digest('hex'), file.sha256)
}

export const waitForProgress = (page, name) =>
  page.waitForFunction(
    name =>
      [...document.querySelectorAll('li')].some(
        li => li.textContent.includes(name) && li.querySelector('progress').value > 5e6
      ),
    name
  )

export const cutConnection = page =>
  page.evaluate(() => window.connections.forEach(connection => connection.close()))
