import { Dialog, DialogContent, DialogDescription, DialogTitle } from '../../components/ui/dialog'
import { copy } from '../../copy'
import { formatShanghaiDateTime } from '../tool/tool-utils'

const text = copy.dashboard.profile_expiry

export default function ProfileRenewalDialog({ feature, name, expiresAt, onDismiss, onRenew }: {
  feature: string | null
  name: string
  expiresAt: string
  onDismiss: () => void
  onRenew: () => void
}) {
  return <Dialog open={feature !== null} onOpenChange={(open) => { if (!open) onDismiss() }}>
    <DialogContent className="grid-cols-[minmax(0,1fr)]" showCloseButton closeLabel={text.close_feature}>
      <DialogTitle>{text.feature_title(feature ?? '')}</DialogTitle>
      <DialogDescription>{text.feature_before(name)}<strong className="font-semibold text-ink-primary">{formatShanghaiDateTime(expiresAt)}</strong>{text.feature_after}</DialogDescription>
      <div className="v2-actions flex-wrap [&_button]:min-w-0 [&_button]:max-w-full [&_button]:whitespace-normal!">
        <button type="button" className="v2-button v2-button-secondary" onClick={onDismiss}>{text.later}</button>
        <button type="button" className="v2-button v2-button-primary" onClick={onRenew}>{text.renew_now}</button>
      </div>
    </DialogContent>
  </Dialog>
}
