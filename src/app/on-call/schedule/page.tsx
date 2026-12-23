import type { Metadata } from 'next'
import { OnCallViews } from '../../../components/on-call.tsx'
import { RotationEditor, ScheduleTable, TeamList } from '../../../components/on-call-editor.tsx'
import { Ago, Badge, Panel, Section, StatusIcon, type Tone } from '../../../components/ui.tsx'
import { TIME_ZONE_LABEL } from '../../../lib/config.ts'
import { formatDayClock, list } from '../../../lib/format.ts'
import { ALERT_CHANNELS } from '../../../lib/on-call/alerts.ts'
import { CALL_EVERY_MINUTES, CALL_RULES, callHours, callProblem, phoneViews, withoutPhone } from '../../../lib/on-call/calls.ts'
import {
  addDays,
  dayLabel,
  HANDOVER_LABEL,
  mondayOf,
  nextFullWeek,
  scheduledOn,
  shiftDay,
  SLOTS,
  weeksFrom,
} from '../../../lib/on-call/schedule.ts'
import { noticeText, PEOPLE_CHANNELS, plainLink, recipient, type Notice } from '../../../lib/on-call/notices.ts'
import { directMessageToken, notifyProblem, sentToBackup, tellsFindings } from '../../../lib/on-call/notify.ts'
import { whoAmI } from '../../../lib/on-call/session.ts'
import { announcement, plainMention, reminders, slackSettings, type SlackMessage } from '../../../lib/on-call/slack.ts'
import { readOnCall } from '../../../lib/on-call/store.ts'
import type { Day, OnCallState, Role } from '../../../lib/on-call/types.ts'
import { twilioAccess } from '../../../lib/sources/twilio.ts'

export const metadata: Metadata = { title: 'On-call schedule' }
export const dynamic = 'force-dynamic'

const WEEKS_SHOWN = 8
const HISTORY_SHOWN = 10

/** The order the rotation would have from a given Monday, starting with whoever has that week. */
function lineFrom(state: OnCallState, role: Role, monday: Day): string[] {
  const line = state.rotations.findLast((rotation) => rotation.from <= monday)?.[role] ?? []
  const first = line.indexOf(scheduledOn(state, role, monday) ?? '')
  return first > 0 ? [...line.slice(first), ...line.slice(0, first)] : line
}

/** Made up, to show what who is on call gets. */
const EXAMPLE: Notice[] = [
  ...ALERT_CHANNELS.slice(0, 1).map(({ name }) => ({ channel: name, at: 1, title: 'HTTP 500 GET /api/example', url: '' })),
  ...PEOPLE_CHANNELS.slice(0, 1).map(({ name }) => ({ channel: name, at: 2, title: null, url: '' })),
]

function SlackPreview({ message, when }: { message: Omit<SlackMessage, 'key' | 'at'>; when: string }) {
  return (
    <li className="card slack">
      <div className="slack-head">
        <strong>{'person' in message.to ? `To ${message.to.person.name}` : `In ${message.to.channel}`}</strong>
        <span className="muted">{when}</span>
      </div>
      <p>{message.text}</p>
    </li>
  )
}

interface Status {
  tone: Tone
  label: string
  hint: string
}

/** Whether who is on call is getting direct messages, and what is missing when not. */
function slackStatus(state: OnCallState, now: number): Status {
  if (process.env.ON_CALL_SLACK_DM === 'off') return { tone: 'neutral', label: 'Off', hint: 'Direct messages were turned off' }
  const missing = [...(directMessageToken() ? [] : ['Slack is connected']), ...(state.confirmed ? [] : ['a lead confirms the order'])]
  if (missing.length > 0) {
    return { tone: 'neutral', label: 'Waiting', hint: `Direct messages start when ${missing.join(' and ')}` }
  }
  const problem = notifyProblem()
  if (problem) return { tone: 'danger', label: 'Failing', hint: problem }
  const toBackup = sentToBackup(state, now)
  if (toBackup) return { tone: 'warn', label: 'To the backup', hint: toBackup }
  return {
    tone: 'ok',
    label: 'On',
    hint: `Who is on call gets a direct message for each new message${tellsFindings() ? ', and for each problem the portal finds' : ''}`,
  }
}

/** The same, for the calls after hours. */
function callStatus(state: OnCallState, now: number): Status {
  if (process.env.ON_CALL_CALLS !== 'on') return { tone: 'neutral', label: 'Off', hint: 'Nobody is called yet' }
  const missing = [
    ...(process.env.ON_CALL_SLACK_TOKEN ? [] : ['Slack is connected']),
    ...(twilioAccess() ? [] : ['Twilio is connected']),
    ...(state.confirmed ? [] : ['a lead confirms the order']),
  ]
  if (missing.length > 0) return { tone: 'neutral', label: 'Waiting', hint: `The calls start when ${list(missing)}` }
  const problem = callProblem()
  if (problem) return { tone: 'danger', label: 'Failing', hint: problem }
  const nobody = withoutPhone(state, now).map(({ name }) => name)
  if (nobody.length > 0) return { tone: 'warn', label: 'Incomplete', hint: `No phone yet for ${list(nobody)}` }
  return { tone: 'ok', label: 'On', hint: 'Urgent alerts after hours also call' }
}

