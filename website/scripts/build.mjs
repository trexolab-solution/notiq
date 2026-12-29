import './prepare.mjs'
import { render as renderGuide } from '../../scripts/build-guide.mjs'
import { cp } from 'node:fs/promises'
import { readFile, readdir, writeFile } from 'node:fs/promises'
import { build } from 'vite'
import { github, pages, questions, site, version } from '../src/content.js'

await build()
await build({
  build: {
    ssr: 'src/server.jsx',
    outDir: '.ssr',
    emptyOutDir: true,
    rollupOptions: { output: { entryFileNames: 'server.mjs' } },
  },
})

const { render } = await import('../.ssr/server.mjs')
const template = await readFile('dist/index.html', 'utf8')
const escape = (str) =>
  str.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;')
const image = site + 'og.png'
const assets = await readdir('dist/assets')

function metadata(key) {
  const { title, description, path } = pages[key]
  const url = site + path
  const graph = [
    { '@type': 'WebSite', '@id': site + '#site', name: 'Notiq', url: site },
    {
      '@type': key === 'guide' ? 'TechArticle' : 'WebPage',
      '@id': url + '#webpage',
      url,
      name: title,
      description,
      inLanguage: 'en',
      isPartOf: { '@id': site + '#site' },
      ...(key === 'home' && { mainEntity: { '@id': site + '#app' } }),
    },
  ]
  if (key === 'home')
    graph.push(
      {
        '@type': 'SoftwareApplication',
        '@id': site + '#app',
        name: 'Notiq',
        url: site,
        description,
        image,
        operatingSystem: ['Windows', 'Linux'],
        applicationCategory: 'DeveloperApplication',
        softwareVersion: version,
        offers: { '@type': 'Offer', price: '0', priceCurrency: 'USD' },
        license: github + '/blob/main/LICENSE',
        downloadUrl: site + '#download',
        author: { '@type': 'Organization', name: 'TrexoLab' },
        screenshot: ['servers', 'vault', 'editor'].map((name) => site + 'shots/' + name + '.webp'),
      },
      {
        '@type': 'FAQPage',
        '@id': site + '#faq',
        mainEntity: questions.map(([name, text]) => ({
          '@type': 'Question',
          name,
          acceptedAnswer: { '@type': 'Answer', text },
        })),
      },
    )
  const schema = JSON.stringify({ '@context': 'https://schema.org', '@graph': graph }).replaceAll(
    '<',
    '\\u003c',
  )
  return `<link rel="canonical" href="${escape(url)}">
    <meta name="description" content="${escape(description)}">
    <meta property="og:type" content="${key === 'guide' ? 'article' : 'website'}">
    <meta property="og:site_name" content="Notiq">
    <meta property="og:locale" content="en_US">
    <meta property="og:url" content="${escape(url)}">
    <meta property="og:title" content="${escape(title)}">
    <meta property="og:description" content="${escape(description)}">
    <meta property="og:image" content="${escape(image)}">
    <meta property="og:image:width" content="1200">
    <meta property="og:image:height" content="630">
    <meta property="og:image:alt" content="Notiq — SSH, password vault and Markdown notes">
    <meta name="twitter:card" content="summary_large_image">
    <meta name="twitter:title" content="${escape(title)}">
    <meta name="twitter:description" content="${escape(description)}">
    <meta name="twitter:image" content="${escape(image)}">
    <script type="application/ld+json">${schema}</script>
    <noscript><style>
      .tabs,.tools button,.split button,.enlarge,.advance {display:none}
      .step[hidden]{display:grid!important}
      .main-dl{border-radius:13px}
      .shot{pointer-events:none}
      @media(max-width:860px){.main-nav{display:flex;justify-content:space-between;gap:10px;width:100%;order:3;padding-bottom:12px}.bar{flex-wrap:wrap;height:auto;padding-top:12px}.top{position:static}}
    </style></noscript>`
}
for (const [key, { path, title }] of Object.entries(pages)) {
  const doc = key === 'home' ? null : await readFile('src/docs/' + key + '.html', 'utf8')
  const markup = render(key, key === 'guide' ? '<!--guide-body-->' : doc)
  const preload = markup.match(/<link rel="preload"[^>]+>/g) || []
  for (const file of assets) {
    if (
      file.endsWith('.woff2') &&
      (file.startsWith('geist-') || (key === 'home' && file.startsWith('lora-')))
    ) {
      preload.push(
        `<link rel="preload" href="./assets/${file}" as="font" type="font/woff2" crossorigin>`,
      )
    }
  }
  let html = template
    .replace(/<title>.*?<\/title>/, () => '<title>' + escape(title) + '</title>')
    .replace('<!--seo-->', () => metadata(key) + '\n    ' + preload.join('\n    '))
    .replace('<!--app-->', () => markup.replace(/<link rel="preload"[^>]+>/g, ''))
  if (key === 'guide') {
    const shell = html.replace(
      /(<script type="application\/ld\+json">).*?(<\/script>)/s,
      '$1<!--guide-schema-->$2',
    )
    await writeFile('guide-template.html', shell)
    html = await renderGuide()
  }
  if (!html.includes('<h1>') || !html.includes('application/ld+json'))
    throw Error('Static rendering failed for ' + key)
  await writeFile('dist/' + (path || 'index.html'), html)
}

const locations = Object.values(pages).map(
  ({ path }) => '  <url><loc>' + escape(site + path) + '</loc></url>',
)
await writeFile(
  'dist/sitemap.xml',
  `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
${locations.join('\n')}
</urlset>
`,
)
await writeFile('dist/robots.txt', 'User-agent: *\nAllow: /\n\nSitemap: ' + site + 'sitemap.xml\n')
await writeFile('dist/.nojekyll', '')
const libraries = [
  'react',
  'react-dom',
  'scheduler',
  'lucide-react',
  '@fontsource-variable/geist',
  '@fontsource-variable/caveat',
  '@fontsource-variable/lora',
]
const licenses = await Promise.all(
  libraries.map(
    async (name) => name + '\n\n' + (await readFile('node_modules/' + name + '/LICENSE', 'utf8')),
  ),
)
await writeFile('dist/third-party-licenses.txt', licenses.join('\n\n--------\n\n'))
console.log('Prerendered ' + Object.keys(pages).length + ' pages, sitemap and robots.txt.')

// Only publish generated pages and bundles. Keep verification files, the 404 page and media intact.
for (const file of [
  'assets',
  ...Object.values(pages).map((p) => p.path || 'index.html'),
  'robots.txt',
  'sitemap.xml',
  'third-party-licenses.txt',
]) {
  await cp('dist/' + file, '../docs/' + file, { recursive: true })
}
