// Two messages, drawn in the same warm materials as the notebook tabs.
export function Conversation() {
  return (
    <svg className="conversation" viewBox="0 0 320 190" aria-hidden="true">
      <defs>
        <linearGradient id="ask-fill" x2=".7" y2="1">
          <stop stopColor="#efe6ff" />
          <stop offset=".58" stopColor="#ccb2fb" />
          <stop offset="1" stopColor="#af91e7" />
        </linearGradient>
        <linearGradient id="reply-fill" x2=".4" y2="1">
          <stop stopColor="#fff6cd" />
          <stop offset="1" stopColor="#ffda76" />
        </linearGradient>
        <path
          id="ask-form"
          d="M68 25H156Q184 25 184 54V98Q184 125 156 125H108L78 147Q71 151 72 142L74 125H68Q40 125 40 98V54Q40 25 68 25Z"
        />
        <path
          id="reply-form"
          d="M164 90H238Q260 90 260 112V139Q260 160 238 160H237L241 175Q242 181 236 178L210 160H164Q141 160 141 139V112Q141 90 164 90Z"
        />
      </defs>
      <g className="faq-stars" fill="currentColor">
        <path d="M11 76Q13 64 22 63Q13 62 11 49Q10 62 0 63Q10 64 11 76" />
        <path fill="#a8c974" d="M278 61Q280 80 295 81Q280 83 278 101Q276 83 261 81Q276 80 278 61Z" />
        <circle cx="123" cy="166" r="4" fill="#ad92eb" />
      </g>
      <g transform="rotate(-9 115 79)">
        <g className="ask-bubble">
          <use href="#ask-form" y="8" fill="#8060b0" />
          <use href="#ask-form" fill="url(#ask-fill)" stroke="#e7d9ff" strokeWidth="2" />
          <path
            d="M94 60C94 38 131 38 131 60C131 73 113 73 113 84"
            fill="none"
            strokeWidth="11"
            strokeLinecap="round"
            stroke="#322547"
          />
          <circle cx="113" cy="102" r="6" fill="#322547" />
        </g>
      </g>
      <g transform="rotate(7 197 140)">
        <g className="reply-bubble">
          <use href="#reply-form" y="6" fill="#c39137" />
          <use href="#reply-form" fill="url(#reply-fill)" stroke="#ffedac" strokeWidth="2" />
          {[178, 201, 224].map((x, i) => (
            <circle
              className="typing"
              key={x}
              cx={x}
              cy="126"
              r="6"
              fill="#463321"
              style={{ '--dot-index': i }}
            />
          ))}
          <path
            className="answered"
            d="m184 125 12 12 23 -25"
            stroke="#463321"
            strokeWidth="8"
            strokeLinecap="round"
            strokeLinejoin="round"
            fill="none"
          />
        </g>
      </g>
      <g className="sound-lines" stroke="currentColor" strokeLinecap="round" strokeWidth="4" fill="none">
        <path d="M202 35l7 -18M214 46l21 -13M220 58l15 -1" />
      </g>
    </svg>
  )
}

export function Keycap({ id, children }) {
  return (
    <svg className="keycap" viewBox="0 0 82 78" aria-hidden="true">
      <defs>
        <linearGradient id={'cap-' + id} x2=".2" y2="1">
          <stop stopColor="var(--cap-light)" />
          <stop offset="1" stopColor="var(--cap)" />
        </linearGradient>
        <linearGradient id={'cap-rim-' + id} x2="1" y2=".1">
          <stop stopColor="var(--cap-edge)" />
          <stop offset=".23" stopColor="var(--cap)" />
          <stop offset="1" stopColor="var(--cap-edge)" />
        </linearGradient>
      </defs>
      <g transform="rotate(-8 41 39)">
        <rect x="9" y="16" width="64" height="57" rx="17" fill="var(--cap-edge)" opacity=".22" />
        <g className="key-press">
          <rect x="9" y="10" width="64" height="59" rx="17" fill={'url(#cap-rim-' + id + ')'} />
          <rect
            x="9"
            y="4"
            width="64"
            height="57"
            rx="17"
            fill={'url(#cap-' + id + ')'}
            stroke="var(--cap-light)"
            strokeWidth="1.6"
          />
          <g transform="translate(27 18)" color="#272330">
            {children}
          </g>
        </g>
      </g>
    </svg>
  )
}

export function FooterMark() {
  return (
    <svg className="foot-mark" viewBox="0 0 220 42" fill="none" aria-hidden="true">
      {['#c7a6ff', '#ffdb82', '#c6e88f'].map((color, i) => (
        <g key={color} stroke={color} strokeWidth="2" strokeLinecap="round">
          <path
            className="trail"
            d={`M1 ${4 + 10 * i}H${55 + 24 * i}q10 0 16 -6l8 -8q6 -6 16 -6h${72 - 10 * i}`}
            transform="translate(0 17)"
            opacity=".28"
          />
          <path
            className="signal"
            d={`M1 ${4 + 10 * i}H${55 + 24 * i}q10 0 16 -6l8 -8q6 -6 16 -6h${72 - 10 * i}`}
            transform="translate(0 17)"
            pathLength="100"
            style={{ '--lane': i }}
          />
        </g>
      ))}
    </svg>
  )
}
