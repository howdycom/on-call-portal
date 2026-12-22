/** A new one for each answer. Next puts it on its own scripts, and the browser runs no other. */
export const newNonce = (): string => Buffer.from(crypto.getRandomValues(new Uint8Array(16))).toString('base64')

export interface Place {
  hosted: boolean
  /** While changing the portal, React needs eval to explain its errors. */
  development: boolean
}

/** Everything the pages load comes from the portal itself, so that is all the browser may load, send to, or be framed by. */
export function contentPolicy(nonce: string, { hosted, development }: Place): string {
  return [
    "default-src 'none'",
    `script-src 'self' 'nonce-${nonce}' 'strict-dynamic'${development ? " 'unsafe-eval'" : ''}`,
    `style-src 'self' ${development ? "'unsafe-inline'" : `'nonce-${nonce}'`}`,
    // The charts set the size of each bar in its style attribute, which cannot carry a nonce.
    "style-src-attr 'unsafe-inline'",
    "img-src 'self'",
    "font-src 'self'",
    "connect-src 'self'",
    "form-action 'self'",
    "base-uri 'none'",
    "frame-ancestors 'none'",
    ...(hosted ? ['upgrade-insecure-requests'] : []),
  ].join('; ')
}

/** Sent with every answer, also when the portal lets nobody in. */
export const securityHeaders = (nonce: string, place: Place): Record<string, string> => ({
  'content-security-policy': contentPolicy(nonce, place),
  'x-frame-options': 'DENY',
  'x-content-type-options': 'nosniff',
  'referrer-policy': 'same-origin',
  'permissions-policy': 'camera=(), microphone=(), geolocation=(), payment=(), usb=()',
  'cross-origin-opener-policy': 'same-origin',
  'cross-origin-resource-policy': 'same-origin',
  'x-robots-tag': 'noindex, nofollow',
  ...(place.hosted ? { 'strict-transport-security': 'max-age=63072000' } : {}),
})
