import { expect, test } from '@playwright/test'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createApp } from '../server/index.mjs'
import { mockCore } from './gateway-fixture.mjs'

test('two browsers share assignments, live cooking, alarms and recovery', async ({ page, browser }) => {
  test.setTimeout(55000)
  const gateway = await mockCore().start()
  const directory = mkdtempSync(join(tmpdir(), 'pitblu-browser-'))
  const app = createApp({ PORT: '0', PITBLU_DB: join(directory, 'state.sqlite3'), PITBLU_LOCAL_CONTROL: '1', ...gateway.env })
  const follower = await browser.newContext()
  try {
    await app.start()
    const address = app.server.address()
    if (!address || typeof address === 'string') throw new Error('No test app listener')
    const url = `http://127.0.0.1:${address.port}`
    const other = await follower.newPage()
    const errors: string[] = []
    page.on('pageerror', error => errors.push(error.message))
    await Promise.all([page.goto(url), other.goto(url)])
    await expect(page.getByRole('button', { name: 'LIVE connection status' })).toBeVisible()
    await page.getByRole('button', { name: 'Settings', exact: true }).click()
    await page.getByRole('button', { name: 'Test connection' }).click()
    await expect(page.getByRole('status')).toContainText('Gateway reachable')
    await page.getByRole('button', { name: 'Close', exact: true }).click()
    await page.getByRole('button', { name: 'Assign probes', exact: true }).click()
    await page.getByRole('button', { name: 'Assign channels 1–4', exact: true }).click()
    await expect(page.getByLabel('Registered thermometer')).toHaveValue('igrill-test')
    await page.getByLabel('Physical channel').selectOption('1')
    await page.getByLabel('Target °C').fill('40')
    await page.getByRole('button', { name: 'Save probes' }).click()
    await expect(page.getByRole('status')).toHaveText('Probe settings saved.')
    await page.getByRole('button', { name: 'Session', exact: true }).click()
    await page.getByRole('button', { name: 'Start cook' }).click()
    await expect(page.getByRole('status')).toHaveText('Cook started.')
    await page.getByRole('button', { name: 'Close', exact: true }).click()
    gateway.publish(1, 'probe.temperature', { temperatureC: 42.3 })
    await expect(page.locator('.panel-1 .panel-value')).toHaveText('42.3°C')
    await expect(other.locator('.panel-1 .panel-value')).toHaveText('42.3°C')
    await expect(page.getByLabel('Temperature alarm')).toBeVisible()
    await page.getByRole('button', { name: 'Acknowledge', exact: true }).click()
    await expect(other.getByLabel('Temperature alarm')).toHaveCount(0)
    await expect.poll(async () => (await other.locator('time').textContent()) !== '00:00:00').toBeTruthy()
    await page.reload()
    await expect(page.locator('.panel-1 .panel-value')).toHaveText('42.3°C')
    await expect.poll(async () => (await page.locator('time').textContent()) !== '00:00:00').toBeTruthy()
    gateway.publish(null, 'device.connection', { state: 'backoff' })
    await expect(page.getByRole('button', { name: 'Gateway online, thermometer readings unavailable' })).toBeVisible()
    await expect(page.getByLabel('Thermometer connection')).toContainText('Last recorded')
    await expect(page.locator('.panel-1 .panel-value')).toContainText('Disconnected')
    gateway.publish(null, 'device.connection', { state: 'polling' })
    gateway.publish(1, 'probe.temperature', { temperatureC: 43 })
    await expect(page.locator('.panel-1 .panel-value')).toHaveText('43.0°C')
    await expect(page.getByLabel('Thermometer connection')).toHaveCount(0)
    gateway.publish(1, 'probe.availability', { available: true, present: false })
    await expect(page.locator('.panel-1 .panel-value')).toContainText('Probe unplugged')
    gateway.online = false
    gateway.drop()
    await expect(page.locator('.link-status')).toHaveText(/OFFLINE|RECONNECTING/)
    gateway.online = true
    await expect(page.getByRole('button', { name: 'LIVE connection status' })).toBeVisible({ timeout: 20000 })
    gateway.publish(1, 'probe.temperature', { temperatureC: 44.8 })
    await expect(other.locator('.panel-1 .panel-value')).toHaveText('44.8°C')
    await page.locator('.panel-1').click()
    await expect(page.getByRole('img', { name: 'Temperature history chart' })).toBeVisible()
    await expect(page.getByText('44.8°C', { exact: true }).first()).toBeVisible()
    await page.getByRole('button', { name: 'Close', exact: true }).click()
    await page.getByRole('button', { name: /Cook time .*Open cook session/ }).click()
    const downloadPromise = page.waitForEvent('download')
    await page.getByRole('link', { name: 'Export CSV' }).click()
    const download = await downloadPromise
    expect(download.suggestedFilename()).toMatch(/^pitblu-cook-\d+\.csv$/)
    await page.getByRole('button', { name: 'End cook' }).click()
    await page.getByRole('button', { name: 'Confirm end' }).click()
    await expect(page.getByRole('button', { name: 'Start cook' })).toBeVisible()
    expect(errors).toEqual([])
  } finally {
    // Stop both browser clients before closing their SSE server; an open page can reconnect during teardown.
    await Promise.all([page.close(), follower.close()])
    if (app.server.listening) await app.close()
    await gateway.close()
    rmSync(directory, { recursive: true, force: true })
  }
})
