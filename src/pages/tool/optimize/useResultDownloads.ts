import { useCallback, useLayoutEffect, useRef, useState } from 'react'
import { ApiError, getApiErrorMessage } from '../../../lib/api-client'
import { pendingExportKey } from '../../../lib/pending-export'
import { copy } from '../../../copy/index'
import { downloadResultFile, getOrCreateExportIdempotencyKey, requestFullResultExport, requestMaaExport } from './optimization-api'
import { useSiteFeatures } from '../../../lib/site-feature-context'

export type ResultExportFailure = { resultId: string | undefined; format: 'maa' | 'full'; error: unknown }

export type ResultDownloadNotice = { resultId: string; format: ResultExportFailure['format']; message: string }

interface UseResultDownloadsOptions {
  userId: string
  profileId: string
  guardExport: (run: () => void | Promise<void>, onError: (message: string) => void) => Promise<void>
  canExportMaaWithoutCoupon: boolean
  maaExportCouponBalance: number
  refreshInventory: () => void | Promise<void>
  setWorkspaceNotice: (notice: ResultDownloadNotice | null) => void
  setWorkspaceError: (message: string | null) => void
  setWorkspaceBusyAction: (action: string | null) => void
}

export function useResultDownloads({
  userId, profileId, guardExport, canExportMaaWithoutCoupon, maaExportCouponBalance,
  refreshInventory, setWorkspaceNotice, setWorkspaceError, setWorkspaceBusyAction,
}: UseResultDownloadsOptions) {
  const { features } = useSiteFeatures()
  const requestKeys = useRef(new Map<string, string>())
  const inFlight = useRef(false)
  const [exportFailure, setExportFailure] = useState<ResultExportFailure | null>(null)
  const lifecycle = useRef(0)

  useLayoutEffect(() => {
    setExportFailure(null)
    return () => {
      // A delayed response must stay invalid even after switching A → B → A.
      lifecycle.current++
      inFlight.current = false
    }
  }, [userId, profileId])

  const download = useCallback(async (format: ResultExportFailure['format'], resultId: string | undefined) => {
    if (inFlight.current) return
    const generation = lifecycle.current
    const current = () => generation === lifecycle.current
    const maa = format === 'maa'
    const fail = (error: unknown) => {
      if (!current()) return
      setExportFailure({ format, resultId, error })
      setWorkspaceError(getApiErrorMessage(error, maa ? copy.inventory.maa_export_failed : copy.inventory.full_result_export_failed))
    }
    setExportFailure(null)
    setWorkspaceError(null)
    setWorkspaceNotice(null)
    if (!resultId) {
      fail(new ApiError(copy.v2.exportMissingResult, 404, { code: 'result_not_found' }, maa ? '/api/user/maa-export' : '/api/user/full-result-export'))
      return
    }
    if (!(maa ? features.maa_export : features.full_result_export)) return fail(new Error(copy.features.closed_body))
    await guardExport(async () => {
      if (!current() || inFlight.current) return
      const requestKey = pendingExportKey(userId, profileId, resultId)
      let pending: string | null = null
      if (maa) {
        try { pending = sessionStorage.getItem(requestKey) }
        catch { if (!canExportMaaWithoutCoupon) return fail(new Error(copy.inventory.maa_export_storage)) }
      }
      const useCoupon = maa && (!!pending || !canExportMaaWithoutCoupon)
      if (useCoupon && !pending) {
        if (maaExportCouponBalance < 1) {
          return fail(new ApiError(copy.inventory.maa_export_coupon_unavailable, 403, { code: 'maa_export_coupon_required' }, '/api/user/maa-export'))
        }
        if (!window.confirm(copy.inventory.maa_export_coupon_confirm(maaExportCouponBalance))) return
      }
      const freeKey = `${format}:${requestKey}`
      const idempotencyKey = pending ?? (useCoupon ? crypto.randomUUID() : getOrCreateExportIdempotencyKey(requestKeys.current, freeKey))
      if (useCoupon && !pending) {
        try { sessionStorage.setItem(requestKey, idempotencyKey) }
        catch { return fail(new Error(copy.inventory.maa_export_storage)) }
      }
      inFlight.current = true
      setWorkspaceBusyAction(`${maa ? 'download' : 'download-full'}:${resultId}`)
      try {
        const response = maa ? await requestMaaExport(profileId, resultId, { idempotencyKey, useCoupon, recoverOnly: !!pending }).catch(error => {
          if (!current() || !pending || !(error instanceof ApiError) || error.code !== 'export_receipt_missing') throw error
          if (!canExportMaaWithoutCoupon && (maaExportCouponBalance < 1 || !window.confirm(copy.inventory.maa_export_confirm_retry))) throw error
          return requestMaaExport(profileId, resultId, { idempotencyKey, useCoupon: !canExportMaaWithoutCoupon })
        })
          : await requestFullResultExport(profileId, resultId, idempotencyKey)
        if (!current()) return
        downloadResultFile(response, resultId, format)
        requestKeys.current.delete(freeKey)
        if (useCoupon) sessionStorage.removeItem(requestKey)
        const consumed = 'consumed_coupon' in response && response.consumed_coupon
        const message = consumed ? copy.inventory.maa_export_coupon_consumed : maa ? copy.inventory.maa_export_started : copy.inventory.full_export_started
        setWorkspaceNotice({ resultId, format, message })
        if (consumed) {
          try { await refreshInventory() }
          catch (error) { if (current()) setWorkspaceError(getApiErrorMessage(error, copy.inventory.balances_load_failed)) }
        }
      } catch (error) {
        if (current() && useCoupon && error instanceof ApiError && error.code === 'item_unavailable') sessionStorage.removeItem(requestKey)
        fail(error)
      } finally {
        if (current()) {
          inFlight.current = false
          setWorkspaceBusyAction(null)
        }
      }
    }, (message) => fail(new Error(message)))
  }, [canExportMaaWithoutCoupon, features.full_result_export, features.maa_export, guardExport, maaExportCouponBalance, userId, profileId, refreshInventory, setWorkspaceBusyAction, setWorkspaceError, setWorkspaceNotice])

  const downloadMaaResult = useCallback((resultId: string | undefined) => download('maa', resultId), [download])
  const downloadFullResult = useCallback((resultId: string | undefined) => download('full', resultId), [download])
  return { downloadMaaResult, downloadFullResult, exportFailure }
}
