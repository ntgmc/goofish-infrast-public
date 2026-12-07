import { z } from 'zod'
import { pricingContentCopy, pricingEditorCopy } from '../copy/zh-CN/pricing-content'
import { attendanceCopy } from '../copy/zh-CN/attendance'

type ContentNode = string | boolean | { readonly [key: string]: ContentNode } | readonly ContentNode[]
type EditableContent<T> = T extends string ? string : T extends boolean ? boolean : T extends readonly (infer Item)[] ? EditableContent<Item>[] : { -readonly [Key in keyof T]: EditableContent<T[Key]> }
export type PricingPresentation = EditableContent<typeof pricingContentCopy>

export const pricingPresentationSchema = z.preprocess(migrateAttendanceCard, contentSchema(pricingContentCopy))

export function formatPricingText(template: string, values: Record<string, string | number | null>): string {
  return template.replace(/\{([a-z_]+)\}/g, (token, key: string) => values[key] === undefined ? token : String(values[key]))
}

export function pricingTextTokens(template: string): string[] {
  return [...new Set(template.match(/\{[^{}]+\}/g) ?? [])]
}

function migrateAttendanceCard(value: unknown): unknown {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return value
  const source = value as Record<string, unknown>
  if (!source.cards || typeof source.cards !== 'object' || Array.isArray(source.cards)) return value
  const { attendance, ...cards } = source.cards as Record<string, unknown>
  if (attendance === undefined) return value
  return {
    ...source,
    cards,
    attendance_gift: source.attendance_gift ?? {
      ...pricingContentCopy.attendance_gift,
      name: attendance === attendanceCopy.benefit ? pricingContentCopy.attendance_gift.name : attendance,
    },
  }
}

function contentSchema<T extends ContentNode>(defaults: T): z.ZodType<EditableContent<T>> {
  let schema: z.ZodType
  if (typeof defaults === 'string') {
    const tokens = pricingTextTokens(defaults)
    schema = z.string().trim().min(1).max(4000).refine((value) => pricingTextTokens(value).every((token) => tokens.includes(token)), {
      message: pricingEditorCopy.invalid_template,
    })
  } else if (typeof defaults === 'boolean') {
    schema = z.boolean()
  } else if (Array.isArray(defaults)) {
    schema = z.array(contentSchema(defaults[0])).max(50)
  } else {
    schema = z.strictObject(Object.fromEntries(Object.entries(defaults).map(([key, value]) => [key, contentSchema(value)])))
  }
  return schema.default(() => structuredClone(defaults)) as z.ZodType<EditableContent<T>>
}
