import { defineConfig, loadEnv, type Plugin } from 'vite'
import react from '@vitejs/plugin-react'
import { createAiProxy } from './scripts/ai-proxy.mjs'

export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, process.cwd(), 'RUNBI_')
  const proxy: Plugin = {
    name: 'runbi-ai-proxy',
    configureServer(server) {
      server.middlewares.use(createAiProxy(env.RUNBI_PROXY_ENDPOINTS))
    },
    configurePreviewServer(server) {
      server.middlewares.use(createAiProxy(env.RUNBI_PROXY_ENDPOINTS))
    },
  }
  return {
    plugins: [react(), proxy],
    server: { host: '0.0.0.0', port: 5199, strictPort: true },
    preview: { host: '0.0.0.0', port: 5200 },
  }
})
