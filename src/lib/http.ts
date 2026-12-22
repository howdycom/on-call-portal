import { isHosted } from './hosted.ts'

const LOGIN: Record<string, string> = { GitHub: 'gh auth login', 'Google Cloud': 'gcloud auth login' }

export function describeFailure(service: string, status: number, hosted = isHosted()): string {
  if (status === 401)
    return hosted
      ? `${service} does not accept the access of the portal.`
      : `The ${service} session is not valid. Run "${LOGIN[service] ?? 'the login command'}".`
  if (status === 403 || status === 404)
    return hosted ? `The portal cannot read this in ${service}.` : `Your ${service} account cannot read this.`
  if (status === 429) return `${service} is limiting how often it can be asked. The portal will try again.`
  return `${service} answered with an error (${status}). The portal will try again.`
}

export class HttpError extends Error {
  readonly status: number
  constructor(service: string, status: number, detail: string) {
    super(describeFailure(service, status), { cause: detail })
    this.status = status
  }
}

export async function request<T>(
  service: string,
  url: string,
  init: { token: string; method?: string; body?: unknown; timeout?: number },
): Promise<T> {
  const response = await send(service, url, init)
  return (await response.json()) as T
}

export async function requestBytes(service: string, url: string, init: { token: string }): Promise<Buffer> {
  return Buffer.from(await (await send(service, url, init)).arrayBuffer())
}

/** The answer itself, for who needs more than its content. */
export async function send(
  service: string,
  url: string,
  init: { token: string; method?: string; body?: unknown; timeout?: number },
): Promise<Response> {
  let response: Response
  try {
    response = await fetch(url, {
      method: init.method ?? 'GET',
      headers: {
        authorization: `Bearer ${init.token}`,
        accept: 'application/json',
        'user-agent': 'internal-dashboard',
        ...(init.body ? { 'content-type': 'application/json' } : {}),
      },
      body: init.body ? JSON.stringify(init.body) : undefined,
      cache: 'no-store',
      signal: AbortSignal.timeout(init.timeout ?? 30_000),
    })
  } catch (cause) {
    throw new Error(`${service} did not answer. The portal will try again.`, { cause })
  }
  if (!response.ok) throw new HttpError(service, response.status, (await response.text()).slice(0, 160))
  return response
}

export async function mapLimit<T, R>(items: T[], limit: number, worker: (item: T) => Promise<R>): Promise<R[]> {
  const results = new Array<R>(items.length)
  let next = 0
  await Promise.all(
    Array.from({ length: Math.min(limit, items.length) }, async () => {
      while (next < items.length) {
        const index = next++
        results[index] = await worker(items[index] as T)
      }
    }),
  )
  return results
}
