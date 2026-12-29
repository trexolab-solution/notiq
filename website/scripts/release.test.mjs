import test from 'node:test'
import assert from 'node:assert/strict'
import { selectRelease } from './release.mjs'
import { systems, version } from '../src/content.js'

function sample(v = '1.28.3') {
  const names = [
    'Notiq_' + v + '_x64-setup.exe',
    'Notiq_' + v + '_x64_en-US.msi',
    'Notiq_' + v + '_amd64.AppImage',
    'Notiq_' + v + '_amd64.deb',
    'Notiq-' + v + '-2.x86_64.rpm',
    'Notiq_' + v + '_amd64.AppImage.sig',
    'Notiq_' + v + '_arm64.deb',
    'latest.json',
    'notiq-helper.tar.gz',
  ]
  return {
    draft: false,
    prerelease: false,
    tag_name: 'v' + v,
    assets: names.reverse().map((name) => ({
      name,
      state: 'uploaded',
      size: 1024,
      browser_download_url:
        'https://github.com/trexolab-solution/notiq/releases/download/v' + v + '/' + name,
    })),
  }
}
test('detects all five release assets independent of ordering and RPM build revision', () => {
  const result = selectRelease(sample())
  assert.equal(result.version, '1.28.3')
  assert.equal(Object.keys(result.downloads).length, 5)
  assert.ok(result.downloads.rpm.endsWith('Notiq-1.28.3-2.x86_64.rpm'))
  assert.ok(result.downloads.appImage.endsWith('.AppImage'))
})
test('rejects drafts, prereleases and the separate Android channel', () => {
  for (const override of [
    { draft: true },
    { prerelease: true },
    { tag_name: 'v1.2.3-beta.1' },
    { tag_name: 'android' },
  ]) {
    assert.throws(() => selectRelease({ ...sample(), ...override }))
  }
})
test('fails before publishing partial, stale, ambiguous or foreign assets', () => {
  for (const change of [
    (a) => a.pop(),
    (a) => a.push(a.at(-1)),
    (a) => (a.at(-1).size = 0),
    (a) => (a.at(-1).state = 'new'),
    (a) => (a.at(-1).browser_download_url = 'https://example.org/installer'),
    (a) => (a.at(-1).name = 'Notiq_1.28.30_x64-setup.exe'),
  ]) {
    const release = sample()
    change(release.assets)
    assert.throws(() => selectRelease(release))
  }
})
test('all desktop links use the current version, Android uses its own release', () => {
  const links = [...systems.windows.files, ...systems.linux.files].map((file) => file[2])
  assert.equal(new Set(links).size, 5)
  for (const url of links) assert.ok(url.includes('/releases/download/v' + version + '/'))
  assert.equal(
    systems.android.files[0][2],
    'https://github.com/trexolab-solution/notiq/releases/download/android/Notiq-android.apk',
  )
})
