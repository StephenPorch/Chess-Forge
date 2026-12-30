import { defineConfig, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';

/**
 * Emits `precache-manifest.json` with all hashed JS/CSS chunks so the Service Worker
 * and Settings offline warm-up precache every React.lazy route for full offline navigation.
 */
function precacheManifestPlugin(): Plugin {
  return {
    name: 'chessforge-precache-manifest',
    apply: 'build',
    generateBundle(_options, bundle) {
      const assets = Object.keys(bundle)
        .filter((fileName) => /\.(?:js|css|wasm|svg|png|ico|webmanifest)$/i.test(fileName))
        .sort()
        .map((fileName) => `./${fileName.replace(/^\/+/, '')}`);

      this.emitFile({
        type: 'asset',
        fileName: 'precache-manifest.json',
        source: JSON.stringify({ version: 1, assets }, null, 2),
      });
    },
  };
}

export default defineConfig({
  base: './',
  plugins: [react(), precacheManifestPlugin()],
  build: {
    target: 'es2022',
    outDir: 'dist',
    sourcemap: false,
    rollupOptions: {
      output: {
        manualChunks: {
          'react-vendor': ['react', 'react-dom'],
          'chess-vendor': ['chess.js', 'dexie'],
          'icons-vendor': ['lucide-react'],
        },
      },
    },
  },
});
