import type { ReactNode } from 'react'

export type Tone = 'danger' | 'warn' | 'ok' | 'neutral' | 'info'

const GLYPHS: Record<Tone, ReactNode> = {
  danger: <path d="M8 4.2v4.6M8 11.6v.1" />,
  warn: <path d="M8 6v3.2M8 11.7v.1" />,
  ok: <path d="m5 8.3 2.1 2.1L11.2 6" />,
  neutral: <path d="M5.2 8h5.6" />,
  info: <path d="M8 7.4v4M8 4.6v.1" />,
}

export function StatusIcon({ tone, size = 18 }: { tone: Tone; size?: number }) {
  return (
    <svg className={`icon icon-${tone}`} width={size} height={size} viewBox="0 0 16 16" fill="none" aria-hidden="true">
      {tone === 'warn' ? (
        <path className="icon-shape" d="M7.1 1.9a1 1 0 0 1 1.8 0l6 11.3a1 1 0 0 1-.9 1.5H2a1 1 0 0 1-.9-1.5z" />
      ) : (
        <circle className="icon-shape" cx="8" cy="8" r="7.5" />
      )}
      <g strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round">
        {GLYPHS[tone]}
      </g>
    </svg>
  )
}
