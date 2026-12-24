/**
 * The development server and the build. The API is reached through `/api` of the page's own origin,
 * so the session cookie is same-origin. Nothing of the environment goes into the bundle: what
 * differs between installations is in /config.json (src/config.ts).
 */
import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

const api = process.env['AIBOS_API_URL'] ?? 'http://127.0.0.1:3000';
const server = {
  // Loopback only: a development server is not for the network.
  host: '127.0.0.1',
  port: Number(process.env['AIBOS_WEB_PORT'] ?? 5173),
  strictPort: true,
  // The Origin header of the browser goes on as it is: it must equal AUTH_ORIGIN.
  proxy: { '/api': { target: api, changeOrigin: false } },
};

export default defineConfig({
  plugins: [react()],
  server,
  preview: server,
  build: { sourcemap: false },
});
