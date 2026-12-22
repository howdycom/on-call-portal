import { NextResponse, type NextRequest } from 'next/server'
import { isHosted } from './lib/hosted.ts'
import { newNonce, securityHeaders } from './lib/security-headers.ts'
import { signedInEmail } from './lib/sign-in.ts'

const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1'])

/**
 * Hosted, only who Google signed in gets an answer, even if somebody turns the sign-in off by mistake. On a computer there is
 * no sign-in, so only that computer may read it, whatever name a website points at it.
 */
export async function proxy(request: NextRequest) {
  const hosted = isHosted()
  const headers = securityHeaders(newNonce(), { hosted, development: process.env.NODE_ENV === 'development' })
  const host = (request.headers.get('host') ?? '').replace(/:\d+$/, '')
  const allowed = hosted ? (await signedInEmail(request.headers)) !== null : LOCAL_HOSTS.has(host)
  if (!allowed) return new NextResponse('Not available', { status: 403, headers })

  // Next reads the nonce for its scripts from this header of the request.
  const forNext = new Headers(request.headers)
  forNext.set('content-security-policy', headers['content-security-policy'] as string)
  const response = NextResponse.next({ request: { headers: forNext } })
  for (const [name, value] of Object.entries(headers)) response.headers.set(name, value)
  return response
}
