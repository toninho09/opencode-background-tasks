import { defineConfig } from 'vitest/config'
import path from 'node:path'

export default defineConfig({
  test: {
    globals: true,
    environment: 'node',
    include: ['**/*.test.ts'],
    alias: {
      '@': path.resolve(__dirname),
    },
    coverage: {
      provider: 'v8',
      reporter: ['text', 'json', 'html'],
      exclude: [
        'node_modules/',
        '**/*.test.ts',
        'vitest.config.ts',
      ],
    },
  },
  resolve: {
    extensions: ['.ts', '.js'],
  },
})