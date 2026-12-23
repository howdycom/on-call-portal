'use server'

import { revalidatePath } from 'next/cache'
import { callToTry } from '../../lib/on-call/calls.ts'
import {
  addCover,
  removeCover,
  removePerson,
  removePhone,
  RuleError,
  savePerson,
  savePhone,
  saveRotation,
} from '../../lib/on-call/changes.ts'
import { shiftDay, SLOTS } from '../../lib/on-call/schedule.ts'
import { whoAmI } from '../../lib/on-call/session.ts'
import { changeOnCall, readOnCall } from '../../lib/on-call/store.ts'
import type { OnCallState, Person, Slot } from '../../lib/on-call/types.ts'

export interface ActionResult {
  error: string | null
  done: number
}

const text = (form: FormData, name: string) => {
  const value = form.get(name)
  return typeof value === 'string' ? value : ''
}
const list = (form: FormData, name: string) => form.getAll(name).filter((value): value is string => typeof value === 'string')

/** Every change runs here: who asks is told by the session, never by the form, and the rules decide if it is allowed. */
async function apply(form: FormData, change: (state: OnCallState, actor: Person) => OnCallState): Promise<ActionResult> {
  try {
    const { person } = await whoAmI(await readOnCall())
    if (!person) throw new RuleError('You are not in the on-call team, so you cannot change the schedule.')
    await changeOnCall(Number(text(form, 'version')), (state) => {
      const actor = state.people.find((item) => item.id === person.id)
      if (!actor) throw new RuleError('You are not in the on-call team, so you cannot change the schedule.')
      return change(state, actor)
    })
  } catch (error) {
    if (error instanceof RuleError) return { error: error.message, done: 0 }
    console.error('Could not change the on-call schedule', error)
    return { error: 'The change could not be saved. Try again.', done: 0 }
  }
  revalidatePath('/', 'layout')
  return { error: null, done: Date.now() }
}

export async function coverAction(_: ActionResult, form: FormData): Promise<ActionResult> {
  const slot = SLOTS.find((item): item is Slot => item === text(form, 'slot'))
  if (!slot) return { error: 'Choose what to hand over.', done: 0 }
  const now = Date.now()
  const request = {
    slot,
    from: text(form, 'from'),
    to: text(form, 'to'),
    personId: text(form, 'person'),
    swap: text(form, 'swap') === 'on',
    note: text(form, 'note'),
  }
  return apply(form, (state, actor) => addCover(state, request, actor, shiftDay(now), now))
}

export async function undoCoverAction(_: ActionResult, form: FormData): Promise<ActionResult> {
  const now = Date.now()
  return apply(form, (state, actor) => removeCover(state, text(form, 'cover'), actor, shiftDay(now), now))
}

export async function rotationAction(_: ActionResult, form: FormData): Promise<ActionResult> {
  const now = Date.now()
  const request = { from: text(form, 'from'), onCall: list(form, 'onCall'), releases: list(form, 'releases') }
  return apply(form, (state, actor) => saveRotation(state, request, actor, shiftDay(now), now))
}

export async function personAction(_: ActionResult, form: FormData): Promise<ActionResult> {
  const now = Date.now()
  const request = {
    id: text(form, 'id') || null,
    name: text(form, 'name'),
    slackId: text(form, 'slackId'),
    email: text(form, 'email'),
    lead: text(form, 'lead') === 'on',
  }
  return apply(form, (state, actor) => savePerson(state, request, actor, now))
}

export async function removePersonAction(_: ActionResult, form: FormData): Promise<ActionResult> {
  const now = Date.now()
  return apply(form, (state, actor) => removePerson(state, text(form, 'id'), actor, shiftDay(now), now))
}

export async function phoneAction(_: ActionResult, form: FormData): Promise<ActionResult> {
  const now = Date.now()
  const request = { personId: text(form, 'id'), number: text(form, 'number'), timeZone: text(form, 'timeZone') }
  return apply(form, (state, actor) => savePhone(state, request, actor, now))
}

export async function removePhoneAction(_: ActionResult, form: FormData): Promise<ActionResult> {
  const now = Date.now()
  return apply(form, (state, actor) => removePhone(state, text(form, 'id'), actor, now))
}

/** It only calls who asks, at the number that person saved, so it takes nothing from the form. */
export async function tryCallAction(): Promise<ActionResult> {
  const now = Date.now()
  try {
    const state = await readOnCall()
    const { person } = await whoAmI(state)
    if (!person) throw new RuleError('You are not in the on-call team.')
    await callToTry(state, person, now)
  } catch (error) {
    if (error instanceof RuleError) return { error: error.message, done: 0 }
    console.error('Could not make a call to try it', error)
    return { error: 'The call could not be made. Try again.', done: 0 }
  }
  return { error: null, done: now }
}
