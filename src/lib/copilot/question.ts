import { z } from 'zod'
import { MAX_ANSWER, MAX_EARLIER, MAX_QUESTION, type Question } from './limits.ts'

/** With a key, everybody who can open the portal has the copilot. Without one there is nothing to show. */
export const hasCopilot = (): boolean => Boolean(process.env.ANTHROPIC_API_KEY)

const question = z.string().trim().min(1).max(MAX_QUESTION)
const schema = z.strictObject({
  page: z.string().startsWith('/').max(300),
  question,
  // A message in Slack, or what Sentry or Datadog call it.
  alert: z
    .string()
    .max(60)
    .regex(/^(?:[A-Z0-9]+-\d+\.\d+|(?:sentry|datadog)-\d+)$/)
    .optional(),
  earlier: z.array(z.strictObject({ question, answer: z.string().trim().min(1).max(MAX_ANSWER) })).max(MAX_EARLIER),
})

export const readQuestion = (body: unknown): Question | null => schema.safeParse(body).data ?? null

const HOUR = 3_600_000
export const QUESTIONS_PER_HOUR = 40

const asked = new Map<string | null, number[]>()

/** Each question costs money, so nobody can ask without end. There is one portal, so its memory is enough to count them. */
export function mayAsk(email: string | null, now: number): boolean {
  const recent = (asked.get(email) ?? []).filter((at) => now - at < HOUR)
  const allowed = recent.length < QUESTIONS_PER_HOUR
  asked.set(email, allowed ? [...recent, now] : recent)
  return allowed
}
