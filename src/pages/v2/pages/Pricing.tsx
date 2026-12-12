import { useEffect, useState } from 'react'
import { useSearchParams } from 'react-router'
import { SelectedIcon as Check, CloseIcon as X, ServiceCongestedIcon as Hourglass, NextIcon as ArrowRight, ExpandIcon as ChevronDown, AccountIcon } from '../../../components/icons'
import { copy, CURRENT_LOCALE } from '../../../copy'
import { ATTENDANCE_COMPARISON_ID, PUBLIC_PRICING_PLAN_IDS } from '../../../lib/public-content'
import { usePricingCopy } from '../../../lib/pricing-copy'
import { useOptionalTheme } from '../../../lib/theme'
import { usePublicContent } from '../../../lib/public-content-context'
import { useSiteFeatures } from '../../../lib/site-feature-context'
import { METERED_BILLING_AVAILABLE, sklandAttendanceChannelFeature } from '../../../lib/site-features'
import { getMeteredBillingPolicy, getMeteredScheduleQuote } from '../../../lib/metered-billing'
import { productPolicies } from '../../../lib/product-catalog'
import { formatShanghaiDateTime, getProfileAccessLabel, isFreePreviewProfile } from '../../tool/tool-utils'
import type { V2Session } from '../OptionsDrawer'
import type { UserGameAccount } from '../../../lib/types'
import Link from '../../../components/InternalLink'
import { FeedbackLink } from '../../../components/PublicFooter'
import { Facts, Notice, SectionTitle } from '../components/WorkspaceUI'
import { RollingValue } from '../../../components/NumberMotion'
import { v2Path } from '../navigation'
import PricingBenefits from './PricingBenefits'
import { PurchaseDialog } from './Purchase'
import { useAttendanceStatus } from '../../../lib/skland-attendance-query'

