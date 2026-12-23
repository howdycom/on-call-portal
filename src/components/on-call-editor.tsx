'use client'

import { startTransition, useActionState, useEffect, useRef, useState, type ReactNode } from 'react'
import {
  coverAction,
  personAction,
  phoneAction,
  removePersonAction,
  removePhoneAction,
  rotationAction,
  tryCallAction,
  undoCoverAction,
  type ActionResult,
} from '../app/on-call/actions.ts'
import { addDays, dayLabel, rangeLabel, SLOT_LABEL, SLOTS } from '../lib/on-call/calendar.ts'
import type { Cover, Day, Person, PhoneView, Role, Segment, Slot, Week } from '../lib/on-call/types.ts'

const IDLE: ActionResult = { error: null, done: 0 }
type Action = (state: ActionResult, form: FormData) => Promise<ActionResult>

/** Keeps what was typed when a change is refused: React would clear the form if it ran as a plain form action. */
function useSave(action: Action, onDone?: () => void) {
  const [result, run, pending] = useActionState(action, IDLE)
  const finish = useRef(onDone)
  finish.current = onDone
  useEffect(() => {
    if (result.done) finish.current?.()
  }, [result])
  const submit = (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    const form = new FormData(event.currentTarget, (event.nativeEvent as SubmitEvent).submitter)
    startTransition(() => run(form))
  }
  return { error: result.error, done: result.done > 0, pending, submit }
}

const Problem = ({ text }: { text: string | null }) => (
  <p className="form-error" role="alert">
    {text}
  </p>
)

function Dialog({ title, onClose, children }: { title: string; onClose: () => void; children: ReactNode }) {
  const box = useRef<HTMLDialogElement>(null)
  useEffect(() => box.current?.showModal(), [])
  return (
    <dialog
      ref={box}
      className="dialog"
      aria-label={title}
      onClose={onClose}
      onClick={(event) => {
        if (event.target === box.current) box.current?.close()
      }}
    >
      <div className="dialog-body">
        <h2>{title}</h2>
        {children}
      </div>
    </dialog>
  )
}

interface CoverTarget {
  slot: Slot
  week: Week
}

export interface ScheduleProps {
  weeks: Week[]
  people: Person[]
  covers: Cover[]
  /** For each slot and week, the next whole week every other person could give in exchange. */
  exchanges: Record<string, Record<string, Day>>
  today: Day
  me: string | null
  version: number
  /** When a turn starts and ends, in words. */
  hours: string
}

const nameIn = (people: Person[], id: string | null) => people.find((person) => person.id === id)?.name ?? 'Nobody'

