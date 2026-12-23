import Link from 'next/link'
import { SLACK_URL } from '../lib/config.ts'
import { formatDayClock, list } from '../lib/format.ts'
import { callAccess, withoutPhone } from '../lib/on-call/calls.ts'
import { ROLE, type GuideLink, type Step } from '../lib/on-call/guide.ts'
import { current, nameOf, personById, SLOT_LABEL, SLOTS } from '../lib/on-call/schedule.ts'
import type { OnCallState, Person, Slot } from '../lib/on-call/types.ts'
import { Out, StatusIcon } from './ui.tsx'

const initials = (name: string) =>
  name
    .split(' ')
    .map((part) => part[0])
    .slice(0, 2)
    .join('')
    .toUpperCase()

export const Avatar = ({ name, small }: { name: string; small?: boolean }) => (
  <span className={small ? 'avatar avatar-small' : 'avatar'} aria-hidden="true">
    {initials(name)}
  </span>
)

export const onDuty = (state: OnCallState, slot: Slot, now: number): Person | null =>
  personById(state, current(state, slot, now).personId)

/** Who has one of the jobs this week, next to what that person has to look after. */
export function Holder({ person, slot, note }: { person: Person | null; slot: Slot; note?: string }) {
  return (
    <span className="holder">
      {person ? <Avatar name={person.name} small /> : null}
      <span>
        <strong>{person?.name ?? 'Nobody'}</strong>
        <span className="muted">{note ?? SLOT_LABEL[slot]}</span>
      </span>
    </span>
  )
}

/** The three jobs of the week, with the same weight. The short version leaves out who is next. */
export function Team({ state, me, now, short }: { state: OnCallState; me: Person | null; now: number; short?: boolean }) {
  if (state.rotations.length === 0) {
    return (
      <div className="notice team-empty">
        <StatusIcon tone="neutral" />
        <div>
          <strong>Nobody is on call</strong>
          <p>
            A lead has to set the rotation in the{' '}
            <Link href="/on-call/schedule" className="link">
              schedule
            </Link>
            .
          </p>
        </div>
      </div>
    )
  }
  const unreachable = callAccess() ? withoutPhone(state, now).map(({ name }) => name) : []
  return (
    <>
      <div className="bed products team">
        {SLOTS.map((slot) => {
          const { personId, until, nextId } = current(state, slot, now)
          const person = personById(state, personId)
          const mine = person !== null && person.id === me?.id
          return (
            <article className="product duty" key={slot}>
              <div className="duty-person">
                {person ? <Avatar name={person.name} /> : null}
                <div>
                  <h2>{SLOT_LABEL[slot]}</h2>
                  <strong>
                    {person?.slackId && !mine ? (
                      <Out href={`${SLACK_URL}/team/${person.slackId}`}>
                        <span className="sr-only">Write in Slack to </span>
                        {person.name}
                      </Out>
                    ) : (
                      (person?.name ?? 'Nobody')
                    )}
                    {mine ? <span className="you">You</span> : null}
                  </strong>
                  <p>{ROLE[slot]}</p>
                </div>
              </div>
              {short ? null : (
                <p className="duty-next">
                  Next: {nameOf(state, nextId)}, {formatDayClock(until)}
                </p>
              )}
            </article>
          )
        })}
      </div>
      {unreachable.length > 0 ? (
        <p className="team-note">
          The calls after hours cannot reach {list(unreachable)}. Add the phone in the{' '}
          <Link href="/on-call/schedule" className="link">
            schedule
          </Link>
          .
        </p>
      ) : null}
      {state.confirmed ? null : (
        <p className="team-note">
          A lead still has to confirm this order in the{' '}
          <Link href="/on-call/schedule" className="link">
            schedule
          </Link>
          .
        </p>
      )}
    </>
  )
}

const VIEWS = [
  { id: 'now', href: '/on-call', label: 'Now' },
  { id: 'guide', href: '/on-call/guide', label: 'Guide' },
  { id: 'schedule', href: '/on-call/schedule', label: 'Schedule' },
] as const

export const OnCallViews = ({ current: selected }: { current: (typeof VIEWS)[number]['id'] }) => (
  <nav className="segments" aria-label="On call">
    {VIEWS.map((view) => (
      <Link key={view.id} href={view.href} aria-current={view.id === selected ? 'page' : undefined}>
        {view.label}
      </Link>
    ))}
  </nav>
)

/** The portal's own pages open here, and everything else in a new tab. */
export const GuideAnchor = ({ link }: { link: GuideLink }) =>
  link.href.startsWith('/') ? (
    <Link href={link.href} className="link">
      {link.label}
    </Link>
  ) : (
    <Out href={link.href}>{link.label}</Out>
  )

export const GuideLinks = ({ links }: { links: GuideLink[] }) =>
  links.length > 0 ? (
    <div className="guide-links">
      {links.map((link) => (
        <GuideAnchor key={link.label} link={link} />
      ))}
    </div>
  ) : null

export const StepList = ({ steps }: { steps: (string | Step)[] }) => (
  <ol className="path">
    {steps.map((step) =>
      typeof step === 'string' ? (
        <li key={step}>{step}</li>
      ) : (
        <li key={step.title}>
          <strong>{step.title}</strong>
          <span>{step.text}</span>
        </li>
      ),
    )}
  </ol>
)
