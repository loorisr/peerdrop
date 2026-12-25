import assert from 'node:assert/strict'
import {test} from 'node:test'
import {SealedChannel, deriveSession} from '../js/lock.js'

const session = (password, hostNonce = 'h', guestNonce = 'g') =>
  deriveSession({code: 'ABCDEFGH', password, hostNonce, guestNonce})

const fakeChannel = () => ({readyState: 'open', bufferedAmount: 0, bufferedAmountLowThreshold: 0, sent: [], send(data) { this.sent.push(data) }})
const settle = () => new Promise(resolve => setTimeout(resolve, 50))

const receive = async (key, frames) => {
  const messages = []
  let broken = 0
  const channel = fakeChannel()
  const sealed = new SealedChannel({channel, early: frames.slice(0, 1), sendKey: key, receiveKey: key, onBroken: () => broken++})
  sealed.onmessage = ({data}) => messages.push(typeof data === 'string' ? data : [...data])
  for (const data of frames.slice(1)) channel.onmessage({data})
  await settle()
  return {messages, broken}
}

test('même mot de passe : mêmes clés ; sinon, ou pour une autre connexion : différentes', async () => {
  const base = await session('été')
  assert.equal((await session('e\u0301te\u0301')).guestProof, base.guestProof, 'accents décomposés')
  assert.notEqual(base.guestProof, base.hostProof)
  assert.notEqual((await session('ete')).guestProof, base.guestProof)
  assert.notEqual((await session('été', 'h2')).guestProof, base.guestProof)
  assert.notEqual((await session('été', 'h', 'g2')).guestProof, base.guestProof)
})

test('messages chiffrés rendus dans l’ordre ; modifiés, rejoués ou manquants refusés', async () => {
  const {hostKey, guestKey} = await session('secret')
  const channel = fakeChannel()
  const sender = new SealedChannel({channel, early: [], sendKey: hostKey, receiveKey: guestKey, onBroken: assert.fail})
  sender.send('un')
  sender.send(new Uint8Array([1, 2, 3]))
  sender.send('trois')
  assert.ok(sender.bufferedAmount > 0, 'compte les octets en cours de chiffrement')
  await settle()
  assert.equal(sender.bufferedAmount, 0)
  const [one, two, three] = channel.sent

  assert.deepEqual(await receive(hostKey, [one, two, three]), {messages: ['un', [1, 2, 3], 'trois'], broken: 0})
  assert.deepEqual(await receive(hostKey, [one, three]), {messages: ['un'], broken: 1})
  assert.deepEqual(await receive(hostKey, [one, one, two]), {messages: ['un'], broken: 1})
  assert.deepEqual(await receive(hostKey, ['{"t":"offer"}', two]), {messages: [], broken: 1})
  assert.deepEqual(await receive(guestKey, [one]), {messages: [], broken: 1})
  const altered = new Uint8Array(two.slice(0))
  altered[0] ^= 1
  assert.deepEqual(await receive(hostKey, [one, altered.buffer, three]), {messages: ['un'], broken: 1})
})
