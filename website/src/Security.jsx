import { useEffect, useRef, useState } from 'react'
import { ArrowRight, ShieldCheck, FileLock2, HardDrive, KeyRound } from 'lucide-react'
import VaultArt from './VaultArt'

const scenes = [
  [
    FileLock2,
    'Encrypt your secrets',
    'Notiq derives a key from your master password with Argon2id. XChaCha20-Poly1305 encrypts your vault contents.',
    'A scan turns sample passwords, SSH keys and private notes into unreadable data.',
  ],
  [
    HardDrive,
    'Lock the vault locally',
    'One encrypted file holds your vault on this device. It works offline. Regular Markdown files stay separate, and sync is optional.',
    'The vault door closes and the dial locks. A shield confirms the file is protected.',
  ],
  [
    KeyRound,
    'Keep a recovery key',
    'Save the recovery key shown at setup somewhere safe and offline. If you lose both it and your master password, the vault cannot be recovered.',
    'A gold recovery key is kept separate from the locked vault.',
  ],
]
export default function Security() {
  const [step, setStep] = useState(0)
  const rail = useRef(null),
    jump = useRef(null)
  useEffect(() => {
    const section = rail.current,
      stage = section.firstElementChild,
      header = document.querySelector('.top')
    const reduce = matchMedia('(prefers-reduced-motion: reduce)')
    let offset,
      span,
      frame = 0,
      pin
    function sync() {
      frame = 0
      if (!pin) return
      const progress = (offset - section.getBoundingClientRect().top) / span
      setStep(Math.min(2, Math.max(0, Math.round(progress))))
    }
    function request() {
      if (!frame) frame = requestAnimationFrame(sync)
    }
    function measure() {
      const room = innerHeight - header.offsetHeight
      const height = stage.offsetHeight
      pin = !reduce.matches && height + 24 <= room
      offset = header.offsetHeight + Math.max(12, (room - height) / 2)
      span = Math.min(640, Math.round(room * 0.69))
      section.style.setProperty('--vault-top', offset + 'px')
      section.style.setProperty('--vault-travel', pin ? span * 2 + 'px' : '0px')
      section.classList.toggle('pinned', pin)
      request()
    }
    jump.current = (i) => {
      setStep(i)
      if (pin)
        window.scrollBy({
          top: section.getBoundingClientRect().top - offset + i * span,
          behavior: 'instant',
        })
      else if (stage.getBoundingClientRect().top < header.offsetHeight)
        stage.scrollIntoView({ behavior: reduce.matches ? 'instant' : 'smooth' })
    }
    section.classList.add('enhanced')
    measure()
    const resize = new ResizeObserver(measure)
    resize.observe(stage)
    const observer = new IntersectionObserver(([entry]) =>
      section.classList.toggle('awake', entry.isIntersecting),
    )
    observer.observe(section)
    addEventListener('scroll', request, { passive: true })
    addEventListener('resize', measure)
    reduce.addEventListener('change', measure)
    return () => {
      resize.disconnect()
      observer.disconnect()
      cancelAnimationFrame(frame)
      removeEventListener('scroll', request)
      removeEventListener('resize', measure)
      reduce.removeEventListener('change', measure)
    }
  }, [])
  return (
    <section className="security" id="security" aria-labelledby="vault-title">
      <div ref={rail} className="safe-track" data-scene={step}>
        <div className="wrap safe-stage">
          <div className="safe-title">
            <div className="eyebrow">
              <ShieldCheck size={17} />
              Security
            </div>
            <h2 id="vault-title">
              Your vault lives <br />
              on <em>your device.</em>
            </h2>
          </div>
          <div className="safe-visual">
            <VaultArt label={scenes[step][3]} />
            <div className="safe-caption" aria-hidden="true">
              <span />
              {['Encrypting data', 'Vault locked', 'Recovery key'][step]}
            </div>
          </div>
          <div className="security-list" role="group" aria-label="Explore vault security">
            {scenes.map(([Icon, title, copy], i) => (
              <div key={title}>
                <button
                  type="button"
                  className="safe-choice"
                  aria-pressed={i === step}
                  onClick={() => jump.current(i)}
                >
                  <span>
                    <Icon size={21} />
                  </span>
                  <strong>{title}</strong>
                </button>
                <p>{copy}</p>
              </div>
            ))}
          </div>
          <div className="safe-foot">
            <a className="text-link" href="./privacy.html">
              Read the privacy policy <ArrowRight size={16} />
            </a>
            <small>MIT licensed · No independent security audit yet</small>
          </div>
        </div>
      </div>
    </section>
  )
}
