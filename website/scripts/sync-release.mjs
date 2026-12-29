import { readFile, writeFile } from 'node:fs/promises'
import { selectRelease } from './release.mjs'

async function latest() {
  const response = await fetch('https://api.github.com/repos/trexolab-solution/notiq/releases/latest', {
    headers: { Accept: 'application/vnd.github+json' },
    signal: AbortSignal.timeout(20000),
  })
  if (!response.ok) throw new Error('GitHub release lookup failed with HTTP ' + response.status)
  return response.json()
}

// Actions supplies the GitHub API response as a local file. Local refreshes use the public endpoint.
const source = process.argv[2]
const payload = source
  ? JSON.parse((await readFile(source, 'utf8')).replace(/^\uFEFF/, ''))
  : await latest()
const manifest = selectRelease(payload)
await writeFile(
  new URL('../src/release.json', import.meta.url),
  JSON.stringify(manifest, null, 2) + '\n',
)
console.log('Verified all five desktop installers for v' + manifest.version)
