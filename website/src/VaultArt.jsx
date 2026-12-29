import { Check, KeyRound, FileText, LockKeyhole } from 'lucide-react'

const paints = {
  housing: ['#aca6c3', '#68637b', '#353245', '#211e2e'],
  side: ['#4d475f', '#2f2b3c', '#16151f'],
  frame: ['#e9e0ff', '#aaa0c8', '#8277a7', '#554d72', '#cabbf3'],
  plate: ['#68617f', '#443e59', '#312c40', '#252130'],
  chrome: ['#faf8ff', '#cec6ea', '#9289a9', '#635a80', '#cec3e7'],
  violet: ['#f2e9ff', '#c7aeff', '#a48be7', '#7451b9'],
  gold: ['#fff5c9', '#ffde7c', '#e5a33f', '#ffe3a0'],
  mint: ['#e7ffd0', '#c5ed91', '#8fbe64'],
}
const items = [
  [LockKeyhole, 'Password', 'Gk9·Lx2V', '#d6bfff'],
  [KeyRound, 'SSH key', '3pF8·QbN', '#ffdc87'],
  [FileText, 'Secure note', 'Wm7·cZ5s', '#ceeb98'],
]
function Records() {
  return (
    <g className="records">
      {items.map(([Icon, label, code, color], i) => (
        <g key={label} transform={'translate(134 ' + (135 + i * 73) + ')'}>
          <g className="record" style={{ '--n': i }}>
            <rect y="5" width="240" height="58" rx="14" fill="#0b0916" />
            <rect width="240" height="58" rx="14" fill="#343043" stroke="#655f78" />
            <rect x="10" y="10" width="38" height="38" rx="10" fill={color} />
            <Icon x="19" y="19" color="#221e2e" size="20" strokeWidth="2.3" />
            <text className="plain" x="63" y="36" fontSize="19" fontWeight="550" fill="#fff">
              {label}
            </text>
            <text
              className="cipher"
              x="63"
              y="36"
              fontFamily="monospace"
              letterSpacing="2"
              fontSize="18"
              fill={color}
            >
              {code}
            </text>
            <circle cx="216" cy="29" r="4" fill={color} />
          </g>
        </g>
      ))}
      <g className="scan">
        <rect x="122" y="0" width="265" height="3" rx="2" fill="#decfff" />
        <rect x="122" y="-37" width="265" height="37" fill="url(#scan-light)" />
      </g>
    </g>
  )
}
function Dial() {
  return (
    <g transform="translate(276 239)">
      <circle cy="9" r="103" fill="#16131e" />
      <circle r="103" fill="url(#safe-chrome)" />
      <circle r="99" fill="#272335" />
      <circle r="95" fill="none" stroke="#413c51" strokeWidth="2" />
      <g className="tumbler">
        {Array.from({ length: 48 }, (_, i) => (
          <path
            key={i}
            transform={'rotate(' + i * 7.5 + ')'}
            d={i % 4 ? 'M0 -89v6' : 'M0 -90v12'}
            stroke={i % 4 ? '#aaa1bc' : '#f6edff'}
            strokeWidth={i % 4 ? 1.6 : 3}
            strokeLinecap="round"
          />
        ))}
        <circle cy="5" r="72" fill="#161321" />
        <circle r="72" fill="url(#safe-frame)" />
        <circle r="66" fill="url(#safe-violet)" stroke="#ede1ff" strokeWidth="1.5" />
        <path d="M-5 -63H5L0 -53Z" fill="#392951" />
      </g>
      <circle cy="2" r="44" fill="#e7d8ff" />
      <circle r="44" fill="#3e345a" />
      <circle cy="3" r="40" fill="#2a233d" />
      <path d="M-8 1a14 14 0 1 1 16 0L13 23H-13Z" fill="#decbff" />
      <path d="M-7 -117H7L0 -107Z" fill="#f4eafa" />
    </g>
  )
}
function Door() {
  return (
    <g className="safe-door">
      <rect x="111" y="94" width="326" height="305" rx="33" fill="#12101c" />
      <rect
        x="111"
        y="87"
        width="326"
        height="305"
        rx="33"
        fill="url(#safe-plate)"
        stroke="url(#safe-frame)"
        strokeWidth="3"
      />
      <rect
        x="120"
        y="96"
        width="308"
        height="287"
        rx="25"
        fill="none"
        stroke="#ded5ff"
        strokeOpacity=".19"
      />
      {[
        [141, 118],
        [407, 118],
        [141, 360],
        [407, 360],
      ].map(([x, y]) => (
        <g key={x + '-' + y}>
          <circle cx={x} cy={y} r="6" fill="#211b31" />
          <circle cx={x} cy={y - 1} r="4.5" fill="url(#safe-chrome)" />
        </g>
      ))}
      <Dial />
      <rect x="144" y="186" width="20" height="110" rx="10" fill="#1c1927" />
      <rect x="141" y="180" width="19" height="110" rx="9.5" fill="url(#safe-chrome)" stroke="#eee9ff" />
    </g>
  )
}
const keyShape =
  'M0 -53 A53 53 0 1 0 50 17 H119 V42 H143 V17 H165 V34 H189 V11 L208 0 L190 -17 H50 A53 53 0 0 0 0 -53Z M-2 -24 A24 24 0 1 0 -2 24 A24 24 0 1 0 -2 -24Z'
