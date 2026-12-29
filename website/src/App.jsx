import { Conversation, Keycap, FooterMark } from './ClosingArt'
import Security from './Security'
import { useStory } from './useStory'
import { useEffect, useRef, useState } from 'react'
import Notebook from './Notebook'
import { useMotion } from './Motion'
import {
  ArrowDownToLine,
  ArrowRight,
  ArrowUp,
  ArrowUpRight,
  Check,
  ChevronDown,
  Download,
  Expand,
  FileText,
  FolderSync,
  Github,
  KeyRound,
  Menu,
  Moon,
  Play,
  Info,
  Smartphone,
  Sun,
  Terminal,
  X,
  Puzzle,
  BookOpen,
  Command,
} from 'lucide-react'
import { github, questions, release, systems, version } from './content'

function useSystem() {
  const [system, set] = useState(null)
  useEffect(() => {
    const name = navigator.userAgentData?.platform || navigator.userAgent
    if (/Android/i.test(name)) set('android')
    else if (/iPhone|iPad|iPod/i.test(name)) set(null)
    else if (/Windows|Win32/i.test(name)) set('windows')
    else if (/Linux|X11/i.test(name)) set('linux')
    else if (/Mac/i.test(name)) set('macos')
  }, [])
  return system
}
function Brand() {
  return (
    <a className="brand" href="./" aria-label="Notiq home">
      <img src="./logo.png" alt="" width="38" height="38" />
      Notiq
    </a>
  )
}
function useDismiss(open, set, area, toggle) {
  useEffect(() => {
    if (!open) return
    function outside(e) {
      if (!area.current?.contains(e.target)) set(false)
    }
    function key(e) {
      if (e.key === 'Escape') {
        set(false)
        toggle.current?.focus()
      }
    }
    document.addEventListener('pointerdown', outside)
    document.addEventListener('focusin', outside)
    document.addEventListener('keydown', key)
    return () => {
      document.removeEventListener('pointerdown', outside)
      document.removeEventListener('focusin', outside)
      document.removeEventListener('keydown', key)
    }
  }, [open, set, area, toggle])
}
function Header({ page }) {
  const [dark, setDark] = useState(false)
  const [menu, setMenu] = useState(false)
  const area = useRef(null),
    toggle = useRef(null)
  useDismiss(menu, setMenu, area, toggle)
  useEffect(() => {
    const update = () => setDark(document.documentElement.dataset.theme === 'dark')
    update()
    const media = window.matchMedia('(min-width: 861px)')
    const close = () => setMenu(false)
    media.addEventListener('change', close)
    return () => media.removeEventListener('change', close)
  }, [])
  function changeTheme() {
    const next = dark ? 'light' : 'dark'
    document.documentElement.dataset.theme = next
    document.querySelector('meta[name="theme-color"]').content = dark ? '#faf9f6' : '#18181b'
    try {
      localStorage.setItem('notiq-site-theme', next)
    } catch {}
    setDark(!dark)
  }
  const home = page === 'home' ? '' : './'
  const links = (
    <>
      <a href={home + '#features'}>Features</a>
      <a href={home + '#security'}>Security</a>
      <a href={home + '#faq'}>FAQ</a>
      <a href="guide.html" aria-current={page === 'guide' ? 'page' : undefined}>
        Guide <ArrowUpRight size={14} />
      </a>
    </>
  )
  return (
    <header
      className="top"
      ref={area}
      onClick={(e) => {
        if (e.target.closest('a')) setMenu(false)
      }}
    >
      <div className="wrap bar">
        <Brand />
        <nav className="main-nav" aria-label="Main">
          {links}
        </nav>
        <div className="tools">
          <a
            className="icon-link repo"
            href={github}
            aria-label="Notiq on GitHub"
            title="Source on GitHub"
          >
            <Github size={21} />
          </a>
          <button
            className="icon-link"
            onClick={changeTheme}
            aria-label={dark ? 'Use light theme' : 'Use dark theme'}
            title={dark ? 'Light theme' : 'Dark theme'}
          >
            {dark ? <Sun size={20} /> : <Moon size={19} />}
          </button>
          <a href={home + '#download'} className="btn header-download">
            <Download size={16} /> Download
          </a>
          <button
            ref={toggle}
            aria-label={menu ? 'Close menu' : 'Open menu'}
            aria-controls="mobile-nav"
            aria-expanded={menu}
            className="icon-link hamburger"
            onClick={() => setMenu(!menu)}
          >
            {menu ? <X /> : <Menu />}
          </button>
        </div>
      </div>
      <nav id="mobile-nav" className="mobile-nav" hidden={!menu} aria-label="Mobile">
        {links}
        <a href={github}>
          GitHub <ArrowUpRight size={16} />
        </a>
      </nav>
    </header>
  )
}
function PlatformIcon({ id, size = 21 }) {
  if (id === 'windows')
    return (
      <svg aria-hidden="true" width={size} height={size} viewBox="0 0 20 20" fill="currentColor">
        <path d="M1 2.9 8.5 1.85v7.6H1zm8.6-1.2L19 .4v9.05H9.6zM1 10.55h7.5v7.6L1 17.1zm8.6 0H19v9.05l-9.4-1.3z" />
      </svg>
    )
  if (id === 'android') return <Smartphone size={size} />
  if (id === 'linux') return <Terminal size={size} />
  if (id === 'macos') return <Command size={size} />
  return <Download size={size} />
}

