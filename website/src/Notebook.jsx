// All coordinates are in the same 1056-unit isometric drawing.
const cover =
  'M131 116 534 18 C605 0 668 10 719 56 L970 279 C1020 324 1005 365 924 384 L482 490 C405 510 341 503 292 454 L87 252 C32 198 47 137 131 116Z'
const rim =
  'M55 191 1000 322 1000 368 C1000 397 973 420 924 432 L482 539 C405 559 341 552 292 503 L87 301 Q55 270 55 239Z'
const page =
  'M110 352 572 204 Q633 187 674 226 L932 442 Q976 476 909 494 L410 606 Q352 619 309 584 L94 400 Q58 370 110 352Z'
const edge = 'M81 377 948 465 947 519 Q947 539 909 549 L410 666 Q350 679 309 644 L93 458 Q79 446 81 427Z'
const line = 'M81 377 Q79 390 94 400 L309 584 Q352 619 410 606 L909 494 Q947 484 948 465'
const n =
  'M308 202 C269 143 353 100 417 130 C497 62 619 64 677 129 L766 229 C805 275 707 338 672 298 L590 199 C553 158 496 179 470 205 L551 312 C588 367 466 415 425 361Z'
const fold =
  'M707 230 Q746 223 754 215 L766 229 C805 275 707 338 672 298 Q684 296 679 268 Q672 238 707 230Z'
