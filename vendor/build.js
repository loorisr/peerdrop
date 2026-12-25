// Régénère les deux libs embarquées : `npm install && npm run vendor`.
// Le site n'a pas d'étape de build ; seuls ces fichiers sont générés, puis commités.
import {build} from 'esbuild'
import {readFile, writeFile} from 'node:fs/promises'

const root = new URL('..', import.meta.url).pathname

const bundle = async (outfile, contents, packages) => {
  const notices = await Promise.all(packages.map(async name => {
    const dir = `${root}node_modules/${name}/`
    const {version} = JSON.parse(await readFile(`${dir}package.json`, 'utf8'))
    const license = await readFile(`${dir}LICENSE`, 'utf8')
    return `${name} ${version}\n\n${license.trim()}`
  }))
  const {outputFiles} = await build({
    stdin: {contents, resolveDir: root},
    bundle: true,
    format: 'esm',
    minify: true,
    target: 'es2022',
    legalComments: 'none',
    write: false
  })
  const header = `/*!\n${notices.join('\n\n---\n\n').replaceAll('*/', '* /')}\n*/\n`
  await writeFile(`${root}vendor/${outfile}`, header + outputFiles[0].text)
}

await bundle('trystero.js', `export {joinRoom} from '@trystero-p2p/nostr'`, [
  '@trystero-p2p/nostr',
  '@trystero-p2p/core',
  '@noble/secp256k1'
])
await bundle('uqr.js', `export {encode} from 'uqr'`, ['uqr'])
