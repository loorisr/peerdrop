import assert from 'node:assert/strict'
import {test} from 'node:test'
import {SpeedMeter} from '../js/speed.js'

/** Un relevé toutes les 500 ms ; `bytesAt(ms)` donne la progression. */
const run = (duration, bytesAt) => {
  const meter = new SpeedMeter()
  for (let now = 0; now <= duration; now += 500) meter.sample(bytesAt(now), now)
  return meter
}

test('rien à dire avant d’avoir assez mesuré', () => {
  assert.equal(run(0, () => 0).speed, 0)
  assert.equal(run(0, () => 0).isStalled, false)
})

test('vitesse régulière, puis changement de rythme suivi en quelques secondes', () => {
  assert.equal(run(20_000, now => now * 10).speed, 10_000)
  assert.equal(run(20_000, now => Math.min(now, 10_000) * 10 + Math.max(now - 10_000, 0)).speed, 1000)
})

test('blocage signalé après 5 s sans rien, pas avant, et oublié dès que ça repart', () => {
  const stopAt = 10_000
  const stopped = now => Math.min(now, stopAt)
  assert.equal(run(stopAt + 4500, stopped).isStalled, false)
  assert.equal(run(stopAt + 5000, stopped).isStalled, true)
  const meter = run(stopAt + 8000, stopped)
  meter.sample(stopAt + 1, stopAt + 8500)
  assert.equal(meter.isStalled, false)
})

test('réseau très lent, un palier toutes les 4 s : pas de faux blocage', () => {
  const steps = now => Math.floor(now / 4000) * 60_000
  for (let end = 4000; end < 30_000; end += 500) assert.equal(run(end, steps).isStalled, false, end)
})

test('un total qui recule repart d’une mesure neuve', () => {
  const meter = run(10_000, now => now)
  meter.sample(10, 10_500)
  assert.equal(meter.speed, 0)
  meter.sample(510, 11_000)
  assert.equal(meter.speed, 1000)
})