function DownloadAction({ system }) {
  const [open, setOpen] = useState(false)
  const [up, setUp] = useState(false)
  const area = useRef(null),
    toggle = useRef(null)
  useDismiss(open, setOpen, area, toggle)
  const current = systems[system]
  const direct = current?.files[0]
  return (
    <div className="dl-group" ref={area}>
      <div className="split">
        <a className="btn main-dl" href={direct?.[2] || '#download'}>
          <PlatformIcon id={system} size={19} />
          {direct ? 'Download for ' + current.name : 'Download Notiq'}
        </a>
        <button
          ref={toggle}
          onClick={() => {
            const box = toggle.current.getBoundingClientRect()
            setUp(innerHeight - box.bottom < 260 && box.top > 330)
            setOpen(!open)
          }}
          aria-label="More download options"
          aria-controls="builds"
          aria-expanded={open}
        >
          <ChevronDown size={17} />
        </button>
      </div>
      <div
        className={up ? 'builds open-up' : 'builds'}
        hidden={!open}
        id="builds"
        onClick={(e) => {
          if (e.target.closest('a')) setOpen(false)
        }}
      >
        {Object.entries(systems).map(([id, os]) => (
          <a href={os.files[0]?.[2] || github + '#build-from-source'} key={id}>
            <PlatformIcon id={id} size={18} /> {os.name} <small>{os.files[0]?.[1] || 'Source'}</small>
          </a>
        ))}
        <a className="all-builds" href="#download">
          All download options <ArrowRight size={15} />
        </a>
      </div>
    </div>
  )
}

const chapters = [
  {
    id: 'servers',
    short: 'SSH & SFTP',
    label: 'Servers',
    Icon: Terminal,
    tint: 'lilac',
    title: 'A server is running out of space.',
    intro:
      'Open the saved server in Notiq. Check the disk chart, then start an SSH session to see which logs are growing. Browse the same files over SFTP.',
    facts: [
      'Live monitoring for Linux hosts',
      'Saved SSH tunnels and remote file editing',
      'Optional PowerShell and VS Code integration on Windows',
    ],
    guide: 'terminal-files',
    action: 'SSH guide',
    next: 'Use a saved key',
    image: 'servers',
    alt: 'Notiq server entry showing a sample connection and live CPU, memory and disk charts',
  },
  {
    id: 'vault',
    short: 'Password vault',
    label: 'Vault',
    Icon: KeyRound,
    tint: 'honey',
    title: 'The server asks for a key.',
    intro:
      'Use the SSH key saved with that connection. Your encrypted vault keeps it alongside passwords and two-step codes, so you can sign in without hunting through files.',
    facts: [
      'Offline access to logins, TOTP codes and secure notes',
      'CSV imports with a preview and duplicate checks',
      'Automatic locking and clipboard clearing',
    ],
    guide: 'vault',
    action: 'Vault guide',
    next: 'Document the fix',
    image: 'vault',
    alt: 'Encrypted vault with folders, tags and a sample saved login',
  },
  {
    id: 'notes',
    short: 'Markdown notes',
    label: 'Notes',
    Icon: FileText,
    tint: 'lime',
    title: 'Save the fix for next time.',
    intro:
      'Write down how you got the logs under control in a Markdown runbook. Link the server to the note. Next time the disk fills up, you can reconnect from the instructions.',
    facts: [
      'Source, split and preview modes for local .md files',
      'Tables, Mermaid diagrams, LaTeX and wiki links',
      'A built-in whiteboard and terminal beside your notes',
    ],
    guide: 'editor',
    action: 'Notes guide',
    image: 'editor',
    alt: 'Markdown notes with source and rendered preview side by side',
  },
]

