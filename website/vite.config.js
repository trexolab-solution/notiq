import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'

export default defineConfig({
  base: './',
  plugins: [
    react(),
    {
      name: 'notiq-doc-routes',
      configureServer(server) {
        server.middlewares.use((req, _, next) => {
          if (/^\/(guide|privacy|extension-privacy)\.html(?:\?|$)/.test(req.url)) req.url = '/index.html'
          next()
        })
      },
    },
  ],
  build: { target: 'es2022' },
})
