import type { Metadata } from 'next'
import Link from 'next/link'
import { Fragment, type ReactNode } from 'react'
import { ErrorStrip, Meter } from '../../components/charts.tsx'
import { Ago, Badge, Out, PageHead, Section, StatusIcon, Unavailable } from '../../components/ui.tsx'
import { DIRECT_SOURCES, productOf, THRESHOLDS, TIME_ZONE_LABEL } from '../../lib/config.ts'
import { getHealth, type ProductHealth } from '../../lib/data.ts'
import { describeSchedule, formatNumber, formatPercent, list, plural } from '../../lib/format.ts'
import { freshness, readScope, type SearchParams } from '../../lib/scope.ts'
import { databaseFindings, errorFinding, taskFinding } from '../../lib/status.ts'
import type { ProductId, ServiceHealth, Snapshot, TaskHealth } from '../../lib/types.ts'

export const metadata: Metadata = { title: 'Health' }

type Loaded = { id: ProductId; health: ProductHealth }

function collect<T>(loaded: Loaded[], pick: (health: ProductHealth) => Snapshot<T[] | null>) {
  const rows: T[] = []
  const failures: { id: ProductId; error: string }[] = []
  for (const { id, health } of loaded) {
    const snapshot = pick(health)
    if (snapshot.state === 'error') failures.push({ id, error: snapshot.error })
    else rows.push(...(snapshot.data ?? []))
  }
  return { rows, failures }
}

const found = ({ rows, failures }: { rows: unknown[]; failures: unknown[] }) => rows.length + failures.length > 0

const Failures = ({ failures, what }: { failures: { id: ProductId; error: string }[]; what: string }) =>
  failures.map(({ id, error }) => <Unavailable key={id} what={`${productOf(id).name} ${what}`} detail={error} />)

function ServiceState({ service }: { service: ServiceHealth }) {
  const finding = errorFinding(service)
  if (!service.ready) return <Badge tone="danger">Not ready</Badge>
  if (finding?.severity === 'critical') return <Badge tone="danger">Failing now</Badge>
  if (finding?.severity === 'warning') return <Badge tone="warn">Errors today</Badge>
  if (finding) return <Badge tone="ok">Recovered</Badge>
  return service.requests > 0 ? <Badge tone="ok">Running</Badge> : <Badge tone="neutral">Idle</Badge>
}

