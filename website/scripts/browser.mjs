import { existsSync } from 'node:fs'
import { chromium } from 'playwright'
import { preview } from 'vite'

export async function inspect(callback) {
  const chrome =
    process.env.CHROME_PATH ||
    [
      'C:/Program Files/Google/Chrome/Application/chrome.exe',
      '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
      '/usr/bin/google-chrome',
      '/usr/bin/chromium',
    ].find((path) => existsSync(path))
  const server = await preview({
    base: '/notiq/',
    preview: { host: '127.0.0.1', port: 4185, open: false },
  })
  let browser
  try {
    browser = await chromium.launch({ headless: true, executablePath: chrome })
    await callback(browser, server.resolvedUrls.local[0])
  } finally {
    await browser?.close()
    await server.close()
  }
}
