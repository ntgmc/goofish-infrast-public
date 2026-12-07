import { useEffect, useState, type ReactNode } from 'react'
import { pricingContentCopy, pricingEditorCopy as text } from '../../../copy/zh-CN/pricing-content'
import { contentEditorCopy as editorText } from '../../../copy/zh-CN/public-content-editor'
import type { PricingPresentation } from '../../../lib/pricing-content'
import { pricingTextTokens } from '../../../lib/pricing-content'
import { copy } from '../../../copy'

type Node = string | boolean | Node[] | { [key: string]: Node }
type Field = { path: string; label: string; value: string; help?: string; onChange: (value: string) => void }
type Group = keyof PricingPresentation

export default function PricingPresentationEditor({ value, onChange, renderField, groups, focusPath }: {
  value: PricingPresentation
  onChange: (update: (draft: PricingPresentation) => void) => void
  renderField: (field: Field) => ReactNode
  groups: Group[]
  focusPath: string | null
}) {
  const [selectedGroup, setSelectedGroup] = useState<Group>(groups[0])
  const targetGroup = focusPath?.startsWith('pricing.presentation.') && groups.includes(focusPath.split('.')[2] as Group) ? focusPath.split('.')[2] as Group : null
  useEffect(() => {
    if (targetGroup) setSelectedGroup(targetGroup)
  }, [targetGroup])
  const update = (path: string[], value: Node) => onChange((draft) => {
    let parent: Node = draft
    for (const key of path.slice(0, -1)) parent = (parent as Record<string, Node>)[key]
    const target = parent as Record<string, Node>
    target[path[path.length - 1]] = value
  })
  const fields = (node: Node, defaults: Node, path: string[], label: string): ReactNode => {
    const fullPath = `pricing.presentation.${path.join('.')}`
    if (typeof node === 'string') {
      const tokens = pricingTextTokens(defaults as string)
      return <div key={fullPath}>
        {renderField({ path: fullPath, label, value: node, help: tokens.length > 0 ? text.template_help(tokens) : undefined, onChange: (value) => update(path, value) })}
      </div>
    }
    if (typeof node === 'boolean') return <label key={fullPath} className="flex min-h-11 items-center gap-3 text-sm font-medium">
      <input type="checkbox" data-validation-path={fullPath} checked={node} onChange={(event) => update(path, event.currentTarget.checked)} className="h-4 w-4 shrink-0 accent-brand-500" />
      <span>{label}</span>
    </label>
    if (Array.isArray(node)) return <PresentationList key={fullPath} path={fullPath} items={node} label={label} focusPath={focusPath} onChange={(next) => update(path, next)} addItem={() => structuredClone((defaults as Node[])[0])} renderItem={(index) => fields(node[index], (defaults as Node[])[index] ?? (defaults as Node[])[0], [...path, String(index)], text.item(index))} />
    return <fieldset key={fullPath} className="min-w-0 space-y-4">
      <legend className={path.length === 1 ? 'sr-only' : 'mb-2 font-medium'}>{label}</legend>
      {Object.entries(node).filter(([key]) => (path[0] !== 'attendance_gift' || ['enabled', 'label', 'name', 'card_description'].includes(key)) && (path[0] !== 'account' || !key.startsWith('attendance_')) && (path[0] !== 'cards' || !key.startsWith('purchase_'))).map(([key, value]) => fields(value, (defaults as Record<string, Node>)[key], [...path, key], text.fields[key as keyof typeof text.fields] ?? label))}
      {path.length === 1 && path[0] === 'attendance_gift' && <details><summary className="public-content-disclosure">{editorText.gift_details}</summary><div className="mt-4 space-y-4">{Object.entries(node).filter(([key]) => !['enabled', 'label', 'name', 'card_description'].includes(key)).map(([key, value]) => fields(value, (defaults as Record<string, Node>)[key], [...path, key], text.fields[key as keyof typeof text.fields] ?? label))}</div></details>}
    </fieldset>
  }
  return <section className="tool-panel space-y-4 p-5 sm:p-6">
    {groups.length > 1 ? <label className="block"><span className="mb-2 block text-sm font-medium">{editorText.presentation_select}</span><select className="tool-field" value={selectedGroup} onChange={(event) => setSelectedGroup(event.currentTarget.value as Group)}>{groups.map((group) => <option key={group} value={group}>{text.groups[group]}</option>)}</select></label> : <h2 className="text-base font-semibold">{text.groups[selectedGroup]}</h2>}
    <p className="text-sm leading-6 text-ink-secondary">{selectedGroup === 'attendance_gift' ? text.attendance_gift_help : text.description}</p>
    {selectedGroup === 'attendance_gift' && <a href="/admin/features" target="_blank" rel="noopener noreferrer" className="tool-secondary-action">{editorText.features_link}</a>}
    {fields(value[selectedGroup] as Node, pricingContentCopy[selectedGroup] as Node, [selectedGroup], text.groups[selectedGroup])}
  </section>
}

function PresentationList({ path, items, label, focusPath, onChange, addItem, renderItem }: {
  path: string; items: Node[]; label: string; focusPath: string | null
  onChange: (items: Node[]) => void; addItem: () => Node; renderItem: (index: number) => ReactNode
}) {
  const [selected, setSelected] = useState(0)
  const index = Math.min(selected, Math.max(0, items.length - 1))
  useEffect(() => {
    if (!focusPath?.startsWith(`${path}.`)) return
    const item = Number(focusPath.slice(path.length + 1).split('.')[0])
    if (Number.isInteger(item) && item >= 0 && item < items.length) setSelected(item)
  }, [focusPath, path])
  const move = (target: number) => {
    const next = [...items]
    ;[next[index], next[target]] = [next[target], next[index]]
    onChange(next)
    setSelected(target)
  }
  return <fieldset className="min-w-0 space-y-4" data-validation-path={path} tabIndex={-1}>
    <legend className="mb-2 font-medium">{label}</legend>
    {items.length > 0 && <>
      <label className="block"><span className="mb-2 block text-sm text-ink-secondary">{editorText.list_select}</span><select className="tool-field" value={index} onChange={(event) => setSelected(Number(event.currentTarget.value))}>{items.map((item, position) => <option key={position} value={position}>{text.item(position)} · {typeof item === 'string' ? item.slice(0, 45) : typeof item === 'object' && item !== null && !Array.isArray(item) ? String(item.title ?? item.name ?? '').slice(0, 45) : ''}</option>)}</select></label>
      {renderItem(index)}
      <div className="flex flex-wrap gap-2">
        <button type="button" className="tool-secondary-action" disabled={index === 0} onClick={() => move(index - 1)}>{copy.publicContent.admin_move_up}</button>
        <button type="button" className="tool-secondary-action" disabled={index === items.length - 1} onClick={() => move(index + 1)}>{copy.publicContent.admin_move_down}</button>
        <button type="button" className="tool-danger-action" onClick={() => { onChange(items.filter((_, position) => position !== index)); setSelected(Math.max(0, index - 1)) }}>{text.remove}</button>
      </div>
    </>}
    <button type="button" className="tool-secondary-action" disabled={items.length >= 50} onClick={() => { onChange([...items, addItem()]); setSelected(items.length) }}>{text.add}</button>
  </fieldset>
}
