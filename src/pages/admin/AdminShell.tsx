import { useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { filterSearch } from '../../lib/search'
import { MenuIcon, RefreshIcon, LogoutIcon, AccountIcon, SearchIcon, AdminIcon, AdminOverviewIcon, AdminUsersIcon, AnnouncementIcon, ContentManagementIcon, FeedbackIcon, InvitationIcon, ItemManagementIcon, QueueIcon, ResultHistoryIcon, RedemptionIcon, RegistrationIcon, RiskIcon, SiteFeaturesIcon } from '../../components/icons'
import { Link, useNavigate } from 'react-router'
import ThemeSwitcher from '../../components/ThemeSwitcher'
import CompactHeaderMenu from '../../components/CompactHeaderMenu'
import { DialogSurfaceProvider } from '../../components/ui/dialog'
import { adminPath } from '../../lib/app-routes'
import { sectionLabels, type AdminCapability, type AdminSection } from './contracts'

const groups = [
  { label: '运营与客服', sections: { overview: 'usage_view', users: 'user_view', feedback: 'user_view' } },
  { label: '权益与发放', sections: { cdk: 'admin_manage', items: 'admin_manage', invitation: 'admin_manage' } },
  { label: '消息与内容', sections: { messages: 'admin_manage', announcement: 'admin_manage', content: 'admin_manage' } },
  { label: '服务与安全', sections: { queue: 'optimization_view', machines: 'optimization_view', attendance: 'admin_manage', risk: 'risk_view', audit: 'sensitive_data_view' } },
  { label: '站点管理', sections: { features: 'admin_manage', 'test-plans': 'admin_manage', ai: 'admin_manage', registration: 'admin_manage' } },
] as const satisfies readonly { label: string; sections: Partial<Record<AdminSection, AdminCapability>> }[]
const requirements = new Map(groups.flatMap(group => Object.entries(group.sections)))
const icons = { overview: AdminOverviewIcon, users: AdminUsersIcon, cdk: RedemptionIcon, items: ItemManagementIcon, invitation: InvitationIcon, queue: QueueIcon, machines: QueueIcon,
  audit: ResultHistoryIcon, risk: RiskIcon, features: SiteFeaturesIcon, 'test-plans': SiteFeaturesIcon, ai: ContentManagementIcon, registration: RegistrationIcon, announcement: AnnouncementIcon, content: ContentManagementIcon, feedback: FeedbackIcon, messages: AnnouncementIcon, attendance: ResultHistoryIcon }

const descriptions: Record<AdminSection, string> = {
  messages: '向指定用户发送站内信，管理模板并查看发送结果。',
  attendance: '查看森空岛签到结果，处理已获授权的临时失败。',
  overview: '增长、转化、留存、使用趋势、成本与待办', users: '查找用户，维护档案、密码、积分与账号权益。', feedback: '认领反馈，回复用户并跟进处理进展。',
  cdk: '检索兑换记录，生成和维护 CDK。', items: '配置道具、礼包与发放活动。', invitation: '配置邀请奖励，查看发放记录。',
  queue: '排班任务、服务历史、死信、异常处理与成本设置', machines: '查看连接服务与排班服务机器，动态启停和维护节点。', risk: '查看风险记录，核对证据并处理复核。', audit: '检索管理操作，核对变更原因与记录。',
  'test-plans': '创建内测计划，选择测试用户和功能。',
  features: '管理站点功能的开放与暂停状态。', ai: '查看 AI 调用与费用，配置模型服务。', registration: '管理注册条件与邀请资格。',
  announcement: '编辑和发布公告，查看阅读情况。', content: '维护公开页面、购买信息与展示内容。',
}

export function canAccessAdminSection(section: AdminSection, capabilities: AdminCapability[]): boolean {
  const required = requirements.get(section)
  return required !== undefined && capabilities.includes(required)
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
  const visibleGroups = groups.map(({ label, sections }) => ({ label, sections: (Object.keys(sections) as AdminSection[]).filter(item => canAccessAdminSection(item, capabilities)) }))
    .filter((group) => group.sections.length)
  const canManage = capabilities.includes('admin_manage')
  const navigate = useNavigate()
  const currentGroup = visibleGroups.find(group => group.sections.includes(section))
  const [search, setSearch] = useState('')
  const [wide, setWide] = useState(false)
  const currentLink = useRef<HTMLAnchorElement>(null)
  useLayoutEffect(() => {
    if (!search) currentLink.current?.scrollIntoView?.({ block: 'nearest' })
  }, [section, search, wide])
  const matches = search.trim() ? visibleGroups.map((group) => ({ ...group,
    sections: filterSearch(group.sections, search, (item) => `${group.label} ${sectionLabels[item]} ${descriptions[item]}`),
  })).filter((group) => group.sections.length) : visibleGroups
  return <DialogSurfaceProvider value="admin-dialog"><div className="admin-app tool-shell" data-wide={wide || undefined}>
    <aside className="admin-sidebar tool-sidebar" id="admin-side-nav">
      <Link to={adminPath(visibleGroups[0]?.sections[0] ?? section)} className="admin-brand"><AdminIcon size={25} aria-hidden="true" /><strong>MAA 管理后台</strong></Link>
      <label className="admin-nav-search"><SearchIcon size={17} aria-hidden="true" />
        <input type="search" aria-label="搜索后台栏目" placeholder="搜索栏目或用途" value={search}
          onChange={(event) => setSearch(event.target.value)} onKeyDown={(event) => {
            if (event.nativeEvent.isComposing) return
            if (event.key === 'Escape') setSearch('')
            if (event.key === 'Enter' && matches.length === 1 && matches[0].sections.length === 1) {
              event.preventDefault()
              setSearch('')
              navigate(adminPath(matches[0].sections[0]))
            }
          }} />
      </label>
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
      <div className="admin-sidebar-bottom">{canManage && <Link to="/admin/setup" className="admin-nav-link"><AccountIcon size={16} aria-hidden="true" />管理员账号</Link>}
        <button type="button" className="admin-nav-link" onClick={onLogout} aria-label="退出登录" title="退出登录"><LogoutIcon size={17} aria-hidden="true" />{!canManage && '退出登录'}</button></div>
    </aside>
    <main className="admin-workspace tool-workspace" tabIndex={-1} data-route-focus>
      <header className="admin-topbar tool-header">
        <div className="admin-breadcrumb"><button type="button" aria-label={wide ? '展开侧栏' : '收起侧栏'} title={wide ? '展开侧栏' : '收起侧栏'} aria-expanded={!wide} aria-controls="admin-side-nav" onClick={() => setWide(!wide)}><MenuIcon size={19} aria-hidden="true" /></button><span>{currentGroup?.label}</span><span aria-hidden="true">/</span></div>
        <h1>{section === 'overview' ? '运营总览' : sectionLabels[section]}</h1>
        <div className="admin-mobile-menu"><CompactHeaderMenu ariaLabel="打开栏目菜单" triggerLabel={sectionLabels[section]} align="start"
          metadata={{ title: username ?? '', description: syncStatus }} items={[
            ...visibleGroups.flatMap((group) => group.sections.map((item) => ({ type: 'link' as const, id: item, label: sectionLabels[item], to: adminPath(item), current: section === item }))),
            ...(canManage ? [{ type: 'link' as const, id: 'setup', label: '管理员账号', to: '/admin/setup' }] : []),
            { type: 'button' as const, id: 'logout', label: '退出登录', intent: 'danger' as const, onSelect: onLogout },
          ]} /></div>
        <div className="admin-header-actions">
          {onRefresh && <div className="admin-page-refresh"><p role="status">{syncStatus}</p><button type="button" aria-label="刷新当前页" title={syncStatus} disabled={refreshing} onClick={onRefresh}><RefreshIcon size={16} aria-hidden="true" /><span>{refreshing ? '刷新中…' : '刷新'}</span></button></div>}
          <ThemeSwitcher iconOnly /><span className="admin-header-user" title={username ?? ''}>{username}</span>
        </div>
      </header>
      <div className="admin-main">
        {children}
      </div>
    </main>
  </div></DialogSurfaceProvider>
}
