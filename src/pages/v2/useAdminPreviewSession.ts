import { createContext, useContext, useEffect, useRef, useState } from 'react'
import { adminApiJson, ADMIN_SESSION_EXPIRED_EVENT } from '../../lib/admin-api-client'

export const AdminPreviewSession = createContext<boolean | undefined>(undefined)

export function useAdminPreviewSession(navigationKey = '') {
  const shared = useContext(AdminPreviewSession)
  const [confirmedKey, setConfirmedKey] = useState<string | null>(null)
  const pending = useRef<{ key: string; request: Promise<{ user?: { username?: unknown } }> } | null>(null)
  useEffect(() => {
    if (shared !== undefined) return
    let active = true
    const hide = () => { pending.current = null; setConfirmedKey(null) }
    const check = () => {
      if (pending.current?.key !== navigationKey) {
        pending.current = { key: navigationKey, request: adminApiJson('/api/admin/session') }
      }
      const current = pending.current
      void current.request.then(({ user }) => {
        if (!active || pending.current !== current) return
        pending.current = null
        setConfirmedKey(typeof user?.username === 'string' && user.username ? navigationKey : null)
      }).catch(() => { if (active && pending.current === current) hide() })
    }
    setConfirmedKey(null)
    check()
    window.addEventListener('focus', check)
    window.addEventListener(ADMIN_SESSION_EXPIRED_EVENT, hide)
    return () => {
      active = false
      window.removeEventListener('focus', check)
      window.removeEventListener(ADMIN_SESSION_EXPIRED_EVENT, hide)
    }
  }, [navigationKey, shared])
  return shared ?? (confirmedKey === navigationKey)
}
