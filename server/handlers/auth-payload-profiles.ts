import type { UserGameAccountRecord } from '../storage/user-store'

export function selectAuthPayloadProfiles(
  allRecords: UserGameAccountRecord[],
  activeProfileId?: string | null,
): {
  records: UserGameAccountRecord[]
  activeProfileRecord: UserGameAccountRecord | null
  summaryProfileIds: string[]
} {
  const records = allRecords.filter((profile) => profile.kind !== 'metered_commercial')
  const defaultActiveProfile = records.find((profile) => profile.kind !== 'depot_value') ?? records[0] ?? null
  const requestedActiveProfile = activeProfileId
    ? allRecords.find((profile) => profile.id === activeProfileId || profile.merged_profile_ids?.includes(activeProfileId)) ?? null
    : null
  const activeProfileRecord = requestedActiveProfile ?? defaultActiveProfile
  const summaryProfileIds = records.filter((profile) => profile.id !== activeProfileRecord?.id).map((profile) => profile.id)
  return { records, activeProfileRecord, summaryProfileIds }
}
