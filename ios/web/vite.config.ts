import react from '@vitejs/plugin-react'
import { defineConfig } from 'vite'

// `npx vite build ios/web`, from the top of the repository. Xcode copies the result into the app.
export default defineConfig({
  base: './',
  plugins: [react()],
  build: { outDir: '../dist', emptyOutDir: true, target: 'safari18' }
})
