import { readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import react from '@vitejs/plugin-react'
import { defineConfig, loadEnv } from 'vite'

const PRODUCTION_API = 'https://ai-expense-tracker-ow9p.onrender.com/api'
const STAGING_API = 'https://ai-expense-tracker-staging.onrender.com/api'
const STAGING_SITE = 'https://ai-expense-tracker-staging.netlify.app'
const PRODUCTION_SITE = 'https://ai-expense-tracker-frontend.netlify.app'

function hostedFiles(staging) {
  return {
    name: 'expense-tracker-hosted-files',
    apply: 'build',
    async writeBundle({ dir }) {
      const apiOrigin = new URL(staging ? STAGING_API : PRODUCTION_API).origin
      await writeFile(join(dir, '_redirects'), `/api/auth/browser/* ${apiOrigin}/api/auth/browser/:splat 200!\n`)
      if (!staging) return
      const template = await readFile(new URL('./public/_headers', import.meta.url), 'utf8')
      const productionRule = `connect-src 'self' ${new URL(PRODUCTION_API).origin};`
      if (template.split(productionRule).length !== 2) {
        throw new Error('Expected one production API connection rule in public/_headers.')
      }
      const stagingRule = `connect-src 'self' ${apiOrigin};`
      await writeFile(join(dir, '_headers'), template.replace(productionRule, stagingRule))
    },
  }
}

export default defineConfig(({ command, mode }) => {
  const env = loadEnv(mode, '.', ['VITE_API_BASE_URL', 'VITE_DEV_API_PROXY_TARGET'])
  const staging = mode === 'staging'
  const configuredApi = env.VITE_API_BASE_URL?.trim()
  if (staging && (command !== 'build' || (configuredApi && configuredApi !== STAGING_API))) {
    throw new Error('Staging mode requires a build for the approved staging API.')
  }

  return {
    // These URLs are public. Environment overrides never widen the API allowlist.
    envPrefix: [],
    define: {
      'import.meta.env.VITE_API_BASE_URL': JSON.stringify(staging ? STAGING_API : (env.VITE_API_BASE_URL ?? '')),
      'import.meta.env.APP_APPROVED_API_BASE': JSON.stringify(staging ? STAGING_API : PRODUCTION_API),
      'import.meta.env.APP_REQUIRED_SITE_ORIGIN': JSON.stringify(staging ? STAGING_SITE : ''),
      'import.meta.env.APP_BROWSER_SESSION_SITE': JSON.stringify(staging ? STAGING_SITE : PRODUCTION_SITE),
    },
    plugins: [react(), hostedFiles(staging)],
    build: staging ? { outDir: 'dist-staging' } : {},
    server: {
      proxy: {
        '/api': {
          target: env.VITE_DEV_API_PROXY_TARGET || 'http://localhost:8080',
          changeOrigin: true,
        },
      },
    },
  }
})
