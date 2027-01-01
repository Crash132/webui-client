import { defineConfig } from 'electron-vite'
import react from '@vitejs/plugin-react'

export default defineConfig({
  main: { build: { rollupOptions: { input: 'src/main/index.ts' } } },
  // Sandboxed preload scripts have to be CommonJS, and in one file each. The second is for the view that shows
  // artifacts, the third for choosing a part of the screen.
  preload: {
    build: {
      rollupOptions: { input: ['src/preload/index.ts', 'src/preload/artifact.ts', 'src/preload/capture.ts'], output: { format: 'cjs', entryFileNames: '[name].cjs' } }
    }
  },
  renderer: {
    root: 'src/renderer',
    plugins: [react()],
    build: { rollupOptions: { input: ['src/renderer/index.html', 'src/renderer/capture.html'] } }
  }
})
