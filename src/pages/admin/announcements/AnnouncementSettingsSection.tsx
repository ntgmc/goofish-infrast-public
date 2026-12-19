import { useEffect, useState, type FormEvent } from 'react'
import AnnouncementBodyEditor from '../../../components/AnnouncementBodyEditor'
import { copy } from '../../../copy'
import type { Announcement, AnnouncementStats } from '../../../lib/types'
import type { AnnouncementDraftStatus } from './announcement-draft'
import {
  AnnouncementReachMetrics,
  formatDate,
} from '../modules'
import { SortableMasterDetailList } from '../shared/SortableMasterDetailList'
import { AdminTabs } from '../shared/AdminTabs'

interface AnnouncementSettingsSectionProps {
  banner: Announcement
  announcements: Announcement[]
  stats: Record<string, Partial<AnnouncementStats>>
  saving: boolean
  discarding: boolean
  draftStatus: AnnouncementDraftStatus
  draftSavedAt: string | null
  draftRestored: boolean
  draftConflict: boolean
  draftError: string | null
  draftDirty: boolean
  onSubmit: (event: FormEvent) => void
  onDiscardDraft: () => void
  onUpdateBanner: (patch: Partial<Pick<Announcement, 'active' | 'title' | 'body'>>) => void
  onAdd: () => string
  onUpdate: (id: string, patch: Partial<Pick<Announcement, 'active' | 'title' | 'body' | 'popup_until'>>) => void
  onDelete: (id: string) => void
  onReorder: (from: number, to: number) => void
}

