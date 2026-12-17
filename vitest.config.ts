import { defineConfig } from 'vitest/config'
import { fileURLToPath } from 'node:url'

export default defineConfig({
  resolve: {
    alias: {
      typora: fileURLToPath(new URL('./test/mocks/typora.ts', import.meta.url)),
      '@typora-community-plugin/core': fileURLToPath(
        new URL('./test/mocks/typora-community-plugin-core.ts', import.meta.url),
      ),
    },
  },
  test: {
    include: ['src/**/*.test.ts'],
    environment: 'node',
    // Audit contract tests inspect full payloads. The default-policy regression removes this opt-in.
    env: { INKCHAPTER_AUDIT_CONSOLE: '1' },
    testTimeout: 15000,
  },
})
