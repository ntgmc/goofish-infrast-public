import { mergeChangelogItems, normalizeChangelogItem, renderChangelogItem } from './changelog-item.mjs'

const MARKER_START = '<!-- pr-changelog:start -->'
const MARKER_END = '<!-- pr-changelog:end -->'
const DATA_MARKER_PREFIX = '<!-- pr-changelog:data:'
const DATA_MARKER_PATTERN = /<!-- pr-changelog:data:([A-Za-z0-9_-]+) -->/
const SHA_PATTERN = /^[0-9a-f]{40}$/i
const CHINESE_PATTERN = /[\u3400-\u9fff]/
const UNICODE_REPLACEMENT_CHARACTER = '\uFFFD'

const PUBLIC_SECTION_LABELS = {
  feature: '功能更新',
  fix: '问题修复',
  performance: '性能优化',
  security: '安全更新',
}
const INTERNAL_SECTION_LABELS = {
  admin: '管理后台',
  operations: '运维与 CI',
  maintenance: '内部维护与重构',
}
const SECTION_LABELS = { ...PUBLIC_SECTION_LABELS, ...INTERNAL_SECTION_LABELS }
const PUBLIC_SECTION_KINDS = Object.keys(PUBLIC_SECTION_LABELS)
const INTERNAL_SECTION_KINDS = Object.keys(INTERNAL_SECTION_LABELS)

export function validateManualSummary(value) {
  const summary = String(value ?? '').trim()
  if (summary.length < 5 || summary.length > 2000) {
    throw new Error('中文变更说明长度必须在 5 到 2000 个字符之间')
  }
  if (!CHINESE_PATTERN.test(summary)) throw new Error('变更说明必须包含中文内容')
  if (summary.includes(MARKER_START) || summary.includes(MARKER_END) || summary.includes(DATA_MARKER_PREFIX)) {
    throw new Error('变更说明不能包含 changelog 保留标记')
  }
  return summary
}

export function normalizeManualSummary(value) {
  const summary = String(value ?? '').trim()
  return summary ? validateManualSummary(summary) : null
}

function normalizeModelResult(value) {
  if (!isRecord(value)) throw new Error('模型未返回 JSON 对象')

  const summary = normalizeChineseText(value.summary, '模型总结', 2000)
  const publicSections = normalizeSections(value.public_sections, PUBLIC_SECTION_KINDS, 'public_sections')
  const internalSections = normalizeSections(value.internal_sections, INTERNAL_SECTION_KINDS, 'internal_sections')
  const itemCount = countSectionItems(publicSections) + countSectionItems(internalSections)
  if (itemCount === 0) throw new Error('模型必须返回至少一个 changelog 分类条目')
  return { summary, publicSections, internalSections }
}

export function createPrChangelogPayload({ pullRequestNumber, headSha, manualSummary, modelResult, generatedAt, model, assessments = [], reviewNotes = [], publicEdited = false }) {
  const pullRequest = Number(pullRequestNumber)
  if (!Number.isInteger(pullRequest) || pullRequest < 1) throw new Error('PR 编号必须是正整数')

  const normalizedHeadSha = String(headSha ?? '').trim().toLowerCase()
  if (!SHA_PATTERN.test(normalizedHeadSha)) throw new Error('PR head SHA 必须是完整的 40 位提交 SHA')

  const normalizedResult = normalizeModelResult(modelResult)
  const timestamp = new Date(String(generatedAt ?? ''))
  if (Number.isNaN(timestamp.getTime())) throw new Error('changelog 生成时间无效')

  const normalizedModel = String(model ?? '').trim()
  if (!normalizedModel) throw new Error('模型名称不能为空')

  return {
    schema_version: 3,
    pull_request: pullRequest,
    head_sha: normalizedHeadSha,
    manual_summary: normalizeManualSummary(manualSummary),
    deepseek_summary: normalizedResult.summary,
    ...(publicEdited ? { public_edited: true } : {}),
    public_sections: normalizedResult.publicSections,
    internal_sections: normalizedResult.internalSections,
    ...(assessments.length ? { assessments: normalizeAssessments(assessments) } : {}),
    ...(reviewNotes.length ? { review_notes: normalizeReviewNotes(reviewNotes) } : {}),
    generated_at: timestamp.toISOString(),
    model: normalizedModel,
  }
}

