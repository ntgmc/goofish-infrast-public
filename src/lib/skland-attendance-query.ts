import { useQuery } from '@tanstack/react-query'
import { attendanceCopy } from '../copy/zh-CN/attendance'
import { apiJson } from './api-client'
import { attendanceStatusSchema } from './skland-attendance'

export function useAttendanceStatus(userId: string, profileId: string) {
  return useQuery({ queryKey: ['user', userId, null, 'skland-attendance', profileId], enabled: !!userId && !!profileId,
    queryFn: async ({ signal }) => attendanceStatusSchema.parse(await apiJson(`/api/user/skland/attendance?profile_id=${encodeURIComponent(profileId)}`, { signal, fallbackMessage: attendanceCopy.loadError })),
    staleTime: 10 * 60_000,
    refetchInterval: (query) => [query.state.data?.today, query.state.data?.endfield.today].some((day) => day?.state === 'running') ? 2500 : 10 * 60_000, refetchOnWindowFocus: true,
  })
}
