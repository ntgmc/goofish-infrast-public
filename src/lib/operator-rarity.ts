import metadata from '../data/material-demand.json'
import type { LicenseOperator } from './types'

const starsById = new Map(metadata.operators.map(({ id, rarity }) => [id, rarity]))

/** Historical rosters mix zero-based rarity and actual stars, even within one file. */
export function operatorStars({ id, rarity }: Pick<LicenseOperator, 'id' | 'rarity'>): number | null {
  const stars = starsById.get(id)
  if (stars !== undefined) return rarity === stars || rarity === stars - 1 ? stars : null
  // Without metadata only the endpoints are unambiguous.
  return rarity === 0 ? 1 : rarity === 6 ? 6 : null
}

export function toOptimizerOperator(operator: LicenseOperator): LicenseOperator {
  // Preserve the legacy input for unknown IDs. Never guess a different tier for them.
  const stars = starsById.get(operator.id) ?? operatorStars(operator)
  return stars === null ? operator : { ...operator, rarity: stars - 1 }
}
