import { createHash } from 'node:crypto'
import { readdirSync, readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { defineConfig } from 'vite'

export default defineConfig({
  server: {
    proxy: { '/api': { target: process.env.PITBLU_DEV_API ?? 'http://127.0.0.1:8088' } },
  },
  plugins: [{
    name: 'offline-dashboard',
    apply: 'build',
    generateBundle(_options, bundle) {
      const publicDir = resolve('public')
      const publicFiles = readdirSync(publicDir, { recursive: true, withFileTypes: true })
        .filter(file => file.isFile())
        .map(file => resolve(file.parentPath, file.name).slice(publicDir.length + 1).replaceAll('\\', '/'))
      const files = [...new Set(['index.html', ...Object.keys(bundle), ...publicFiles])].map(file => '/' + file).sort()
      const hash = createHash('sha256')
      for (const file of files) {
        hash.update(file)
        if (publicFiles.includes(file.slice(1))) hash.update(readFileSync(resolve(publicDir, file.slice(1))))
      }
      const version = 'pitblu-simple-' + hash.digest('hex').slice(0, 12)
      this.emitFile({
        type: 'asset',
        fileName: 'sw.js',
        source: `
          const version = ${JSON.stringify(version)};
          const files = ${JSON.stringify(files)};
          self.addEventListener('install', event => {
            event.waitUntil(caches.open(version).then(cache => cache.addAll(files)).then(() => self.skipWaiting()));
          });
          self.addEventListener('activate', event => {
            event.waitUntil(caches.keys().then(keys => Promise.all(keys.filter(key =>
              key.startsWith('pitblu-simple-') && key !== version).map(key => caches.delete(key))))
              .then(() => self.clients.claim()));
          });
          self.addEventListener('fetch', event => {
            const request = event.request;
            const url = new URL(request.url);
            if (request.method !== 'GET' || url.origin !== location.origin || url.pathname.startsWith('/api/')) return;
            if (request.mode === 'navigate') {
              event.respondWith(fetch(request).catch(() => caches.match('/index.html')));
            } else if (files.includes(url.pathname)) {
              event.respondWith(caches.match(url.pathname).then(response => response || fetch(request)));
            }
          });
        `,
      })
    },
  }],
})
