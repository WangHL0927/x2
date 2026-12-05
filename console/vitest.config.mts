import { fileURLToPath, URL } from 'node:url'
import { defineConfig } from 'vitest/config'

export default defineConfig({
  resolve: {
    alias: [
      { find: '@', replacement: fileURLToPath(new URL('./src', import.meta.url)) },
      // The Node entry pulls in every two-tone icon through CommonJS under vmThreads.
      { find: /^@ant-design\/icons$/, replacement: '@ant-design/icons/es' }
    ]
  },
  test: {
    environment: 'happy-dom',
    // Use the Happy DOM window directly. Node 26 also defines a global localStorage.
    pool: 'vmThreads',
    setupFiles: ['./test/setup.ts']
  }
})
