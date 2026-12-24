/**
 * A link: [label](address), in one line. The label can have a pair of brackets inside, as some titles do. After a backslash it is
 * only text.
 */
export const LINK = /(?<!\\)\[((?:[^[\]\n]|\[[^[\]\n]*\])*)\]\(([^()\s]*)\)/

const PAGES = new Set([
  '/',
  '/on-call',
  '/on-call/guide',
  '/on-call/schedule',
  '/releases',
  '/health',
  '/pulls',
  '/pulls/repairs',
  '/pulls/open',
  '/pulls/times',
])

/** A page of the portal, with any filter. */
const isPage = (href: string) => PAGES.has(href.split(/[?#]/)[0] as string)

const asText = (text: string) => text.replaceAll('[', '\\[')

/**
 * Takes the answer as it arrives and gives back what can be shown. Only the addresses that the portal knows stay as links, so
 * neither a mistake of Claude nor the text of an alert can send anybody to another site. Any other bracket gets a backslash, so
 * two pieces that are harmless apart cannot make a link together. What may be half a link waits for the rest of it.
 */
export function linkGuard(known: Set<string>) {
  let held = ''
  const next = (last: boolean): string => {
    let ready = ''
    for (let link = LINK.exec(held); link; link = LINK.exec(held)) {
      const [whole, label, href] = link as unknown as [string, string, string]
      ready += asText(held.slice(0, link.index))
      ready += isPage(href) || known.has(href) ? `[${asText(label)}](${href})` : asText(label)
      held = held.slice(link.index + whole.length)
    }
    const half = held.indexOf('[', held.lastIndexOf('\n') + 1)
    const until = last || half < 0 ? held.length : half
    ready += asText(held.slice(0, until))
    held = held.slice(until)
    return ready
  }
  return {
    push(text: string): string {
      held += text
      return next(false)
    },
    end: (): string => next(true),
  }
}
