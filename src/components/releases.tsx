import type { ProductConfig } from '../lib/config.ts'
import { productOf } from '../lib/config.ts'
import type { PullAnswer, PullState, ReleaseStage, Snapshot, StageState, StageStep } from '../lib/types.ts'
import { Ago, Badge, Out, StatusIcon, type Tone } from './ui.tsx'

const STAGE_TONE: Record<StageState, Tone> = {
  failed: 'danger',
  blocked: 'warn',
  waiting: 'info',
  running: 'info',
  idle: 'neutral',
}

export const StageBadge = ({ stage }: { stage: ReleaseStage }) => <Badge tone={STAGE_TONE[stage.state]}>{stage.badge}</Badge>

const STEP_TEXT: Record<StageStep['state'], string> = { done: 'done', current: 'now', blocked: 'stopped here', todo: 'to do' }

function Steps({ stage }: { stage: ReleaseStage }) {
  if (stage.steps.length === 0) return null
  return (
    <ol className="steps" aria-label="Steps of this release">
      {stage.steps.map((step) => (
        <li key={step.label} className={`step step-${step.state}`} aria-current={step.state === 'current' ? 'step' : undefined}>
          {step.state === 'blocked' ? (
            <StatusIcon tone={stage.state === 'failed' ? 'danger' : 'warn'} size={14} />
          ) : (
            <span className="step-mark" aria-hidden="true">
              {step.state === 'done' ? (
                <svg width="8" height="8" viewBox="0 0 8 8" fill="none">
                  <path d="m1.5 4.2 1.7 1.7L6.5 2.4" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" />
                </svg>
              ) : null}
            </span>
          )}
          {step.label}
          <span className="sr-only">, {STEP_TEXT[step.state]}</span>
        </li>
      ))}
    </ol>
  )
}

export function StageList({ items, now }: { items: { product: ProductConfig; stage: Snapshot<ReleaseStage> }[]; now: number }) {
  return (
    <ul className="bed trains">
      {items.map(({ product, stage }) =>
        stage.state === 'ok' ? (
          <li key={product.id} className={`train train-${stage.data.state}`}>
            <div className="train-head">
              <h3>{product.name}</h3>
              <StageBadge stage={stage.data} />
            </div>
            <div className="train-main">
              <strong>{stage.data.title}</strong>
              <p>{stage.data.detail}</p>
              <Steps stage={stage.data} />
            </div>
            <div className="train-meta">
              {stage.data.since ? (
                <span className="muted">
                  Since <Ago time={stage.data.since} now={now} />
                </span>
              ) : null}
              {stage.data.link ? <Out href={stage.data.link.url}>{stage.data.link.label}</Out> : null}
            </div>
          </li>
        ) : (
          <li key={product.id} className="train">
            <div className="train-head">
              <h3>{product.name}</h3>
              <Badge tone="neutral">No data</Badge>
            </div>
            <div className="train-main">
              <strong>Its next release could not be read</strong>
              <p>{stage.error}</p>
            </div>
          </li>
        ),
      )}
    </ul>
  )
}

const ANSWER_TONE: Record<PullState, Tone> = {
  live: 'ok',
  leaving: 'info',
  merged: 'neutral',
  open: 'neutral',
  closed: 'neutral',
}

export function PullAnswerCard({ answer }: { answer: PullAnswer }) {
  return (
    <li className="answer">
      <Badge tone={ANSWER_TONE[answer.state]}>{answer.badge}</Badge>
      <div className="answer-main">
        <Out href={answer.url} className="link-quiet">
          {answer.title}
        </Out>
        <p>{answer.detail}</p>
        <span className="sub">
          {productOf(answer.product).name} #{answer.number}
          {answer.author ? `, by ${answer.author}` : ''}
        </span>
      </div>
      {answer.link ? <Out href={answer.link.url}>{answer.link.label}</Out> : null}
    </li>
  )
}
