export const FEATURE_SESSION_EVENT = 'maatool:feature-session'

export function notifyFeatureSession(userId: string | null): void {
  window.dispatchEvent(new CustomEvent(FEATURE_SESSION_EVENT, { detail: userId }))
}
