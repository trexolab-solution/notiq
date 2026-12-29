import { renderToString } from 'react-dom/server'
import App from './App'

export function render(page, doc) {
  return renderToString(<App page={page} doc={doc} />)
}
