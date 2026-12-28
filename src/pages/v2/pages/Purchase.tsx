import { useEffect, useState } from 'react'
import { useSearchParams } from 'react-router'
import QRCode from 'qrcode'
import Link from '../../../components/InternalLink'
import { ExternalLinkIcon, BackIcon, ExpandIcon, RedemptionIcon, ShiftTimeIcon, ExportIcon } from '../../../components/icons'
import { Dialog, DialogContent, DialogTitle } from '../../../components/ui/dialog'
import { copy } from '../../../copy'
import { PUBLIC_PRICING_PLAN_IDS } from '../../../lib/public-content'
import { usePricingCopy } from '../../../lib/pricing-copy'
import { usePurchaseContent } from '../../../lib/public-content-context'
import { useSiteFeatures } from '../../../lib/site-feature-context'
import type { UserGameAccount } from '../../../lib/types'
import { isFreePreviewProfile } from '../../tool/tool-utils'
import { Loading, Notice } from '../components/WorkspaceUI'
import { v2Path } from '../navigation'
import './purchase.css'

export default function Purchase({ profile = null }: { profile?: UserGameAccount | null }) {
  const text = usePricingCopy().purchase
  const [params] = useSearchParams()
  const profileId = params.get('profile_id')
  return <div className="v2-purchase-page">
    <Link to={v2Path('pricing', profileId)} className="v2-text-button"><BackIcon size={16} aria-hidden="true" />{text.back}</Link>
    <PurchaseDetails key={params.get('offer')} offer={params.get('offer')} profileId={profileId} profile={profile} />
  </div>
}

export function PurchaseDialog({ offer, profileId, profile, onClose }: { offer: string | null; profileId: string | null; profile?: UserGameAccount | null; onClose: () => void }) {
  const pricing = usePricingCopy()
  const text = pricing.purchase
  return <Dialog open={offer !== null} onOpenChange={(open) => { if (!open) onClose() }}>
    <DialogContent className="v2-dialog v2-modal v2-purchase-dialog" aria-describedby={undefined} showCloseButton closeLabel={pricing.account.close}>
      <header className="v2-modal-heading"><DialogTitle>{text.title}</DialogTitle></header>
      <div className="v2-modal-body">
        {offer !== null && <PurchaseDetails key={offer} offer={offer} profileId={profileId} profile={profile} dialog />}
      </div>
    </DialogContent>
  </Dialog>
}

