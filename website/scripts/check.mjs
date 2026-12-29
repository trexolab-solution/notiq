import { strict as assert } from 'node:assert'
import { mkdir, readFile } from 'node:fs/promises'
import { inspect } from './browser.mjs'
import { pages, site, systems, version, release } from '../src/content.js'

const issues = []
await mkdir('.review', { recursive: true })
await inspect(async (browser, url) => {
  const page = await browser.newPage({ reducedMotion: 'reduce' })
  page.setDefaultTimeout(6000)
  page.on('pageerror', (error) => issues.push(error.message))
  page.on('console', (event) => {
    if (event.type() === 'error') issues.push(event.text())
  })
  page.on('response', (res) => {
    if (res.status() >= 400) issues.push(res.url() + ' ' + res.status())
  })
  const snapshot = (name) => page.screenshot({ path: '.review/' + name + '.png' })
  const visit = async (path = '') => {
    const response = await page.goto(url + path)
    assert.equal(response.status(), 200)
    await page.evaluate(async () => {
      await document.fonts.ready
    })
  }
  const resize = async (width, height = 900) => {
    await page.setViewportSize({ width, height })
    await page.evaluate(async () => {
      await document.fonts.ready
    })
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)
    if (overflow > 0) issues.push(page.url() + ' overflow of ' + overflow + 'px at ' + width + 'px')
  }

  const routes = new Map()
  const links = []
  const sitemap = await readFile('dist/sitemap.xml', 'utf8')
  for (const file of ['404.html', 'google402c36c1224b97a4.html', '.nojekyll', 'notiq-demo.gif']) {
    assert.deepEqual(await readFile('dist/' + file), await readFile('../docs/' + file))
  }
  for (const [key, meta] of Object.entries(pages)) {
    await visit(meta.path)
    assert.equal(await page.title(), meta.title)
    assert.equal(await page.locator('h1').count(), 1)
    assert.equal(await page.locator('link[rel="canonical"]').getAttribute('href'), site + meta.path)
    assert.equal(
      await page.locator('meta[name="description"]').getAttribute('content'),
      meta.description,
    )
    assert.ok(sitemap.includes('<loc>' + site + meta.path + '</loc>'))
    const schema = JSON.parse(await page.locator('script[type="application/ld+json"]').textContent())
    assert.ok(schema['@graph'].length >= 2)
    if (key === 'home') {
      const software = schema['@graph'].find((node) => node['@type'] === 'SoftwareApplication')
      assert.equal(software.softwareVersion, version)
      assert.equal(await page.locator('.pitch .release').getAttribute('href'), release)
      const badges = await page.locator('a.release').allTextContents()
      assert.equal(badges.length, 2)
      for (const badge of badges) assert.ok(badge.includes('v' + version))
      for (const [id, os] of Object.entries(systems)) {
        const hrefs = await page
          .locator('.platform.' + id + ' .files a')
          .evaluateAll((items) => items.map((item) => item.href))
        for (const [, , href] of os.files) assert.ok(hrefs.includes(href))
      }
    } else if (key === 'guide') {
      assert.equal(
        await page.locator('#phone .g-link a').getAttribute('href'),
        systems.android.files[0][2],
      )
    }
    const ids = await page.locator('[id]').evaluateAll((nodes) => nodes.map((el) => el.id))
    assert.equal(ids.length, new Set(ids).size, 'Duplicate IDs on ' + key)
    routes.set(url + meta.path, ids)
    links.push(...(await page.locator('a[href]').evaluateAll((nodes) => nodes.map((el) => el.href))))
    for (const size of [
      320, 360, 375, 390, 412, 520, 540, 660, 768, 860, 861, 900, 1024, 1160, 1280, 1440, 1920,
    ]) {
      await resize(size)
      if ([390, 1440].includes(size)) await snapshot(key + '-' + size)
    }
  }
  for (const href of new Set(links)) {
    if (!href.startsWith(url)) continue
    const [pathname, anchor] = href.split('#')
    if (pathname.endsWith('.mp4')) continue
    if (!routes.has(pathname) || (anchor && !routes.get(pathname).includes(anchor)))
      issues.push('Missing internal link ' + href)
  }
  console.log('Checked four routes, internal links, metadata and responsive widths from 320 to 1920.')

  await resize(1280)
  await visit()
  const toggle = page.getByRole('button', { name: 'More download options' })
  await toggle.click()
  assert.equal(await page.locator('#builds a').count(), 5)
  await page.keyboard.press('Escape')
  assert.equal(await toggle.getAttribute('aria-expanded'), 'false')
  await page.locator('.demo').click()
  await page.waitForFunction(() => document.querySelector('dialog video')?.currentTime > 0)
  await page.keyboard.press('Escape')
  assert.equal(await page.locator('video').count(), 0)
  await page.locator('.written.honey').click()
  await page.locator('#vault').waitFor({ state: 'visible' })
  await page.locator('#tab-vault').press('ArrowRight')
  await page.locator('#notes').waitFor({ state: 'visible' })
  await page.locator('#notes .shot').click()
  await page.locator('dialog img').waitFor({ state: 'visible' })
  await page.getByRole('button', { name: 'Close viewer' }).click()
  await page.locator('#tab-notes').press('Home')
  await page.locator('#servers').waitFor({ state: 'visible' })
  await page.locator('#servers .advance').click()
  assert.equal(await page.locator('#tab-vault').getAttribute('aria-selected'), 'true')
  await page.locator('#vault .advance').click()
  assert.equal(await page.locator('#tab-notes').getAttribute('aria-selected'), 'true')
  await page.locator('#tab-servers').click()
  for (const id of ['features', 'security', 'faq', 'download']) {
    await page.locator('#' + id).evaluate((el) => el.scrollIntoView())
    await snapshot(id)
  }
  await page.locator('summary').first().click()
  assert.equal(await page.locator('details[open]').count(), 1)
  assert.equal(await page.locator('.typing').first().isVisible(), false)
  await page.locator('summary').first().press('Enter')
  assert.equal(await page.locator('details[open]').count(), 0)
  assert.equal(await page.locator('.typing').first().isVisible(), true)
  assert.equal(await page.locator('.platform .keycap').count(), 4)
  await page.locator('.back-up').click()
  await page.waitForFunction(() => scrollY < 2)
  for (const { files } of Object.values(systems)) {
    for (const [, , href] of files) assert.ok(links.includes(href))
  }
  await visit()
  await page.getByRole('button', { name: 'Use dark theme' }).click()
  await page.reload()
  assert.equal(await page.locator('html').getAttribute('data-theme'), 'dark')
  await snapshot('dark')
  await page.getByRole('button', { name: 'Use light theme' }).click()
  await resize(390, 844)
  await page.getByRole('button', { name: 'Open menu' }).click()
  await page.locator('#mobile-nav a[href="#faq"]').click()
  assert.equal(await page.locator('#mobile-nav').isVisible(), false)
  await page.locator('.header-download').click()
  await page.waitForURL('**/#download')
  await snapshot('mobile-download')
  await page.locator('.back-up').click()
  await page.waitForFunction(() => scrollY < 2)
  console.log('Verified FAQ keyboard controls, platform artwork and footer navigation.')
  await visit('guide.html#phone')
  assert.equal(await page.locator('.g-chapter').count(), 13)
  await visit('#vault')
  await page.locator('#vault').waitFor({ state: 'visible' })
  await snapshot('mobile-vault')
  console.log(
    'Checked download menu, video playback, screenshots, keyboard tabs, FAQs, theme persistence and mobile menu.',
  )

  for (const width of [390, 1440]) {
    // Each motion check needs a fresh page, not a same-document change from #vault.
    await page.goto('about:blank')
    await resize(width, 844)
    await page.emulateMedia({ reducedMotion: 'no-preference' })
    await visit()
    await page.waitForSelector('.safe-track.pinned')
    assert.equal(await page.locator('.book .leaf').count(), 5)
    assert.equal(
      await page.locator('.book').evaluate((el) => getComputedStyle(el).animationName),
      'float-book',
    )
    await page.evaluate(() =>
      document.getElementById('security').scrollIntoView({ behavior: 'instant' }),
    )
    await page.waitForFunction(() => document.querySelector('.art').classList.contains('out-of-view'))
    // Check the actual scanner while visible, independent of the short text entrance.
    await page.waitForFunction(() =>
      document
        .querySelector('.safe-track.awake .scan')
        ?.getAnimations()
        .some((animation) => animation.animationName === 'scan-rows'),
    )
    const vault = page.locator('.safe-track')
    await vault.evaluate((el) => document.fonts.ready)
    for (const scene of [0, 1, 2, 1, 0]) {
      await vault.evaluate((el, i) => {
        const distance = parseFloat(el.style.getPropertyValue('--vault-travel'))
        const top = parseFloat(el.style.getPropertyValue('--vault-top'))
        if (!distance) throw new Error('Expected a pinned security section')
        scrollBy({ top: el.getBoundingClientRect().top - top + (distance * i) / 2, behavior: 'instant' })
      }, scene)
      await page.waitForFunction(
        (i) => document.querySelectorAll('.safe-choice')[i].ariaPressed === 'true',
        scene,
      )
      assert.equal(await vault.getAttribute('data-scene'), String(scene))
    }
    await page.locator('.safe-choice').last().click()
    assert.equal(await vault.getAttribute('data-scene'), '2')
    await page.emulateMedia({ reducedMotion: 'reduce' })
    await page.waitForFunction(() => document.getAnimations().length === 0)
    assert.equal(await page.locator('.still-book:visible').count(), 1)
    await page.locator('.safe-choice').nth(1).click()
    assert.equal(await vault.getAttribute('data-scene'), '1')
  }
  console.log('Checked notebook motion, scroll reveals, offscreen pause and reduced motion.')
  await page.emulateMedia({ reducedMotion: 'no-preference' })
  for (const [width, height] of [
    [1440, 900],
    [390, 844],
    [360, 640],
  ]) {
    await resize(width, height)
    await visit()
    await page.waitForSelector('.story-track[data-mode]')
    for (const index of [0, 1, 2, 1, 0]) {
      const id = ['servers', 'vault', 'notes'][index]
      await page.locator('.story-track').evaluate((track, i) => {
        if (track.dataset.mode === 'pin') {
          const offset = parseFloat(track.style.getPropertyValue('--pin-top'))
          const step = parseFloat(track.style.getPropertyValue('--distance')) / 2
          scrollBy({ top: track.getBoundingClientRect().top - offset + step * i, behavior: 'instant' })
        } else {
          track.querySelectorAll('.step')[i].scrollIntoView({ block: 'center', behavior: 'instant' })
        }
      }, index)
      await page.waitForFunction(
        (key) => document.getElementById('tab-' + key).ariaSelected === 'true',
        id,
      )
      assert.ok(await page.locator('#' + id + ' .shot img').isVisible())
    }
  }
  console.log('Verified forward and reverse product storytelling on desktop and two mobile sizes.')
  const staticPage = await browser.newPage({ javaScriptEnabled: false })
  for (const { path } of Object.values(pages)) {
    await staticPage.goto(url + path)
    assert.ok(await staticPage.locator('h1').isVisible())
    if (!path) assert.equal(await staticPage.locator('article.step:visible').count(), 3)
  }
  console.log('Verified prerendered pages with JavaScript disabled.')
  assert.deepEqual(issues, [])
})
