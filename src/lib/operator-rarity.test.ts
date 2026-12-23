import { expect, it } from 'vitest'
import { operatorStars, toOptimizerOperator } from './operator-rarity'
import { calculateTrainingCost } from './training-ratio'

it.each([
  ['char_285_medic2', 1, 0, 30], ['char_009_12fce', 2, 0, 30], ['char_120_hibisc', 3, 1, 55],
  ['char_109_fmout', 4, 2, 70], ['char_002_amiya', 5, 2, 80], ['char_103_angel', 6, 2, 90],
] as const)('round trips both historical forms of %s and respects its level cap', (id, stars, targetElite, targetLevel) => {
  for (const rarity of [stars - 1, stars]) {
    const operator = { id, name: id, own: true, elite: 0, rarity }
    const normalized = toOptimizerOperator(operator)
    expect(normalized.rarity).toBe(stars - 1)
    expect(toOptimizerOperator(normalized)).toEqual(normalized)
    expect(operator.rarity).toBe(rarity)
    expect(operatorStars(operator)).toBe(stars)
    const goal = { rarity: operatorStars(normalized)!, currentElite: 0, currentLevel: 12, targetElite, targetLevel }
    expect(calculateTrainingCost(goal).exp).toBeGreaterThan(0)
    expect(() => calculateTrainingCost({ ...goal, targetLevel: targetLevel + 1 })).toThrow()
  }
})

it('does not infer ambiguous, missing or conflicting stars', () => {
  for (const rarity of [1, 2, 3, 4, 5, NaN, -1, 7]) expect(operatorStars({ id: 'unknown', rarity })).toBeNull()
  expect(operatorStars({ id: 'char_002_amiya', rarity: 1 })).toBeNull()
  expect(operatorStars({ id: 'unknown', rarity: 0 })).toBe(1)
  expect(operatorStars({ id: 'unknown', rarity: 6 })).toBe(6)
})
