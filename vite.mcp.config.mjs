import { fileURLToPath } from 'node:url'
import { defineConfig } from 'vite'
import { viteSingleFile } from 'vite-plugin-singlefile'

export default defineConfig({
  root: fileURLToPath(new URL('./src/mcp-app/', import.meta.url)),
  base: './',
  plugins: [viteSingleFile()],
  build: {
    target: 'es2023',
    outDir: fileURLToPath(new URL('./dist/', import.meta.url)),
    emptyOutDir: false,
    rollupOptions: { input: fileURLToPath(new URL('./src/mcp-app/swarm.html', import.meta.url)) },
  },
})
