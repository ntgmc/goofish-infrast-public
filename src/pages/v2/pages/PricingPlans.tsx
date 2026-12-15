import { useEffect, useState } from 'react'
import { ArchiveIcon, ExpandIcon, NextIcon, ScheduleComparisonIcon } from '../../../components/icons'
import { RollingValue } from '../../../components/NumberMotion'
import { copy } from '../../../copy'
import { usePricingCopy } from '../../../lib/pricing-copy'
import { productPolicies } from '../../../lib/product-catalog'
import { usePublicContent } from '../../../lib/public-content-context'
import { useSiteFeatures } from '../../../lib/site-feature-context'

const quotas = productPolicies.metered_billing.scenario_quotas
const terms = {
  single_account_monthly: { comparisons: quotas.month, archives: 1, layers: 1 },
  single_account_half_year: { comparisons: quotas.half_year, archives: 1, layers: 2 },
  single_account_annual: { comparisons: quotas.year, archives: 1, layers: 3 },
  single_account_lifetime: { comparisons: quotas.lifetime, archives: 3, layers: 4 },
}
type PlanId = keyof typeof terms
const mobileQuery = '(max-width: 40rem)'

export default function PricingPlans({ ids, onPurchase }: { ids: PlanId[]; onPurchase: (id: PlanId) => void }) {
  const { plans } = usePublicContent().content.pricing
  const { features } = useSiteFeatures()
  const text = usePricingCopy()
  const cards = text.pricing_cards
  const choice = text.pricing_choice
  const [selected, setSelected] = useState<PlanId>('single_account_monthly')
  const [mobile, setMobile] = useState(() => Boolean(window.matchMedia?.(mobileQuery).matches))
  useEffect(() => {
    const query = window.matchMedia?.(mobileQuery)
    if (!query) return
    const update = () => setMobile(query.matches)
    query.addEventListener('change', update)
    return () => query.removeEventListener('change', update)
  }, [])

  return <div id="pricing-plans" tabIndex={-1}>
    <div className="v2-pricing-heading">
      <div><h2>{features.maa_export ? choice.intro : choice.choose_plan}</h2><p>{choice.description}</p></div>
      <div className="v2-pricing-shortcuts">
        {mobile && <strong id="pricing-term-title">{choice.choose_term}</strong>}
        <a href="#pricing-comparison" className="v2-text-button">{copy.public.pricing_choice.full_comparison}<ExpandIcon size={16} aria-hidden="true" /></a>
      </div>
    </div>
    {mobile && <fieldset className="v2-pricing-terms" aria-labelledby="pricing-term-title">
      <div>{ids.map(id => <label key={id} data-selected={selected === id}>
        <input type="radio" name="pricing-term" value={id} checked={selected === id} onChange={() => setSelected(id)} />
        <span>{choice.term_labels[id]}<strong>{plans[id].display_price.split('/')[0].trim()}</strong></span>
      </label>)}</div>
    </fieldset>}
    <section className="v2-pricing-plans" aria-label={cards.plan_choice}>
      {(mobile ? [selected] : ids).map(id => {
        const plan = plans[id]
        const term = terms[id]
        const featured = id === 'single_account_lifetime'
        const recommendation = featured || id === 'single_account_monthly' ? cards.recommendations[id] : null
        const [amount, period] = plan.display_price.split('/').map(part => part.trim())
        const price = mobile ? null : /^(\d+(?:\.\d+)?)\s+(\S+)$/u.exec(amount)
        return <article key={mobile ? 'selected-plan' : id} className={`v2-pricing-plan${featured ? ' v2-pricing-plan-featured' : ''}`} aria-labelledby={`${id}-title`}>
          <header>
            <PlanMark layers={term.layers} />
            <h3 id={`${id}-title`}>{plan.label.replace(/^单账号\s*/u, '').replace(/\s*CDK$/u, '')}</h3>
            <p className="v2-pricing-price">
              {mobile && <span>{choice.total_price}</span>}
              <strong><RollingValue value={price?.[1] ?? amount} /></strong>
              {price && <b>{price[2]}</b>}
              {period && <span>／{period}</span>}
            </p>
            {plan.discount_fold < 10 && <small>{text.pages_PricingPage_017(plan.original_price, plan.discount_fold)}</small>}
          </header>
          <p className="v2-pricing-audience">{plan.audience}</p>
          <ul className="v2-pricing-benefits">
            {features.scenario_comparison && <li><ScheduleComparisonIcon size={16} aria-hidden="true" />{cards.comparisons(term.comparisons)}</li>}
            <li><ArchiveIcon size={16} aria-hidden="true" />{cards.archive_gift(term.archives)}</li>
          </ul>
          {plan.purchase_url || plan.share_image_url
            ? <button type="button" onClick={() => onPurchase(id)} aria-haspopup="dialog" aria-describedby={`${id}-purchase-terms ${mobile ? `${id}-activation` : 'pricing-purchase-terms'} pricing-purchase-flow`} className={`v2-button ${featured ? 'v2-button-primary' : 'v2-button-secondary'}`}>{text.pricing_purchase_labels[id]}<NextIcon size={16} aria-hidden="true" /></button>
            : <button disabled className="v2-button v2-button-secondary">{text.pricing_purchase_unavailable}</button>}
          {mobile && <div className="v2-pricing-account-scope">
            <p id={`${id}-purchase-terms`}>{plan.account_scope}</p>
            <p id={`${id}-activation`}>{text.pricing_redemption.activation}</p>
          </div>}
          <details className="v2-pricing-plan-details">
            <summary>{cards.plan_details}<ExpandIcon size={16} aria-hidden="true" /></summary>
            <strong>{plan.badge}{recommendation && ` · ${recommendation}`}</strong>
            <p>{plan.summary}</p>
            {!mobile && <p id={`${id}-purchase-terms`}>{plan.account_scope}</p>}
          </details>
        </article>
      })}
    </section>
  </div>
}

function PlanMark({ layers }: { layers: number }) {
  return <svg className="v2-pricing-mark" width="48" height="48" viewBox="0 0 48 48" aria-hidden="true">
    {Array.from({ length: layers }, (_, index) => <g key={index} transform={`translate(0 ${11 + (layers - 1) * 3 - index * 6})`}>
      <path d="M3 11 24 1l21 10v4L24 25 3 15Z" fill="currentColor" />
      <path d="M3 11 24 1l21 10-21 10Z" fill="var(--v2-paper)" stroke="currentColor" strokeLinejoin="round" />
      <path d="M9 11 24 4l15 7-15 7Z" fill="currentColor" opacity={index === layers - 1 ? 0.85 : 0.2} />
    </g>)}
  </svg>
}