export default function VaultArt({ label }) {
  return (
    <svg className="vault-art" viewBox="0 0 580 490" role="img" aria-label={label}>
      <defs>
        {Object.entries(paints).map(([id, colors]) => (
          <linearGradient key={id} id={'safe-' + id} x2="65%" y2="100%">
            {colors.map((color, i) => (
              <stop key={color} offset={i / (colors.length - 1)} stopColor={color} />
            ))}
          </linearGradient>
        ))}
        <linearGradient id="scan-light" x2="0%" y2="100%">
          <stop stopColor="#caa5ff" stopOpacity="0" />
          <stop offset="1" stopColor="#bf9dff" stopOpacity=".35" />
        </linearGradient>
        <radialGradient id="pool">
          <stop stopColor="#070510" stopOpacity=".8" />
          <stop offset="1" stopColor="#090712" stopOpacity="0" />
        </radialGradient>
      </defs>
      <ellipse cx="292" cy="435" rx="248" ry="35" fill="url(#pool)" />
      <g className="safe-body">
        {[125, 374].map((x) => (
          <rect
            key={x}
            x={x}
            y="400"
            width="62"
            height="34"
            rx="10"
            fill="url(#safe-side)"
            stroke="#625a7c"
          />
        ))}
        <rect
          x="121"
          y="53"
          width="381"
          height="365"
          rx="49"
          fill="url(#safe-side)"
          stroke="#655d79"
          strokeWidth="2"
        />
        <rect
          x="85"
          y="53"
          width="381"
          height="365"
          rx="49"
          fill="url(#safe-housing)"
          stroke="url(#safe-chrome)"
          strokeWidth="3"
        />
        <rect
          x="101"
          y="69"
          width="349"
          height="334"
          rx="38"
          fill="#151121"
          stroke="#c2b6df"
          strokeWidth="1.5"
        />
        <rect
          x="114"
          y="84"
          width="320"
          height="306"
          rx="31"
          fill="#211d31"
          stroke="#48415e"
          strokeWidth="2"
        />
        <Records />
        <Door />
        {[122, 298].map((y) => (
          <g key={y}>
            <rect x="426" y={y + 4} width="24" height="66" rx="9" fill="#201b31" />
            <rect x="426" y={y} width="24" height="66" rx="9" fill="url(#safe-chrome)" />
            <path d={'M426 ' + (y + 33) + 'h24'} stroke="#5e5572" strokeWidth="3" />
          </g>
        ))}
      </g>
      <g transform="translate(447 107)">
        <g className="seal">
          <path
            d="M0 -64Q23 -47 56 -43V-3Q55 42 0 69Q-55 42 -56 -3V-43Q-23 -47 0 -64Z"
            fill="#57714b"
            transform="translate(0 7)"
          />
          <path
            d="M0 -64Q23 -47 56 -43V-3Q55 42 0 69Q-55 42 -56 -3V-43Q-23 -47 0 -64Z"
            fill="url(#safe-mint)"
            stroke="#eeffcd"
            strokeWidth="3"
          />
          <Check x="-29" y="-31" size="58" color="#324432" strokeWidth="3.2" />
        </g>
      </g>
      <g transform="translate(321 412) rotate(-22)">
        <g className="backup">
          <path d={keyShape} fillRule="evenodd" fill="#86531b" transform="translate(0 9)" />
          <path
            d={keyShape}
            fillRule="evenodd"
            fill="url(#safe-gold)"
            stroke="#fff1bc"
            strokeWidth="3"
          />
          <path d="M61 -6H178" stroke="#b37c31" strokeWidth="5" strokeLinecap="round" />
        </g>
      </g>
    </svg>
  )
}