const planIds = PUBLIC_PRICING_PLAN_IDS.filter((id) => id !== 'free_preview')
const quotas = productPolicies.metered_billing.scenario_quotas
const comparisonQuotas = { single_account_monthly: quotas.month, single_account_half_year: quotas.half_year, single_account_annual: quotas.year, single_account_lifetime: quotas.lifetime }
const archiveQuotas = { single_account_monthly: 1, single_account_half_year: 1, single_account_annual: 1, single_account_lifetime: 3 }
export default function Pricing({ session }: { session?: V2Session }) {
  const { content } = usePublicContent()
  const text = usePricingCopy()
  const { features, status: featureStatus } = useSiteFeatures()
  const [params] = useSearchParams()
  const profile = session?.authStatus === 'authenticated' ? session.activeProfile : null
  const profileId = profile?.id ?? params.get('profile_id')
  const canUpgrade = Boolean(profile && isFreePreviewProfile(profile) && profile.status === 'active' && !profile.archived_at)
  const redemptionPath = `${v2Path('add-account', profileId)}&mode=${canUpgrade ? 'upgrade' : 'cdk'}`
  const modern = useOptionalTheme()?.version === '3'
  const [differencesOnly, setDifferencesOnly] = useState(false)
  const [purchaseOffer, setPurchaseOffer] = useState<string | null>(null)
  const [selectedPlan, setSelectedPlan] = useState<(typeof planIds)[number]>('single_account_monthly')
  const [mobile, setMobile] = useState(() => Boolean(window.matchMedia?.('(max-width: 40rem)').matches))
  useEffect(() => {
    const query = window.matchMedia?.('(max-width: 40rem)')
    if (!query) return
    const update = () => setMobile(query.matches)
    query.addEventListener('change', update)
    return () => query.removeEventListener('change', update)
  }, [])
  const pricing = content.pricing
  const free = pricing.plans.free_preview
  const choice = text.pricing_choice
  const gift = text.attendance_gift
  const attendanceAvailable = features.skland_attendance && (features.skland_attendance_official || features.skland_attendance_bilibili)
  const attendanceClosed = featureStatus === 'ready' && !attendanceAvailable
  const giftNotice = attendanceClosed ? gift.unavailable_notice : gift.notice
  const sharedBenefits = text.pricing_cards.features
  const freeAvailable = features.free_preview && features.skland && features.schedule_generation
  const redemptionAvailable = features.site && features.profiles && features.cdk_redemption
  const term = (label: string) => label.replace(/^单账号\s*/u, '').replace(/\s*CDK$/u, '')
  const comparisons = pricing.comparison_rows.flatMap(row => {
    const isGift = row.availability === 'skland_attendance' || row.id === ATTENDANCE_COMPARISON_ID
    if (isGift && !gift.enabled) return []
    const values = PUBLIC_PRICING_PLAN_IDS.map(id => isGift && attendanceClosed && id !== 'free_preview' ? gift.unavailable_notice : row[id] ?? '—')
    if (modern && differencesOnly && new Set(values).size === 1) return []
    return <ComparisonRow key={row.id} feature={row.feature} giftLabel={isGift ? gift.label : undefined} values={values} />
  })
  return <div className="v2-pricing-workspace">
    <div className="v2-pricing-intro">
      <div><h2>{choice.intro}</h2><p>{choice.description}</p></div>
      {profile && !isFreePreviewProfile(profile) ? <PricingAccount profile={profile} userId={session?.user?.id ?? ''} /> : <div className="v2-pricing-intro-actions">
        {profile ? !canUpgrade && features.site && features.profiles && <Link to={v2Path('profiles', profileId)} className="v2-button v2-button-secondary">{choice.manage_action}</Link>
          : freeAvailable ? <Link to="/tool/optimize/overview" className="v2-button v2-button-secondary">{choice.free_action}</Link> : <button disabled className="v2-button v2-button-secondary">{choice.free_unavailable}</button>}
        {redemptionAvailable ? <Link to={redemptionPath} className="v2-text-button">{canUpgrade ? text.purchase.upgrade_redeem : text.purchase.redeem_action}<ArrowRight size={14} aria-hidden="true" /></Link> : <span className="v2-muted">{text.pricing_redemption.unavailable}</span>}
      </div>}
    </div>
    <div className="v2-pricing-value"><p><strong>{choice.free_title} · {free.display_price}</strong>{choice.free_comparison}</p>{!mobile && <p><strong>{choice.shared_benefits}</strong>{choice.paid_comparison}</p>}</div>
    {!profile && <p className="v2-pricing-free-quota">{free.summary} {free.account_scope}</p>}
    {!features.maa_export && <Notice>{choice.export_unavailable}</Notice>}
    {(modern || mobile) && <section className="v2-pricing-shared" aria-labelledby="pricing-shared-title">
        <h2 id="pricing-shared-title">{choice.shared_benefits}</h2>
        <ul className="v2-pricing-benefits">{sharedBenefits.map((feature, index) => <li key={index}><Check size={16} aria-hidden="true" /><span>{feature}</span></li>)}</ul>
      </section>}
    {mobile && <fieldset id="pricing-plans" tabIndex={-1} className="v2-pricing-terms">
        <legend>{choice.choose_term}</legend>
        <div>{planIds.map((id) => <label key={id} data-selected={selectedPlan === id}>
          <input type="radio" name="pricing-term" value={id} checked={selectedPlan === id} onChange={() => setSelectedPlan(id)} />
          <span>{choice.term_labels[id]}<strong>{pricing.plans[id].display_price.split('/')[0]!.trim()}</strong></span>
        </label>)}</div>
      </fieldset>}
    <section id={mobile ? undefined : 'pricing-plans'} tabIndex={-1} className="v2-pricing-plans" aria-label={text.pricing_cards.plan_choice}>
      {(mobile ? [selectedPlan] : planIds).map((id) => {
        const plan = pricing.plans[id]
        const [amount, period] = plan.display_price.split('/')
        const archiveCount = archiveQuotas[id]
        return <article key={mobile ? 'selected-plan' : id} className={`v2-pricing-plan${id === 'single_account_lifetime' ? ' v2-pricing-plan-featured' : ''}`} aria-labelledby={`${id}-title`}>
          {(id === 'single_account_monthly' || id === 'single_account_lifetime') && <span className="v2-pricing-recommendation">{text.pricing_cards.recommendations[id]}</span>}
          <header>
            <span className="v2-pricing-badge">{plan.badge}</span>
            <h2 id={`${id}-title`}>{term(plan.label)}</h2>
            <p className="v2-pricing-price">{mobile && <span>{choice.total_price}</span>}<strong><RollingValue value={amount.trim()} /></strong>{period && <span>／{period.trim()}</span>}</p>
            {plan.discount_fold < 10 && <small>{text.pages_PricingPage_017(plan.original_price, plan.discount_fold)}</small>}
            <p className="v2-pricing-audience">{plan.audience}</p>
          </header>
          <ul className="v2-pricing-benefits">
            {[...(mobile || modern ? [] : sharedBenefits), features.scenario_comparison ? text.pricing_cards.comparisons(comparisonQuotas[id]) : text.pricing_cards.comparison_unavailable].map((feature, index) => <li key={index}><Check size={16} aria-hidden="true" /><span>{feature}</span></li>)}
            {gift.enabled && <li className="v2-pricing-gift-benefit"><span><span className="v2-pricing-gift-label">{gift.label}</span>{' '}{gift.name}</span></li>}
            <li className="v2-pricing-archive-benefit"><Check size={16} aria-hidden="true" /><details className="v2-pricing-archive"><summary><span>{text.pricing_cards.archive_gift(archiveCount)}</span><ChevronDown size={14} aria-hidden="true" /></summary><h3>{text.pricing_cards.archive_title}</h3><p>{text.pricing_cards.archive_description}</p></details></li>
          </ul>
          <div className="v2-pricing-plan-footer">
            {mobile ? <div className="v2-pricing-account-scope"><p>{plan.summary}</p><p id={`${id}-purchase-terms`}>{plan.account_scope}</p><p id={`${id}-activation`}>{text.pricing_redemption.activation}</p>{gift.enabled && <p className="v2-pricing-gift-note"><small>{gift.card_description}</small></p>}</div> : <details className="v2-pricing-plan-details">
              <summary>{text.pricing_cards.plan_details}<ChevronDown size={16} aria-hidden="true" /></summary>
              <p>{plan.summary}</p><p id={`${id}-purchase-terms`}>{plan.account_scope}</p>{gift.enabled && <p className="v2-pricing-gift-note"><small>{gift.card_description}</small></p>}
            </details>}
            {plan.purchase_url || plan.share_image_url ? <button type="button" onClick={() => setPurchaseOffer(id)} aria-haspopup="dialog" aria-describedby={`${id}-purchase-terms ${mobile ? `${id}-activation` : 'pricing-purchase-terms'} pricing-purchase-flow`} className={`v2-button ${id === 'single_account_lifetime' ? 'v2-button-primary' : 'v2-button-secondary'}`}>{text.pricing_purchase_labels[id]}<ArrowRight size={16} aria-hidden="true" /></button> : <button disabled className="v2-button v2-button-secondary">{text.pricing_purchase_unavailable}</button>}
          </div>
        </article>
      })}
    </section>
    <div className="v2-pricing-checkout">
      {gift.enabled && <p className="v2-pricing-gift-note"><small>{giftNotice}</small></p>}
      <div className="v2-pricing-buying"><p id="pricing-purchase-flow">{text.pricing_cards.purchase_flow}</p>{(content.cdk_purchase.xianyu_url || content.cdk_purchase.share_image_url) && <button type="button" onClick={() => setPurchaseOffer('')} aria-haspopup="dialog" className="v2-text-button">{text.purchase.general_action}<ArrowRight size={14} aria-hidden="true" /></button>}</div>
      <p id="pricing-purchase-terms">{text.pricing_cards.purchase_terms}</p>
      {features.scenario_comparison && <p className="v2-pricing-comparison-help">{text.pricing_cards.comparisons_help}</p>}
    </div>
    <section className="v2-pricing-evidence" aria-label={text.pricing_evidence.title}>
      <div><h2>{text.pricing_evidence.title}</h2><p>{text.pricing_evidence.description}</p><Link to="/v2/benchmarks" className="v2-button v2-button-secondary">{text.pricing_evidence.action}</Link></div>
      <Facts items={[[text.pricing_evidence.execution_label, text.pricing_evidence.execution_value], [text.pricing_evidence.yield_label, text.pricing_evidence.yield_value]]} />
    </section>
    <PricingBenefits />
    <div className="v2-pricing-return"><p>{choice.after_story}</p><a href="#pricing-plans" className="v2-button v2-button-primary">{choice.choose_plan}<ArrowRight size={16} aria-hidden="true" /></a></div>
    <details className="v2-pricing-details" open>
      <summary><h2>{pricing.comparison_heading}</h2><ChevronDown size={20} aria-hidden="true" /></summary>
      {modern && <label className="v3-pricing-filter"><input type="checkbox" checked={differencesOnly} onChange={event => setDifferencesOnly(event.target.checked)} />{copy.v2.onlyDifferences}</label>}
      <table className="v2-pricing-comparison" aria-label={pricing.comparison_heading}>
        <thead><tr><th scope="col">{text.pages_PricingPage_008}</th><th scope="col">{choice.free_title}</th>{planIds.map((id) => <th scope="col" key={id}>{choice.term_labels[id]}</th>)}</tr></thead>
        <tbody>{comparisons.length || !modern || !differencesOnly ? comparisons : <tr><td colSpan={PUBLIC_PRICING_PLAN_IDS.length + 1}>{copy.v2.sameBenefits}</td></tr>}</tbody>
      </table>
      {gift.enabled && <p className="v2-pricing-gift-note"><small>{giftNotice}</small></p>}
      <p className="v2-muted">{choice.export_note}</p>
    </details>
    <details className="v2-pricing-details" open>
      <summary><h2>{text.pricing_cards.rules}</h2><ChevronDown size={20} aria-hidden="true" /></summary>
      <section className="v2-pricing-policy"><SectionTitle title={pricing.policy_heading} description={text.pricing_redemption.instructions} /><ul>{pricing.disclosures.map((disclosure, index) => <li key={index}>{disclosure}</li>)}</ul>{gift.enabled && <p className="v2-pricing-gift-note"><small>{gift.rules}</small></p>}</section>
      <section className="v2-pricing-upgrade"><SectionTitle title={text.pricing_upgrade_title} description={text.pricing_upgrade_description(pricing.lifetime_upgrade.service_fee)} /><p>{text.pricing_upgrade_process}</p><div className="v2-actions">{features.support && <Link to="/support" className="v2-button v2-button-secondary">{text.pricing_upgrade_contact}</Link>}{pricing.lifetime_upgrade.purchase_url || pricing.lifetime_upgrade.share_image_url ? <button type="button" onClick={() => setPurchaseOffer('lifetime_upgrade')} aria-haspopup="dialog" className="v2-button v2-button-primary">{text.pricing_upgrade_purchase}</button> : <button disabled className="v2-button v2-button-primary">{text.pricing_upgrade_unavailable}</button>}</div></section>
    </details>
    {METERED_BILLING_AVAILABLE && <MeteredPricing />}
    <section className="v2-pricing-support"><SectionTitle title={pricing.support_heading} description={pricing.support_body} /><FeedbackLink className="v2-button v2-button-secondary">{text.pages_PricingPage_010}</FeedbackLink></section>
    <PurchaseDialog offer={purchaseOffer} profileId={profileId} profile={profile} onClose={() => setPurchaseOffer(null)} />
  </div>
}

