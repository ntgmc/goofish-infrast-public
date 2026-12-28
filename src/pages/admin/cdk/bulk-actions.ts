import { adminApiJson } from '../../../lib/admin-api-client'
import { permissionLabels, type AdminCdkRecord, type GeneratedPermission } from '../contracts'
import { getPermissionRank } from '../../../lib/product-catalog'

export type BulkCdkAction = 'revoke' | 'delete' | 'upgrade' | 'unfreeze' | 'update_note'

export interface RevocationResult { profile_updated?: boolean; already_revoked?: boolean }

export function revocationEffect(record: AdminCdkRecord, result?: RevocationResult): string {
  if (record.cdk_type === 'balance') return '积分余额不变。请在用户管理核对原交易，获批后单独冲正。'
  if (record.cdk_type === 'item') return '已发道具和已使用权益不变。请核对背包流水和剩余数量，转人工售后。'
  if (result?.already_revoked) return '此码此前已撤销，请核对当前档案。'
  const linked = result ? result.profile_updated : record.profile_linked
  if (linked === false) return '未同步档案。续期换码后的期限不变，请人工核算。'
  if (linked === true) return result ? '已停用绑定档案。' : '将停用当前绑定的档案。'
  return '仅仍绑定此码的档案会停用。已换码的档案请人工核算。'
}

interface BulkCdkOptions {
  records: AdminCdkRecord[]
  action: BulkCdkAction
  permission?: GeneratedPermission
  orderNote?: string
  selectedDetailHash: string | null
  setBusyAction: (value: string | null) => void
  setNotice: (value: string | null) => void
  setError: (value: string | null) => void
  setSelectedHashes: (value: string[]) => void
  clearSelectedDetail: () => void
  refresh: () => Promise<void>
}

export async function mutateSelectedCdks(options: BulkCdkOptions): Promise<void> {
  const { action } = options
  if (action === 'upgrade' && !options.permission) {
    options.setError('请选择升级目标等级。')
    return
  }
  const targets = options.records.filter((record) => {
    if (action === 'delete') return record.status === 'unused'
    if (action === 'revoke') return record.status === 'used' || record.status === 'frozen'
    if (action === 'unfreeze') return record.cdk_type === 'profile' && record.status === 'frozen'
    if (action === 'upgrade') return record.cdk_type === 'profile'
      && (record.status === 'unused' || record.status === 'used')
      && getPermissionRank(options.permission) > getPermissionRank(record.permission)
    return record.status !== 'revoked' && record.status !== 'claiming'
  })
  const label = { revoke: '撤销 CDK', delete: '删除未使用 CDK', upgrade: '升级授权', unfreeze: '解冻授权', update_note: '修改备注' }[action]
  const skipped = options.records.length - targets.length
  if (!targets.length) {
    options.setError('所选 CDK 均不适用于该操作，请调整选择。')
    return
  }
  const effect = action === 'revoke' ? ['撤码不会自动退款。', ...new Set(targets.map(record => revocationEffect(record)))].join('\n')
    : action === 'upgrade' && options.permission ? `升级至${permissionLabels[options.permission]}`
    : action === 'update_note' ? options.orderNote ? `覆盖订单备注为「${options.orderNote}」` : '清除已有订单备注'
    : action === 'delete' ? '删除后无法恢复。' : ''
  if (!window.confirm([`确认${label}，共 ${targets.length} 个 CDK？`, effect,
    targets.slice(0, 5).map(item => item.cdk_id).join('、') + (targets.length > 5 ? ` 等 ${targets.length} 个` : ''),
    skipped ? `另有 ${skipped} 个不适用的 CDK 将跳过。` : '',
  ].filter(Boolean).join('\n'))) return
  options.setBusyAction(`cdk-bulk-${action}`)
  options.setNotice(null)
  options.setError(null)
  try {
    const data = await adminApiJson<{
      succeeded: number
      failed: number
      results: Array<RevocationResult & { code_hash: string; ok: boolean; error?: string }>
    }>('/api/admin/cdk', {
      method: action === 'delete' ? 'DELETE' : 'PATCH',
      json: {
        ...(action !== 'delete' ? { action } : {}),
        code_hashes: targets.map((record) => record.code_hash),
        ...(action === 'upgrade' ? { permission: options.permission } : {}),
        ...(action === 'update_note' ? { order_note: options.orderNote ?? '' } : {}),
      },
      fallbackMessage: `批量${label}失败`,
    })
    const failedItems = data.results.filter((result) => !result.ok)
    const effects = action === 'revoke' ? data.results.flatMap(result => {
      const record = targets.find(item => item.code_hash === result.code_hash)
      return result.ok && record ? [`${record.cdk_id}：${revocationEffect(record, result)}`] : []
    }) : []
    options.setNotice([`${label}成功 ${data.succeeded} 个，跳过 ${skipped} 个，失败 ${data.failed} 个。`, ...effects].join(' '))
    if (options.selectedDetailHash && targets.some((record) => record.code_hash === options.selectedDetailHash)) {
      options.clearSelectedDetail()
    }
    options.setSelectedHashes(failedItems.map((item) => item.code_hash))
    const failures = failedItems.map(item => {
      const record = targets.find(record => record.code_hash === item.code_hash)
      return `${record?.cdk_id ?? '未知 CDK'}：${item.error ?? '操作失败'}`
    })
    try { await options.refresh() }
    catch (caught) { failures.push(`操作结果已保存，列表刷新失败：${(caught as Error).message}`) }
    if (failures.length) options.setError(failures.join('；'))
  } catch (caught) {
    options.setError((caught as Error).message)
  } finally {
    options.setBusyAction(null)
  }
}
