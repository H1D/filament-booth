import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import react from '@vitejs/plugin-react'
import { defineConfig, type Plugin, type Connect } from 'vite'
import { writeServiceWorker } from './tools/offline/precache.ts'

// SharedArrayBuffer (wasm threads in the slicer and Cycles workers) needs cross-origin isolation.
const isolation: Connect.NextHandleFunction = (request, response, next) => {
  if (request.url?.split('?')[0] !== '/receive/') {
    response.setHeader('Cross-Origin-Opener-Policy', 'same-origin')
  }
  response.setHeader('Cross-Origin-Embedder-Policy', 'require-corp')
  next()
}

/** Writes the service worker that keeps the booth working offline, once the build is complete. */
function offline(): Plugin {
  let outDir = 'dist'
  return {
    name: 'booth-offline',
    apply: 'build',
    configResolved(config) { outDir = resolve(config.root, config.build.outDir) },
    closeBundle() {
      writeServiceWorker(outDir, readFileSync(resolve(import.meta.dirname, 'src/offline/sw.js'), 'utf8'))
    },
  }
}

export default defineConfig({
  plugins: [react(), offline(), {
    name: 'booth-isolation',
    configureServer(server) { server.middlewares.use(isolation) },
    configurePreviewServer(server) { server.middlewares.use(isolation) },
  }],
  build: { rolldownOptions: { input: ['index.html', 'receive/index.html'] } },
  worker: { format: 'es' },
})