function PricingAccount({ profile, userId }: { profile: UserGameAccount; userId: string }) {
  const text = usePricingCopy()
  const { features, access, status: featureStatus } = useSiteFeatures()
  const attendanceOpen = featureStatus === 'ready' && features.skland_attendance && (features.skland_attendance_official || features.skland_attendance_bilibili)
  const attendanceChannel = sklandAttendanceChannelFeature(profile.skland_binding?.channel_name)
  const attendanceAllowed = access?.skland_attendance !== false && (!attendanceChannel || access?.[attendanceChannel] !== false)
  const attendance = useAttendanceStatus(userId, text.attendance_gift.enabled && attendanceAllowed && profile.skland_binding ? profile.id : '')
  const choice = text.pricing_choice
  const expiresAt = profile.expires_at
  return <section className="v2-pricing-account" aria-label={choice.current_profile}>
    <div className="v2-pricing-account-heading"><AccountIcon size={20} aria-hidden="true" /><div><span>{choice.current_profile}</span><strong>{profile.display_name || text.account.fallback_name}</strong></div><span className="v2-pricing-account-type">{profile.kind === 'cdk' && profile.status === 'active' && !profile.archived_at && expiresAt && Date.parse(expiresAt) <= Date.now() ? copy.dashboard.profile_expiry.expired_status : getProfileAccessLabel(profile)}</span></div>
    <p className="v2-pricing-account-validity">{profile.archived_at ? choice.archived : profile.status !== 'active' ? choice.profile_states[profile.status] : expiresAt ? new Date(expiresAt).getTime() <= Date.now() ? choice.expired(formatShanghaiDateTime(expiresAt)) : choice.until(formatShanghaiDateTime(expiresAt)) : profile.kind === 'cdk' ? choice.lifetime_card : null}</p>
    {profile.kind === 'cdk' && expiresAt && profile.status === 'active' && !profile.archived_at && <p>{text.account.renewal}</p>}
    {text.attendance_gift.enabled && attendanceAllowed && profile.skland_binding && <p>{attendance.data ? attendance.data.available ? attendance.data.eligible ? text.account.attendance_entitlement : attendance.data.reason ?? text.account.attendance_manual : attendance.data.reason ?? text.account.attendance_unavailable : attendance.error ? text.account.attendance_error : text.account.attendance_loading} {attendanceOpen && <Link className="v2-text-button" to={v2Path('skland', profile.id)}>{text.account.attendance_open}</Link>}</p>}
    <div className="v2-pricing-account-actions">
      {features.site && features.profiles && <Link to={v2Path('profiles', profile.id)} className="v2-text-button">{choice.manage_action}<ArrowRight size={14} aria-hidden="true" /></Link>}
      {profile.kind === 'cdk' && expiresAt && profile.status === 'active' && !profile.archived_at && features.site && features.profiles && features.cdk_redemption && <Link to={`${v2Path('add-account', profile.id)}&mode=renew`} className="v2-text-button">{choice.renew_action}<ArrowRight size={14} aria-hidden="true" /></Link>}
      {features.site && features.profiles && features.cdk_redemption && <Link to={`${v2Path('add-account', profile.id)}&mode=cdk`} className="v2-text-button">{text.purchase.redeem_action}</Link>}
    </div>
  </section>
}