export function renderPrChangelogBlock(payload) {
  const validated = validatePayload(payload)
  const encoded = Buffer.from(JSON.stringify(validated), 'utf8').toString('base64url')
  const publicSectionLines = renderSectionLines(validated.public_sections, '本次 PR 没有普通用户可直接感知的变化。')
  const internalSectionLines = renderSectionLines(validated.internal_sections, '本次 PR 没有仅限仓库记录的内部变化。')
  const manualSummaryLines = validated.manual_summary
    ? ['### 人工说明', '', validated.manual_summary, '']
    : []

  return [
    MARKER_START,
    '',
    '## 更新说明',
    '',
    `基于提交 \`${validated.head_sha.slice(0, 7)}\`；PR 更新后请重新生成。${validated.public_edited ? '公开说明已由维护者编辑。' : ''}`,
    '',
    '### 网站公开变更',
    '',
    ...publicSectionLines,
    '<details>', '<summary>仓库内部变更</summary>', '',
    ...internalSectionLines,
    ...manualSummaryLines,
    '</details>', '',
    ...renderPublicEditorLines(validated),
    ...renderAssessmentLines(validated),
    `${DATA_MARKER_PREFIX}${encoded} -->`,
    '',
    MARKER_END,
  ].join('\n')
}

export function upsertPrChangelogBlock(body, block) {
  const currentBody = String(body ?? '')
  const startIndex = currentBody.indexOf(MARKER_START)
  const endIndex = currentBody.indexOf(MARKER_END)

  if (startIndex === -1 && endIndex === -1) {
    return currentBody.trim() ? `${currentBody.trimEnd()}\n\n${block}` : block
  }
  if (startIndex === -1 || endIndex === -1 || endIndex < startIndex) {
    throw new Error('PR 正文中的 changelog 标记不完整，请先修复或删除损坏的标记区域')
  }

  return currentBody.slice(0, startIndex) + block + currentBody.slice(endIndex + MARKER_END.length)
}

export function parsePrChangelogPayload(body) {
  const source = String(body ?? '')
  const marker = DATA_MARKER_PATTERN.exec(source)
  if (!marker) return null

  let decoded
  try {
    decoded = JSON.parse(Buffer.from(marker[1], 'base64url').toString('utf8'))
  } catch {
    throw new Error('PR changelog 机器数据无法解码')
  }
  return validatePayload(decoded)
}

export function findTrustedPrChangelogPayload(comments, botLogin = 'github-actions[bot]') {
  if (!Array.isArray(comments)) throw new Error('PR 评论列表无效')
  const trustedLogin = String(botLogin ?? '').trim()
  if (!trustedLogin) throw new Error('changelog bot 登录名不能为空')

  for (let index = comments.length - 1; index >= 0; index -= 1) {
    const comment = comments[index]
    if (comment?.user?.login !== trustedLogin) continue
    if (!String(comment.body ?? '').includes(DATA_MARKER_PREFIX)) continue
    return parsePrChangelogPayload(comment.body)
  }
  return null
}

export function collectPrChangelogChanges(payload) {
  const validated = validatePayload(payload)
  const publicChanges = flattenSections(validated.public_sections, validated.head_sha)
  const internalChanges = flattenSections(validated.internal_sections, validated.head_sha)
  return {
    publicChanges,
    repositoryChanges: [...publicChanges, ...internalChanges],
  }
}

