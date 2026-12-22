/** Cloud Run sets K_SERVICE. There the portal has its own accounts and a sign-in, instead of the sessions of one computer. */
export const isHosted = (env: Record<string, string | undefined> = process.env): boolean => Boolean(env.K_SERVICE)

/** The address of a page, for who reads it outside the portal. Null on a computer, where nobody else can open it. */
export const pageAddress = (path: string, env: Record<string, string | undefined> = process.env): string | null =>
  env.PORTAL_URL ? new URL(path, env.PORTAL_URL).href : null
