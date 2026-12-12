import { resolve } from 'node:path'
import { defineConfig } from 'vitest/config'
export default defineConfig({
  resolve: { alias: { '@shared': resolve('src/shared'), '@dsp': resolve('src/dsp') } },
  test: { include: ['tests/unit/**/*.test.ts'] }
})
