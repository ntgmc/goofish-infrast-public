import { useEffect, useState } from 'react'
import { AdminTabs } from '../shared/AdminTabs'
import type { AdminController } from '../useAdminController'
import BehaviorRiskPanel from './BehaviorRiskPanel'
import { CdkDetailDialog, RiskSettingsPanel, RiskTable } from '../cdk/components'
import { RiskConsoleSummary, RiskReasonPanel, RiskTrendPanel } from '../overview/components'

const tabs = [{ id: 'cases', label: '行为案件' }, { id: 'cdk', label: 'CDK 风险' }, { id: 'rules', label: '规则设置' }] as const
export default function RiskSection({ model: c, active, search = '' }: { model: AdminController; active: boolean; search?: string }) {
  const [view, setView] = useState<'cases' | 'cdk' | 'rules'>('cases')
  const [visited, setVisited] = useState(['cases'])
  useEffect(() => { if (new URLSearchParams(search).get('status') === 'pending') setView('cases') }, [search])
  return <section className="space-y-5"><AdminTabs label="风控任务" items={tabs} value={view} onChange={(next) => { setView(next); setVisited((current) => current.includes(next) ? current : [...current, next]) }} />
    {view !== 'cases' && <div className="admin-actions"><button type="button" className="tool-secondary-action" disabled={c.loading || c.riskLoading} onClick={() => void c.loadDashboard()}>{c.loading || c.riskLoading ? '刷新中…' : '刷新风控数据'}</button></div>}
    <div hidden={view !== 'cases'} role="tabpanel" aria-label="行为案件"><BehaviorRiskPanel active={active && view === 'cases'} search={search} /></div>
    <div hidden={view !== 'cdk'} role="tabpanel" aria-label="CDK 风险" className="space-y-5">
      {c.cdkSummary ? <RiskConsoleSummary summary={c.cdkSummary} /> : c.adminCapabilities.includes('admin_manage') && <p role="status">{c.loading ? '正在加载全站统计…' : '全站风险统计暂不可用。'}</p>}
      {c.riskListFailed ? <p role="status">风险记录加载失败，请刷新风控数据。</p> : <RiskTable canManage={c.adminCapabilities.includes('admin_manage')} records={c.riskRecords} pagination={c.riskPagination} loading={c.riskLoading} busyAction={c.busyAction}
        onPageChange={c.setRiskPage} onPageSizeChange={(size) => { c.setRiskPageSize(size); c.setRiskPage(1) }} onPatch={c.patchCdk} onOpenDetail={c.loadCdkDetail} />}
      {c.cdkSummary && <div className="grid gap-5 xl:grid-cols-2"><RiskTrendPanel days={c.cdkSummary.risk_trend} /><RiskReasonPanel reasons={c.cdkSummary.risk_reasons} onOpenDetail={c.loadCdkDetail} /></div>}
    </div>
    <div hidden={view !== 'rules'} role="tabpanel" aria-label="规则设置" className="admin-settings">{visited.includes('rules') && (c.hasRiskSettings ? <RiskSettingsPanel settings={c.riskSettings} saving={c.busyAction === 'risk-settings'} onChange={c.handleSaveRiskSettings} /> : <p role="status">{c.loading ? '正在加载规则…' : '规则暂不可用，请刷新风控数据。'}</p>)}</div>
    {c.selectedCdkDetail && active && view === 'cdk' && <CdkDetailDialog canViewUser={c.adminCapabilities.includes('user_view') && c.adminCapabilities.includes('sensitive_data_view')} canManage={c.adminCapabilities.includes('admin_manage')} detail={c.selectedCdkDetail} busyAction={c.busyAction} onClose={() => c.setSelectedCdkDetail(null)} onPatch={c.patchCdk} onUpdateNote={c.handleUpdateCdkNote} onSetPermission={c.handleSetCdkPermission} />}
  </section>
}
