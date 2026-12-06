import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

const apiTarget = process.env.API_PROXY_TARGET ?? 'http://localhost:3000';

export default defineConfig({
  plugins: [react()],
  server: {
    proxy: {
      '^/api(?:/|$|\\?)': {
        target: apiTarget,
        rewrite: (path) => path.replace(/^\/api(?:\/|(?=\?|$))/, '/'),
      },
      '^/socket\\.io(?:/|$|\\?)': {
        target: apiTarget,
        ws: true,
      },
    },
  },
});