const colors = {
  violet: ['#ead7ff', '#c292ed', '#ab79d9', '#80529e'],
  gold: ['#fff0a5', '#ffd051', '#fcbd32', '#c17c19'],
  green: ['#eff9c6', '#cce390', '#adca6c', '#789347'],
}
function Gradient({ id, values, vertical = false }) {
  return (
    <linearGradient id={id} x2="100%" y2={vertical ? '85%' : '0%'}>
      {values.map((c, i) => (
        <stop key={i} offset={i / (values.length - 1)} stopColor={c} />
      ))}
    </linearGradient>
  )
}
function Definitions() {
  return (
    <defs>
      <Gradient
        id="graphite"
        vertical
        values={['#645859', '#423e44', '#34333c', '#2c2b34', '#1c1c23']}
      />
      <Gradient
        id="rim"
        values={['#3a302c', '#252229', '#443935', '#19181b', '#121216', '#15151a', '#2f3036']}
      />
      <Gradient id="leather" values={['#ffdaac', '#a5958b', '#53525e', '#373641', '#85838f']} />
      <Gradient id="ivory" vertical values={['#fffaf0', '#f5e8d7', '#f5ebdf', '#fffaf5']} />
      <Gradient
        id="edges"
        values={['#fff4e1', '#d7b995', '#fae7d2', '#d8c7b4', '#e2d0be', '#f5e8db', '#dfcebe', '#f8efe8']}
      />
      <Gradient id="pearl" vertical values={['#fffefa', '#fff7ed', '#f4ebe5', '#ecdfd9']} />
      <Gradient id="bevel" values={['#e4c5a7', '#977d70', '#c7ad9c', '#ebdccd', '#9c8478']} />
      <Gradient id="turn" vertical values={['#d2b0ff', '#a670ed', '#7547ba']} />
      {Object.entries(colors).map(([id, values]) => (
        <Gradient key={id} id={'tab-' + id + '-paint'} values={values} vertical />
      ))}
      <filter id="contact" x="-25%" y="-30%" width="150%" height="170%">
        <feDropShadow dx="0" dy="20" stdDeviation="17" floodColor="#392413" floodOpacity=".38" />
      </filter>
      <filter id="logo-depth" x="-20%" y="-20%" width="140%" height="150%">
        <feDropShadow dx="3" dy="12" stdDeviation="8" floodColor="#09080a" floodOpacity=".72" />
      </filter>
      <clipPath id="face">
        <path d={cover} />
      </clipPath>
      <linearGradient id="glint" gradientUnits="userSpaceOnUse" x1="-434" y1="0" x2="-236" y2="-101">
        <stop stopColor="white" stopOpacity="0" />
        <stop offset=".52" stopColor="#fff1dc" stopOpacity=".14" />
        <stop offset="1" stopColor="white" stopOpacity="0" />
      </linearGradient>
    </defs>
  )
}
function Cover({ front }) {
  return (
    <>
      <path d={rim} fill="url(#rim)" />
      <path d={cover} fill="url(#graphite)" stroke="url(#leather)" strokeWidth="4" />
      <path
        d="M86 249 L292 452 C341 501 405 508 482 488 L924 382"
        fill="none"
        stroke="#fff2df"
        opacity=".15"
        strokeWidth="4"
      />
      {front && (
        <>
          <g filter="url(#logo-depth)">
            <path d={n} transform="translate(0 19)" fill="url(#bevel)" />
            <path d={fold} transform="translate(0 19)" fill="#67439d" />
            <path d={n} fill="url(#pearl)" />
            <path d={fold} fill="url(#turn)" />
          </g>
          <g clipPath="url(#face)">
            <path className="shine" d="M-450 -30H-200L100 560H-150Z" fill="url(#glint)" />
          </g>
        </>
      )}
    </>
  )
}
function IndexTab({ i }) {
  const name = Object.keys(colors)[i]
  const shape = 'M116 410 256 383 341 475 182 516 Q143 526 119 503 L79 464 Q47 423 116 410Z'
  return (
    <g transform={['', 'translate(30 20)', 'translate(55 42)'][i]}>
      <g className="index-tab">
        <path d={shape} transform="translate(0 19)" fill={colors[name][3]} />
        <path d={shape} fill={'url(#tab-' + name + '-paint)'} stroke={colors[name][0]} strokeWidth="3" />
        <g stroke="#26242c" strokeWidth="10" strokeLinecap="round" strokeLinejoin="round" fill="none">
          {i === 0 ? (
            <>
              <path d="M132 444 153 460 133 477" />
              <path className="cursor" d="M176 480 198 477" />
            </>
          ) : i === 1 ? (
            <g className="key-symbol">
              <ellipse cx="145" cy="464" rx="18" ry="14" />
              <path d="M163 461 211 453 M184 458l3 12 M203 455l3 9" />
            </g>
          ) : (
            <path className="lines-symbol" d="M132 459 187 450M139 480 194 471" />
          )}
        </g>
      </g>
    </g>
  )
}
function Paper({ i }) {
  return (
    <g transform={'translate(' + i * 5 + ' ' + i * 138 + ')'}>
      <path d={edge} fill="url(#edges)" />
      {Array.from({ length: 7 }, (_, j) => (
        <path
          key={j}
          d={line}
          transform={'translate(0 ' + (j * 8 + 6) + ')'}
          stroke="#957b68"
          strokeWidth="2"
          opacity=".25"
          fill="none"
        />
      ))}
      <path d={page} fill="url(#ivory)" stroke="#fffaf3" strokeWidth="3" />
      <IndexTab i={i} />
    </g>
  )
}
export default function Notebook() {
  return (
    <div
      className="stack"
      role="img"
      aria-label="Notiq notebook with tabs for servers, passwords and notes"
    >
      <svg className="book" viewBox="0 0 1056 1056" aria-hidden="true">
        <Definitions />
        {[4, 3, 2, 1, 0].map((i) => (
          <g
            className={'leaf layer-' + i}
            key={i}
            style={{ '--travel': (2 - i) * 62 + 'px', '--press': (2 - i) * 10 + 'px' }}
          >
            <g filter={i === 4 ? undefined : 'url(#contact)'}>
              {i === 4 ? (
                <g transform="translate(40 531) scale(.925)">
                  <Cover />
                </g>
              ) : i === 0 ? (
                <Cover front />
              ) : (
                <Paper i={i - 1} />
              )}
            </g>
          </g>
        ))}
      </svg>
      <img className="still-book" alt="" width="1056" height="1056" src="./notiq-stack.webp" />
    </div>
  )
}