function ComparisonRow({ feature, values, giftLabel }: { feature: string; values: string[]; giftLabel?: string }) {
  const text = usePricingCopy()
  const comparisonLabels = [text.pricing_choice.free_title, ...planIds.map((id) => text.pricing_choice.term_labels[id])]
  const groups: { value: string; labels: string[] }[] = []
  values.forEach((value, index) => {
    const previous = groups[groups.length - 1]
    if (previous?.value === value) previous.labels.push(comparisonLabels[index]!)
    else groups.push({ value, labels: [comparisonLabels[index]!] })
  })
  return <tr><th scope="row">{giftLabel && <><span className="v2-pricing-gift-label">{giftLabel}</span>{' '}</>}{feature}</th>{groups.map((group) => <td key={group.labels[0]} colSpan={group.labels.length} data-label={group.labels.join('、')}><ComparisonValue value={group.value} /></td>)}</tr>
}

function ComparisonValue({ value }: { value: string }) {
  const marker = /^([✅❌⏳])\s*/u.exec(value)
  if (!marker) return value
  const Icon = marker[1] === '✅' ? Check : marker[1] === '❌' ? X : Hourglass
  return <><Icon size={16} strokeWidth={2.5} aria-hidden="true" className="v2-pricing-status" data-marker={marker[1]} /> {value.slice(marker[0].length)}</>
}

