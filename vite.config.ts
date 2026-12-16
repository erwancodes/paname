import { defineConfig } from 'vite';
export default defineConfig({
  server: {
    host: '127.0.0.1',
    // multiplayer relay (wrangler dev) in local development
    proxy: { '/ws': { target: 'ws://127.0.0.1:3037', ws: true } },
  },
  build: { chunkSizeWarningLimit: 4000 },
});
