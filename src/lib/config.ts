import { existsSync, readFileSync } from 'node:fs'
import path from 'node:path'
import example from '../../config/example.json' with { type: 'json' }
import { isHosted } from './hosted.ts'
import { parseSettings, type ProductSettings, type Settings } from './settings.ts'
import type { ProductId } from './types.ts'
import { zoneLabel } from './zone.ts'

export type ProductConfig = ProductSettings

const LOCAL_FILE = 'portal.config.json'

function readJson(file: string): unknown {
  let content: string
  try {
    content = readFileSync(file, 'utf8')
  } catch (cause) {
    throw new Error(`The configuration of the portal could not be read from ${file}.`, { cause })
  }
  try {
    return JSON.parse(content)
  } catch (cause) {
    throw new Error(`${file} is not valid JSON.`, { cause })
  }
}

/**
 * The file in PORTAL_CONFIG, or portal.config.json in this folder. Without any of the two, a computer shows the example, and the
 * hosted portal refuses to start, so that nobody takes a made-up company for theirs.
 */
export function loadSettings(env: Record<string, string | undefined> = process.env): Settings {
  const local = path.join(process.cwd(), LOCAL_FILE)
  const chosen = env.PORTAL_CONFIG || (existsSync(local) ? local : null)
  if (chosen) return parseSettings(readJson(chosen), path.basename(chosen))
  if (isHosted(env)) throw new Error('The portal has no configuration. Set PORTAL_CONFIG to the address of its file.')
  return parseSettings(example, 'config/example.json')
}

export const SETTINGS = loadSettings()

export const PRODUCTS: ProductConfig[] = SETTINGS.products
const BY_ID = new Map(PRODUCTS.map((product) => [product.id, product]))

export const isProductId = (value: unknown): value is ProductId => typeof value === 'string' && BY_ID.has(value)

/** Every id that the portal handles comes from the configuration, so one that is not there is a mistake in the code. */
export function productOf(id: ProductId): ProductConfig {
  const product = BY_ID.get(id)
  if (!product) throw new Error(`There is no product ${id}.`)
  return product
}

export const TIME_ZONE = SETTINGS.timeZone
export const TIME_ZONE_LABEL = SETTINGS.timeZoneLabel ?? zoneLabel(TIME_ZONE)
export const SLACK_URL = SETTINGS.slackUrl
/** The tools that the portal asks directly, apart from what they write in Slack. */
export const DIRECT_SOURCES = [...(SETTINGS.sentry ? ['Sentry'] : []), ...(SETTINGS.datadog ? ['Datadog'] : [])]

export const PULL_WINDOW_DAYS = 14
/** How far back the trend of the times goes. The last two weeks are the window above. */
export const TREND_WEEKS = 8
export const OLD_PULL_DAYS = 7

export const THRESHOLDS = {
  streakCritical: 3,
  hourErrorRateCritical: 0.05,
  hourErrorMin: 10,
  dayErrorRateWarning: 0.01,
  dayErrorMin: 20,
  diskWarning: 0.85,
  cpuWarning: 0.85,
  recoveredAfterHours: 3,
  manualTaskHours: 48,
  slowEndpointMs: 3000,
  queueStalledHours: 3,
} as const

export const TTL = {
  stage: 90_000,
  queue: 2 * 60_000,
  lookup: 60_000,
  health: 60_000,
  releases: 3 * 60_000,
  pulls: 10 * 60_000,
} as const
