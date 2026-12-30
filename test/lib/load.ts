import { fileURLToPath } from 'node:url'
import react from '@vitejs/plugin-react'
import { createServer, normalizePath } from 'vite'

/**
 * Loads the app's code as Vite builds it, for the parts that Node can't run as they are: React components, and
 * the main process, which gets the stand-in from electron.ts instead of Electron. Close it when the tests are done.
 */
export async function loader() {
  const root = fileURLToPath(new URL('../..', import.meta.url))
  const vite = await createServer({
    root, configFile: false, logLevel: 'error', appType: 'custom', plugins: [react()],
    resolve: { alias: [{ find: /^electron$/, replacement: normalizePath(`${root}test/lib/electron.ts`) }] },
    server: { middlewareMode: true, hmr: false, ws: false, watch: null },
    optimizeDeps: { noDiscovery: true }
  })
  return {
    load: <T>(path: string): Promise<T> => vite.ssrLoadModule(`/${path}`) as Promise<T>,
    close: () => vite.close()
  }
}
