import { expect, test } from '@playwright/test'
import { createApp } from '../server/index.mjs'

const sizes = [[1920, 1080], [2560, 1440], [3840, 2160], [1366, 768], [1024, 768], [844, 390], [390, 844]]
let app: ReturnType<typeof createApp>
let url: string

test.beforeAll(async () => {
  app = createApp({ PORT: '0', PITBLU_DB: ':memory:' })
  await app.start()
  const address = app.server.address()
  if (!address || typeof address === 'string') throw new Error('No dashboard listener')
  url = `http://127.0.0.1:${address.port}`
})
test.afterAll(async () => { if (app?.server.listening) await app.close() })

for (const [width, height] of sizes) {
  test(`four-panel layout at ${width}×${height}`, async ({ page }, testInfo) => {
    await page.setViewportSize({ width, height })
    const remote: string[] = []
    const errors: string[] = []
    page.on('request', request => { if (!request.url().startsWith(url)) remote.push(request.url()) })
    page.on('pageerror', error => errors.push(error.message))
    await page.goto(url + '/?demo=1&visual=1')
    await expect(page.getByRole('heading', { name: 'Pitblu Simple' })).toBeVisible()
    await expect(page.getByRole('button', { name: 'DEMO demonstration mode' })).toBeVisible()
    await expect(page.locator('.probe-panel')).toHaveCount(4)
    for (const [index, value] of ['62.4°C', '63.1°C', '68.6°C', '69.2°C'].entries()) {
      const panel = page.locator('.probe-panel').nth(index)
      await expect(panel.locator('.panel-value')).toHaveText(value)
      await expect(panel).toBeInViewport()
    }
    await expect(page.locator('canvas, .turkey-stage, .foliage, .snow')).toHaveCount(0)
    const dimensions = await page.evaluate(() => [document.documentElement.scrollWidth, document.documentElement.scrollHeight])
    expect(dimensions[0]).toBeLessThanOrEqual(width)
    expect(dimensions[1]).toBeLessThanOrEqual(height)
    const destination = `dashboard-${width}x${height}.png`
    await page.screenshot({
      path: process.env.PITBLU_CAPTURE === '1' ? 'docs/screenshots/' + destination : testInfo.outputPath(destination),
      animations: 'disabled',
    })
    expect(remote).toEqual([])
    expect(errors).toEqual([])
  })
}

test('demo stays explicit and offline shell preserves display preferences', async ({ page, context }) => {
  await page.goto(url)
  await expect(page.locator('.probe-value, .panel-value')).toHaveCount(4)
  await expect(page.getByRole('button', { name: 'DEMO demonstration mode' })).toHaveCount(0)
  await page.getByRole('button', { name: 'Settings', exact: true }).click()
  await page.getByRole('button', { name: 'Enable demonstration mode' }).click()
  await expect(page.getByRole('button', { name: 'DEMO demonstration mode' })).toBeVisible()
  await page.getByRole('button', { name: 'Display', exact: true }).click()
  await page.getByLabel('Temperature unit').selectOption('F')
  await page.getByRole('button', { name: 'Close', exact: true }).click()
  await expect(page.locator('.panel-1 .panel-value')).toContainText('°F')
  await page.evaluate(() => navigator.serviceWorker.ready)
  await expect.poll(() => page.evaluate(() => Boolean(navigator.serviceWorker.controller))).toBeTruthy()
  await context.setOffline(true)
  await page.reload()
  await expect(page.getByRole('button', { name: 'DEMO demonstration mode' })).toBeVisible()
  await expect(page.locator('.panel-1 .panel-value')).toContainText('°F')
})
