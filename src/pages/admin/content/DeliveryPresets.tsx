import { copy } from '../../../copy'
import { contentEditorCopy as text } from '../../../copy/zh-CN/public-content-editor'
import type { PricingPresentation } from '../../../lib/pricing-content'

type Purchase = PricingPresentation['purchase']
const defaults = copy.public.purchase
const presets = [
  { title: defaults.delivery_title, help: defaults.delivery_help, step: defaults.steps[1].description },
  { title: text.automatic_delivery, help: text.automatic_delivery_help, step: text.automatic_delivery_help },
]

export default function DeliveryPresets({ value, onChange }: {
  value: Purchase
  onChange: (update: (draft: Purchase) => void) => void
}) {
  const selected = presets.find((preset) => preset.title === value.delivery_title && preset.help === value.delivery_help)
  const apply = (preset: typeof presets[number]) => {
    if (!selected && !window.confirm(text.delivery_replace)) return
    onChange((draft) => {
      draft.delivery_title = preset.title
      draft.delivery_help = preset.help
      // Match preset wording because administrators can reorder, remove or rewrite steps.
      for (const step of draft.steps) {
        if (presets.some((item) => item.step === step.description)) step.description = preset.step
      }
    })
  }
  return <fieldset className="grid min-w-0 gap-3 sm:grid-cols-2">
    <legend className="sr-only">{text.delivery_presets}</legend>
    {presets.map((preset) => <label key={preset.title} className={`tool-inset flex cursor-pointer items-start gap-3 p-4 ${selected === preset ? 'border-brand-500/60 bg-brand-500/10' : ''}`}>
      <input type="radio" name="delivery-preset" value={preset.title} checked={selected === preset} onChange={() => apply(preset)} className="mt-1 h-4 w-4 shrink-0 accent-brand-500" />
      <span className="text-sm leading-6"><strong>{preset.title}</strong><span className="mt-1 block text-ink-secondary">{preset.help}</span></span>
    </label>)}
    {!selected && <p className="text-sm text-ink-secondary sm:col-span-2">{text.delivery_custom}</p>}
  </fieldset>
}