function CoverForm({ target, props, onClose }: { target: CoverTarget; props: ScheduleProps; onClose: () => void }) {
  const { slot, week } = target
  const { people, covers, exchanges, today, version, hours } = props
  const sunday = addDays(week.monday, 6)
  const first = week.monday > today ? week.monday : today
  const segments = week.slots[slot]
  const holder = segments.length === 1 ? (segments[0]?.personId ?? null) : null
  const [person, setPerson] = useState('')
  const [from, setFrom] = useState(first)
  const [to, setTo] = useState(sunday)
  const { error, pending, submit } = useSave(coverAction, onClose)
  const undo = useSave(undoCoverAction, onClose)
  const mine = covers.filter(
    (cover) => cover.slot === slot && cover.from <= sunday && cover.to >= week.monday && cover.to >= today,
  )
  const back = holder && from === week.monday && to === sunday ? exchanges[`${slot} ${week.monday}`]?.[person] : undefined
  return (
    <Dialog title={`${SLOT_LABEL[slot]}, ${rangeLabel(week.monday, sunday)}`} onClose={onClose}>
      <p className="muted">
        {segments.map((segment) => (
          <span key={segment.from} className="dialog-line">
            {segments.length > 1 ? `${rangeLabel(segment.from, segment.to)}: ` : ''}
            {nameIn(people, segment.personId)}
            {segment.coversFor ? `, covering for ${nameIn(people, segment.coversFor)}` : ''}
          </span>
        ))}
      </p>
      <form onSubmit={submit} className="form">
        <input type="hidden" name="version" value={version} />
        <input type="hidden" name="slot" value={slot} />
        <label>
          Who takes it
          <select name="person" className="input" value={person} onChange={(event) => setPerson(event.target.value)} required>
            <option value="" disabled>
              Choose a person
            </option>
            {people
              .filter((item) => item.id !== holder)
              .map((item) => (
                <option key={item.id} value={item.id}>
                  {item.name}
                </option>
              ))}
          </select>
        </label>
        <div className="form-pair">
          <label>
            First day
            <input
              type="date"
              name="from"
              className="input"
              min={first}
              max={sunday}
              value={from}
              onChange={(event) => setFrom(event.target.value)}
              required
            />
          </label>
          <label>
            Last day
            <input
              type="date"
              name="to"
              className="input"
              min={from}
              max={sunday}
              value={to}
              onChange={(event) => setTo(event.target.value)}
              required
            />
          </label>
        </div>
        <p className="form-hint">{hours}</p>
        {back ? (
          <label className="form-check">
            <input type="checkbox" name="swap" />
            <span>
              Swap: {nameIn(people, holder)} takes {nameIn(people, person)}’s week of {dayLabel(back)}
            </span>
          </label>
        ) : null}
        <label>
          Note, optional
          <input name="note" className="input" maxLength={140} autoComplete="off" placeholder="Why, or anything to know" />
        </label>
        <Problem text={error} />
        <div className="form-actions">
          <button type="button" className="btn" onClick={onClose}>
            Cancel
          </button>
          <button type="submit" className="btn btn-main" disabled={pending}>
            {pending ? 'Saving' : 'Save'}
          </button>
        </div>
      </form>
      {mine.length > 0 ? (
        <div className="dialog-more">
          <h3>Changes in this week</h3>
          <ul>
            {mine.map((cover) => (
              <li key={cover.id}>
                <span>
                  {nameIn(people, cover.personId)}, {rangeLabel(cover.from, cover.to)}
                </span>
                <form onSubmit={undo.submit}>
                  <input type="hidden" name="version" value={version} />
                  <input type="hidden" name="cover" value={cover.id} />
                  <button type="submit" className="btn-text" disabled={undo.pending}>
                    Undo
                  </button>
                </form>
              </li>
            ))}
          </ul>
          <Problem text={undo.error} />
        </div>
      ) : null}
    </Dialog>
  )
}

function SlotCell({ segments, people, me }: { segments: Segment[]; people: Person[]; me: string | null }) {
  const whole = segments.length === 1 ? segments[0] : undefined
  if (whole) {
    return (
      <span className="slot">
        <span className={whole.personId ? undefined : 'slot-nobody'}>
          {nameIn(people, whole.personId)}
          {whole.personId && whole.personId === me ? <span className="you">You</span> : null}
        </span>
        {whole.coversFor ? <span className="sub">for {nameIn(people, whole.coversFor)}</span> : null}
      </span>
    )
  }
  return (
    <span className="slot">
      {segments.map((segment) => (
        <span key={segment.from} className={segment.personId ? undefined : 'slot-nobody'}>
          {nameIn(people, segment.personId)}
          {segment.personId === me && me ? <span className="you">You</span> : null}
          <span className="sub slot-days">{rangeLabel(segment.from, segment.to)}</span>
        </span>
      ))}
    </span>
  )
}

export function ScheduleTable(props: ScheduleProps) {
  const { weeks, people, today, me } = props
  const [target, setTarget] = useState<CoverTarget | null>(null)
  return (
    <>
      <div className="bed bed-table">
        <table className="table schedule">
          <thead>
            <tr>
              <th>Week</th>
              {SLOTS.map((slot) => (
                <th key={slot}>{SLOT_LABEL[slot]}</th>
              ))}
            </tr>
          </thead>
          <tbody>
            {weeks.map((week) => {
              const sunday = addDays(week.monday, 6)
              const now = week.monday <= today && today <= sunday
              return (
                <tr key={week.monday} className={now ? 'schedule-now' : undefined}>
                  <th scope="row" className="nowrap">
                    {rangeLabel(week.monday, sunday)}
                    {now ? <span className="sub">This week</span> : null}
                  </th>
                  {SLOTS.map((slot) => (
                    <td key={slot} data-label={SLOT_LABEL[slot]}>
                      {me ? (
                        <button
                          type="button"
                          className="slot-button"
                          onClick={() => setTarget({ slot, week })}
                          aria-label={`Change ${SLOT_LABEL[slot].toLowerCase()}, ${rangeLabel(week.monday, sunday)}: ${week.slots[
                            slot
                          ]
                            .map((segment) => nameIn(people, segment.personId))
                            .join(', ')}`}
                        >
                          <SlotCell segments={week.slots[slot]} people={people} me={me} />
                          <span className="slot-change" aria-hidden="true">
                            Change
                          </span>
                        </button>
                      ) : (
                        <SlotCell segments={week.slots[slot]} people={people} me={me} />
                      )}
                    </td>
                  ))}
                </tr>
              )
            })}
          </tbody>
        </table>
      </div>
      {target ? <CoverForm target={target} props={props} onClose={() => setTarget(null)} /> : null}
    </>
  )
}