function PurchaseDetails({ offer, profileId, profile, dialog = false }: { offer: string | null; profileId: string | null; profile?: UserGameAccount | null; dialog?: boolean }) {
  const { content, status, isFallback, refresh } = usePurchaseContent()
  const pricing = usePricingCopy()
  const text = pricing.purchase
  const { features } = useSiteFeatures()
  const planId = PUBLIC_PRICING_PLAN_IDS.find((id) => id !== 'free_preview' && id === offer)
  const plan = planId ? content.pricing.plans[planId] : null
  const upgrade = offer === 'lifetime_upgrade'
  const details = plan ?? (upgrade ? content.pricing.lifetime_upgrade : !offer ? content.cdk_purchase : null)
  const href = details ? ('purchase_url' in details ? details.purchase_url : details.xianyu_url) : ''
  const available = Boolean(details && (href || details.share_image_url))
  const redemptionAvailable = features.site && features.profiles && features.cdk_redemption
  const showPurchase = status === 'ready' && !isFallback && available
  const upgradeExisting = Boolean(profile && isFreePreviewProfile(profile) && profile.status === 'active' && !profile.archived_at)
  const renewExisting = Boolean(profile?.kind === 'cdk' && profile.expires_at && profile.status === 'active' && !profile.archived_at)
  const redemptionPath = `${v2Path('add-account', profile?.id ?? profileId)}&mode=${upgradeExisting ? 'upgrade' : renewExisting ? 'renew' : 'cdk'}`

  const gift = pricing.attendance_gift
  const giftNote = gift.enabled && <p className="v2-pricing-gift-note"><span className="v2-pricing-gift-label">{gift.label}</span>{' '}<small>{gift.purchase_notice}</small></p>
  const support = !upgrade && features.support && <Link to={v2Path('support', profile?.id ?? profileId)} className="v2-text-button">{text.support_action}</Link>
  const upgradeDialog = dialog && upgrade && showPurchase
  const confirmUpgrade = upgradeDialog && features.support
  const showProfiles = features.site && features.profiles
  const name = profile?.display_name || pricing.account.fallback_name
  const redemptionDescription = renewExisting ? text.renew_redeem_description(name)
    : upgradeExisting ? text.upgrade_redeem_description(name) : text.redeem_description
  const upgradeDescription = upgradeDialog ? text.upgrade_result : pricing.pricing_upgrade_process
  const price = plan?.display_price ?? ''
  const periodStart = price.indexOf('/')

  return <div className="v2-purchase-workspace">
    {status === 'loading' ? <Loading label={copy.features.loading} skeleton="purchase" /> : status === 'error' || isFallback ? <Notice error>
      <p>{text.load_failed}</p><button type="button" className="v2-button v2-button-secondary" onClick={() => void refresh()}>{text.retry}</button>
    </Notice> : available && details ? <div className="v2-purchase-overview">
      <section className="v2-purchase-product" aria-labelledby="purchase-product-title">
        {!dialog && plan && <span className="v2-label">{plan.badge}</span>}
        <h2 id="purchase-product-title">{plan?.label.replace(/\s*CDK$/u, '') ?? (upgrade ? pricing.pricing_upgrade_title : text.general)}</h2>
        {plan && <p className="v2-purchase-price">{dialog && periodStart > 0 ? <>{price.slice(0, periodStart)}<span>{price.slice(periodStart)}</span></> : price}</p>}
        <p>{plan?.account_scope ?? (upgrade ? pricing.pricing_upgrade_description(content.pricing.lifetime_upgrade.service_fee) : text.description)}</p>
        <p>{copy.public.pricing_cards.submission_limit}</p>
        {planId && planId !== 'single_account_lifetime' && <p>{copy.v2.comparison.rollover}</p>}
        {!dialog && giftNote}
        {upgradeDialog && <p>{pricing.pricing_upgrade_process}</p>}
        {confirmUpgrade && <Link to="/support" className="v2-button v2-button-primary v2-purchase-confirm">{pricing.pricing_upgrade_contact}</Link>}
        {href && <PurchaseLink key={href} href={href} dialog={dialog} secondary={confirmUpgrade} />}
        {!upgrade && <div className="v2-purchase-delivery">
          {!dialog && <p>{text.order_help}</p>}
          {dialog && <ShiftTimeIcon size={16} aria-hidden="true" />}
          <p><strong>{text.delivery_title}</strong> · {text.delivery_help}</p>
          {!dialog && support}
        </div>}
      </section>
      {(href || details.share_image_url) && <PurchaseMedia key={href || details.share_image_url} href={href} src={details.share_image_url} />}
    </div> : <Notice>{text.unavailable}</Notice>}
    {(!upgradeDialog || showProfiles) && <section className="v2-purchase-redeem" aria-label={upgrade ? text.upgrade_result : text.redeem_title}>
      <div>
        {dialog ? <RedemptionIcon size={18} aria-hidden="true" /> : <h2>{upgrade ? text.upgrade_result : text.redeem_title}</h2>}
        <p>{upgrade ? upgradeDescription : redemptionDescription}</p>
      </div>
      {upgrade ? <div className="v2-actions">
        {features.support && !confirmUpgrade && <Link to="/support" className="v2-button v2-button-secondary">{pricing.pricing_upgrade_contact}</Link>}
        {showProfiles && <Link to={v2Path('profiles', profileId)} className="v2-text-button">{text.check_profiles}</Link>}
      </div> : redemptionAvailable ? <div className="v2-actions">
        <Link to={redemptionPath} className="v2-button v2-button-secondary">{renewExisting ? pricing.pricing_choice.renew_action : upgradeExisting ? text.upgrade_redeem : text.redeem_action}</Link>
        {renewExisting ? <Link to={`${v2Path('add-account', profile!.id)}&mode=cdk`} className="v2-text-button">{copy.v2.profileUpgrade.newProfile}</Link>
          : !upgradeExisting && <Link to={v2Path('profiles', profileId)} className="v2-text-button">{text.profiles}</Link>}
      </div> : <p className="v2-muted">{pricing.pricing_redemption.unavailable}</p>}
    </section>}
    {showPurchase && details && <>
      <div className="v2-purchase-help">
        {dialog && support}
        <details className="v2-purchase-instructions" open={upgrade && !dialog}>
          <summary>{text.flow_title}<ExpandIcon size={16} aria-hidden="true" /></summary>
          {dialog && (plan || upgrade) && <p>{upgrade ? text.upgrade_description : text.description}</p>}
          <ol className="v2-support-steps">{(upgrade ? text.upgrade_steps : text.steps).map((step, index) => <li key={index}>
            <span className="v2-step-number" aria-hidden="true">{index + 1}</span><div><strong>{step.title}</strong><p>{step.description}</p></div>
          </li>)}</ol>
          {dialog && !upgrade && (!text.steps.length || text.order_help !== copy.public.purchase.order_help) && <p>{text.order_help}</p>}
          {dialog && giftNote}
          {dialog && href && <PurchaseAddress href={href} />}
          {content.cdk_purchase.instructions && <div className="v2-purchase-instructions-note"><h3>{text.instructions}</h3><p>{content.cdk_purchase.instructions}</p></div>}
        </details>
      </div>
      {href && details.share_image_url && <details className="v2-purchase-share">
        <summary>{text.share_preview}<ExpandIcon size={16} aria-hidden="true" /></summary>
        <PurchaseImage key={details.share_image_url} src={details.share_image_url} title={text.share_image} help={text.share_help} />
      </details>}
    </>}
  </div>
}

