import {APP_ID} from './config.js'

// Lettres seules (pas de changement de clavier sur mobile), sans I, L ni O.
const ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ'
const KDF_ITERATIONS = 1_000_000
export const CODE_LENGTH = 8

export const generateCode = () => {
  // Rejet des octets au-delà du dernier multiple de 23, pour un tirage uniforme.
  const limit = 256 - (256 % ALPHABET.length)
  let code = ''
  while (code.length < CODE_LENGTH) {
    const [byte] = crypto.getRandomValues(new Uint8Array(1))
    if (byte < limit) code += ALPHABET[byte % ALPHABET.length]
  }
  return code
}

/** Garde les lettres valides d'une saisie. Accepte aussi un lien complet collé. */
export const cleanCode = input =>
  [...input.slice(input.indexOf('#') + 1).toUpperCase()]
    .filter(letter => ALPHABET.includes(letter))
    .slice(0, CODE_LENGTH)
    .join('')

export const formatCode = code =>
  code.length > 4 ? `${code.slice(0, 4)}-${code.slice(4)}` : code

/** Dérivation volontairement lente, pour rendre chaque essai de force brute coûteux. */
export const stretch = async (secret, purpose) => {
  const bytes = text => new TextEncoder().encode(text)
  const key = await crypto.subtle.importKey('raw', bytes(secret), 'PBKDF2', false, ['deriveBits'])
  const bits = await crypto.subtle.deriveBits(
    {name: 'PBKDF2', hash: 'SHA-256', salt: bytes(`${APP_ID} ${purpose}`), iterations: KDF_ITERATIONS},
    key,
    256
  )
  return new Uint8Array(bits)
}

/**
 * Transforme le code en identifiant de salon et en clé de mise en relation.
 *
 * Trystero publie sur les relais un simple hash de l'identifiant de salon. Si
 * c'était le code lui-même, un relais curieux le retrouverait en quelques
 * secondes par force brute.
 */
export const deriveRoom = async code => {
  const bytes = await stretch(code, 'room')
  const hex = [...bytes].map(b => b.toString(16).padStart(2, '0')).join('')
  return {roomId: hex.slice(0, 32), roomKey: hex.slice(32)}
}
