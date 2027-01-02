import { fileURLToPath } from 'node:url'
import react from '@vitejs/plugin-react'
import { defineConfig, type Plugin } from 'vite'

/** Nothing is under a finger until it presses. So that is when things look the way the desktop app's do under the pointer. */
const pressed: Plugin = { name: 'pressed', enforce: 'pre', transform: (code, id) => (id.endsWith('.css') ? code.replaceAll(':hover', ':active') : undefined) }

// `npx vite build ios/web`, from the top of the repository. Xcode copies the result into the app.
export default defineConfig({
  base: './',
  plugins: [pressed, react()],
  build: {
    outDir: '../dist', emptyOutDir: true, target: 'safari18',
    rollupOptions: {
      // The other two go into artifacts; see ios/Yavlo/Artifact.swift, which needs to know their names.
      input: ['index.html', 'artifact.ts', 'artifact-page.ts'].map((name) => fileURLToPath(new URL(name, import.meta.url))),
      output: { entryFileNames: ({ name }) => (name.startsWith('artifact') ? '[name].js' : 'assets/[name]-[hash].js') }
    }
  }
})