const ROLE_TITLE: Record<Role, string> = { onCall: 'On call', releases: 'Releases' }

function Order({
  role,
  ids,
  people,
  from,
  onChange,
}: {
  role: Role
  ids: string[]
  people: Person[]
  from: Day
  onChange: (ids: string[]) => void
}) {
  const move = (index: number, step: number) => {
    const next = [...ids]
    next.splice(index + step, 0, ...next.splice(index, 1))
    onChange(next)
  }
  const rest = people.filter((person) => !ids.includes(person.id))
  return (
    <fieldset className="order">
      <legend>{ROLE_TITLE[role]}</legend>
      <ol>
        {ids.map((id, index) => {
          const name = nameIn(people, id)
          return (
            <li key={id}>
              <input type="hidden" name={role} value={id} />
              <span className="order-name">
                {name}
                <span className="sub">{dayLabel(addDays(from, index * 7))}</span>
              </span>
              <button
                type="button"
                className="btn-icon"
                disabled={index === 0}
                onClick={() => move(index, -1)}
                aria-label={`Move ${name} up`}
              >
                ↑
              </button>
              <button
                type="button"
                className="btn-icon"
                disabled={index === ids.length - 1}
                onClick={() => move(index, 1)}
                aria-label={`Move ${name} down`}
              >
                ↓
              </button>
              <button
                type="button"
                className="btn-icon"
                onClick={() => onChange(ids.filter((item) => item !== id))}
                aria-label={`Take out ${name}`}
              >
                ×
              </button>
            </li>
          )
        })}
      </ol>
      {rest.length > 0 ? (
        <select
          className="input"
          value=""
          aria-label={`Add a person to ${ROLE_TITLE[role].toLowerCase()}`}
          onChange={(event) => onChange([...ids, event.target.value])}
        >
          <option value="">Add a person</option>
          {rest.map((person) => (
            <option key={person.id} value={person.id}>
              {person.name}
            </option>
          ))}
        </select>
      ) : null}
    </fieldset>
  )
}

export interface RotationProps {
  people: Person[]
  version: number
  /** Mondays a rotation can start on, with the order it would have there if nothing changed. */
  starts: { monday: Day; label: string; onCall: string[]; releases: string[] }[]
  confirmed: boolean
}

export function RotationEditor({ people, version, starts, confirmed }: RotationProps) {
  const [open, setOpen] = useState(false)
  const now = starts[0]
  const confirm = useSave(rotationAction)
  return (
    <div className="editor-actions">
      {!confirmed && now ? (
        <form onSubmit={confirm.submit}>
          <input type="hidden" name="version" value={version} />
          <input type="hidden" name="from" value={now.monday} />
          {now.onCall.map((id) => (
            <input key={id} type="hidden" name="onCall" value={id} />
          ))}
          {now.releases.map((id) => (
            <input key={id} type="hidden" name="releases" value={id} />
          ))}
          <button type="submit" className="btn btn-main" disabled={confirm.pending}>
            {confirm.pending ? 'Saving' : 'Confirm this order'}
          </button>
        </form>
      ) : null}
      <button type="button" className="btn" onClick={() => setOpen(true)}>
        Edit rotation
      </button>
      <Problem text={confirm.error} />
      {open ? <RotationForm people={people} version={version} starts={starts} onClose={() => setOpen(false)} /> : null}
    </div>
  )
}

