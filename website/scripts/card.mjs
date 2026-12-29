// Use the site's own type and product illustration for the 1200 x 630 share preview.
import { inspect } from './browser.mjs'
import { copyFile } from 'node:fs/promises'

await inspect(async (browser, url) => {
  const page = await browser.newPage({ viewport: { width: 1200, height: 630 }, reducedMotion: 'reduce' })
  await page.goto(url)
  await page.addStyleTag({
    content: `
    .top{position:absolute;top:86px;left:66px;border:none;background:none;backdrop-filter:none}
    .bar{display:block;width:auto}
    .brand{font-size:36px;gap:12px}
    .brand img{width:53px}
    .hero{width:1068px;height:630px;padding:0}
    .pitch{padding-top:76px}
    .pitch h1{font-size:72px;line-height:1.07;margin:18px 0 30px}
    .lead{font-size:22px;line-height:1.5;max-width:19.6em}
    .release,.main-nav,.tools,.actions,.fineprint,.tour{display:none}
    .written{font-size:24px}
    .illustration::before{inset:0 -15% 0 -18%}
  `,
  })
  await page.locator('.lead').evaluate((p) => {
    p.textContent = 'SSH, password vault and Markdown editor. Free, open source and local-first.'
  })
  await page.evaluate(async () => {
    await document.fonts.ready
  })
  await page.screenshot({ path: 'public/og.png' })
  await copyFile('public/og.png', 'dist/og.png')
  await copyFile('public/og.png', '../docs/og.png')
})
