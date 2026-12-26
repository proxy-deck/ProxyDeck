import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';

const devServerURL = process.env.FRONTEND_DEVSERVER_URL;
const parsedPort = devServerURL ? Number(new URL(devServerURL).port) : 9245;

export default defineConfig({
  plugins: [react(), tailwindcss()],
  server: {
    host: '127.0.0.1',
    port: Number.isFinite(parsedPort) && parsedPort > 0 ? parsedPort : 9245,
    strictPort: true,
  },
  build: {
    outDir: 'dist',
    emptyOutDir: true,
    rollupOptions: {
      output: {
        manualChunks: {
          react: ['react', 'react-dom', 'zustand'],
          xyflow: ['@xyflow/react'],
          recharts: ['recharts'],
          radix: [
            '@radix-ui/react-checkbox',
            '@radix-ui/react-dialog',
            '@radix-ui/react-popover',
            '@radix-ui/react-progress',
            '@radix-ui/react-separator',
            '@radix-ui/react-switch',
            '@radix-ui/react-tabs',
            '@radix-ui/react-tooltip',
          ],
          table: ['@tanstack/react-table', '@tanstack/react-virtual'],
        },
      },
    },
  },
});