function RotationForm({ people, version, starts, onClose }: Omit<RotationProps, 'confirmed'> & { onClose: () => void }) {
  const initial = starts[1] ?? starts[0]
  const [from, setFrom] = useState(initial?.monday ?? '')
  const [order, setOrder] = useState({ onCall: initial?.onCall ?? [], releases: initial?.releases ?? [] })
  const { error, pending, submit } = useSave(rotationAction, onClose)
  return (
    <Dialog title="Edit rotation" onClose={onClose}>
      <p className="muted">
        Turns change every Monday at 09:00, from the top of each list down. The backup is the next person on that list who is
        free.
      </p>
      <form onSubmit={submit} className="form">
        <input type="hidden" name="version" value={version} />
        <label>
          Starts
          <select
            name="from"
            className="input"
            value={from}
            onChange={(event) => {
              const start = starts.find((item) => item.monday === event.target.value) as RotationProps['starts'][number]
              setFrom(start.monday)
              setOrder({ onCall: start.onCall, releases: start.releases })
            }}
          >
            {starts.map((start) => (
              <option key={start.monday} value={start.monday}>
                {start.label}
              </option>
            ))}
          </select>
        </label>
        <div className="form-pair">
          <Order
            role="onCall"
            ids={order.onCall}
            people={people}
            from={from}
            onChange={(onCall) => setOrder({ ...order, onCall })}
          />
          <Order
            role="releases"
            ids={order.releases}
            people={people}
            from={from}
            onChange={(releases) => setOrder({ ...order, releases })}
          />
        </div>
        <Problem text={error} />
        <div className="form-actions">
          <button type="button" className="btn" onClick={onClose}>
            Cancel
          </button>
          <button type="submit" className="btn btn-main" disabled={pending}>
            {pending ? 'Saving' : 'Save rotation'}
          </button>
        </div>
      </form>
    </Dialog>
  )
}

function PersonForm({ person, version, onClose }: { person: Person | null; version: number; onClose: () => void }) {
  const save = useSave(personAction, onClose)
  const remove = useSave(removePersonAction, onClose)
  return (
    <Dialog title={person ? person.name : 'Add a person'} onClose={onClose}>
      <form onSubmit={save.submit} className="form">
        <input type="hidden" name="version" value={version} />
        <input type="hidden" name="id" value={person?.id ?? ''} />
        <label>
          Name
          <input name="name" className="input" defaultValue={person?.name} maxLength={60} autoComplete="off" required />
        </label>
        <label>
          Work email
          <input name="email" type="email" className="input" defaultValue={person?.email ?? ''} autoComplete="off" />
          <span className="form-hint">The portal knows who is using it by this address.</span>
        </label>
        <label>
          Slack member ID
          <input
            name="slackId"
            className="input"
            defaultValue={person?.slackId ?? ''}
            autoComplete="off"
            placeholder="U0123ABCDEF"
          />
          <span className="form-hint">In Slack: open the profile, then the ⋮ menu, then Copy member ID.</span>
        </label>
        <label className="form-check">
          <input type="checkbox" name="lead" defaultChecked={person?.lead} />
          <span>Lead: can change the rotation and the team</span>
        </label>
        <Problem text={save.error ?? remove.error} />
        <div className="form-actions">
          <button type="button" className="btn" onClick={onClose}>
            Cancel
          </button>
          <button type="submit" className="btn btn-main" disabled={save.pending}>
            {save.pending ? 'Saving' : 'Save'}
          </button>
        </div>
      </form>
      {person ? (
        <form onSubmit={remove.submit} className="dialog-more">
          <input type="hidden" name="version" value={version} />
          <input type="hidden" name="id" value={person.id} />
          <button type="submit" className="btn-text" disabled={remove.pending}>
            Take {person.name} out of the team
          </button>
        </form>
      ) : null}
    </Dialog>
  )
}

/** The phones for the calls after hours. Each person has their own, and a lead can look after the rest. */
export interface PhoneProps {
  saved: Record<string, PhoneView>
  me: string | null
  /** When the portal calls, in words. */
  hours: string
  canTry: boolean
}

const zoneNames = (chosen: string) => [...new Set([chosen, ...Intl.supportedValuesOf('timeZone')])].sort()

