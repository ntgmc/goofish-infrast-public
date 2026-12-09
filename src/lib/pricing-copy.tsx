import { usePublicContent } from './public-content-context'
import { formatPricingText as format } from './pricing-content'

export function usePricingCopy() {
  const { content } = usePublicContent()
  const p = content.pricing.presentation
  return {
    pricing_choice: {
      ...p.choice,
      until: (date: string) => format(p.choice.until, { date }),
      expired: (date: string) => format(p.choice.expired, { date }),
    },
    pricing_cards: {
      ...p.cards,
      comparisons: (count: number | null) => count === null ? p.cards.comparisons_unlimited : format(p.cards.comparisons, { count }),
      archive_gift: (count: number) => format(p.cards.archive_gift, { count }),
    },
    pricing_story: {
      ...p.story,
      training: { ...p.story.training, upgrade: (name: string, current: number, target: number) => format(p.story.training.upgrade, { name, current, target }) },
      comparison: {
        ...p.story.comparison,
        source: (date: string) => format(p.story.comparison.source, { date }),
        chart: (first: string, second: string) => format(p.story.comparison.chart, { first, second }),
        quotas: (month: number | null, half_year: number | null, year: number | null) => format(p.story.comparison.quotas, { month, half_year, year }),
      },
    },
    attendance_gift: p.attendance_gift,
    pricing_evidence: p.evidence,
    pricing_purchase_labels: p.purchase_labels,
    pricing_redemption: p.redemption,
    pricing_purchase_unavailable: p.cards.purchase_unavailable,
    pricing_upgrade_title: p.upgrade.title,
    pricing_upgrade_description: (fee: string) => format(p.upgrade.description, { fee }),
    pricing_upgrade_process: p.upgrade.process,
    pricing_upgrade_contact: p.upgrade.contact,
    pricing_upgrade_purchase: p.upgrade.purchase,
    pricing_upgrade_unavailable: p.upgrade.unavailable,
    pages_PricingPage_008: p.account.feature_column,
    pages_PricingPage_010: p.account.feedback,
    pages_PricingPage_017: (price: string, discount: number) => format(p.cards.discount, { price, discount }),
    purchase: {
      ...p.purchase,
      upgrade_redeem_description: (name: string) => format(p.purchase.upgrade_redeem_description, { name }),
      renew_redeem_description: (name: string) => format(p.purchase.renew_redeem_description, { name }),
    },
    account: p.account,
  }
}
