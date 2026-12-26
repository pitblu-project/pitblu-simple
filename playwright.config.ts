import { defineConfig, devices } from '@playwright/test'

export default defineConfig({
  testDir: 'tests',
  workers: 1,
  timeout: 30000,
  reporter: 'list',
  use: {
    ...devices['Desktop Chrome'],
    trace: 'retain-on-failure',
    launchOptions: { args: ['--disable-features=LocalNetworkAccessChecks', '--enable-unsafe-swiftshader'] },
  },
})
