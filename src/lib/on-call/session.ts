import { headers } from 'next/headers'
import { isHosted } from '../hosted.ts'
import { signedInEmail } from '../sign-in.ts'
import { googleAccount } from '../tokens.ts'
import type { OnCallState, Person } from './types.ts'

/** On a computer there is no sign-in, so the person is whoever owns its Google Cloud session. */
async function currentEmail(): Promise<string | null> {
  if (isHosted()) return signedInEmail(await headers())
  try {
    return (await googleAccount()).toLowerCase()
  } catch (error) {
    console.error('Could not tell who is using the portal', error)
    return null
  }
}

export async function whoAmI(state: OnCallState): Promise<{ email: string | null; person: Person | null }> {
  const email = await currentEmail()
  return { email, person: state.people.find((person) => email !== null && person.email === email) ?? null }
}
