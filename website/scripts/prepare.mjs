import { cp, mkdir, writeFile } from 'node:fs/promises'
import { guideContent } from '../../scripts/build-guide.mjs'

// Keep one copy of each published asset in the project.
await mkdir('public', { recursive: true })
for (const file of [
  '404.html',
  'google402c36c1224b97a4.html',
  'devto',
  'notiq-demo.gif',
  'apple-touch-icon.png',
  'favicon-32.png',
  'favicon.ico',
  'logo.png',
  'notiq-demo.jpg',
  'notiq-demo.mp4',
  'notiq-stack.webp',
  'og.png',
  'shots',
]) {
  await cp('../docs/' + file, 'public/' + file, { recursive: true })
}
const { body } = await guideContent()
await writeFile('src/docs/guide.html', body)
