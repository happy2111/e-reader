import fs from 'node:fs';
import path from 'node:path';
import react from '@vitejs/plugin-react';
import { defineConfig, type Plugin } from 'vite';

function pwaPrecachePlugin(): Plugin {
  let outDir = 'dist';
  return {
    name: 'ereader-pwa-precache',
    configResolved(config) {
      outDir = config.build.outDir;
    },
    closeBundle() {
      const swPath = path.resolve(outDir, 'sw.js');
      if (!fs.existsSync(swPath)) return;

      const assetsDir = path.resolve(outDir, 'assets');
      const assetFiles = fs.existsSync(assetsDir)
        ? fs.readdirSync(assetsDir).map((f) => `/assets/${f}`)
        : [];
      const urls = ['/', '/index.html', '/manifest.webmanifest', '/icon.svg', ...assetFiles];
      const swSource = fs.readFileSync(swPath, 'utf8');
      const injected = swSource.replace(
        'self.__PRECACHE_URLS__',
        JSON.stringify(urls),
      );
      fs.writeFileSync(swPath, injected, 'utf8');
    },
  };
}

export default defineConfig({
  plugins: [react(), pwaPrecachePlugin()],
  server: {
    proxy: {
      '/api': {
        target: process.env.VITE_DEV_PROXY || 'https://book.prxy.uz',
        changeOrigin: true,
        secure: true,
      },
    },
  },
});
