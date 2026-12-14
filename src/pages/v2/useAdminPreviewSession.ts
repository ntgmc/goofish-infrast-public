import { createContext, useContext, useEffect, useState } from 'react'
import { adminApiJson, ADMIN_SESSION_EXPIRED_EVENT } from '../../lib/admin-api-client'

export const AdminPreviewSession = createContext<boolean | undefined>(undefined)

export function useAdminPreviewSession(navigationKey = '') {
  const shared = useContext(AdminPreviewSession)
  const [confirmedKey, setConfirmedKey] = useState<string | null>(null)
  useEffect(() => {
    if (shared !== undefined) return
    let active = true, revision = 0, pending = false
    const hide = () => { revision++; pending = false; if (active) setConfirmedKey(null) }
    const check = () => {
      if (pending) return
      pending = true
      const current = ++revision
      void adminApiJson<{ user?: { username?: unknown } }>('/api/admin/session')
        .then(({ user }) => {
          if (!active || revision !== current) return
          pending = false
          setConfirmedKey(typeof user?.username === 'string' && user.username ? navigationKey : null)
        }).catch(() => { if (revision === current) hide() })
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
