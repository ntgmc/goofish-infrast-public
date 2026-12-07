const CHANGELOG_TAG_LABELS = { optimizer: '优化器更新', data: '数据更新' }
const CHANGELOG_ACTION_LABELS = { regenerate_schedule: '建议重新生成排班' }

// Only these fields cross the public release boundary; CI evidence stays in the PR record.
export function normalizeChangelogItem(value) {
  if (typeof value === 'string') return requiredText(value, 'changelog item')
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('invalid changelog item')
  const text = requiredText(value.text, 'changelog item text')
  if (value.tags !== undefined && !Array.isArray(value.tags)) throw new Error('invalid changelog tags')
  const tags = [...new Set(value.tags ?? [])]
  if (tags.some((tag) => !Object.hasOwn(CHANGELOG_TAG_LABELS, tag))) throw new Error('invalid changelog tag')
  if (value.actions !== undefined && !Array.isArray(value.actions)) throw new Error('invalid changelog actions')
  const actions = []
  for (const action of value.actions ?? []) {
    if (!action || action.type !== 'regenerate_schedule') throw new Error('invalid changelog action')
    const scope = requiredText(action.scope, 'changelog action scope')
    if (scope.length > 300) throw new Error('changelog action scope is too long')
    if (!actions.some((item) => item.scope === scope)) actions.push({ type: action.type, scope })
  }
  return { text, ...(tags.length ? { tags } : {}), ...(actions.length ? { actions } : {}) }
}

export function mergeChangelogItems(values) {
  const byText = new Map()
  for (const value of values) {
    const item = normalizeChangelogItem(value)
    const text = typeof item === 'string' ? item : item.text
    const previous = byText.get(text)
    byText.set(text, previous === undefined ? item : withChangelogMetadata(text, [previous, item]))
  }
  return [...byText.values()]
}

function withChangelogMetadata(text, sources) {
  const structured = sources.filter((item) => typeof item !== 'string')
  const tags = structured.flatMap((item) => item.tags ?? [])
  const actions = structured.flatMap((item) => item.actions ?? [])
  return tags.length || actions.length ? normalizeChangelogItem({ text, tags, actions }) : text
}

export function renderChangelogItem(value) {
  const item = normalizeChangelogItem(value)
  if (typeof item === 'string') return item
  return [item.text, ...(item.tags ?? []).map((tag) => `［${CHANGELOG_TAG_LABELS[tag]}］`),
    ...(item.actions ?? []).map((action) => `［${CHANGELOG_ACTION_LABELS[action.type]}：${action.scope}］`)].join(' ')
}

function requiredText(value, label) {
  if (typeof value !== 'string' || !value.trim()) throw new Error(`invalid ${label}`)
  return value.trim()
}
