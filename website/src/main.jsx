import { createRoot, hydrateRoot } from 'react-dom/client'
import App from './App'
import { pages } from './content'
import './site.css'
import './motion.css'
import './story.css'
import './security.css'
import './closing.css'

const path = location.pathname.split('/').pop()
const page = Object.keys(pages).find((key) => pages[key].path === path) || 'home'
const root = document.getElementById('root')
const built = root.firstElementChild !== null
let doc = null
if (page !== 'home') {
  if (built) doc = document.getElementById('main').innerHTML
  else if (import.meta.env.DEV) {
    const docs = import.meta.glob('./docs/*.html', { query: '?raw', import: 'default' })
    doc = await docs['./docs/' + page + '.html']()
  }
}
const ui = <App page={page} doc={doc} />
if (built) hydrateRoot(root, ui)
else {
  root.replaceChildren()
  document.title = pages[page].title
  createRoot(root).render(ui)
}