export default async function OnCallPage() {
  const state = await readOnCall()
  const { email, person: me } = await whoAmI(state)
  const now = Date.now()
  const today = shiftDay(now)
  const monday = mondayOf(today)
  const nextMonday = addDays(monday, 7)
  const weeks = weeksFrom(state, today, WEEKS_SHOWN)
  const mondaysOn = slackSettings() !== null && state.confirmed
  const slack = slackStatus(state, now)
  const told = recipient(state, now)?.person
  const calls = callStatus(state, now)
  const phones = CALL_RULES
    ? { saved: phoneViews(state), me: me?.id ?? null, hours: callHours(CALL_RULES), canTry: twilioAccess() !== null }
    : null
  const exchanges = Object.fromEntries(
    weeks.flatMap((week) =>
      SLOTS.map((slot) => [
        `${slot} ${week.monday}`,
        Object.fromEntries(
          state.people.flatMap((person) => {
            const back = slot === 'backup' ? null : nextFullWeek(state, slot, person.id, week.monday)
            return back ? [[person.id, back]] : []
          }),
        ),
      ]),
    ),
  )
  const starts = weeks.map((week, index) => ({
    monday: week.monday,
    label: `${dayLabel(week.monday)}${index === 0 ? ', this week' : index === 1 ? ', next week' : ''}`,
    onCall: lineFrom(state, 'onCall', week.monday),
    releases: lineFrom(state, 'releases', week.monday),
  }))
  const lastChange = state.changes[0]
  const withoutSlack = state.people.filter((person) => !person.slackId).length
  const teamHint = `${state.people.length} people${withoutSlack > 0 ? `, ${withoutSlack} without a Slack ID` : ''}`

  return (
    <>
      <div className="page-head">
        <div className="page-title">
          <h1>On-call schedule</h1>
          <p>
            One person a week for every product. Turns change on Mondays at {HANDOVER_LABEL}, {TIME_ZONE_LABEL}.
          </p>
        </div>
        <OnCallViews current="schedule" />
      </div>

      <Section
        title="Turns"
        note={
          me
            ? 'Choose a turn to hand it over or swap it. Anyone in the team can.'
            : email
              ? `${email} is not in the on-call team, so you can look but not change it.`
              : 'The portal could not tell who you are, so you can look but not change it.'
        }
        aside={
          me?.lead ? (
            <RotationEditor people={state.people} version={state.version} starts={starts} confirmed={state.confirmed} />
          ) : null
        }
      >
        {!state.confirmed && state.rotations.length > 0 ? (
          <div className="notice schedule-draft">
            <StatusIcon tone="info" />
            <div>
              <strong>A lead has to confirm this order</strong>
              <p>Until then, nobody gets messages about it.</p>
            </div>
          </div>
        ) : null}
        {state.rotations.length === 0 ? (
          <div className="notice schedule-draft">
            <StatusIcon tone="neutral" />
            <div>
              <strong>There is no rotation yet</strong>
              <p>A lead has to add the team and set the order.</p>
            </div>
          </div>
        ) : null}
        <ScheduleTable
          weeks={weeks}
          people={state.people}
          covers={state.covers}
          exchanges={exchanges}
          today={today}
          me={me?.id ?? null}
          version={state.version}
          hours={`Each day starts at ${HANDOVER_LABEL} and ends at ${HANDOVER_LABEL} the next day, ${TIME_ZONE_LABEL}.`}
        />
      </Section>

      <Section title="Behind the schedule">
        <div className="panels">
          <Panel title="Slack messages" aside={<Badge tone={slack.tone}>{slack.label}</Badge>} hint={slack.hint}>
            <ul className="slacks">
              {told && EXAMPLE.length > 0 ? (
                <SlackPreview
                  message={{ to: { person: told }, text: noticeText(EXAMPLE, plainLink) }}
                  when="When something new arrives, for example"
                />
              ) : null}
              {[...reminders(state, nextMonday, plainMention), announcement(state, nextMonday, plainMention)].map((message) => (
                <SlackPreview
                  key={message.key}
                  message={message}
                  when={`${formatDayClock(message.at)}${mondaysOn ? '' : ' (off)'}`}
                />
              ))}
            </ul>
          </Panel>
          {CALL_RULES ? (
            <Panel title="Calls after hours" aside={<Badge tone={calls.tone}>{calls.label}</Badge>} hint={calls.hint}>
              <p className="muted">
                From {callHours(CALL_RULES)}, where the person on call is. Who is on call gets a call at once and another{' '}
                {CALL_EVERY_MINUTES} minutes later, and then the backup. A 👀 in Slack stops them.
              </p>
              <ul className="changes">
                {CALL_RULES.alerts.map(({ alert, says }) => (
                  <li key={alert}>{says}</li>
                ))}
              </ul>
            </Panel>
          ) : null}
          <Panel title="Team" hint={teamHint}>
            <TeamList people={state.people} version={state.version} canEdit={me?.lead ?? false} phones={phones} />
          </Panel>
          <Panel
            title="History"
            hint={
              lastChange ? (
                <>
                  Last change <Ago time={lastChange.at} now={now} />
                </>
              ) : (
                'No changes yet'
              )
            }
          >
            {lastChange ? (
              <ul className="changes">
                {state.changes.slice(0, HISTORY_SHOWN).map((change) => (
                  <li key={`${change.at}-${change.text}`}>
                    <span>{change.text}</span>
                    <span className="muted nowrap">
                      {change.by}, <Ago time={change.at} now={now} />
                    </span>
                  </li>
                ))}
              </ul>
            ) : (
              <p className="muted">Every change to the schedule will be listed here.</p>
            )}
          </Panel>
        </div>
      </Section>
    </>
  )
}
