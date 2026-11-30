import { defineConfig } from 'vitest/config'
import react from '@vitejs/plugin-react'

/**
 * 组件/交互层的测试配置。
 *
 * lib 层的纯逻辑测试仍然走 scripts/test-lib.mjs（Node 直接跑，零依赖）；
 * 这里补的是渲染层：React 组件 + zustand store + IndexedDB（用 fake-indexeddb）。
 */
export default defineConfig({
  plugins: [react()],
  test: {
    environment: 'jsdom',
    include: ['src/**/*.test.{ts,tsx}'],
    setupFiles: ['./src/__tests__/setup.ts'],
    clearMocks: true,
    restoreMocks: true,
  },
})
