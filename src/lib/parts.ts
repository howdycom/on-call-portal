import { SETTINGS } from './config.ts'

const PARTS = new Map(Object.entries(SETTINGS.parts))

/**
 * What a part of a product is called in plain words, and what it does, so a problem reads the same for an engineer and for
 * whoever only wants to know what is affected. A part that the configuration does not name keeps its technical name.
 */
export function partOf(name: string): { label: string; does: string | null; part: string | null } {
  const known = PARTS.get(name)
  return { label: known?.label ?? name, does: known?.does ?? null, part: known ? name : null }
}
