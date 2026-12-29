import { useEffect } from 'react'

export function useMotion() {
  useEffect(() => {
    if (!('IntersectionObserver' in window) || !Element.prototype.animate) return
    const preference = matchMedia('(prefers-reduced-motion: reduce)')
    const art = document.querySelector('.art')
    const visibility = new IntersectionObserver((entries) => {
      for (const { target, isIntersecting } of entries) {
        if (target === art) target.classList.toggle('out-of-view', !isIntersecting)
        else target.classList.toggle('in-frame', isIntersecting)
      }
    })
    if (art) visibility.observe(art)
    document
      .querySelectorAll('.question-intro,.dl-title,.platform,.signature')
      .forEach((el) => visibility.observe(el))
    const animations = new Set()
    const observer = new IntersectionObserver(
      (entries) => {
        let order = 0
        for (const { target, isIntersecting, boundingClientRect } of entries) {
          if (!isIntersecting) continue
          observer.unobserve(target)
          if (boundingClientRect.top < 0 || target.matches(':focus-within')) continue
          const shot = target.matches('.step')
          const motion = target.animate(
            [
              { opacity: 0, translate: '0 ' + (shot ? 32 : 20) + 'px' },
              { opacity: 1, translate: '0 0' },
            ],
            {
              duration: shot ? 730 : 560,
              delay: Math.min(order++, 3) * 65,
              easing: 'cubic-bezier(.19,1,.28,1)',
              fill: 'backwards',
            },
          )
          animations.add(motion)
          motion.onfinish = () => animations.delete(motion)
        }
      },
      { rootMargin: '0px 0px -4% 0px' },
    )
    const stop = () => {
      observer.disconnect()
      for (const animation of animations) animation.cancel()
      animations.clear()
    }
    function start() {
      stop()
      if (preference.matches) return
      const targets = document.querySelectorAll(
        '.tour-head, .step:not([hidden]), .extras a, .security .safe-title, .security-list > div, .question-intro, .faq-list details, .dl-title, .platforms article, .installer-note, .signature, .foot-grid nav > div, .back-up, .bottom, .g-chapter, .doc h2',
      )
      for (const target of targets) {
        if (target.getBoundingClientRect().top > innerHeight * 0.83) observer.observe(target)
      }
    }
    start()
    preference.addEventListener('change', start)
    return () => {
      stop()
      visibility.disconnect()
      preference.removeEventListener('change', start)
    }
  }, [])
}
