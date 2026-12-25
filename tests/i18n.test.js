import assert from 'node:assert/strict'
import {readFile} from 'node:fs/promises'
import {test} from 'node:test'
import {MESSAGES, pickLocale} from '../js/i18n.js'

test('les deux langues ont les mêmes textes et les mêmes variables', () => {
  const variables = text => (text.match(/\{\w+\}/g) ?? []).sort()
  assert.deepEqual(Object.keys(MESSAGES.en), Object.keys(MESSAGES.fr))
  for (const [key, text] of Object.entries(MESSAGES.fr)) {
    assert.deepEqual(variables(MESSAGES.en[key]), variables(text), key)
  }
})

test('tous les textes demandés par la page existent', async () => {
  const html = await readFile(new URL('../index.html', import.meta.url), 'utf8')
  const app = await readFile(new URL('../js/app.js', import.meta.url), 'utf8')
  const keys = [
    ...[...html.matchAll(/data-i18n="([^"]+)"/g)].map(([, key]) => key),
    ...[...app.matchAll(/\bt\('([^']+)'/g)].map(([, key]) => key)
  ]
  assert.ok(keys.length > 30)
  for (const key of keys) assert.ok(key in MESSAGES.fr, key)
})

test('choix de la langue : première langue connue du navigateur, sinon anglais', () => {
  assert.equal(pickLocale(['fr-CA', 'en']), 'fr')
  assert.equal(pickLocale(['de-DE', 'fr', 'en']), 'fr')
  assert.equal(pickLocale(['en-GB', 'fr']), 'en')
  assert.equal(pickLocale(['ja']), 'en')
})
