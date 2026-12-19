import { useEffect, useRef, useState } from 'react'
import { AdminTabs } from '../shared/AdminTabs'
import { useAdminPanelQuery } from '../../../lib/admin-panel-query'
import { adminApiJson } from '../../../lib/admin-api-client'
import { audienceSchema, messageContentSchema, type InboxAudience, type InboxCampaign, type InboxPreview, type InboxTemplate, type MessageContent } from '../../../lib/inbox-contracts'
import { InboxMarkdown } from '../../../components/InboxMessage'
import { sectionLabels } from '../../v2/navigation'
import MessageRecords from './MessageRecords'
import { getPermissionProfile, listAdminIssuablePermissions } from '../../../lib/product-catalog'
import '../../v2/inbox.css'
import './messages.css'

const categoryLabels = { entitlement: '权益通知', system: '系统通知', marketing: '活动营销' }
const initialContent: MessageContent = { title: '', body: '', category: 'system', important: false, ctas: [] }
const initialAudience: InboxAudience = { recipients: [], profile_ids: [], expiry: 'any' }
const destinationOptions = [{ value: '/v2?section=add-account&mode=renew', label: '关联档案续期' }, { value: '/v2?section=add-account&mode=upgrade', label: '关联档案升级' }, ...Object.entries(sectionLabels).map(([key, label]) => ({ value: `/v2?section=${key}`, label }))]
export default function MessagesSection() {
  const [tab, setTab] = useState<'compose' | 'templates' | 'records'>('compose')
  const [page, setPage] = useState(1)
  const data = useAdminPanelQuery<{ templates: InboxTemplate[]; campaigns: InboxCampaign[]; total: number }>('messages', `/api/admin/messages?page=${page}`, true, { refetchInterval: 10000, staleTime: 0 })
  const composeDraft = useState<MessageContent>(initialContent)
  const templateDraft = useState<MessageContent>(initialContent)
  const [content, setContent] = tab === 'templates' ? templateDraft : composeDraft
  const [audience, setAudience] = useState<InboxAudience>(initialAudience)
  const [recipients, setRecipients] = useState('')
  const [userSearchInput, setUserSearchInput] = useState('')
  const [userSearch, setUserSearch] = useState('')
  const users = useAdminPanelQuery<{ app_users: Array<{ id: string; email: string; status: string }> }>('message-recipients', `/api/admin/users?page=1&page_size=20&search=${encodeURIComponent(userSearch)}`, tab === 'compose' && !!userSearch)
  const [profileIds, setProfileIds] = useState('')
  const [schedule, setSchedule] = useState('')
  const [test, setTest] = useState(false)
  const [preview, setPreview] = useState<InboxPreview | null>(null)
  const [requestId, setRequestId] = useState(() => crypto.randomUUID())
  const [sourceId, setSourceId] = useState('')
  const [templateId, setTemplateId] = useState('')
  const [templateName, setTemplateName] = useState('')
  const [templateRevision, setTemplateRevision] = useState(0)
  const [published, setPublished] = useState(true)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [notice, setNotice] = useState<string | null>(null)
  const failure = useRef<HTMLParagraphElement>(null)
  useEffect(() => { if (error) failure.current?.focus() }, [error])
  const review = useRef<HTMLElement>(null)
  useEffect(() => { if (preview) review.current?.focus() }, [preview])
  function changeContent(patch: Partial<MessageContent>) { setContent((current) => ({ ...current, ...patch })); setPreview(null); setRequestId(crypto.randomUUID()) }
  function applyTemplate(id: string) {
    const template = data.data?.templates.find((row) => row.id === id)
    if (tab === 'templates') {
      setTemplateId(id); setTemplateName(template?.name ?? ''); setTemplateRevision(template?.revision ?? 0); setPublished(template?.published ?? true)
    } else setSourceId(id)
    setContent(template?.content ?? initialContent); setPreview(null); setRequestId(crypto.randomUUID())
  }
  async function operate(action: () => Promise<void>) {
    if (busy) return
    setBusy(true); setError(null); setNotice(null)
    try { await action() } catch (cause) { setError(cause instanceof Error ? cause.message : '操作失败，请重试。') } finally { setBusy(false) }
  }
  function parseAudience(): InboxAudience {
    const split = (value: string) => [...new Set(value.split(/[\s,，;；]+/).filter(Boolean))]
    const ids = split(recipients)
    if (test && ids.length !== 1) throw new Error('测试发送需要明确指定一个用户 ID 或邮箱。')
    const parsed = audienceSchema.safeParse({ ...audience, recipients: ids, profile_ids: split(profileIds) })
    if (!parsed.success) throw new Error(parsed.error.issues[0]?.message ?? '请核对收件人和档案筛选条件。')
    return parsed.data
  }
  async function makePreview() {
    const parsed = messageContentSchema.safeParse(content)
    if (!parsed.success) throw new Error(parsed.error.issues[0]?.message ?? '请检查标题、正文和按钮。')
    const audienceValue = parseAudience()
    const result = await adminApiJson<InboxPreview>('/api/admin/messages', { method: 'POST', json: { action: 'preview', content: parsed.data, audience: audienceValue }, fallbackMessage: '预览失败，请检查受众和变量。' })
    setAudience(audienceValue); setPreview(result); setRequestId(crypto.randomUUID())
  }
  const editor = <div className="message-editor-fields">
    <label><span>消息分类</span><select className="tool-field" value={content.category} onChange={(event) => changeContent({ category: event.target.value as MessageContent['category'], transactional: false })}>{Object.entries(categoryLabels).map(([value, label]) => <option value={value} key={value}>{label}</option>)}</select></label>
    <div className="message-checks"><label><input type="checkbox" checked={content.important} onChange={(event) => changeContent({ important: event.target.checked })} />重要</label>{content.category === 'system' && <label><input type="checkbox" checked={!!content.transactional} onChange={(event) => changeContent({ transactional: event.target.checked })} />账户安全等必要事务通知</label>}</div>
    <label><span>标题</span><input className="tool-field" required maxLength={120} value={content.title} onChange={(event) => changeContent({ title: event.target.value })} /></label>
    <label><span id="message-body-label">正文</span><textarea aria-labelledby="message-body-label" aria-describedby="message-body-help" className="tool-field" required maxLength={10000} rows={9} value={content.body} onChange={(event) => changeContent({ body: event.target.value })} /><small id="message-body-help">支持段落、加粗和列表。可用变量：{'{权益名称}、{档案名称}、{到期时间}、{到期后状态}'}。</small></label>
    <fieldset><legend>操作按钮</legend>{content.ctas.map((cta, index) => <div className="message-cta-row" key={index}>
      <label><span>按钮 {index + 1} 文字</span><input className="tool-field" required maxLength={40} value={cta.label} onChange={(event) => changeContent({ ctas: content.ctas.map((row, at) => at === index ? { ...row, label: event.target.value } : row) })} /></label>
      <label><span>跳转页面</span><select className="tool-field" value={cta.href} onChange={(event) => changeContent({ ctas: content.ctas.map((row, at) => at === index ? { ...row, href: event.target.value } : row) })}>{!destinationOptions.some((option) => option.value === cta.href) && <option value={cta.href}>{cta.href}</option>}{destinationOptions.map((option) => <option key={option.value} value={option.value}>{option.label}</option>)}</select></label>
      <button type="button" className="tool-secondary-action" onClick={() => changeContent({ ctas: content.ctas.filter((_, at) => at !== index) })}>移除</button>
    </div>)}{content.ctas.length < 3 && <button type="button" className="tool-secondary-action" onClick={() => changeContent({ ctas: [...content.ctas, { label: '查看权益', href: '/v2?section=pricing' }] })}>添加按钮</button>}</fieldset>
  </div>
  return <div className="admin-messages">
    <AdminTabs label="消息管理" value={tab} disabled={busy} items={[{ id: 'compose', label: '发送消息' }, { id: 'templates', label: '消息模板' }, { id: 'records', label: '发送记录' }]}
      onChange={value => { if (value !== tab) { setTab(value); setError(null); setNotice(null); setPreview(null) } }} />
    <div className="flex flex-wrap items-center justify-between gap-2 text-sm text-ink-secondary"><span>{tab === 'records' ? '按发送任务核对进度与收件人' : tab === 'compose' ? '编写消息 → 预览收件人 → 确认发送' : '发布模板后可用于新消息'}</span>
      <button type="button" className="tool-secondary-action" disabled={data.isFetching || busy} onClick={() => void data.refetch()}>{data.isFetching ? '正在刷新…' : '刷新消息记录'}</button></div>
    {error && <p ref={failure} tabIndex={-1} className="tool-alert tool-alert--error" role="alert">{error}</p>}
    {data.error && <div className="tool-alert tool-alert--error" role="alert">{notice ? '操作已确认，记录刷新失败。请重新加载核对，无需再次提交。' : '消息记录加载失败。'}<button type="button" className="tool-secondary-action" onClick={() => void data.refetch()}>重新加载</button></div>}
    {notice && <p role="status" className="tool-alert">{notice}</p>}
    {tab === 'records' ? (!data.error || data.data) && <MessageRecords campaigns={data.data?.campaigns ?? []} total={data.data?.total ?? 0} page={page} onPage={setPage} loading={data.isLoading} stale={data.isError} onChanged={async message => { setNotice(message); await data.refetch() }} /> : <>
      <label className="message-template-select"><span>{tab === 'templates' ? '选择模板' : '使用已发布模板'}</span><select className="tool-field" disabled={busy} value={tab === 'templates' ? templateId : sourceId} onChange={(event) => applyTemplate(event.target.value)}><option value="">{tab === 'templates' ? '新建模板' : '自行编写'}</option>{data.data?.templates.filter((template) => tab === 'templates' || template.published).map((template) => <option key={template.id} value={template.id}>{template.name}{!template.published ? '（草稿）' : ''}</option>)}</select></label>
      <form onSubmit={(event) => { event.preventDefault(); void operate(tab === 'compose' ? makePreview : async () => {
        const parsed = messageContentSchema.safeParse(content)
        if (!parsed.success) throw new Error('请检查标题、正文和按钮。')
        const id = templateId || crypto.randomUUID()
        await adminApiJson('/api/admin/messages', { method: 'POST', json: { action: 'template', id, name: templateName, content: parsed.data, expected_revision: templateRevision, published }, fallbackMessage: '模板保存失败。' })
        setTemplateId(id); setTemplateRevision(templateRevision + 1); setNotice(published ? '模板已发布。' : '模板草稿已保存。'); await data.refetch()
      }) }}>
        <fieldset disabled={busy} className="min-w-0">
        {tab === 'templates' && <div className="message-editor-fields"><label><span>模板名称</span><input className="tool-field" required maxLength={100} value={templateName} onChange={(event) => setTemplateName(event.target.value)} /></label><label className="message-checks"><input type="checkbox" checked={published} onChange={(event) => setPublished(event.target.checked)} />发布后用于新消息</label></div>}
        <div className="message-compose-layout"><div>{editor}{tab === 'compose' && <fieldset className="message-audience"><legend>收件人</legend>
          <label><span id="message-recipients-label">用户 ID 或邮箱</span><textarea aria-labelledby="message-recipients-label" aria-describedby="message-recipients-help" className="tool-field" rows={3} value={recipients} onChange={(event) => { setRecipients(event.target.value); setPreview(null) }} placeholder="每行一个，也可用逗号分隔" /><small id="message-recipients-help">留空时按下方条件筛选全部符合条件的账号。</small></label>
          <details className="message-user-picker"><summary>查找并选择用户</summary><label><span>搜索邮箱或用户 ID</span><input className="tool-field" type="search" maxLength={200} value={userSearchInput} onChange={(event) => setUserSearchInput(event.target.value)} onKeyDown={(event) => { if (event.key === 'Enter') { event.preventDefault(); setUserSearch(userSearchInput.trim()); if (userSearch === userSearchInput.trim()) void users.refetch() } }} /></label><button className="tool-secondary-action" type="button" disabled={!userSearchInput.trim() || users.isFetching} onClick={() => { setUserSearch(userSearchInput.trim()); if (userSearch === userSearchInput.trim()) void users.refetch() }}>{users.isFetching ? '正在查找…' : '查找用户'}</button>
            {users.error && <p role="alert">用户查找失败，请重试。</p>}{users.data && !users.data.app_users.length && <p role="status">没有找到符合条件的用户。</p>}
            {users.data?.app_users.map((user) => <div className="message-picker-user" key={user.id}><span>{user.email}<small>{user.id}</small></span><button className="tool-secondary-action" type="button" disabled={user.status !== 'active' || recipients.split(/[\s,，;；]+/).includes(user.id)} onClick={() => { setRecipients((current) => [...new Set([...current.split(/[\s,，;；]+/).filter(Boolean), user.id])].join('\n')); setPreview(null) }}>{recipients.split(/[\s,，;；]+/).includes(user.id) ? '已添加' : '添加收件人'}</button></div>)}
          </details>
          <details><summary>权益和档案筛选</summary><div className="message-audience-grid">
            <label><span>档案 ID</span><textarea className="tool-field" rows={2} value={profileIds} onChange={(event) => { setProfileIds(event.target.value); setPreview(null) }} /></label>
            <label><span>权益类型</span><select className="tool-field" value={audience.permission ?? ''} onChange={(event) => { setAudience({ ...audience, permission: event.target.value || undefined }); setPreview(null) }}><option value="">全部</option>{listAdminIssuablePermissions().map((value) => <option key={value} value={value}>{getPermissionProfile(value).label}</option>)}</select></label>
            <label><span>到期状态</span><select className="tool-field" value={audience.expiry} onChange={(event) => { setAudience({ ...audience, expiry: event.target.value as InboxAudience['expiry'] }); setPreview(null) }}>{Object.entries({ any: '全部', active: '有效中', expiring: '未来七天内到期', expired: '已到期' }).map(([value, label]) => <option key={value} value={value}>{label}</option>)}</select></label>
            <label><span>档案类型</span><select className="tool-field" value={audience.kind ?? ''} onChange={(event) => { setAudience({ ...audience, kind: event.target.value as InboxAudience['kind'] || undefined }); setPreview(null) }}><option value="">全部</option><option value="cdk">维护卡</option><option value="free_preview">免费预览与体验</option><option value="metered_personal">按次档案</option><option value="metered_commercial">商用档案</option></select></label>
          </div></details>
          <label><span id="message-schedule-label">发送时间（北京时间）</span><input aria-labelledby="message-schedule-label" aria-describedby="message-schedule-help" className="tool-field" type="datetime-local" value={schedule} onChange={(event) => { setSchedule(event.target.value); setPreview(null) }} /><small id="message-schedule-help">留空为确认后发送。</small></label>
          <label className="message-checks"><input type="checkbox" checked={test} onChange={(event) => { setTest(event.target.checked); setPreview(null) }} />测试发送，仅向上方明确指定的一个账号发送</label>
        </fieldset>}</div><aside className="message-draft-preview" aria-label="正文预览"><p className="message-preview-label">正文预览</p><h2>{content.title || '消息标题'}</h2><InboxMarkdown>{content.body || '填写正文后在这里预览。'}</InboxMarkdown><div className="message-preview-buttons">{content.ctas.map((cta, index) => <span key={index}>{cta.label}</span>)}</div></aside></div>
        </fieldset>
        <div className="message-submit-actions"><button className="tool-primary-action" type="submit" disabled={busy || Boolean(preview)}>{busy ? '正在处理…' : tab === 'compose' ? '预览收件人并核对内容' : published ? '保存并发布模板' : '保存模板草稿'}</button></div>
      </form>
      {preview && tab === 'compose' && <section className="message-send-review" aria-label="发送确认" tabIndex={-1} ref={review}><h2>确认{test ? '测试' : ''}发送「{content.title}」</h2>
        <p>{audience.recipients.length ? `指定 ${audience.recipients.length} 个账号标识` : '未指定账号，将覆盖所有符合筛选条件的用户'} · {categoryLabels[content.category]} · 已发送的消息无法撤回</p><p><strong>{preview.recipients}</strong> 位收件人 · <strong>{preview.total}</strong> 封消息 · {preview.excluded} 条因接收偏好排除</p><p>{schedule ? `北京时间 ${schedule.replace('T', ' ')} 发送` : '确认后发送'}</p>
        <details><summary>核对实际内容{preview.truncated ? '（前 20 条）' : ''}</summary>{preview.deliveries.map((delivery, index) => <div className="message-recipient-preview" key={index}><p>{delivery.email}{delivery.facts ? ` · ${delivery.facts.profile}` : ''}</p><h3>{delivery.content.title}</h3><InboxMarkdown>{delivery.content.body}</InboxMarkdown></div>)}</details>
        <div className="message-submit-actions"><button className="tool-primary-action" type="button" disabled={busy || !preview.total} onClick={() => void operate(async () => {
          await adminApiJson('/api/admin/messages', { method: 'POST', json: { action: 'send', preview_id: preview.id, request_id: requestId, content, audience: parseAudience(), scheduled_at: schedule ? new Date(`${schedule}+08:00`).toISOString() : null, test }, fallbackMessage: '发送结果尚未确认，请重试本次提交。' })
          setPreview(null); setNotice(`「${content.title}」发送任务已确认，共 ${preview.total} 封。请在发送记录中核对进度。`); setPage(1); setTab('records'); setRequestId(crypto.randomUUID()); if (page === 1) await data.refetch()
        })}>{busy ? '正在确认…' : test ? '确认测试发送' : schedule ? '确认定时发送' : '确认发送'}</button><button className="tool-secondary-action" type="button" disabled={busy} onClick={() => setPreview(null)}>返回修改</button></div>
      </section>}
    </>}
  </div>
}
