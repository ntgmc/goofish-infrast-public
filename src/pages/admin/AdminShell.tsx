import { useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { filterSearch } from '../../lib/search'
import { useInterfaceVersion } from '../../lib/theme'
import { SearchIcon, AdminIcon, AdminOverviewIcon, AdminUsersIcon, AnnouncementIcon, ContentManagementIcon, FeedbackIcon, InvitationIcon, ItemManagementIcon, QueueIcon, ResultHistoryIcon, RedemptionIcon, RegistrationIcon, RiskIcon, SiteFeaturesIcon } from '../../components/icons'
import { Link } from 'react-router'
import ThemeSwitcher from '../../components/ThemeSwitcher'
import CompactHeaderMenu from '../../components/CompactHeaderMenu'
import { DialogSurfaceProvider } from '../../components/ui/dialog'
import { adminPath } from '../../lib/app-routes'
import { sectionLabels, type AdminCapability, type AdminSection } from './contracts'

const groups: Array<{ label: string; sections: AdminSection[] }> = [
  { label: '运营', sections: ['overview', 'users', 'feedback', 'messages'] },
  { label: '权益与发放', sections: ['cdk', 'items', 'invitation'] },
  { label: '服务与安全', sections: ['queue', 'attendance', 'risk', 'audit'] },
  { label: '站点管理', sections: ['features', 'test-plans', 'ai', 'registration', 'announcement', 'content'] },
]
const icons = { overview: AdminOverviewIcon, users: AdminUsersIcon, cdk: RedemptionIcon, items: ItemManagementIcon, invitation: InvitationIcon, queue: QueueIcon,
  audit: ResultHistoryIcon, risk: RiskIcon, features: SiteFeaturesIcon, 'test-plans': SiteFeaturesIcon, ai: ContentManagementIcon, registration: RegistrationIcon, announcement: AnnouncementIcon, content: ContentManagementIcon, feedback: FeedbackIcon, messages: AnnouncementIcon, attendance: ResultHistoryIcon }

const descriptions: Record<AdminSection, string> = {
  messages: '向指定用户发送站内信，管理模板并查看发送结果。',
  attendance: '查看森空岛签到结果，处理已获授权的临时失败。',
  overview: '查看使用趋势、待办与服务表现。', users: '查找用户，维护档案与账号权益。', feedback: '认领反馈，回复用户并跟进处理进展。',
  cdk: '检索兑换记录，生成和维护 CDK。', items: '配置道具、礼包与发放活动。', invitation: '配置邀请奖励，查看发放记录。',
  queue: '查看排班任务进度与服务运行情况。', risk: '查看风险记录，核对证据并处理复核。', audit: '检索管理操作，核对变更原因与记录。',
  'test-plans': '创建内测计划，选择测试用户和功能。',
  features: '管理站点功能的开放与暂停状态。', ai: '查看 AI 调用与费用，配置模型服务。', registration: '管理注册条件与邀请资格。',
  announcement: '编辑和发布公告，查看阅读情况。', content: '维护公开页面、购买信息与展示内容。',
}

export function canAccessAdminSection(section: AdminSection, capabilities: AdminCapability[]): boolean {
  if (section === 'overview') return capabilities.includes('usage_view')
  if (section === 'risk') return capabilities.includes('risk_view')
  if (section === 'audit') return capabilities.includes('sensitive_data_view')
  if (section === 'users' || section === 'feedback') return capabilities.includes('user_view')
  if (section === 'queue') return capabilities.includes('optimization_view')
  if (section === 'messages') return capabilities.includes('admin_manage')
  return capabilities.includes('admin_manage')
}

export default function AdminShell({ section, username, capabilities, syncStatus, onRefresh, refreshing, onLogout, children }: {
  section: AdminSection
  username: string | null
  capabilities: AdminCapability[]
  syncStatus: string
  onRefresh?: () => void
  refreshing: boolean
  onLogout: () => void
  children: ReactNode
}) {
  const visibleGroups = groups.map((group) => ({ ...group, sections: group.sections.filter((item) => canAccessAdminSection(item, capabilities)) }))
    .filter((group) => group.sections.length)
  const canManage = capabilities.includes('admin_manage')
  const version = useInterfaceVersion()
  const modern = version !== '2.5'
  const [search, setSearch] = useState('')
  const [wide, setWide] = useState(false)
  const currentLink = useRef<HTMLAnchorElement>(null)
  useLayoutEffect(() => {
    if (modern && !search) currentLink.current?.scrollIntoView?.({ block: 'nearest' })
  }, [section, modern, search, wide])
  const matches = modern && search.trim() ? visibleGroups.map((group) => ({ ...group,
    sections: filterSearch(group.sections, search, (item) => `${group.label} ${sectionLabels[item]} ${descriptions[item]}`),
  })).filter((group) => group.sections.length) : visibleGroups
  return <DialogSurfaceProvider value="admin-dialog"><div className="admin-app tool-shell" data-wide={version === '3' && wide || undefined}>
    <aside className="admin-sidebar tool-sidebar" id="admin-side-nav">
      <Link to={adminPath('overview')} className="admin-brand"><AdminIcon size={26} aria-hidden="true" /><span><strong>MAA 管理后台</strong><small>管理工作台</small></span></Link>
      {modern && <label className="admin-nav-search"><SearchIcon size={17} aria-hidden="true" />
        <input type="search" aria-label="搜索后台栏目" placeholder="搜索栏目或用途" value={search}
          onChange={(event) => setSearch(event.target.value)} onKeyDown={(event) => {
            if (!event.nativeEvent.isComposing && event.key === 'Escape') setSearch('')
          }} />
      </label>}
      <nav aria-label="后台导航">
        {!matches.length && <p role="status">没有匹配的栏目</p>}
        {matches.map((group) => <div className="admin-nav-group" key={group.label}>
        <p>{group.label}</p>{group.sections.map((item) => {
          const Icon = icons[item]
          return <Link key={item} ref={section === item ? currentLink : undefined} to={adminPath(item)} className="admin-nav-link"
            aria-current={section === item ? 'page' : undefined} onClick={() => setSearch('')}>
            <Icon size={18} aria-hidden="true" /><span>{sectionLabels[item]}</span>
          </Link>
        })}
      </div>)}</nav>
      <div className="admin-sidebar-bottom"><span>{username}</span>{canManage && <Link to="/admin/setup" className="admin-nav-link">管理员账号</Link>}
        <button type="button" className="admin-nav-link" onClick={onLogout}>退出登录</button></div>
    </aside>
    <main className="admin-workspace tool-workspace" tabIndex={-1} data-route-focus>
      <header className="admin-topbar tool-header">
        <div className="admin-breadcrumb">{version === '3' ? <button type="button" aria-expanded={!wide} aria-controls="admin-side-nav" onClick={() => setWide(!wide)}>{wide ? '展开侧栏' : '收起侧栏'}</button> : <span>管理工作台</span>}<span aria-hidden="true">/</span><strong>{sectionLabels[section]}</strong></div>
        <div className="admin-mobile-menu"><CompactHeaderMenu ariaLabel="打开栏目菜单" triggerLabel={sectionLabels[section]} align="start"
          metadata={{ title: username ?? '', description: syncStatus }} items={[
            ...visibleGroups.flatMap((group) => group.sections.map((item) => ({ type: 'link' as const, id: item, label: sectionLabels[item], to: adminPath(item), current: section === item }))),
            ...(canManage ? [{ type: 'link' as const, id: 'setup', label: '管理员账号', to: '/admin/setup' }] : []),
            { type: 'button' as const, id: 'logout', label: '退出登录', intent: 'danger' as const, onSelect: onLogout },
          ]} /></div>
        <div className="admin-header-actions"><ThemeSwitcher iconOnly /><span className="admin-header-user">{username}</span></div>
      </header>
      <div className="admin-main">
        <div className="admin-page-heading"><div><h1>{sectionLabels[section]}</h1><p>{descriptions[section]}</p></div>
          {onRefresh && <div className="admin-page-refresh"><p role="status">{syncStatus}</p><button type="button" className="tool-secondary-action" disabled={refreshing} onClick={onRefresh}>{refreshing ? '刷新中…' : '刷新当前页'}</button></div>}</div>
        {children}
      </div>
    </main>
  </div></DialogSurfaceProvider>
}
