import { useEffect, useRef, useState } from 'react'

export function useStory(chapters) {
  const [active, setActive] = useState(chapters[0].id)
  const [flow, setFlow] = useState(false)
  const track = useRef(null)
  const jump = useRef(null)
  useEffect(() => {
    const rail = track.current
    const stage = rail.querySelector('.story-stage')
    const header = document.querySelector('.top')
    const head = stage.querySelector('.tour-head')
    const panels = [...rail.querySelectorAll('.step')]
    const preference = matchMedia('(prefers-reduced-motion: reduce)')
    const ids = chapters.map((chapter) => chapter.id)
    let mode,
      top,
      span,
      frame = 0
    function update() {
      frame = 0
      if (mode === 'manual') return
      let index = 0
      if (mode === 'pin') {
        const progress = (top - rail.getBoundingClientRect().top) / span
        index = Math.max(0, Math.min(ids.length - 1, Math.round(progress)))
        rail.style.setProperty('--read', Math.max(0, Math.min(1, progress / (ids.length - 1))))
      } else {
        const focus = top + head.offsetHeight + (innerHeight - top - head.offsetHeight) * 0.46
        panels.forEach((el, i) => {
          if (el.getBoundingClientRect().top <= focus) index = i
        })
      }
      setActive(ids[index])
    }
    function schedule() {
      if (!frame) frame = requestAnimationFrame(update)
    }
    function measure() {
      const bar = header.offsetHeight
      const available = innerHeight - bar
      const height =
        head.offsetHeight +
        Math.max(...panels.map((p) => p.offsetHeight)) +
        parseFloat(getComputedStyle(stage).rowGap)
      mode = preference.matches ? 'manual' : height + 28 <= available ? 'pin' : 'flow'
      top = mode === 'pin' ? bar + Math.round((available - height) / 2) : bar
      span = Math.round(Math.max(330, Math.min(720, available * 0.74)))
      rail.dataset.mode = mode
      rail.style.setProperty('--pin-top', top + 'px')
      rail.style.setProperty('--distance', (ids.length - 1) * span + 'px')
      setFlow(mode === 'flow')
      schedule()
    }
    function go(id, fromTab = false) {
      const index = ids.indexOf(id)
      if (index < 0) return
      if (fromTab || mode === 'manual') setActive(id)
      if (mode === 'manual') {
        document.getElementById('features').scrollIntoView({ behavior: 'instant' })
        return
      }
      const y =
        mode === 'pin'
          ? rail.getBoundingClientRect().top - top + index * span
          : panels[index].getBoundingClientRect().top - top - head.offsetHeight - 12
      // While pinned the viewport is visually still. Skip intermediate chapters on direct selection.
      window.scrollBy({ top: y, behavior: fromTab && mode === 'pin' ? 'instant' : 'smooth' })
    }
    function hashChange() {
      const id = location.hash.slice(1)
      if (ids.includes(id)) go(id)
      else if (id) document.getElementById(id)?.scrollIntoView()
    }
    rail.dataset.mode = 'pin'
    measure()
    jump.current = go
    hashChange()
    const resize = new ResizeObserver(measure)
    for (const el of [header, head, ...panels]) resize.observe(el)
    window.addEventListener('scroll', schedule, { passive: true })
    window.addEventListener('resize', measure)
    window.addEventListener('hashchange', hashChange)
    preference.addEventListener('change', measure)
    return () => {
      cancelAnimationFrame(frame)
      resize.disconnect()
      window.removeEventListener('scroll', schedule)
      window.removeEventListener('resize', measure)
      window.removeEventListener('hashchange', hashChange)
      preference.removeEventListener('change', measure)
    }
  }, [chapters])
  function choose(id, fromTab = true) {
    history.replaceState(null, '', '#' + id)
    jump.current?.(id, fromTab)
  }
  return { active, choose, track, flow }
}
