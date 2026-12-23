/** A key of Twilio, which can be one that only starts calls, and the number that the calls come from. */
export interface TwilioAccess {
  account: string
  key: string
  secret: string
  from: string
}

export function twilioAccess(env: Record<string, string | undefined> = process.env): TwilioAccess | null {
  const { ON_CALL_TWILIO_ACCOUNT: account, ON_CALL_TWILIO_KEY: key, ON_CALL_TWILIO_SECRET: secret, ON_CALL_TWILIO_FROM: from } = env
  return account && key && secret && from ? { account, key, secret, from } : null
}

const NO_ACCESS = 'Twilio does not accept the access of the portal.'
const BAD_NUMBER = 'Twilio says that this number cannot be called.'
const REASONS: Record<number, string> = {
  10004: 'Twilio has too many calls of this account at once.',
  20003: NO_ACCESS,
  21210: 'The number that the portal calls from is not in the Twilio account.',
  21211: BAD_NUMBER,
  21212: 'The number that the portal calls from is not valid.',
  21214: BAD_NUMBER,
  21215: 'The Twilio account is not allowed to call that country.',
  21216: 'Twilio blocked the call.',
  21217: BAD_NUMBER,
  21219: 'The Twilio account is on trial, and can only call numbers verified there.',
}

/** What Twilio answers has the number in it, so only its code is kept. */
export async function twilioProblem(response: Response): Promise<string> {
  const answer = (await response.json().catch(() => null)) as { code?: unknown } | null
  const code = Number(answer?.code ?? 0)
  if (REASONS[code]) return REASONS[code]
  if (response.status === 401) return NO_ACCESS
  return `Twilio did not start the call (${code ? `error ${code}` : response.status}).`
}

const inXml = (text: string) => text.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;')

/** Calls a number and reads the words aloud, twice, because who answers may be waking up. */
export async function startCall({ account, key, secret, from }: TwilioAccess, to: string, words: string): Promise<void> {
  const say = `<Say>${inXml(words)}</Say>`
  let response: Response
  try {
    response = await fetch(`https://api.twilio.com/2010-04-01/Accounts/${encodeURIComponent(account)}/Calls.json`, {
      method: 'POST',
      headers: { authorization: `Basic ${Buffer.from(`${key}:${secret}`).toString('base64')}`, accept: 'application/json' },
      body: new URLSearchParams({ To: to, From: from, Twiml: `<Response>${say}<Pause length="1"/>${say}</Response>` }),
      cache: 'no-store',
      signal: AbortSignal.timeout(15_000),
    })
  } catch (cause) {
    throw new Error('Twilio did not answer.', { cause })
  }
  if (!response.ok) throw new Error(await twilioProblem(response))
}
