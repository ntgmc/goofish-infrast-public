import { useMemo, useState } from 'react'
import { copy } from '../../copy/index'
import type { CultivationData, CultivationOptions, CultivationSpecialItem } from '../../lib/cultivation-contract'

const label = copy.tools.cultivation

type Props = { data: CultivationData; preference: CultivationOptions['preference'] }

export function useSpecialItems({ data, preference }: Props) {
  const [chosen, setChosen] = useState('')
  const [visible, setVisible] = useState(8)
  const items = data.specialItems?.filter((item) => item.kind !== 'materials') ?? []
  const selected = items.find((item) => item.id === chosen)
  const recommendations = useMemo(() => {
    if (!selected) return []
    return [...selected.recommendations].sort((a, b) => {
      if (selected.kind === 'selector' && a.owned !== b.owned) return Number(a.owned) - Number(b.owned)
      const strength = preference === 'community'
        ? (b.communityScore ?? 0.5) - (a.communityScore ?? 0.5)
        : b.demand * (1 + (b.communityScore ?? 0.5)) - a.demand * (1 + (a.communityScore ?? 0.5))
      if (preference === 'community') return strength || (b.communityRate ?? -1) - (a.communityRate ?? -1) || b.demand - a.demand || a.key.localeCompare(b.key)
      return strength || (b.communityScore ?? 0.5) - (a.communityScore ?? 0.5) || (b.communityRate ?? -1) - (a.communityRate ?? -1) || a.key.localeCompare(b.key)
    })
  }, [preference, selected])
  return { chosen, setChosen, visible, setVisible, items, selected, recommendations }
}

export function SpecialItemRates({ row, data }: { row: CultivationSpecialItem['recommendations'][number]; data: CultivationData }) {
  const statistics = row.operatorId ? data.community?.operators[row.operatorId] : undefined
  const ownership = statistics && statistics.sampleSize > 0 ? statistics.owned / statistics.sampleSize : null
  return <>{label.specialCommunityRate('ownership', ownership)} · {label.specialCommunityRate(row.skill ? 'mastery' : 'elite', row.communityRate, row.skill)} · {label.communityScore(row.communityScore ?? null)}</>
}