function Illustration({ choose }) {
  return (
    <div className="illustration">
      <div className="art">
        <Notebook />
        <svg className="ink" aria-hidden="true" viewBox="0 0 600 560" fill="none">
          <path d="M52 134 C37 183 67 223 129 226 m-14 -12 16 12 -18 9" />
          <path d="M50 350 Q44 295 140 294 m-14 -9 16 9 -14 11" />
          <path d="M540 438 Q577 405 537 347 m-2 18 1 -20 18 9" />
        </svg>
        {chapters.map(({ id, tint, short }) => (
          <a
            key={id}
            href={'#' + id}
            onClick={(event) => {
              event.preventDefault()
              choose(id, false)
            }}
            className={'written ' + tint}
          >
            {short}
          </a>
        ))}
      </div>
    </div>
  )
}

function Hero({ system, view, choose }) {
  return (
    <section className="hero wrap">
      <div className="pitch">
        <a href={release} className="release">
          <span className="released" />v{version} <span className="v-line" /> What's new{' '}
          <ArrowUpRight size={14} />
        </a>
        <h1>
          Your servers, <br />
          secrets &amp; notes. <br />
          <em>All in one place.</em>
        </h1>
        <p className="lead">
          Notiq combines an SSH client, an encrypted password vault and a Markdown editor in one
          local-first desktop app.
        </p>
        <div className="actions">
          <DownloadAction system={system} />
          <a
            id="demo"
            className="btn secondary demo"
            href="./notiq-demo.mp4"
            onClick={(e) => {
              e.preventDefault()
              view('demo')
            }}
          >
            <span className="play">
              <Play size={10} strokeWidth={2.5} fill="currentColor" />
            </span>
            Watch demo
          </a>
        </div>
        <p className="fineprint">
          <span>Free &amp; open source</span>
          <span>No account</span>
          <span>No telemetry</span>
        </p>
      </div>
      <Illustration choose={choose} />
    </section>
  )
}

