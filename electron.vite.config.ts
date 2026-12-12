import { resolve } from 'node:path'
import react from '@vitejs/plugin-react'
import { defineConfig } from 'electron-vite'

const alias = { '@shared': resolve('src/shared'), '@dsp': resolve('src/dsp') }

export default defineConfig({
  main: {
    resolve: { alias },
    build: {
      externalizeDeps: true,
      rollupOptions: {
        // Os processos utilitários são entradas próprias, carregadas por utilityProcess.fork.
        input: {
          index: resolve('src/main/index.ts'),
          recorder: resolve('src/workers/recorder.ts'),
          processing: resolve('src/workers/processing.ts')
        }
      }
    }
  },
  preload: {
    resolve: { alias },
    build: {
      rollupOptions: {
        input: { index: resolve('src/preload/index.ts') },
        // Preload com sandbox precisa ser CommonJS.
        output: { format: 'cjs', entryFileNames: '[name].cjs' }
      }
    }
  },
  renderer: {
    root: resolve('src/renderer'),
    resolve: { alias },
    plugins: [react()],
    worker: { format: 'es' },
    build: { rollupOptions: { input: resolve('src/renderer/index.html') } }
  }
})
