import type { Metadata } from 'next'
import { GuidePanes, type Topic, type TopicGroup } from '../../../components/guide-panes.tsx'
import { GuideAnchor, GuideLinks, Holder, OnCallViews, onDuty, StepList } from '../../../components/on-call.tsx'
import { Badge, Out } from '../../../components/ui.tsx'
import { PRODUCTS } from '../../../lib/config.ts'
import { GUIDE, runbooksOf } from '../../../lib/on-call/guide.ts'
import { readOnCall } from '../../../lib/on-call/store.ts'
import type { Slot } from '../../../lib/on-call/types.ts'

export const metadata: Metadata = { title: 'On-call guide' }
export const dynamic = 'force-dynamic'

const PLACES = [...GUIDE.channels.map(({ name, href }) => ({ name, href })), ...GUIDE.otherPlaces].filter((place) =>
  GUIDE.cases.some((item) => item.from === place.name),
)

/** A topic, unless the configuration has nothing to put in it. */
const given = (items: unknown[], topic: Topic): Topic[] => (items.length > 0 ? [topic] : [])

export default async function GuidePage() {
  const state = await readOnCall()
  const now = Date.now()
  const holder = (slot: Slot) => (state.rotations.length > 0 ? <Holder person={onDuty(state, slot, now)} slot={slot} /> : null)

  const groups: TopicGroup[] = [
    {
      id: 'start',
      topics: [
        {
          id: 'on-call',
          title: 'What being on call means',
          body: (
            <>
              <div className="pane-facts">{holder('onCall')}</div>
              <p className="pane-lead">{GUIDE.meaning}</p>
              <StepList steps={GUIDE.alertSteps} />
            </>
          ),
        },
        {
          id: 'releases',
          title: 'What running the releases means',
          body: (
            <>
              <div className="pane-facts">{holder('releases')}</div>
              <p className="pane-lead">{GUIDE.releaseMeaning}</p>
              <StepList steps={GUIDE.releaseSteps} />
              <GuideLinks links={GUIDE.releaseLinks} />
            </>
          ),
        },
      ],
    },
    ...PLACES.map((place) => ({
      id: place.name,
      title: place.name,
      topics: GUIDE.cases.filter((item) => item.from === place.name).map((item) => ({
        id: item.id,
        title: item.title,
        urgent: item.urgent,
        body: (
          <>
            <div className="pane-facts">
              {holder(item.leads ?? 'onCall')}
              {place.href ? (
                <p>
                  <span className="muted">You see it in</span>
                  <GuideAnchor link={{ label: place.name, href: place.href }} />
                </p>
              ) : null}
            </div>
            <StepList steps={item.steps} />
            <GuideLinks links={item.links} />
          </>
        ),
      })),
    })),
    {
      id: 'reference',
      title: 'Reference',
      topics: [
        ...given(GUIDE.channels, {
          id: 'channels',
          title: 'Channels to watch',
          body: (
            <ul className="watch-list">
              {GUIDE.channels.map((channel) => (
                <li key={channel.name}>
                  <div>
                    {channel.href ? <Out href={channel.href}>{channel.name}</Out> : <strong>{channel.name}</strong>}
                    {channel.gap ? <Badge tone="warn">{channel.gap}</Badge> : null}
                  </div>
                  <p>{channel.arrives}</p>
                  <p className="muted">
                    {channel.page ? <GuideAnchor link={{ label: channel.needs, href: channel.page }} /> : channel.needs}.
                  </p>
                </li>
              ))}
            </ul>
          ),
        }),
        ...given(GUIDE.help, {
          id: 'help',
          title: 'Who to ask',
          body: (
            <dl className="ask">
              {GUIDE.help.map((item) => (
                <div key={item.need}>
                  <dt>{item.need}</dt>
                  <dd>
                    {item.who.map((link) => (
                      <GuideAnchor key={link.label} link={link} />
                    ))}
                    {item.text}
                  </dd>
                </div>
              ))}
            </dl>
          ),
        }),
        ...given(Object.values(GUIDE.runbooks).flat(), {
          id: 'runbooks',
          title: 'Runbooks',
          body: (
            <div className="pane-runbooks">
              {PRODUCTS.filter((product) => runbooksOf(product.id).length > 0).map((product) => (
                <div key={product.id}>
                  <h3>{product.name}</h3>
                  {runbooksOf(product.id).map((link) => (
                    <GuideAnchor key={link.label} link={link} />
                  ))}
                </div>
              ))}
            </div>
          ),
        }),
      ],
    },
  ]

  return (
    <>
      <div className="page-head">
        <div className="page-title">
          <h1>On-call guide</h1>
          <p>Choose what happened to see what to do and who leads it.</p>
        </div>
        <OnCallViews current="guide" />
      </div>
      <GuidePanes groups={groups.filter((group) => group.topics.length > 0)} />
    </>
  )
}
