import { createPublicKey, verify, type JsonWebKey } from 'node:crypto'

/** Google signs in the person before a request reaches the portal, and signs who it is in this header. */
const HEADER = 'x-goog-iap-jwt-assertion'
const KEYS_URL = 'https://www.gstatic.com/iap/verify/public_key-jwk'
const ISSUER = 'https://cloud.google.com/iap'
const SKEW_SECONDS = 30
const ASK_AGAIN_MS = 60_000

export type SigningKey = JsonWebKey & { kid?: string }

const read = (text: string): Record<string, unknown> => {
  const value: unknown = JSON.parse(Buffer.from(text, 'base64url').toString('utf8'))
  return typeof value === 'object' && value !== null ? (value as Record<string, unknown>) : {}
}

/** The address in a proof from Google, or null when anything about it is wrong. */
export function emailOf(proof: string, keys: SigningKey[], audience: string, now: number): string | null {
  const [header, payload, signature, ...rest] = proof.split('.')
  if (!header || !payload || !signature || rest.length > 0) return null
  try {
    const { alg, kid } = read(header)
    const key = keys.find((item) => item.kid !== undefined && item.kid === kid)
    if (alg !== 'ES256' || !key) return null
    const signed = verify(
      'sha256',
      Buffer.from(`${header}.${payload}`),
      { key: createPublicKey({ key, format: 'jwk' }), dsaEncoding: 'ieee-p1363' },
      Buffer.from(signature, 'base64url'),
    )
    const { iss, aud, exp, iat, email } = read(payload)
    const seconds = now / 1000
    const inTime =
      typeof exp === 'number' && typeof iat === 'number' && exp > seconds - SKEW_SECONDS && iat < seconds + SKEW_SECONDS
    return signed && inTime && iss === ISSUER && aud === audience && typeof email === 'string' ? email.toLowerCase() : null
  } catch {
    return null
  }
}

const known: { keys: SigningKey[]; at: number; asking: Promise<void> | null } = { keys: [], at: -Infinity, asking: null }

async function askForKeys(): Promise<void> {
  const response = await fetch(KEYS_URL, { cache: 'no-store', signal: AbortSignal.timeout(10_000) })
  if (!response.ok) throw new Error(`Google did not give the keys of the sign-in (${response.status}).`)
  known.keys = ((await response.json()) as { keys: SigningKey[] }).keys
  known.at = Date.now()
}

/**
 * Google changes its keys from time to time, so one the portal does not know makes it ask again, once a minute at most. Everybody
 * who arrives meanwhile waits for the same answer.
 */
async function signingKeys(proof: string): Promise<SigningKey[]> {
  const kid = kidOf(proof)
  if (known.keys.some((key) => key.kid === kid)) return known.keys
  if (!known.asking && Date.now() - known.at > ASK_AGAIN_MS) {
    known.asking = askForKeys().finally(() => {
      known.asking = null
    })
  }
  await known.asking
  return known.keys
}

function kidOf(proof: string): unknown {
  try {
    return read(proof.split('.')[0] as string).kid
  } catch {
    return null
  }
}

/** Who is asking, on the hosted portal. Null means that Google did not sign them in, and then nothing is shown. */
export async function signedInEmail(headers: Pick<Headers, 'get'>, audience = process.env.IAP_AUDIENCE): Promise<string | null> {
  const proof = headers.get(HEADER)
  if (!proof || !audience) return null
  try {
    return emailOf(proof, await signingKeys(proof), audience, Date.now())
  } catch (error) {
    console.error('Could not check who is signed in', error)
    return null
  }
}