function ServiceTable({ services, now }: { services: ServiceHealth[]; now: number }) {
  return (
    <div className="bed bed-table">
      <table className="table">
        <thead>
          <tr>
            <th>Service</th>
            <th>State</th>
            <th className="right">Server errors</th>
            <th>Errors by hour</th>
            <th className="right">Requests</th>
          </tr>
        </thead>
        <tbody>
          {services.map((service) => (
            <tr key={`${service.product}-${service.name}`}>
              <td>
                <Out href={service.url}>{service.name}</Out>
                <div className="sub">
                  {productOf(service.product).name}
                  {service.deployedAt ? (
                    <>
                      , changed <Ago time={service.deployedAt} now={now} />
                    </>
                  ) : null}
                </div>
              </td>
              <td data-label="State">
                <ServiceState service={service} />
              </td>
              <td className="right num" data-label="Server errors">
                {formatNumber(service.errors)}
                {service.errors > 0 ? <div className="sub">{formatPercent(service.errors / service.requests)}</div> : null}
              </td>
              <td data-label="Errors by hour">
                <ErrorStrip hours={service.hours} name={service.name} />
              </td>
              <td className="right num" data-label="Requests">
                {service.requests > 0 ? formatNumber(service.requests) : 'None'}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  )
}

function TaskState({ task }: { task: TaskHealth }) {
  if (task.paused) return <Badge tone="neutral">Paused</Badge>
  if (task.failingStreak > 0) {
    const runs = task.streakCapped
      ? `${formatNumber(Math.floor(task.failingStreak / 10) * 10)}+`
      : formatNumber(task.failingStreak)
    return <Badge tone={task.failingStreak >= THRESHOLDS.streakCritical ? 'danger' : 'warn'}>{runs} failed in a row</Badge>
  }
  if (task.lastResult === 'running') return <Badge tone="info">Running now</Badge>
  return task.lastResult === 'success' ? <Badge tone="ok">Last run worked</Badge> : <Badge tone="neutral">Never run</Badge>
}

function TaskTable({ tasks, now }: { tasks: TaskHealth[]; now: number }) {
  return (
    <div className="bed bed-table">
      <table className="table">
        <thead>
          <tr>
            <th>Task</th>
            <th>State</th>
            <th>Runs</th>
            <th>Last run</th>
          </tr>
        </thead>
        <tbody>
          {tasks.map((task) => (
            <tr key={`${task.product}-${task.name}`}>
              <td>
                <Out href={task.url}>{task.name}</Out>
                <div className="sub">{productOf(task.product).name}</div>
              </td>
              <td data-label="State">
                <TaskState task={task} />
                {task.failingStreak > 0 ? (
                  <div className="sub">
                    {task.lastSuccessAt ? (
                      <>
                        Last worked <Ago time={task.lastSuccessAt} now={now} />
                      </>
                    ) : (
                      'No success in the runs that could be read'
                    )}
                  </div>
                ) : null}
              </td>
              <td data-label="Runs">{task.schedule ? describeSchedule(task.schedule, task.scheduleZone, now) : 'By hand'}</td>
              <td className="nowrap" data-label="Last run">
                {task.lastRunAt ? <Ago time={task.lastRunAt} now={now} /> : 'Never'}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  )
}

/** What needs a look is always open. The healthy rest is one click away, so it never pushes a problem down the page. */
function Split<T>({
  rows,
  needsLook,
  render,
  fine,
  quiet,
}: {
  rows: T[]
  needsLook: (row: T) => boolean
  render: (rows: T[]) => ReactNode
  fine: string
  quiet: (count: number) => string
}) {
  const first = rows.filter(needsLook)
  const rest = rows.filter((row) => !needsLook(row))
  return (
    <>
      {first.length > 0 ? (
        render(first)
      ) : (
        <p className="all-fine">
          <StatusIcon tone="ok" />
          {fine}
        </p>
      )}
      {rest.length > 0 ? (
        <details className="fold">
          <summary>{quiet(rest.length)}</summary>
          {render(rest)}
        </details>
      ) : null}
    </>
  )
}

export default async function HealthPage({ searchParams }: { searchParams: SearchParams }) {
  const { products } = await readScope(searchParams)
  const loaded = await Promise.all(products.map(async ({ id }) => ({ id, health: await getHealth(id) })))
  const now = Date.now()
  const endpoints = collect(loaded, (health) => health.endpoints)
  const services = collect(loaded, (health) => health.services)
  const tasks = collect(loaded, (health) => health.tasks)
  const databases = collect(loaded, (health) => health.databases)
  const missing = products.flatMap((product) => (product.missing ? [{ name: product.name, detail: product.missing }] : []))
  const notRead = (what: string) =>
    missing.map(({ name, detail }) => <Unavailable key={name} what={`${name} ${what}`} detail={detail} />)
  const elsewhere = products.flatMap(({ id, watchedElsewhere }) => (watchedElsewhere ? [{ id, text: watchedElsewhere }] : []))
  const badService = (service: ServiceHealth) => !service.ready || errorFinding(service) !== null
  const badTask = (task: TaskHealth) => taskFinding(task, now) !== null

  const sections = [
    {
      key: 'endpoints',
      shown: found(endpoints),
      problems: endpoints.rows.filter((check) => !check.up).length,
      body: (
        <Section title="Health checks" note="Asked by the portal, from outside.">
          <Failures failures={endpoints.failures} what="health checks" />
          <ul className="checks">
            {endpoints.rows.map((check) => (
              <li key={check.url}>
                <StatusIcon tone={check.up ? 'ok' : 'danger'} />
                <div>
                  <Out href={check.url} className="link-quiet">
                    {check.name}
                  </Out>
                  <span className="sub">{productOf(check.product).name}</span>
                </div>
                <span className={check.up ? 'muted' : 'check-down'}>
                  {!check.up
                    ? check.note
                    : check.ms >= THRESHOLDS.slowEndpointMs
                      ? `Slow, ${(check.ms / 1000).toFixed(1)} s`
                      : 'Answering'}
                </span>
              </li>
            ))}
          </ul>
        </Section>
      ),
    },
    {
      key: 'services',
      shown: found(services) || missing.length + elsewhere.length > 0,
      problems: services.rows.filter((service) => badService(service) && errorFinding(service)?.severity !== 'recovered').length,
      body: (
        <Section title="Services" note="Last 24 hours.">
          <Failures failures={services.failures} what="services" />
          {services.rows.length > 0 ? (
            <Split
              rows={services.rows}
              needsLook={badService}
              render={(rows) => <ServiceTable services={rows} now={now} />}
              fine="No service needs a look."
              quiet={(count) => `See ${plural(count, 'service')} with few or no errors`}
            />
          ) : null}
          {notRead('services')}
          {elsewhere.map(({ id, text }) => (
            <p key={id} className="watched-elsewhere">
              {text}
            </p>
          ))}
        </Section>
      ),
    },
    {
      key: 'tasks',
      shown: found(tasks) || missing.length > 0,
      problems: tasks.rows.filter(badTask).length,
      body: (
        <Section title="Scheduled tasks" note={`${TIME_ZONE_LABEL}.`}>
          <Failures failures={tasks.failures} what="scheduled tasks" />
          {tasks.rows.length > 0 ? (
            <Split
              rows={tasks.rows}
              needsLook={badTask}
              render={(rows) => <TaskTable tasks={rows} now={now} />}
              fine="No task is failing."
              quiet={(count) => `See ${plural(count, 'other task')}`}
            />
          ) : null}
          {notRead('workers')}
        </Section>
      ),
    },
    {
      key: 'databases',
      shown: found(databases),
      problems: databaseFindings(databases.rows).length,
      body: (
        <Section title="Databases" note="Average of the last 30 minutes.">
          <Failures failures={databases.failures} what="databases" />
          {databases.rows.length > 0 ? (
            <div className="bed bed-table">
              <table className="table">
                <thead>
                  <tr>
                    <th>Database</th>
                    <th>State</th>
                    <th>CPU</th>
                    <th>Disk</th>
                  </tr>
                </thead>
                <tbody>
                  {databases.rows.map((database) => (
                    <tr key={database.name}>
                      <td>
                        <Out href={database.url}>{database.name}</Out>
                        <div className="sub">
                          {productOf(database.product).name}, {database.engine}
                        </div>
                      </td>
                      <td data-label="State">
                        {database.running ? <Badge tone="ok">Running</Badge> : <Badge tone="danger">Not running</Badge>}
                      </td>
                      <td data-label="CPU">
                        <Meter value={database.cpu} warnAt={THRESHOLDS.cpuWarning} label="CPU" />
                      </td>
                      <td data-label="Disk">
                        <Meter value={database.disk} warnAt={THRESHOLDS.diskWarning} label="Disk" />
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : null}
        </Section>
      ),
    },
  ]
  const ordered = sections.filter(({ shown }) => shown).sort((a, b) => Number(b.problems > 0) - Number(a.problems > 0))

  return (
    <>
      <PageHead title="Health" scope="health" fresh={freshness(loaded.flatMap(({ health }) => Object.values(health)))} now={now}>
        What the portal checks by itself in production. What needs a look comes first.
        {DIRECT_SOURCES.length > 0 ? (
          <>
            {' '}
            What {list(DIRECT_SOURCES)} say is in{' '}
            <Link href="/on-call#slack" className="link">
              On call
            </Link>
            .
          </>
        ) : null}
      </PageHead>
      {ordered.map(({ key, body }) => (
        <Fragment key={key}>{body}</Fragment>
      ))}
    </>
  )
}
