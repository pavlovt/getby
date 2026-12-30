import { join } from 'node:path'
import { defineConfig, devices } from '@playwright/test'
import { apps } from './apps.ts'

const name = process.env.APP ?? ''
const app = apps[name]
if (!app) throw new Error(`APP is "${name}". One of: ${Object.keys(apps).join(', ')}`)

export default defineConfig({
  testDir: '.',
  testMatch: app.spec ?? ['app.spec.ts', 'chat.spec.ts', ...(app.also ? [app.also] : [])],
  fullyParallel: true,
  forbidOnly: !!process.env.CI,
  reporter: 'line',
  outputDir: join(import.meta.dirname, '..', '..', '.tmp', 'playwright', name),
  use: { baseURL: `http://localhost:${app.port}`, trace: 'retain-on-failure' },
  projects: [
    { name: 'chromium', use: { ...devices['Desktop Chrome'] } },
    { name: 'firefox', use: { ...devices['Desktop Firefox'] } },
    { name: 'webkit', use: { ...devices['Desktop Safari'] } },
  ],
  webServer: {
    command: app.command,
    cwd: join(import.meta.dirname, '..', name),
    url: `http://localhost:${app.port}`,
    reuseExistingServer: false,
    env: { PORT: String(app.port), ...app.env },
  },
})