function Viewer({ modal, close }) {
  const el = useRef(null)
  const video = modal === 'demo'
  const item = chapters.find((c) => c.id === modal)
  useEffect(() => {
    const dialog = el.current
    if (!modal) return
    dialog.showModal()
    const saved = document.body.style.overflow
    document.body.style.overflow = 'hidden'
    return () => {
      dialog.close()
      document.body.style.overflow = saved
    }
  }, [modal])
  return (
    <dialog
      className="viewer"
      ref={el}
      aria-labelledby="viewer-name"
      onCancel={close}
      onClick={(e) => {
        if (e.target === el.current) close()
      }}
    >
      <div className="media">
        <div>
          <strong id="viewer-name">{video ? 'Notiq in 32 seconds' : item?.short}</strong>
          <button aria-label="Close viewer" onClick={close} className="icon-link">
            <X size={21} />
          </button>
        </div>
        {video && (
          <video
            controls
            autoPlay
            playsInline
            muted
            poster="./notiq-demo.jpg"
            src="./notiq-demo.mp4"
            aria-label="Silent screen recording of saving a server, opening its shell and files, and checking server health"
          />
        )}
        {item && <img src={'./shots/' + item.image + '.webp'} alt={item.alt} />}
      </div>
    </dialog>
  )
}
function Tour({ active, choose, view, track, flow }) {
  const tabs = useRef([])
  function switchTab(e, i) {
    const target = { ArrowRight: (i + 1) % 3, ArrowLeft: (i + 2) % 3, Home: 0, End: 2 }[e.key]
    if (target === undefined) return
    e.preventDefault()
    choose(chapters[target].id)
    tabs.current[target].focus()
  }
  return (
    <section className="tour" id="features" aria-labelledby="tour-title">
      <div className="wrap">
        <div ref={track} className="story-track">
          <div className="story-stage">
            <div className="tour-head">
              <h2 id="tour-title">Inside Notiq</h2>
              <div role="tablist" aria-label="Explore Notiq tools" className="tabs">
                {chapters.map(({ id, short, Icon, tint, label }, i) => (
                  <button
                    role="tab"
                    className={tint}
                    key={id}
                    aria-selected={active === id}
                    id={'tab-' + id}
                    aria-controls={id}
                    tabIndex={active === id ? 0 : -1}
                    ref={(e) => {
                      tabs.current[i] = e
                    }}
                    onKeyDown={(e) => switchTab(e, i)}
                    onClick={() => choose(id)}
                  >
                    <Icon size={17} />
                    <span className="long">{short}</span>
                    <span className="short">{label}</span>
                  </button>
                ))}
              </div>
            </div>
            <div className="story-deck">
              {chapters.map(
                ({ id, short, tint, title, intro, image, guide, action, next, alt, facts }, i) => (
                  <article
                    key={id}
                    className={'step ' + tint}
                    role="tabpanel"
                    aria-labelledby={'tab-' + id}
                    id={id}
                    hidden={!flow && active !== id}
                    inert={!flow && active !== id}
                    data-current={active === id}
                  >
                    <div className="step-info">
                      <div className="eyebrow">
                        0{i + 1} / {short}
                      </div>
                      <h3>{title}</h3>
                      <p>{intro}</p>
                      <ul>
                        {facts.map((f) => (
                          <li key={f}>
                            <Check size={17} />
                            {f}
                          </li>
                        ))}
                      </ul>
                      <div className="step-actions">
                        {next ? (
                          <button
                            className="text-link advance"
                            onClick={() => {
                              choose(chapters[i + 1].id)
                              tabs.current[i + 1].focus({ preventScroll: true })
                            }}
                          >
                            {next}
                            <ArrowRight size={16} />
                          </button>
                        ) : (
                          <a className="text-link" href="#download">
                            Get Notiq
                            <Download size={16} />
                          </a>
                        )}
                        <a className="text-link" href={'./guide.html#' + guide}>
                          {action}
                          <ArrowUpRight size={15} />
                        </a>
                      </div>
                    </div>
                    <button
                      onClick={() => view(id)}
                      aria-label={'Enlarge ' + short + ' screenshot'}
                      className="shot"
                    >
                      <img
                        src={'./shots/' + image + '.webp'}
                        width="1600"
                        height={i === 0 ? 1002 : 1000}
                        alt={alt}
                        loading="eager"
                      />
                      <span className="enlarge">
                        <Expand size={18} />
                      </span>
                    </button>
                  </article>
                ),
              )}
            </div>
          </div>
        </div>
        <div className="extras">
          {[
            [
              FolderSync,
              'sync',
              'Optional sync',
              'Use your Google Drive to sync an encrypted copy of your vault between PCs.',
            ],
            [
              Smartphone,
              'phone',
              'Android companion',
              'Look up synced credentials, copy codes and autofill logins on your phone.',
            ],
            [
              Puzzle,
              'autofill',
              'Browser autofill',
              'Approve fills and saves in Notiq for Chrome, Edge, Brave and Firefox.',
            ],
          ].map(([Icon, id, title, copy]) => (
            <a key={id} id={id} href={'./guide.html#' + id}>
              <Icon size={24} />
              <h3>
                {title} <ArrowUpRight size={17} />
              </h3>
              <p>{copy}</p>
            </a>
          ))}
        </div>
      </div>
    </section>
  )
}

function Questions() {
  return (
    <section id="faq" aria-labelledby="faq-title" className="wrap faq grid-two">
      <div className="question-intro">
        <div className="eyebrow">FAQ</div>
        <h2 id="faq-title">
          Common <br />
          <em>questions.</em>
        </h2>
        <a className="text-link" href="guide.html">
          <BookOpen size={18} /> Browse the guide <ArrowUpRight size={16} />
        </a>
        <Conversation />
      </div>
      <div className="faq-list">
        {questions.map(([q, a]) => (
          <details className="faq-item" key={q}>
            <summary>
              {q}
              <span className="toggle-answer" aria-hidden="true" />
            </summary>
            <p>{a}</p>
          </details>
        ))}
      </div>
    </section>
  )
}

