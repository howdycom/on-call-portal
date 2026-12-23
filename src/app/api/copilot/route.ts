import { answer } from '../../../lib/copilot/ask.ts'
import { portalData } from '../../../lib/copilot/data.ts'
import { FAILED } from '../../../lib/copilot/limits.ts'
import { mayAsk, QUESTIONS_PER_HOUR, readQuestion } from '../../../lib/copilot/question.ts'
import { isHosted } from '../../../lib/hosted.ts'
import { whoAmI } from '../../../lib/on-call/session.ts'
import { readOnCall } from '../../../lib/on-call/store.ts'

const refuse = (status: number, error: string) => Response.json({ error }, { status, headers: { 'cache-control': 'no-store' } })

function failed(error: unknown) {
  console.error('The copilot could not answer', error)
  return refuse(502, FAILED)
}

/** Answers one question about what the portal shows, as text that arrives while Claude writes it. It only reads. */
export async function POST(request: Request): Promise<Response> {
  const key = process.env.ANTHROPIC_API_KEY
  if (!key) return refuse(404, 'This portal has no copilot.')
  // Browsers say where a request comes from, so another website cannot spend the questions of who has the portal open.
  if (request.headers.get('sec-fetch-site') !== 'same-origin') return refuse(403, 'Ask from the portal.')
  const asked = readQuestion(await request.json().catch(() => null))
  if (!asked) return refuse(400, 'That question could not be read. Try a shorter one.')

  const stop = new AbortController()
  try {
    const state = await readOnCall()
    const { email, person } = await whoAmI(state, () => request.headers)
    if (isHosted() && !email) return refuse(403, 'Sign in to ask.')
    if (!mayAsk(email, Date.now())) return refuse(429, `That was ${QUESTIONS_PER_HOUR} questions in an hour. Try again later.`)

    const signal = AbortSignal.any([request.signal, stop.signal])
    const data = await portalData(state, [...asked.earlier.map((turn) => turn.question), asked.question], asked.alert)
    const pieces = answer({ ...asked, key, data, name: person?.name ?? null, signal })
    // Until there is something to read, a failure can still be told as one.
    const first = await pieces.next()
    if (first.done) return failed(new Error('Claude gave an empty answer.'))
    const text = new TextEncoder()
    const body = new ReadableStream<Uint8Array>({
      start: (controller) => controller.enqueue(text.encode(first.value)),
      async pull(controller) {
        try {
          const { done, value } = await pieces.next()
          if (done) controller.close()
          else controller.enqueue(text.encode(value))
        } catch (error) {
          console.error('The copilot stopped in the middle of an answer', error)
          controller.error(error)
        }
      },
      cancel: () => stop.abort(),
    })
    // Without “no-transform” the answer is compressed, and then it arrives all at once.
    return new Response(body, {
      headers: { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store, no-transform' },
    })
  } catch (error) {
    return failed(error)
  }
}
