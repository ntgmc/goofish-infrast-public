import { AsyncLocalStorage } from 'node:async_hooks'
import { getSiteFeatureSettings } from './storage/feature-settings-store'
import { computeEffectiveSiteFeatures, computeFeatureAccess, computeVisiblePauseNotices, type SiteFeatureSettingsV1 } from '../src/lib/site-features'

interface FeatureRequestContext {
  request?: Request
  userId?: string | null
  identity?: Promise<string | null>
  settings?: SiteFeatureSettingsV1
}
const context = new AsyncLocalStorage<FeatureRequestContext>()

export function withFeatureRequest<T>(request: Request, action: () => T): T {
  return context.getStore() ? action() : context.run({ request }, action)
}

export function withFeatureAccount<T>(userId: string, action: () => T): T {
  return context.run({ ...context.getStore(), userId, identity: undefined }, action)
}

export function rememberFeatureSettings(settings: SiteFeatureSettingsV1): void {
  const current = context.getStore()
  if (current) current.settings = settings
}

export async function resolveFeatureUserId(): Promise<string | null> {
  const current = context.getStore()
  if (!current) return null
  if (current.userId !== undefined) return current.userId
  if (!current.request) return null
  current.identity ??= import('./handlers/user-auth').then(async ({ requireUserSession }) => (await requireUserSession(current.request!))?.user.id ?? null)
  return current.identity
}

export async function resolveFeatureState(settings: SiteFeatureSettingsV1, userId?: string | null) {
  rememberFeatureSettings(settings)
  const actor = userId === undefined && Object.keys(settings.rollouts ?? {}).length ? await resolveFeatureUserId() : userId
  return {
    features: computeEffectiveSiteFeatures(settings, actor),
    access: computeFeatureAccess(settings, actor),
    pauseNotices: computeVisiblePauseNotices(settings, actor),
  }
}

export async function currentFeatureAccess(userId: string) {
  const current = context.getStore()
  if (!current) return null
  const settings = current.settings ?? await getSiteFeatureSettings()
  return computeFeatureAccess(settings, userId)
}