function MeteredPricing() {
  const featureState = useSiteFeatures()
  const policy = getMeteredBillingPolicy()
  const tiers = policy.commercial.tiers.map((tier) => ({ ...tier, charge: getMeteredScheduleQuote('metered_commercial', tier.threshold_points).charge }))
  const text = copy.metered.pricing
  const format = (value: string | number) => Number(value).toLocaleString(CURRENT_LOCALE, { maximumFractionDigits: 2 })
  return <section className="v2-metered-pricing"><SectionTitle title={text.title} />{featureState.status !== 'ready' || !featureState.features.metered_billing ? <Notice>{featureState.status === 'loading' ? text.checking_availability : text.unavailable}{featureState.status === 'error' && ` · ${text.availability_unavailable}`}</Notice> : <><div className="v2-pricing-free"><div><h3>{text.personal_title}</h3><strong>{text.personal_price(policy.personal.main_schedule_points)}</strong></div><p>{text.personal_description}</p></div><div className="v2-pricing-free"><div><h3>{text.commercial_title}</h3><strong>{text.commercial_price(format(tiers[tiers.length - 1]!.charge), format(tiers[0]!.charge))}</strong></div><p>{text.commercial_description(format(tiers[0]!.threshold_points), format(policy.commercial.default_active_profile_limit), format(policy.commercial.default_total_profile_limit))}</p></div><p>{text.capabilities}</p><h3>{text.billing_title}</h3><ol className="v2-support-steps">{text.billing_steps.map((step, index) => <li key={step.title}><span className="v2-step-number">{index + 1}</span><div><strong>{step.title}</strong><p>{step.description}</p></div></li>)}</ol><h3>{text.commercial_rules_title}</h3><ul className="v2-prose-list"><li>{text.commercial_unlock_rule(format(tiers[0]!.threshold_points))}</li><li>{text.commercial_limits_rule(format(policy.commercial.default_active_profile_limit), format(policy.commercial.default_total_profile_limit), format(policy.commercial.max_running_jobs), format(policy.commercial.max_queued_jobs), format(policy.commercial.max_submissions_per_hour))}</li><li>{text.commercial_debt_rule}</li><li>{text.commercial_use_rule}</li></ul><div className="v2-tier-list" aria-label={text.commercial_tier_table_label}>{tiers.map((tier) => <article key={tier.level}><h4>Lv{tier.level}</h4><dl><div><dt>{text.commercial_tier_threshold}</dt><dd>{text.commercial_tier_points_value(format(tier.threshold_points))}</dd></div><div><dt>{text.commercial_tier_discount}</dt><dd>-{tier.discount_bps / 100}%</dd></div><div><dt>{text.commercial_tier_charge}</dt><dd>{text.commercial_tier_points_value(format(tier.charge))}</dd></div></dl></article>)}</div></>}</section>
}