function Downloads({ system }) {
  return (
    <section className="download" id="download" aria-labelledby="get-title">
      <div className="wrap">
        <div className="dl-title">
          <div>
            <h2 id="get-title">
              Get{' '}
              <em>
                Notiq.
                <svg viewBox="0 0 168 18" fill="none" aria-hidden="true">
                  <path
                    d="M4 14Q69 -1 164 7Q127 5 77 15"
                    pathLength="1"
                    stroke="currentColor"
                    strokeWidth="3.5"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                  />
                </svg>
              </em>
            </h2>
            <p>Free and open source. Choose your platform.</p>
          </div>
          <a className="release" href={github + '/releases/latest'}>
            <span className="released" />v{version}
            <span className="v-line" /> GitHub releases <ArrowUpRight size={15} />
          </a>
        </div>
        <div className="platforms">
          {Object.entries(systems).map(([id, os]) => (
            <article key={id} className={'platform ' + id} data-current={system === id}>
              <div className="os-icon">
                <Keycap id={id}>
                  <PlatformIcon size={28} id={id} />
                </Keycap>
                {system === id && (
                  <span>
                    <Check size={13} />
                    Your system
                  </span>
                )}
              </div>
              <div className="os-name">
                <h3>{os.name}</h3>
                <p>{os.detail}</p>
              </div>
              <div className="files">
                {os.files.map(([name, fmt, url], i) => (
                  <a href={url} title={name} key={fmt} aria-label={'Download ' + name + ' ' + fmt}>
                    {i === 0 && 'Download '}
                    {fmt}
                    <ArrowDownToLine size={16} />
                  </a>
                ))}
                {id === 'macos' && (
                  <>
                    <a href={github + '#build-from-source'}>
                      Build instructions <ArrowUpRight size={16} />
                    </a>
                    <a href={github}>
                      Source code <ArrowUpRight size={15} />
                    </a>
                  </>
                )}
                {id === 'android' && (
                  <a href="./guide.html#phone">
                    Setup guide <ArrowUpRight size={15} />
                  </a>
                )}
              </div>
            </article>
          ))}
        </div>
        <div className="installer-note">
          <Info size={17} />
          <p>
            Windows installers are unsigned, so SmartScreen may show a warning. The Android companion
            requires Vault Sync.
          </p>
        </div>
      </div>
    </section>
  )
}

function Footer({ page }) {
  const home = page === 'home' ? '' : './'
  const groups = [
    [
      'Product',
      [
        ['Features', home + '#features'],
        ['Security', home + '#security'],
        ['Download', home + '#download'],
      ],
    ],
    [
      'Resources',
      [
        ['Guide', './guide.html'],
        ['FAQ', home + '#faq'],
        ['Report an issue', github + '/issues'],
      ],
    ],
    [
      'Project',
      [
        ['GitHub', github],
        ['Releases', github + '/releases'],
        ['MIT License', github + '/blob/main/LICENSE'],
      ],
    ],
  ]
  return (
    <footer className="site-end">
      <div className="wrap">
        <div className="foot-grid">
          <div className="signature">
            <Brand />
            <p>
              Your servers, secrets and notes.
              <br />
              All in one place.
            </p>
            <FooterMark />
          </div>
          <nav aria-label="Footer">
            {groups.map(([label, links]) => (
              <div key={label}>
                <h3>{label}</h3>
                {links.map(([name, url]) => (
                  <a key={name} href={url}>
                    {name}
                    {url.startsWith('https:') && <ArrowUpRight size={14} />}
                  </a>
                ))}
              </div>
            ))}
          </nav>
          <a className="back-up" href="#main" aria-label="Back to top" title="Back to top">
            <ArrowUp size={22} />
          </a>
        </div>
        <div className="bottom">
          <span>
            Made by <strong>TrexoLab</strong>
          </span>
          <div>
            <a href="./privacy.html">Privacy policy</a>
            <a href="./extension-privacy.html">Extension privacy</a>
          </div>
        </div>
      </div>
    </footer>
  )
}
function Home() {
  const system = useSystem()
  const story = useStory(chapters)
  const [modal, view] = useState(null)
  return (
    <main id="main">
      <Hero system={system} view={view} choose={story.choose} />
      <Tour {...story} view={view} />
      <Security />
      <Questions />
      <Downloads system={system} />
      <Viewer modal={modal} close={() => view(null)} />
    </main>
  )
}
export default function App({ page, doc }) {
  useMotion()
  useEffect(() => {
    if (page !== 'home' && location.hash) {
      document.getElementById(location.hash.slice(1))?.scrollIntoView({ behavior: 'instant' })
    }
  }, [page])
  return (
    <>
      <a href="#main" className="skip">
        Skip to content
      </a>
      <Header page={page} />
      {page === 'home' ? (
        <Home />
      ) : (
        <main id="main" className="document" dangerouslySetInnerHTML={{ __html: doc }} />
      )}
      <Footer page={page} />
    </>
  )
}