export function buildPullRequestDiffContext(files, maxLength = 60000) {
  if (!Array.isArray(files)) throw new Error('PR 文件列表无效')
  const chunks = []
  let length = 0

  for (const file of files) {
    const filename = String(file?.filename ?? '').trim() || '(unknown file)'
    const header = [
      `### ${filename}`,
      `status=${String(file?.status ?? 'unknown')} additions=${Number(file?.additions ?? 0)} deletions=${Number(file?.deletions ?? 0)}`,
    ].join('\n')
    const patch = String(file?.patch ?? '[binary or patch unavailable]').slice(0, 8000)
    const chunk = `${header}\n\n${patch}\n`
    const separatorLength = chunks.length ? 1 : 0
    const availableLength = maxLength - length - separatorLength
    if (availableLength <= 0) {
      chunks.push('\n[其余 diff 因上下文长度限制已省略]')
      break
    }
    if (chunk.length > availableLength) {
      chunks.push(chunk.slice(0, availableLength), '\n[其余 diff 因上下文长度限制已省略]')
      break
    }
    chunks.push(chunk)
    length += chunk.length + separatorLength
  }

  return chunks.join('\n') || '[PR 未返回可分析的文件差异]'
}

export function buildOpenAIMessages({ title, body, manualSummary, diffContext }) {
  const normalizedManualSummary = normalizeManualSummary(manualSummary)
  return [
    {
      role: 'system',
      content: [
        '你是软件发布说明编辑。请根据 PR 标题、正文和 diff，生成分为网站公开内容与仓库内部内容的简体中文变更总结；维护者人工说明如有提供，可作为补充上下文。',
        '只输出 JSON 对象，不要输出 Markdown 代码块。JSON 格式：',
        '{"summary":"一段中文总体总结","public_sections":[{"kind":"feature|fix|performance|security","items":["中文条目"]}],"internal_sections":[{"kind":"admin|operations|maintenance","items":["中文条目"]}]}',
        '分类时必须先判断受众，再判断 feature、fix、performance 或 security；“普通用户”不包括管理员、运维人员和开发者。仅在管理后台、管理员登录后页面或内部工具中可见的变化，即使属于浏览器页面、交互体验或性能优化，也不得放入 public_sections。',
        'internal_sections 记录不应在网站展示但需要在仓库追溯的变化：管理后台页面的功能、修复和优化一律用 admin，部署/运维/CI/构建用 operations，重构/测试/文档/依赖/开发维护用 maintenance。',
        '硬性示例：管理后台支持公告草稿自动保存，以及自动保存频率、防抖或性能优化，只能放入 internal_sections 的 admin；不得归入 public_sections 的 feature、fix 或 performance。无法确认普通用户是否能直接感知时，默认归入 internal_sections，不要猜测为公开变更。',
        'public_sections 可以为空；public_sections 与 internal_sections 合计至少包含一个条目。',
        '不得虚构 diff 中不存在的行为。人工说明如有提供，用于表达维护者意图，diff 用于核验和补充。条目应简洁、明确、使用中文。',
        'public_sections 措辞以用户视角优先，说明现在能做什么或修好了什么；每条不超过一行，优先使用短句，直白表达用户可感知的结果。只保留本次实际变化，不补充未变化的商品名、旧名称或实现细节，不解释用户无需关心的背景。修复类需说清原来会怎样、现在怎样，避免只写“修复了 XX 问题”；前后行为必须有事实依据，不得猜测。',
        'internal_sections 面向开发者，使用专业、准确、简洁的技术措辞，说明变更对象、关键调整及影响范围，保留必要的实现细节；修复类说明有依据的故障原因与修正结果，避免空泛描述。',
        '不得输出 Unicode 替换字符 U+FFFD；若输入包含无法辨认的编码乱码，应根据可确认的上下文重述，不得照抄乱码。',
      ].join('\n'),
    },
    {
      role: 'user',
      content: [
        `PR 标题：${String(title ?? '').trim()}`,
        `PR 正文：${String(body ?? '').trim().slice(0, 5000) || '(空)'}`,
        normalizedManualSummary
          ? `维护者人工说明：${normalizedManualSummary}`
          : '维护者人工说明：未提供，请仅根据 PR 标题、正文和 diff 总结。',
        '',
        'PR 修改：',
        String(diffContext ?? ''),
      ].join('\n'),
    },
  ]
}