function PurchaseMedia({ href, src }: { href: string; src: string }) {
  const text = usePricingCopy().purchase
  const hasLink = Boolean(href)
  const [open, setOpen] = useState(() => !hasLink || !window.matchMedia?.('(max-width: 40rem)').matches)
  useEffect(() => {
    const query = window.matchMedia?.('(max-width: 40rem)')
    if (!query) return
    const update = () => setOpen(!hasLink || !query.matches)
    query.addEventListener('change', update)
    return () => query.removeEventListener('change', update)
  }, [hasLink])
  return <details className="v2-purchase-media" open={open} onToggle={(event) => setOpen(event.currentTarget.open)}>
    <summary>{text.scan}<ExpandIcon size={16} aria-hidden="true" /></summary>
    {href ? <PurchaseQrCode key={href} href={href} /> : <PurchaseImage src={src} title={text.share_image} help={text.share_help} />}
  </details>
}

function PurchaseQrCode({ href }: { href: string }) {
  const text = usePricingCopy().purchase
  const [src, setSrc] = useState('')
  const [failed, setFailed] = useState(false)
  const [attempt, setAttempt] = useState(0)
  useEffect(() => {
    let active = true
    setFailed(false)
    void QRCode.toDataURL(href, { width: 320, margin: 4, errorCorrectionLevel: 'M', color: { dark: '#1C242B', light: '#FFFFFF' } }).then(
      (url) => { if (active) setSrc(url) },
      () => { if (active) setFailed(true) },
    )
    return () => { active = false }
  }, [href, attempt])
  if (src) return <PurchaseImage src={src} title={text.qr_code} help={text.qr_help} qr />
  return <figure className="v2-purchase-image v2-purchase-qr"><h3>{text.qr_code}</h3>
    {failed ? <div role="alert"><p>{text.qr_failed}</p><button type="button" className="v2-text-button" onClick={() => setAttempt((value) => value + 1)}>{text.qr_retry}</button></div>
      : <Loading label={text.qr_loading} />}
  </figure>
}

function PurchaseAddress({ href }: { href: string }) {
  const text = usePricingCopy().purchase
  return <label className="v2-field"><span>{text.link}</span><input className="v2-input" readOnly value={href} onFocus={(event) => event.currentTarget.select()} /></label>
}

function PurchaseLink({ href, dialog, secondary }: { href: string; dialog: boolean; secondary: boolean }) {
  const text = usePricingCopy().purchase
  const [copied, setCopied] = useState(false)
  const [error, setError] = useState(false)
  async function copyLink() {
    try {
      await navigator.clipboard.writeText(href)
      setCopied(true)
      setError(false)
    } catch {
      setCopied(false)
      setError(true)
    }
  }
  return <div className="v2-purchase-link">
    <div className="v2-actions">
      <a href={href} target="_blank" rel="noopener noreferrer" className={secondary ? 'v2-text-button' : 'v2-button v2-button-primary'}>{text.open}<ExternalLinkIcon size={16} aria-hidden="true" /></a>
      <button type="button" className="v2-text-button" onClick={() => void copyLink()}>{text.copy}</button>
    </div>
    {(!dialog || error) && <details className="v2-purchase-link-details"><summary>{text.show_link}</summary>
      <PurchaseAddress href={href} />
    </details>}
    {copied && <p role="status">{text.copied}</p>}{error && <p className="v2-error" role="alert">{text.copy_failed}</p>}
  </div>
}

function PurchaseImage({ src, title, help, qr = false }: { src: string; title: string; help: string; qr?: boolean }) {
  const text = usePricingCopy().purchase
  const [failed, setFailed] = useState(false)
  const [attempt, setAttempt] = useState(0)
  return <figure className={`v2-purchase-image${qr ? ' v2-purchase-qr' : ''}`}>
    <h3>{title}</h3>
    {failed ? <div className="v2-purchase-image-error" role="alert"><p>{text.image_failed}</p><button type="button" className="v2-text-button" onClick={() => { setFailed(false); setAttempt((value) => value + 1) }}>{text.image_retry}</button></div>
      : <a href={src} target={qr ? undefined : '_blank'} download={qr ? 'maatool-purchase.png' : undefined} rel="noopener noreferrer" aria-label={`${title} · ${qr ? text.qr_download : text.original}`}><img key={attempt} src={src} alt={title} onError={() => setFailed(true)} /></a>}
    <figcaption><p>{help}</p><a href={src} target={qr ? undefined : '_blank'} download={qr ? 'maatool-purchase.png' : undefined} rel="noopener noreferrer" className="v2-text-button">{qr && <ExportIcon size={14} aria-hidden="true" />}{qr ? text.qr_download : text.original}{!qr && <ExternalLinkIcon size={14} aria-hidden="true" />}</a></figcaption>
  </figure>
}
