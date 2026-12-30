import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import react from '@vitejs/plugin-react'
import { createServer, normalizePath } from 'vite'

/**
 * Loads the app's code as Vite builds it, for the parts that Node can't run as they are: React components, and
 * the main process, which gets the stand-in from electron.ts instead of Electron. Close it when the tests are done.
 */
export async function loader() {
  const root = fileURLToPath(new URL('../..', import.meta.url))
  // Test files run at the same time, and Windows lets only one of them set up a shared cache.
  const cacheDir = await mkdtemp(join(tmpdir(), 'yavlo-test-'))
  const vite = await createServer({
    root, cacheDir, configFile: false, logLevel: 'error', appType: 'custom', plugins: [react()],
    resolve: { alias: [{ find: /^electron$/, replacement: normalizePath(`${root}test/lib/electron.ts`) }] },
    server: { middlewareMode: true, hmr: false, ws: false, watch: null },
    optimizeDeps: { noDiscovery: true }
  })
  return {
    load: <T>(path: string): Promise<T> => vite.ssrLoadModule(`/${path}`) as Promise<T>,
    close: async () => {
      await vite.close()
      await rm(cacheDir, { recursive: true, force: true, maxRetries: 5 })
    }
  }
}