function validatePayload(value) {
  if (!isRecord(value) || ![1, 2, 3].includes(value.schema_version)) {
    throw new Error('PR changelog 数据版本无效')
  }
  const publicSections = value.schema_version === 1 ? value.sections : value.public_sections
  const internalSections = value.schema_version === 1 ? [] : value.internal_sections
  return createPrChangelogPayload({
    pullRequestNumber: value.pull_request,
    headSha: value.head_sha,
    manualSummary: value.manual_summary,
    modelResult: {
      summary: value.deepseek_summary,
      public_sections: publicSections,
      internal_sections: internalSections,
    },
    generatedAt: value.generated_at,
    model: value.model,
    assessments: value.assessments ?? [],
    reviewNotes: value.review_notes ?? [],
    publicEdited: value.public_edited === true,
  })
}

function normalizeSections(value, allowedKinds, fieldName) {
  if (!Array.isArray(value)) throw new Error(`OpenAI ${fieldName} 必须是数组`)

  const grouped = new Map(allowedKinds.map((kind) => [kind, []]))
  for (const section of value) {
    if (!isRecord(section) || !allowedKinds.includes(section.kind) || !Array.isArray(section.items)) {
      throw new Error('OpenAI 返回了无效的 changelog 分类')
    }
    for (const item of section.items) {
      const normalized = normalizeChangelogItem(fieldName === 'internal_sections' && isRecord(item) ? item.text : item)
      normalizeChineseText(typeof normalized === 'string' ? normalized : normalized.text, 'OpenAI changelog 条目', 500)
      grouped.get(section.kind).push(normalized)
    }
  }

  return allowedKinds.flatMap((kind) => {
    const items = grouped.get(kind)
    return items.length ? [{ kind, items: mergeChangelogItems(items) }] : []
  })
}

function renderSectionLines(sections, emptyMessage) {
  if (sections.length === 0) return [`- ${emptyMessage}`, '']
  return sections.flatMap((section) => [
    `#### ${SECTION_LABELS[section.kind]}`,
    '',
    ...section.items.map((item) => `- ${renderChangelogItem(item)}`),
    '',
  ])
}

function flattenSections(sections, sha) {
  return sections.flatMap((section) => section.items.map((value) => {
    const item = normalizeChangelogItem(value)
    return { kind: section.kind, sha, ...(typeof item === 'string' ? { summary: item }
      : { summary: item.text, ...(item.tags ? { tags: item.tags } : {}), ...(item.actions ? { actions: item.actions } : {}) }) }
  }))
}

function normalizeAssessments(values) {
  if (!Array.isArray(values)) throw new Error('changelog assessments must be an array')
  const ids = new Set()
  return values.filter((value) => value?.audience !== 'internal').map((value) => {
    if (!isRecord(value) || typeof value.id !== 'string' || !/^[A-Za-z0-9:-]+$/.test(value.id) || ids.has(value.id)) {
      throw new Error('invalid changelog assessment id')
    }
    ids.add(value.id)
    if (!['public', 'internal'].includes(value.audience) || !['changed', 'unchanged', 'uncertain'].includes(value.schedule_impact)
      || typeof value.needs_review !== 'boolean') throw new Error('invalid changelog assessment')
    const item = normalizeChangelogItem(value)
    const reason = normalizeChineseText(value.reason, '判定依据', 500)
    const scope = normalizeChineseText(value.scope, '影响范围', 300)
    if (!Array.isArray(value.evidence) || value.evidence.some((entry) => !isRecord(entry)
      || ['repository', 'path', 'quote'].some((field) => typeof entry[field] !== 'string' || !entry[field].trim()))) {
      throw new Error('invalid changelog assessment evidence')
    }
    return { id: value.id, audience: value.audience, ...item, schedule_impact: value.schedule_impact,
      reason, scope, needs_review: value.needs_review,
      evidence: value.evidence.map(({ repository, path, quote }) => ({ repository, path, quote })),
      ...(value.corrected === true ? { corrected: true } : {}) }
  })
}

