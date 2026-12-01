import { defineConfig } from 'vite';

export default defineConfig({
  server: {
    host: true,
    port: 5173,
    // The Go router owns /ws and /api; in dev Vite proxies both so phones and
    // host share one origin.
    proxy: {
      '/ws': {
        target: 'ws://127.0.0.1:8080',
        ws: true,
      },
      '/api': {
        target: 'http://127.0.0.1:8080',
      },
    },
  },
  build: {
    target: 'es2022',
    rollupOptions: {
      input: {
        host: 'index.html',
        controller: 'controller/index.html',
      },
    },
  },
});
