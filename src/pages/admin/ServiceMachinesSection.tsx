import { useState, type FormEvent } from 'react'
import { adminApiJson } from '../../lib/admin-api-client'
import { useAdminPanelQuery } from '../../lib/admin-panel-query'

type Machine = {
  machine_id: string
  revision: number | null
  service_type: 'skland_connector' | 'optimization_worker'
  display_name: string
  region: string | null
  endpoint_url: string | null
  capabilities: string[]
  enabled: boolean
  healthy: boolean
  probe_status: 'pending' | 'failed' | 'stale' | 'ready' | null
  last_seen_at: string | null
  build_sha: string | null
  started_at: string | null
  draining: boolean
  created_at: string
  updated_at: string
}

function statusLabel(machine: Machine) {
  if (!machine.enabled) return '已停用'
  if (machine.draining) return '排空中'
  if (machine.healthy) return '可用'
  if (machine.probe_status === 'failed') return '探测失败'
  if (machine.probe_status === 'stale') return '探测已过期'
  return machine.service_type === 'skland_connector' ? '等待探测' : '未就绪'
}

type Props = { active?: boolean; canManage: boolean }
const regions = [['guangzhou', '广州'], ['hangzhou', '杭州'], ['seoul', '首尔'], ['us', '美国']] as const