function normalizeReviewNotes(values) {
  if (!Array.isArray(values)) throw new Error('invalid changelog review notes')
  return values.map((value) => {
    if (!isRecord(value) || ['repository', 'path'].some((field) => typeof value[field] !== 'string' || !value[field].trim())) {
      throw new Error('invalid changelog review note')
    }
    return { repository: value.repository, path: value.path, reason: normalizeChineseText(value.reason, '文件核对说明', 500) }
  })
}

function renderPublicEditorLines(payload) {
  const draft = payload.public_sections.length ? payload.public_sections.flatMap((section) => [
    `#### ${PUBLIC_SECTION_LABELS[section.kind]}`,
    ...section.items.flatMap((value) => {
      const item = typeof value === 'string' ? { text: value } : value
      return [`- ${item.text}`,
        ...(item.tags?.length ? [`  标签：${item.tags.map((tag) => tag === 'optimizer' ? '优化器更新' : '数据更新').join('、')}`] : []),
        ...(item.actions ?? []).map((action) => `  建议重新生成排班：${action.scope}`)]
    }), '',
  ]) : ['无公开变更']
  return ['<details>', '<summary>修改公开说明</summary>', '',
    '编辑这条 bot 评论，只修改下面代码块里的内容并保存，再运行 **Record PR Changelog**，勾选 **保存评论中的公开说明**。保留 head_sha；分类支持功能更新、问题修复、性能优化、安全更新，可改字、调整分类或增删条目。此操作直接保存，不再调用模型改写。', '',
    '标签可填“优化器更新”“数据更新”，多个用“、”分隔；无需标签就删除该行。重新生成建议单独一行写明适用范围，并保留优化器标签；删除建议行即可取消。仅有内部修改时填写“无公开变更”。', '',
    '```text', `head_sha: ${payload.head_sha}`, ...draft, '```', '', '</details>', '']
}

function renderAssessmentLines(payload) {
  const assessments = (payload.assessments ?? []).filter((item) => item.tags?.length || item.actions?.length || item.needs_review)
  if (!assessments.length && !payload.review_notes?.length) return []
  const text = (value) => String(value).replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll(/\s+/g, ' ')
  const lines = ['<details>', '<summary>公开标签与排班建议的判定依据</summary>', '']
  if (payload.public_edited) lines.push('公开说明已按维护者提交的内容保存；以下保留自动分析依据供追溯。', '')
  for (const item of assessments) {
    lines.push(`- ${text(item.text)}（${item.corrected ? '已纠正' : item.needs_review ? '待核对' : '已核验'}）`,
      `  - 依据：${text(item.reason)}；适用范围：${text(item.scope)}`)
    for (const evidence of item.evidence) lines.push(`  - ${text(evidence.repository)}/${text(evidence.path)}：<code>${text(evidence.quote.slice(0, 200))}</code>`)
  }
  for (const note of payload.review_notes ?? []) lines.push(`- 待核对 ${text(note.repository)}/${text(note.path)}：${text(note.reason)}`)
  return [...lines, '', '</details>', '']
}

function countSectionItems(sections) {
  return sections.reduce((total, section) => total + section.items.length, 0)
}

function normalizeChineseText(value, label, maxLength) {
  const text = String(value ?? '').replace(/\s+/g, ' ').trim()
  if (!text || text.length > maxLength) throw new Error(`${label}为空或过长`)
  if (!CHINESE_PATTERN.test(text)) throw new Error(`${label}必须包含中文内容`)
  if (text.includes(UNICODE_REPLACEMENT_CHARACTER)) throw new Error(`${label}包含 Unicode 替换字符 U+FFFD，可能存在编码乱码`)
  if (text.includes('<!--') || text.includes('-->')) throw new Error(`${label}不能包含 HTML 注释标记`)
  return text
}

function isRecord(value) {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value)
}
