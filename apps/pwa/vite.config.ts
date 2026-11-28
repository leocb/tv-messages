import react from '@vitejs/plugin-react'
import { defineConfig } from 'vite'

// Bumped on every build so the shell can show which version a device is running.
const buildId = (process.env.VITE_BUILD_ID ?? new Date().toISOString().replace(/[-:T]/g, '').slice(0, 14))

export default defineConfig({
  plugins: [react()],
  define: {
    __BUILD_ID__: JSON.stringify(buildId),
  },
  build: {
    target: 'es2022',
    sourcemap: true,
  },
})