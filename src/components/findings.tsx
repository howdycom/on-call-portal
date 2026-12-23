import type { ReactNode } from 'react'
import { productOf } from '../lib/config.ts'
import { alertAbout, type AlertGroup } from '../lib/on-call/alerts.ts'
import { caseById, caseFor, leadOf } from '../lib/on-call/guide.ts'
import type { OnCallState } from '../lib/on-call/types.ts'
import type { Finding, Snapshot } from '../lib/types.ts'
import { FindingCare } from './alerts.tsx'
import { ExplainButton } from './copilot.tsx'
import { GuideLinks, Holder, onDuty, StepList } from './on-call.tsx'
import { Ago, anchorOf, Out, SEVERITY_LABEL, SEVERITY_TONE, StatusIcon } from './ui.tsx'

interface ListProps {
  state: OnCallState
  slack: Snapshot<AlertGroup[]>
  now: number
  steps?: boolean
}

/** Who has to look at something, and whether that person already said so in Slack. */
function Responsible({ finding, state, slack, now, steps }: ListProps & { finding: Finding }) {
  const slot = leadOf(finding)
  return (
    <div className="finding-who">
      <Holder person={onDuty(state, slot, now)} slot={slot} />
      <FindingCare finding={finding} slack={slack} state={state} now={now} sayMissing={steps} />
    </div>
  )
}

function FindingRow({ finding, id, children, ...list }: ListProps & { finding: Finding; id?: string; children?: ReactNode }) {
  const { state, slack, now } = list
  const alert = slack.state === 'ok' ? alertAbout(finding, slack.data) : null
  const recovered = finding.severity === 'recovered'
  return (
    <li className={`finding finding-${finding.severity}`} id={id}>
      <StatusIcon tone={SEVERITY_TONE[finding.severity]} size={20} />
      <div className="finding-main">
        <h3>
          <span className="sr-only">{SEVERITY_LABEL[finding.severity]}: </span>
          {finding.title}
        </h3>
        <p>
          {finding.does ? `${finding.does} ` : ''}
          {finding.detail}
        </p>
        <p className="finding-facts">
          <span>{productOf(finding.product).name}</span>
          {finding.since ? (
            <span>
              {recovered ? 'Stopped' : finding.sinceAtLeast ? 'Started over' : 'Started'} <Ago time={finding.since} now={now} />
            </span>
          ) : null}
          {finding.part ? <span className="mono">{finding.part}</span> : null}
          <ExplainButton
            question={`Explain this problem to me: “${finding.title}”, in ${productOf(finding.product).name}.`}
            alert={alert?.latest.id}
          />
        </p>
      </div>
      {recovered || state.rotations.length === 0 ? null : <Responsible finding={finding} {...list} />}
      {finding.url ? <Out href={finding.url}>{finding.linkLabel}</Out> : null}
      {children}
    </li>
  )
}

/** What the portal found, and who leads each one. With steps, each row can open what to do about it. */
export function FindingList({ findings, ...list }: ListProps & { findings: Finding[] }) {
  return (
    <ul className="findings">
      {findings.map((finding) => {
        const known = list.steps ? caseById(caseFor(finding)) : null
        const first = findings.find(({ product }) => product === finding.product) === finding
        return (
          <FindingRow
            key={finding.id}
            finding={finding}
            id={first && finding.severity !== 'recovered' ? anchorOf('problem', finding.product) : undefined}
            {...list}
          >
            {known ? (
              <details className="finding-steps">
                <summary>What to do</summary>
                <StepList steps={known.steps} />
                <GuideLinks links={known.links} />
              </details>
            ) : null}
          </FindingRow>
        )
      })}
    </ul>
  )
}
