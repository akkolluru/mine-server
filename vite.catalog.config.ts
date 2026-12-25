import { resolve } from 'node:path';
import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

export default defineConfig({
  root: resolve(__dirname, 'src/renderer'),
  plugins: [react()],
  server: {
    port: 5179,
    open: '/catalog.html',
  },
  build: {
    outDir: resolve(__dirname, 'out/catalog'),
    emptyOutDir: true,
    rollupOptions: {
      input: {
        catalog: resolve(__dirname, 'src/renderer/catalog.html'),
      },
    },
  },
});