function PhoneForm({ person, phones, version, onClose }: { person: Person; phones: PhoneProps; version: number; onClose: () => void }) {
  const saved = phones.saved[person.id]
  const mine = person.id === phones.me
  const zone = saved?.timeZone ?? Intl.DateTimeFormat().resolvedOptions().timeZone
  const save = useSave(phoneAction, onClose)
  const remove = useSave(removePhoneAction, onClose)
  const attempt = useSave(tryCallAction)
  return (
    <Dialog title={mine ? 'Your phone' : `Phone of ${person.name}`} onClose={onClose}>
      <p className="muted">Only for urgent alerts that nobody has taken, from {phones.hours}.</p>
      <form onSubmit={save.submit} className="form">
        <input type="hidden" name="version" value={version} />
        <input type="hidden" name="id" value={person.id} />
        <label>
          Number, with the country code
          <input
            name="number"
            type="tel"
            className="input"
            autoComplete={mine ? 'tel' : 'off'}
            placeholder={saved ? `Saved, ends in ${saved.ends}` : '+1 555 010 0100'}
            required={!saved}
          />
          <span className="form-hint">The portal only shows its last two digits.</span>
        </label>
        <label>
          Time zone
          <select name="timeZone" className="input" defaultValue={zone}>
            {zoneNames(zone).map((name) => (
              <option key={name} value={name}>
                {name.replaceAll('_', ' ')}
              </option>
            ))}
          </select>
        </label>
        <Problem text={save.error ?? remove.error ?? attempt.error} />
        <div className="form-actions">
          <button type="button" className="btn" onClick={onClose}>
            Cancel
          </button>
          <button type="submit" className="btn btn-main" disabled={save.pending}>
            {save.pending ? 'Saving' : 'Save'}
          </button>
        </div>
      </form>
      {saved ? (
        <div className="dialog-more phone-more">
          {mine && phones.canTry ? (
            <form onSubmit={attempt.submit}>
              <button type="submit" className="btn-text" disabled={attempt.pending}>
                Call me to try it
              </button>
              <span className="sub" role="status">
                {attempt.done ? 'Calling you now' : ''}
              </span>
            </form>
          ) : null}
          <form onSubmit={remove.submit}>
            <input type="hidden" name="version" value={version} />
            <input type="hidden" name="id" value={person.id} />
            <button type="submit" className="btn-text" disabled={remove.pending}>
              Remove this phone
            </button>
          </form>
        </div>
      ) : null}
    </Dialog>
  )
}

function PhoneCell({ person, phones, version, canEdit }: { person: Person; phones: PhoneProps; version: number; canEdit: boolean }) {
  const [open, setOpen] = useState(false)
  const saved = phones.saved[person.id]
  const ends = saved ? `Phone ends in ${saved.ends}` : null
  if (!canEdit && person.id !== phones.me) return <span className="sub">{ends ?? 'No phone yet'}</span>
  return (
    <>
      <button type="button" className="btn-text" onClick={() => setOpen(true)}>
        {ends ?? 'Add phone'}
        <span className="sr-only">, {person.name}</span>
      </button>
      {open ? <PhoneForm person={person} phones={phones} version={version} onClose={() => setOpen(false)} /> : null}
    </>
  )
}

export interface TeamProps {
  people: Person[]
  version: number
  canEdit: boolean
  phones?: PhoneProps | null
}

export function TeamList({ people, version, canEdit, phones }: TeamProps) {
  const [editing, setEditing] = useState<Person | 'new' | null>(null)
  return (
    <>
      <ul className="changes team">
        {people.map((person) => (
          <li key={person.id}>
            <span>
              {person.name}
              {person.lead ? <span className="you">Lead</span> : null}
              {person.slackId ? null : <span className="sub team-missing">No Slack ID yet, so messages cannot mention them</span>}
            </span>
            <span className="team-side">
              {phones ? <PhoneCell person={person} phones={phones} version={version} canEdit={canEdit} /> : null}
              {canEdit ? (
                <button type="button" className="btn-text" onClick={() => setEditing(person)}>
                  Edit<span className="sr-only"> {person.name}</span>
                </button>
              ) : null}
            </span>
          </li>
        ))}
      </ul>
      {canEdit ? (
        <button type="button" className="btn" onClick={() => setEditing('new')}>
          Add a person
        </button>
      ) : null}
      {editing ? (
        <PersonForm person={editing === 'new' ? null : editing} version={version} onClose={() => setEditing(null)} />
      ) : null}
    </>
  )
}
