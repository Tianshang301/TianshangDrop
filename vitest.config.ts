import { defineConfig } from 'vitest/config'

export default defineConfig({
  test: {
    environment: 'node',
    include: ['src/**/*.test.ts', 'server/**/*.test.ts', 'shared/**/*.test.ts'],
    // WS 集成测试由 node:test 运行（vitest worker 环境存在 WebSocket 丢帧问题）
    exclude: ['server/test/signaling.integration.test.ts', '**/node_modules/**'],
  },
})