export default function ServiceMachinesSection({ active = true, canManage }: Props) {
  const query = useAdminPanelQuery<{ machines: Machine[] }>('service-machines', '/api/admin/service-machines', active, { refetchInterval: 10_000, staleTime: 0 })
  const [form, setForm] = useState({ display_name: '', region: 'guangzhou', endpoint_url: '', token: '' })
  const [editing, setEditing] = useState<Machine | null>(null)
  const editingId = editing?.machine_id
  const [operationId, setOperationId] = useState(() => crypto.randomUUID())
  const [busy, setBusy] = useState(false)
  const [notice, setNotice] = useState('')
  const [error, setError] = useState('')
  const machines = query.data?.machines ?? []

  const submit = async (event: FormEvent) => {
    event.preventDefault()
    setBusy(true)
    setError('')
    setNotice('')
    try {
      const result = await adminApiJson<{ replayed: boolean }>('/api/admin/service-machines', {
        method: 'POST',
        json: editingId
          ? { action: 'update', machine_id: editingId, expected_revision: editing.revision, ...form, token: form.token || undefined, reason: '修改森空岛连接服务机器。' }
          : { action: 'create_skland_connector', operation_id: operationId, ...form, reason: '添加森空岛连接服务机器。' },
        fallbackMessage: editingId ? '修改服务机器失败' : '添加服务机器失败',
      })
      setForm({ display_name: '', region: 'guangzhou', endpoint_url: '', token: '' })
      setEditing(null)
      setOperationId(crypto.randomUUID())
      setNotice(result.replayed ? '该添加请求已处理，请核对列表中的当前状态。' : '配置已保存，请在列表中查看连接状态。')
      await query.refetch()
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : '添加服务机器失败')
    } finally {
      setBusy(false)
    }
  }

  const toggle = async (machine: Machine) => {
    setBusy(true)
    setError('')
    setNotice('')
    try {
      await adminApiJson('/api/admin/service-machines', {
        method: 'POST',
        json: { action: 'update', machine_id: machine.machine_id, expected_revision: machine.revision, enabled: !machine.enabled, reason: `${machine.enabled ? '停用' : '启用'}服务机器。` },
        fallbackMessage: '更新服务机器失败',
      })
      setNotice(`${machine.display_name} 已${machine.enabled ? '停用' : '启用'}。`)
      await query.refetch()
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : '更新服务机器失败')
    } finally {
      setBusy(false)
    }
  }

  const remove = async (machine: Machine) => {
    if (!window.confirm(`确定删除 ${machine.display_name} 吗？`)) return
    setBusy(true)
    setError('')
    setNotice('')
    try {
      await adminApiJson('/api/admin/service-machines', {
        method: 'POST',
        json: { action: 'delete', machine_id: machine.machine_id, expected_revision: machine.revision, reason: '删除失效的森空岛连接服务机器。' },
        fallbackMessage: '删除服务机器失败',
      })
      setNotice(`${machine.display_name} 已删除。`)
      await query.refetch()
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : '删除服务机器失败')
    } finally {
      setBusy(false)
    }
  }

  return <div className="space-y-5" aria-label="服务机器管理">
    {(error || query.error) && <div className="tool-alert tool-alert--error" role="alert">{error || query.error?.message} <button type="button" className="underline" disabled={busy} onClick={() => void query.refetch()}>刷新列表</button></div>}
    {notice && <div className="tool-alert" role="status">{notice}</div>}
    {canManage && <section className="tool-panel p-5" aria-labelledby="add-skland-machine-title">
      <h2 id="add-skland-machine-title" className="text-lg font-semibold">{editingId ? '修改森空岛连接服务' : '添加森空岛连接服务'}</h2>
      <p className="mt-2 text-sm text-ink-secondary">在目标机器启动现有连接器后填写地址和服务令牌。保存后无需重启 API，系统会自动探测并切换可用机器。</p>
      <form className="mt-4 grid gap-4 md:grid-cols-2" onSubmit={submit} onChange={() => setOperationId(crypto.randomUUID())}>
        <label><span className="mb-2 block text-sm">机器名称</span><input required className="tool-field w-full" value={form.display_name} onChange={(event) => setForm({ ...form, display_name: event.target.value })} placeholder="广州连接器 1" /></label>
        <label><span className="mb-2 block text-sm">地区</span><select className="tool-field w-full" value={form.region} onChange={(event) => setForm({ ...form, region: event.target.value })}>{regions.map(([value, label]) => <option key={value} value={value}>{label}</option>)}</select></label>
        <label><span className="mb-2 block text-sm">连接服务地址</span><input required type="url" className="tool-field w-full" value={form.endpoint_url} onChange={(event) => setForm({ ...form, endpoint_url: event.target.value })} placeholder="https://connector.example.com/" /></label>
        <label><span className="mb-2 block text-sm">服务令牌{editingId ? '（留空表示不更换）' : ''}</span><input required={!editingId} type="password" autoComplete="new-password" className="tool-field w-full" value={form.token} onChange={(event) => setForm({ ...form, token: event.target.value })} /></label>
        <div className="flex gap-2 md:col-span-2"><button className="tool-primary-action" type="submit" disabled={busy}>{busy ? '保存中…' : editingId ? '保存修改' : '添加机器'}</button>{editingId && <button className="tool-secondary-action" type="button" disabled={busy} onClick={() => { setEditing(null); setForm({ display_name: '', region: 'guangzhou', endpoint_url: '', token: '' }) }}>取消修改</button>}</div>
      </form>
    </section>}
    <section className="tool-panel overflow-hidden" aria-labelledby="service-machines-title">
      <div className="border-b border-line px-5 py-4"><h2 id="service-machines-title" className="text-lg font-semibold">全部服务机器</h2><p className="mt-1 text-sm text-ink-secondary">停用排班服务后，正在计算的任务会继续完成。旧版服务只能查看，请先升级再管理。</p></div>
      {!query.data && !query.error && <p className="p-5 text-sm text-ink-secondary">正在加载服务机器…</p>}
      {query.data && machines.length === 0 && <p className="p-5 text-sm text-ink-secondary">暂无已登记的服务机器。</p>}
      {machines.length > 0 && <div className="overflow-x-auto"><table className="min-w-full whitespace-nowrap text-left text-sm"><thead><tr className="border-b border-line text-ink-secondary"><th className="px-5 py-3">机器</th><th className="px-5 py-3">类型</th><th className="px-5 py-3">地区 / 地址</th><th className="px-5 py-3">状态</th><th className="px-5 py-3">版本</th>{canManage && <th className="px-5 py-3">操作</th>}</tr></thead><tbody>{machines.map((machine) => <tr key={machine.machine_id} className="border-b border-line last:border-0"><td className="px-5 py-4"><strong className="block max-w-xs truncate" title={machine.display_name}>{machine.display_name}</strong><div className="mt-1 text-xs text-ink-secondary">{machine.machine_id}</div></td><td className="px-5 py-4">{machine.service_type === 'skland_connector' ? '森空岛连接服务' : '排班服务'}</td><td className="px-5 py-4">{machine.region ? (regions.find(([value]) => value === machine.region)?.[1] ?? machine.region) : '—'}<div className="mt-1 max-w-xs truncate text-xs text-ink-secondary" title={machine.endpoint_url ?? undefined}>{machine.endpoint_url ?? '由排班服务自动登记'}</div></td><td className="px-5 py-4"><span className={machine.enabled && machine.healthy ? 'text-success' : 'text-ink-secondary'}>{statusLabel(machine)}</span><div className="mt-1 text-xs text-ink-secondary">{machine.last_seen_at ? `最近在线 ${new Date(machine.last_seen_at).toLocaleString('zh-CN')}` : '暂无在线记录'}</div></td><td className="px-5 py-4 text-xs text-ink-secondary">{machine.build_sha ?? '未提供'}</td>{canManage && <td className="px-5 py-4"><div className="flex gap-2"><button type="button" className="tool-secondary-action" disabled={busy || machine.revision == null} onClick={() => void toggle(machine)}>{machine.revision == null ? '只读' : machine.enabled ? '停用' : '启用'}</button>{machine.service_type === 'skland_connector' && <><button type="button" className="tool-secondary-action" disabled={busy} onClick={() => { setEditing(machine); setForm({ display_name: machine.display_name, region: machine.region ?? 'guangzhou', endpoint_url: machine.endpoint_url ?? '', token: '' }); setError(''); setNotice('') }}>修改</button><button type="button" className="tool-secondary-action text-error" disabled={busy || machine.enabled} onClick={() => void remove(machine)}>删除</button></>}</div></td>}</tr>)}</tbody></table></div>}
    </section>
  </div>
}
