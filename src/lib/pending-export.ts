const prefix = 'maatool:pending-maa:'

export function pendingExportKey(userId: string, profileId: string, resultId: string) {
  return prefix + JSON.stringify([userId, profileId, resultId])
}

export function hasPendingExport(userId: string, profileId: string, resultId: string) {
  try { return !!sessionStorage.getItem(pendingExportKey(userId, profileId, resultId)) }
  catch { return false }
}

export function clearPendingExports() {
  try {
    for (const key of Object.keys(sessionStorage)) if (key.startsWith(prefix)) sessionStorage.removeItem(key)
  } catch { /* Storage can be disabled by the browser. */ }
}
