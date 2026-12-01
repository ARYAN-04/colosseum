import { defineConfig } from 'vite';

export default defineConfig({
  server: {
    host: true,
    port: 5173,
    // The Go router owns /ws; in dev Vite proxies it so phones only ever talk
    // to one origin (and the QR link keeps working unchanged).
    proxy: {
      '/ws': {
        target: 'ws://127.0.0.1:8080',
        ws: true,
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
