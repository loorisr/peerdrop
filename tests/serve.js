// Petit serveur statique pour le développement : `npm start`.
import {createServer} from 'node:http'
import {readFile} from 'node:fs/promises'
import {extname, join, normalize} from 'node:path'
import {fileURLToPath} from 'node:url'

const ROOT = fileURLToPath(new URL('..', import.meta.url))
const TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml'
}

export const serve = port =>
  new Promise(resolve => {
    const server = createServer(async (request, response) => {
      const path = normalize(decodeURIComponent(new URL(request.url, 'http://x').pathname))
      try {
        const file = join(ROOT, path.endsWith('/') ? `${path}index.html` : path)
        const body = await readFile(file)
        response.writeHead(200, {
          'content-type': TYPES[extname(file)] ?? 'application/octet-stream',
          'cache-control': 'no-store'
        })
        response.end(body)
      } catch {
        response.writeHead(404).end()
      }
    })
    server.listen(port, 'localhost', () => resolve(server))
  })

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  await serve(8080)
  console.log('http://localhost:8080')
}
