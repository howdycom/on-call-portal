// @vitest-environment jsdom
import { cleanup, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import assert from 'node:assert/strict'
import { afterEach, beforeEach, test } from 'vitest'
import { connect } from '../demo/network.mjs'
import { Answer } from '../src/components/answer.tsx'
import { Copilot, ExplainButton } from '../src/components/copilot.tsx'
import { FindingList } from '../src/components/findings.tsx'
import { SignalList } from '../src/components/signals.tsx'
import { MAX_EARLIER, MAX_QUESTION, type Question } from '../src/lib/copilot/limits.ts'
import { broken, finding, group, NOW, ok, team, trackedError } from './support/fixtures.ts'

/** The answers of the server, which each test writes by hand. The route has its own tests, in copilot.test.ts. */
class Reply {
  private controller!: ReadableStreamDefaultController<Uint8Array>
  readonly response = new Response(new ReadableStream<Uint8Array>({ start: (controller) => void (this.controller = controller) }))
  say = (text: string) => this.controller.enqueue(new TextEncoder().encode(text))
  end = () => this.controller.close()
  break = () => this.controller.error(new TypeError('network error'))
}
const said = (text: string) => () => new Response(text)

let answers: (() => Response)[]
let sent: { asked: Question; signal: AbortSignal }[]

beforeEach(() => {
  answers = []
  sent = []
  window.history.replaceState(null, '', '/releases?product=shop')
  connect(Date.now(), (address, init) => {
    assert.equal(address, '/api/copilot')
    sent.push({ asked: JSON.parse(String(init?.body)) as Question, signal: init?.signal as AbortSignal })
    return (answers.shift() as () => Response)()
  })
})
afterEach(cleanup)

const show = () =>
  render(
    <Copilot>
      <h3>The export license check keeps failing</h3>
      <ExplainButton question="Explain this problem to me: “The export license check keeps failing”, in Studio." />
    </Copilot>,
  )
const button = (name: string | RegExp) => screen.getByRole('button', { name })
const panel = () => screen.queryByRole('complementary', { name: 'Copilot' })
const field = () => screen.getByRole<HTMLTextAreaElement>('textbox', { name: 'Your question' })
const log = () => screen.getByRole('log')

test('the button opens the panel ready to write, and Escape goes back to where one was', async () => {
  const user = userEvent.setup()
  show()
  assert.ok(!panel())
  await user.click(button('Ask the copilot'))
  await waitFor(() => assert.ok(document.activeElement === field()))
  assert.ok(!screen.queryByRole('button', { name: 'Ask the copilot' }))
  await user.keyboard('a{Escape}')
  assert.ok(!panel())
  await waitFor(() => assert.ok(document.activeElement === button('Ask the copilot')))
  await user.click(button('Ask the copilot'))
  await user.click(button('Close the copilot'))
  assert.ok(!panel())
})

test('with the panel already open, closing it still goes back to where one was before', async () => {
  const user = userEvent.setup()
  answers = [said('It is the license.')]
  show()
  await user.click(button('Ask the copilot'))
  await user.click(button(/^Explain this/))
  await screen.findByText('It is the license.')
  await user.click(button('Close the copilot'))
  await waitFor(() => assert.ok(document.activeElement === button('Ask the copilot')))
})

test('“Explain this” asks about that problem, and the answer shows as it arrives', async () => {
  const user = userEvent.setup()
  const reply = new Reply()
  answers = [() => reply.response]
  show()
  await user.click(button(/^Explain this/))
  await waitFor(() => assert.ok(document.activeElement === panel()))
  assert.ok(await within(log()).findByText('Reading the portal'))
  assert.equal(log().getAttribute('aria-busy'), 'true')
  await waitFor(() => assert.equal(sent.length, 1))
  assert.deepEqual(sent[0]?.asked, {
    page: '/releases?product=shop',
    question: 'Explain this problem to me: “The export license check keeps failing”, in Studio.',
    earlier: [],
  })
  reply.say('Studio could **stop')
  assert.ok(await screen.findByText('Studio could **stop'))
  assert.ok(!screen.queryByText('Reading the portal'))
  reply.say(' exporting**.')
  assert.equal((await screen.findByText('stop exporting')).tagName, 'STRONG')
  reply.end()
  await waitFor(() => assert.equal(log().getAttribute('aria-busy'), 'false'))
})

test('Enter sends the question with the ones before, and Shift and Enter makes a new line', async () => {
  const user = userEvent.setup()
  answers = Array.from({ length: MAX_EARLIER + 2 }, (_, index) => said(`Answer ${index}.`))
  show()
  await user.click(button('Ask the copilot'))
  await user.click(button('Who is on call, and who is next?'))
  await screen.findByText('Answer 0.')
  for (let index = 1; index <= MAX_EARLIER + 1; index++) {
    await user.type(field(), `Question ${index}{Shift>}{Enter}{/Shift}please{Enter}`)
    await screen.findByText(`Answer ${index}.`)
    assert.equal(field().value, '')
  }
  assert.equal(sent.at(-1)?.asked.question, `Question ${MAX_EARLIER + 1}\nplease`)
  assert.deepEqual(
    sent.at(-1)?.asked.earlier.map((turn) => turn.answer),
    ['Answer 1.', 'Answer 2.', 'Answer 3.', 'Answer 4.'],
  )
  await user.type(field(), '  {Enter}')
  await user.click(button('Ask'))
  assert.equal(sent.length, MAX_EARLIER + 2)

  await user.click(button('Start over'))
  assert.ok(button('What needs attention right now?'))
  assert.ok(!screen.queryByText('Answer 1.'))
})

test('a new question stops the one before, and so does closing the page', async () => {
  const user = userEvent.setup()
  const [first, second] = [new Reply(), new Reply()]
  answers = [() => first.response, () => second.response]
  const { unmount } = show()
  await user.click(button(/^Explain this/))
  await waitFor(() => assert.equal(sent.length, 1))
  first.say('The first')
  await screen.findByText('The first')
  await waitFor(() => assert.ok(document.activeElement === panel()))
  await user.type(field(), `${'a'.repeat(MAX_QUESTION - 1)}bc`)
  assert.equal(field().value.length, MAX_QUESTION)
  await user.click(button('Ask'))
  await waitFor(() => assert.equal(sent.length, 2))
  assert.deepEqual([sent[0]?.signal.aborted, sent[1]?.signal.aborted], [true, false])
  first.say(' is late')
  second.say('The second')
  await screen.findByText('The second')
  assert.ok(!screen.queryByText(/The first/))
  unmount()
  assert.equal(sent[1]?.signal.aborted, true)
})

test('a failure says what the portal says about it, and the same question can be asked again', async () => {
  const user = userEvent.setup()
  const cut = new Reply()
  answers = [
    () => Response.json({ error: 'That was 40 questions in an hour. Try again later.' }, { status: 429 }),
    () => new Response('Not available', { status: 403 }),
    () => cut.response,
    said('It is well.'),
  ]
  show()
  await user.click(button(/^Explain this/))
  assert.match((await screen.findByRole('alert')).textContent, /^That was 40 questions in an hour/)
  await user.click(button('Ask again'))
  await screen.findByText(/^The copilot could not answer\./)
  await user.click(button('Ask again'))
  await waitFor(() => assert.equal(sent.length, 3))
  cut.say('It is')
  await screen.findByText('It is')
  cut.break()
  assert.match((await screen.findByRole('alert')).textContent, /^The copilot could not answer\./)
  assert.ok(screen.getByText('It is'))
  await user.click(button('Ask again'))
  await screen.findByText('It is well.')
  assert.ok(!screen.queryByRole('alert'))
  assert.deepEqual(new Set(sent.map(({ asked }) => asked.question)).size, 1)
  assert.deepEqual(sent.at(-1)?.asked.earlier, [])
})

test('about an alert, the question says which one, and so does what comes after it', async () => {
  const user = userEvent.setup()
  answers = [said('It is the disk.'), () => new Response('', { status: 502 }), said('Ana.'), said('Beto.')]
  const twins = [group({ id: 'C1-1.1', key: 'a' }), group({ id: 'C1-2.2', key: 'b' })]
  render(
    <Copilot>
      <SignalList slack={ok(twins)} errors={null} monitors={null} findings={[]} state={team()} now={NOW} />
    </Copilot>,
  )
  await user.click(screen.getAllByRole('button', { name: /^Explain this/ })[1] as HTMLElement)
  await screen.findByText('It is the disk.')
  await waitFor(() => assert.ok(document.activeElement === panel()))
  await user.type(field(), 'Who said it?{Enter}')
  await user.click(await screen.findByRole('button', { name: 'Ask again' }))
  await screen.findByText('Ana.')
  assert.deepEqual(sent.map(({ asked }) => asked.alert), ['C1-2.2', 'C1-2.2', 'C1-2.2'])

  await user.click(button('Start over'))
  await user.click(button('Who is on call, and who is next?'))
  await screen.findByText('Beto.')
  assert.equal(sent.at(-1)?.asked.alert, undefined)
})

test('about an error, its numbers are above the answer from the beginning, and only for that question', async () => {
  const user = userEvent.setup()
  const reply = new Reply()
  answers = [() => reply.response, said('Nobody.')]
  const taken = group({ key: 'sentry-2', id: 'C1-2.2', eyes: ['UBETO0001'] })
  render(
    <Copilot>
      <SignalList
        slack={ok([taken])}
        errors={ok([trackedError(), trackedError({ key: 'sentry-2', people: 0, days: [...Array(13).fill(0), 31] })])}
        monitors={null}
        findings={[]}
        state={team()}
        now={NOW}
      />
    </Copilot>,
  )
  const [first, second] = screen.getAllByRole('button', { name: /^Explain this/ }) as [HTMLElement, HTMLElement]
  await user.click(first)
  // The panel takes the focus a moment later, and what is written before that is lost.
  await waitFor(() => assert.ok(document.activeElement === panel()))
  assert.ok(await within(log()).findByText('Reading the portal'))
  const facts = () => [...log().querySelectorAll('dl > div')].map((row) => [...row.children].map((part) => part.textContent))
  assert.deepEqual(facts(), [
    ['Last 7 days', '142 times, 6 in the 7 before'],
    ['First time', '51 days ago'],
  ])
  assert.ok(within(log()).getByRole('img', { name: /^The coupon is applied twice: times per day over 14 days, highest 33$/ }))
  assert.equal(sent[0]?.asked.alert, 'sentry-1')
  assert.equal(sent[0]?.asked.question, 'Explain this error to me: “The coupon is applied twice”, in Shop, from Sentry.')
  reply.say('Look at it now.')
  reply.end()
  await screen.findByText('Look at it now.')
  await user.type(field(), 'Who has it?{Enter}')
  await screen.findByText('Nobody.')
  assert.equal(log().querySelectorAll('dl').length, 1)

  answers = [said('Beto.')]
  await user.click(button('Start over'))
  await user.click(second)
  await screen.findByText('Beto.')
  assert.deepEqual(facts()[0], ['Last 7 days', '31 times, none in the 7 before'])
  assert.equal(sent.at(-1)?.asked.alert, 'C1-2.2')
})

test('a problem that also has an alert in Slack asks with it, and one that does not asks without', async () => {
  const user = userEvent.setup()
  answers = [said('One.'), said('Two.'), said('Three.')]
  const problems = [finding(), finding({ id: 'other', part: 'studio-other', title: 'Another one' })]
  const slack = ok([group({ id: 'C1-3.3', names: ['studio-thumbnails'] })])
  const list = (snapshot: Parameters<typeof FindingList>[0]['slack']) => (
    <Copilot>
      <FindingList findings={problems} state={team()} slack={snapshot} now={NOW} />
    </Copilot>
  )
  const { rerender } = render(list(slack))
  const [first, second] = screen.getAllByRole('button', { name: /^Explain this/ }) as [HTMLElement, HTMLElement]
  await user.click(first)
  await screen.findByText('One.')
  await user.click(second)
  await screen.findByText('Two.')
  rerender(list(broken('Slack does not answer')))
  await user.click(first)
  await screen.findByText('Three.')
  assert.deepEqual(sent.map(({ asked }) => asked.alert), ['C1-3.3', undefined, undefined])
})

test('in a portal without a copilot, nothing offers it', () => {
  const { container } = render(<ExplainButton question="Why?" />)
  assert.equal(container.innerHTML, '')
})

test('an answer has paragraphs, lists, links, bold and code, and nothing else becomes HTML', () => {
  const { container } = render(
    <Answer
      text={[
        'It runs `studio-export \\[x]`,',
        'see **[the runs](https://acme.example/runs)** or [**Health**](/health?product=studio).',
        '',
        'Then:',
        '1. Open the runs',
        '',
        '2. Read the error',
        'It says why.',
        '3) Renew it',
        '- \\[a](https://evil.example/)',
        '* <img src=x onerror=alert(1)>',
        '',
        '',
        'Done',
      ].join('\n')}
    />,
  )
  assert.equal(
    container.innerHTML,
    [
      '<p>It runs <code>studio-export [x]</code>, see ',
      '<strong><a href="https://acme.example/runs" target="_blank" rel="noreferrer" class="link">the runs</a></strong> or ',
      '<a class="link" href="/health?product=studio"><strong>Health</strong></a>.</p>',
      '<p>Then:</p>',
      '<ol start="1"><li>Open the runs</li><li>Read the error</li></ol>',
      '<p>It says why.</p>',
      '<ol start="3"><li>Renew it</li></ol>',
      '<ul><li>[a](https://evil.example/)</li><li>&lt;img src=x onerror=alert(1)&gt;</li></ul>',
      '<p>Done</p>',
    ].join(''),
  )
})
