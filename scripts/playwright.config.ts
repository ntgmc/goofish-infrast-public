import { defineConfig } from '@playwright/test'

export default defineConfig({
  testMatch: 'schedule.browser.spec.cts',
  outputDir: '../.cache/schedule-browser',
  reporter: 'list',
  workers: 2,
  use: { reducedMotion: 'reduce', serviceWorkers: 'block', actionTimeout: 8_000 },
  projects: [
    { name: 'desktop', use: { viewport: { width: 1440, height: 900 } } },
    { name: 'mobile', use: { viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true } },
  ],
})
