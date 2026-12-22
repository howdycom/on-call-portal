import { headers } from 'next/headers'
import { isHosted } from '../hosted.ts'
import { signedInEmail } from '../sign-in.ts'
import { googleAccount } from '../tokens.ts'
import type { OnCallState, Person } from './types.ts'

type From = () => Pick<Headers, 'get'> | Promise<Pick<Headers, 'get'>>

/** On a computer there is no sign-in, so the person is whoever owns its Google Cloud session. */
async function currentEmail(from: From): Promise<string | null> {
  if (isHosted()) return signedInEmail(await from())
  try {
    return (await googleAccount()).toLowerCase()
  } catch (error) {
    console.error('Could not tell who is using the portal', error)
    return null
  }
}

/** The pages read the headers of their request. A route that has them already gives them. */
export async function whoAmI(
  state: OnCallState,
  from: From = headers,
): Promise<{ email: string | null; person: Person | null }> {
  const email = await currentEmail(from)
  return { email, person: state.people.find((person) => email !== null && person.email === email) ?? null }
}
