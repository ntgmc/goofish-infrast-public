import type { SiteFeatures } from './site-features'
import type { AuthSuccessResponse, UserWorkspace } from './types'

export function projectFeatureWorkspace(workspace: UserWorkspace | null, access: SiteFeatures): UserWorkspace | null {
  if (!workspace || !access.profiles || !access.v2) return null
  const visible = (item: UserWorkspace['result_history'][number]) => access.schedule_generation && (item.source !== 'manual' || access.manual_schedule)
  return { ...workspace,
    latest_result: workspace.latest_result && visible(workspace.latest_result) ? workspace.latest_result : null,
    result_history: workspace.result_history.filter(visible), archived_results: workspace.archived_results.filter(visible),
    result_history_next_cursor: access.schedule_generation ? workspace.result_history_next_cursor : null,
    archived_results_next_cursor: access.schedule_generation ? workspace.archived_results_next_cursor : null,
  }
}

export function projectFeatureAuthPayload(payload: AuthSuccessResponse, access: SiteFeatures): AuthSuccessResponse {
  const profile = (value: AuthSuccessResponse['profiles'][number]) => access.skland ? value : { ...value, skland_binding: null, skland_pending_binding: null }
  return { ...payload,
    profiles: access.profiles && access.v2 ? payload.profiles.map(profile) : [],
    active_profile: access.profiles && access.v2 && payload.active_profile ? profile(payload.active_profile) : null,
    workspace: projectFeatureWorkspace(payload.workspace, access),
    announcement_unread_count: access.announcements ? payload.announcement_unread_count : 0,
  }
}
