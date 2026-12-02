import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { apiJson } from './api-client'
import { inboxStateSchema, type InboxState, type inboxUserRequestSchema } from './inbox-contracts'
import type { z } from 'zod'
import { copy } from '../copy'

export function useInboxState(userId: string) {
  const client = useQueryClient()
  const key = ['user', userId, null, 'inbox-state']
  const query = useQuery({ queryKey: key, enabled: !!userId,
    queryFn: async ({ signal }) => inboxStateSchema.parse(await apiJson('/api/user/inbox', { signal, fallbackMessage: copy.notifications.loadError })),
    refetchInterval: 60_000, refetchOnWindowFocus: 'always',
  })
  const mutation = useMutation({
    mutationFn: async (body: z.infer<typeof inboxUserRequestSchema>) => inboxStateSchema.parse(await apiJson<InboxState>('/api/user/inbox', { method: 'POST', json: body, fallbackMessage: copy.notifications.updateError })),
    onSuccess: (state) => {
      if (client.getQueryData(key)) client.setQueryData(key, state)
      void client.invalidateQueries({ queryKey: ['user', userId, null, 'notifications'] })
    },
  })
  return { ...query, update: mutation.mutateAsync, updating: mutation.isPending, updateError: mutation.error }
}
