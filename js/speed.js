// Assez long pour rester lisible et ne pas crier au blocage sur un réseau lent.
const WINDOW_MS = 5000
const MIN_MS = 400

/** Vitesse moyenne sur les dernières secondes. À alimenter même si rien n'avance. */
export class SpeedMeter {
  #samples = []

  sample(bytes, now) {
    // Un total qui recule (fichier annulé, reprise) fausserait la moyenne.
    if (bytes < this.#samples.at(-1)?.bytes) this.reset()
    this.#samples.push({bytes, now})
    while (this.#samples.length > 2 && now - this.#samples[1].now >= WINDOW_MS) this.#samples.shift()
  }

  reset() {
    this.#samples = []
  }

  get isEmpty() {
    return !this.#samples.length
  }

  get #elapsed() {
    return this.isEmpty ? 0 : this.#samples.at(-1).now - this.#samples[0].now
  }

  /** Octets par seconde, 0 tant que la mesure est trop courte. */
  get speed() {
    if (this.#elapsed < MIN_MS) return 0
    return ((this.#samples.at(-1).bytes - this.#samples[0].bytes) / this.#elapsed) * 1000
  }

  get isStalled() {
    return this.#elapsed >= WINDOW_MS && this.speed === 0
  }
}
