import type { ReactNode } from 'react'
import { pricingContentCopy, pricingEditorCopy as text } from '../../../copy/zh-CN/pricing-content'
import type { PricingPresentation } from '../../../lib/pricing-content'
import { pricingTextTokens } from '../../../lib/pricing-content'
import { copy } from '../../../copy'

type Node = string | boolean | Node[] | { [key: string]: Node }
type Field = { path: string; label: string; value: string; help?: string; onChange: (value: string) => void }

export default function PricingPresentationEditor({ value, onChange, renderField }: {
  value: PricingPresentation
  onChange: (update: (draft: PricingPresentation) => void) => void
  renderField: (field: Field) => ReactNode
}) {
  const update = (path: string[], value: Node) => onChange((draft) => {
    let parent: Node = draft
    for (const key of path.slice(0, -1)) parent = (parent as Record<string, Node>)[key]
    const target = parent as Record<string, Node>
    target[path[path.length - 1]] = value
  })
  const fields = (node: Node, defaults: Node, path: string[], label: string): ReactNode => {
    if (typeof node === 'string') {
      const tokens = pricingTextTokens(defaults as string)
      return <div key={path.join('.')}>
        {renderField({ path: `pricing.presentation.${path.join('.')}`, label, value: node, help: tokens.length > 0 ? text.template_help(tokens) : undefined, onChange: (value) => update(path, value) })}
      </div>
    }
    if (typeof node === 'boolean') return <label key={path.join('.')} className="flex min-h-11 items-center gap-3 text-sm font-medium">
      <input type="checkbox" data-validation-path={`pricing.presentation.${path.join('.')}`} checked={node} onChange={(event) => update(path, event.currentTarget.checked)} className="h-4 w-4 shrink-0 accent-brand-500" />
      <span>{label}</span>
    </label>
    if (Array.isArray(node)) return <fieldset key={path.join('.')} className="min-w-0 space-y-4">
      <legend className="mb-2 font-medium">{label}</legend>
      {node.map((item, index) => <div key={index} className="tool-inset space-y-3 p-4">
        {fields(item, (defaults as Node[])[index] ?? (defaults as Node[])[0], [...path, String(index)], text.item(index))}
        <div className="flex flex-wrap gap-2">
          <button type="button" className="tool-secondary-action" disabled={index === 0} onClick={() => { const next = [...node]; [next[index - 1], next[index]] = [next[index], next[index - 1]]; update(path, next) }}>{copy.publicContent.admin_move_up}</button>
          <button type="button" className="tool-secondary-action" disabled={index === node.length - 1} onClick={() => { const next = [...node]; [next[index], next[index + 1]] = [next[index + 1], next[index]]; update(path, next) }}>{copy.publicContent.admin_move_down}</button>
          <button type="button" className="tool-danger-action" onClick={() => update(path, node.filter((_, position) => position !== index))}>{text.remove}</button>
        </div>
      </div>)}
      <button type="button" className="tool-secondary-action" disabled={node.length >= 50} onClick={() => update(path, [...node, structuredClone((defaults as Node[])[0])])}>{text.add}</button>
    </fieldset>
    return <fieldset key={path.join('.')} className="min-w-0 space-y-4">
      <legend className={path.length === 1 ? 'sr-only' : 'mb-2 font-medium'}>{label}</legend>
      {Object.entries(node).map(([key, value]) => fields(value, (defaults as Record<string, Node>)[key], [...path, key], text.fields[key as keyof typeof text.fields] ?? label))}
    </fieldset>
  }
  return <section className="tool-panel space-y-4 p-5 sm:p-6">
    <div><h2 className="text-base font-semibold">{text.title}</h2><p className="mt-1 text-sm leading-6 text-ink-secondary">{text.description}</p></div>
    {Object.entries(value).map(([key, node]) => <details key={key} className="tool-inset p-4">
      <summary className="cursor-pointer font-medium">{text.groups[key as keyof typeof text.groups]}</summary>
      {key === 'attendance_gift' && <p className="mt-3 text-sm leading-6 text-ink-secondary">{text.attendance_gift_help}</p>}
      <div className="mt-4">{fields(node, pricingContentCopy[key as keyof typeof pricingContentCopy] as Node, [key], text.groups[key as keyof typeof text.groups])}</div>
    </details>)}
  </section>
}