export default function AnnouncementSettingsSection({
  banner,
  announcements,
  stats,
  saving,
  discarding,
  draftStatus,
  draftSavedAt,
  draftRestored,
  draftConflict,
  draftError,
  draftDirty,
  onSubmit,
  onDiscardDraft,
  onUpdateBanner,
  onAdd,
  onUpdate,
  onDelete,
  onReorder,
}: AnnouncementSettingsSectionProps) {
  const [view, setView] = useState<'announcements' | 'banner'>('announcements')
  const [selectedId, setSelectedId] = useState<string | null>(() => announcements[0]?.id ?? null)
  const selectedIndex = announcements.findIndex((item) => item.id === selectedId)
  const selected = selectedIndex >= 0 ? announcements[selectedIndex] : null

  useEffect(() => {
    if (selectedId && announcements.some((item) => item.id === selectedId)) return
    setSelectedId(announcements[0]?.id ?? null)
  }, [announcements, selectedId])

  const addAnnouncement = () => setSelectedId(onAdd())
  const deleteSelected = () => {
    if (!selected) return
    const next = announcements[selectedIndex + 1] ?? announcements[selectedIndex - 1]
    onDelete(selected.id)
    setSelectedId(next?.id ?? null)
  }

  return (
    <form onSubmit={onSubmit} className="admin-settings space-y-5">
      <AdminTabs label="公告管理任务" items={[{ id: 'announcements', label: '站内公告' }, { id: 'banner', label: '全局横幅' }]} value={view} onChange={setView} />
      <section hidden={view !== 'banner'} role="tabpanel" aria-label="全局横幅" className="tool-panel p-5">
        <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
          <div>
            <h2 className="text-base font-semibold text-ink-primary">全局横幅</h2>
            <p className="mt-1 text-sm text-ink-secondary">横幅全站只保留一个，独立显示，不进入普通公告列表和未读统计。</p>
          </div>
          <label className="tool-inset flex min-h-11 items-center gap-2 px-3 text-sm font-medium text-ink-secondary">
            <input type="checkbox" checked={banner.active} onChange={(event) => onUpdateBanner({ active: event.currentTarget.checked })} className="h-4 w-4 accent-brand-600" />
            启用横幅
          </label>
        </div>
        <label className="mt-5 block">
          <span className="mb-2 block text-sm font-medium text-ink-secondary">横幅标题</span>
          <input value={banner.title} maxLength={80} onChange={(event) => onUpdateBanner({ title: event.currentTarget.value })} className="tool-field" />
        </label>
        <AnnouncementBodyEditor id="announcement-banner" value={banner.body} onChange={(body) => onUpdateBanner({ body })} />
        <p className="mt-3 text-xs text-ink-muted">更新时间：{formatDate(banner.updated_at)}</p>
      </section>

      <section hidden={view !== 'announcements'} role="tabpanel" aria-label="站内公告" className="tool-panel p-5 sm:p-6">
        <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
          <div>
            <h2 className="text-base font-semibold text-ink-primary">站内公告</h2>
            <p className="mt-1 text-sm leading-6 text-ink-secondary">最新公告显示在公告条。设置提醒截止时间后，登录用户每次访问按列表顺序最多收到一条弹窗提醒。</p>
          </div>
          <button type="button" onClick={addAnnouncement} className="tool-primary-action shrink-0 px-3 text-sm">新增公告</button>
        </div>

        <div className="mt-5">
          <SortableMasterDetailList
            items={announcements.map((item) => ({
              id: item.id,
              title: item.title,
              description: item.body,
              meta: `${item.active ? '已启用' : '未启用'} · ${formatDate(item.updated_at)}`,
            }))}
            selectedId={selectedId}
            onSelect={setSelectedId}
            onReorder={(from, to) => onReorder(from, to)}
            ariaLabel="站内公告列表"
            emptyLabel="还没有站内公告。新增后会自动保存为本机草稿，发布后生效。"
            detail={selected ? (
              <article className="tool-inset p-5">
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="tool-status">第 {selectedIndex + 1} / {announcements.length} 条</span>
                    <label className="tool-inset flex min-h-11 items-center gap-2 px-3 text-sm font-medium text-ink-secondary">
                      <input type="checkbox" checked={selected.active} onChange={(event) => onUpdate(selected.id, { active: event.currentTarget.checked })} className="h-4 w-4 accent-brand-600" />
                      启用
                    </label>
                  </div>
                  <div className="flex flex-wrap gap-2">
                    <button type="button" disabled={selectedIndex === 0} onClick={() => onReorder(selectedIndex, selectedIndex - 1)} className="tool-secondary-action px-3 text-sm">上移</button>
                    <button type="button" disabled={selectedIndex === announcements.length - 1} onClick={() => onReorder(selectedIndex, selectedIndex + 1)} className="tool-secondary-action px-3 text-sm">下移</button>
                  </div>
                </div>

                {stats[selected.id] ? <AnnouncementReachMetrics stats={stats[selected.id]} /> : <p className="mt-3 text-sm text-ink-muted">暂无这条公告的触达记录。</p>}
                <label className="mt-4 block">
                  <span className="mb-2 block text-sm font-medium text-ink-secondary">标题</span>
                  <input value={selected.title} maxLength={80} onChange={(event) => onUpdate(selected.id, { title: event.currentTarget.value })} className="tool-field" />
                </label>
                <label className="mt-4 block">
                  <span className="mb-2 block text-sm font-medium text-ink-secondary">{copy.public.announcement_reminder_deadline}</span>
                  <input type="datetime-local" value={localDateTime(selected.popup_until)} onChange={(event) => onUpdate(selected.id, { popup_until: event.currentTarget.value ? new Date(event.currentTarget.value).toISOString() : null })} className="tool-field" aria-describedby="announcement-reminder-help" />
                </label>
                <p id="announcement-reminder-help" className="mt-2 text-sm leading-6 text-ink-secondary">{copy.public.announcement_reminder_help}</p>
                <AnnouncementBodyEditor id={`announcement-${selected.id}`} value={selected.body} onChange={(body) => onUpdate(selected.id, { body })} />
                <p className="mt-3 text-xs text-ink-muted">更新时间：{formatDate(selected.updated_at)}</p>
                <div className="admin-danger-actions"><button type="button" onClick={deleteSelected} className="tool-danger-action px-3 text-sm">删除</button></div>
              </article>
            ) : <div className="tool-inset border-dashed p-6 text-sm text-ink-muted">{announcements.length ? '选择公告后可编辑正文和提醒时间。' : '新增公告后可预览正文、设置提醒时间。'}</div>}
          />
        </div>

      </section>
        <div className={`admin-savebar ${draftConflict || draftStatus === 'error' ? 'border-error/40' : ''}`}>
          <div className="min-w-0">
            <p
              className={`text-sm font-medium ${draftConflict || draftStatus === 'error' ? 'text-error' : 'text-ink-secondary'}`}
              role={draftStatus === 'error' ? 'alert' : undefined}
              aria-live={draftStatus === 'error' ? 'assertive' : 'polite'}
              aria-atomic="true"
            >
              {draftStatusMessage(draftStatus, draftSavedAt, draftRestored, draftConflict, draftError)}
            </p>
            <p className="mt-1 text-xs leading-5 text-ink-muted">草稿仅存本机。发布范围 · 横幅{banner.active ? '启用' : '停用'} · 站内公告启用 {announcements.filter(item => item.active).length} / {announcements.length} 条</p>
          </div>
          {draftDirty && (
            <button type="button" onClick={onDiscardDraft} disabled={saving || discarding} className="tool-secondary-action shrink-0 px-3 text-sm">
              {discarding ? '正在重新载入…' : '丢弃草稿并载入线上版本'}
            </button>
          )}
        <button type="submit" disabled={saving || discarding} className="tool-primary-action">
          {saving ? '发布中…' : draftConflict ? '发布并覆盖线上版本' : '发布横幅和公告'}
        </button>
      </div>
    </form>
  )
}

function localDateTime(value: string | null | undefined): string {
  if (!value) return ''
  const date = new Date(value)
  if (!Number.isFinite(date.getTime())) return ''
  return new Date(date.getTime() - date.getTimezoneOffset() * 60_000).toISOString().slice(0, 16)
}

function draftStatusMessage(
  status: AnnouncementDraftStatus,
  savedAt: string | null,
  restored: boolean,
  conflict: boolean,
  error: string | null,
): string {
  if (status === 'error') return error ?? '本机公告草稿保存失败，请立即备份当前内容。'
  if (conflict) return `${restored ? '已恢复本机草稿' : '本机草稿已保存'}${savedAt ? ` · ${formatDate(savedAt)}` : ''}，但线上版本已变化，请确认后再发布。`
  if (status === 'saving') return '正在自动保存本机草稿…'
  if (restored) return `已恢复本机草稿${savedAt ? ` · ${formatDate(savedAt)}` : ''}`
  if (status === 'saved') return `草稿已自动保存${savedAt ? ` · ${formatDate(savedAt)}` : ''}`
  return copy.admin.announcement_draft_autosave
}
