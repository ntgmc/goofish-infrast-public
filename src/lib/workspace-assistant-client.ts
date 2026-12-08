import { z } from 'zod'
import { copy } from '../copy'
import { apiJson } from './api-client'
import { scheduleExplanationStateSchema } from './schedule-explanation'
import { savedWorkspaceAssistantRequestSchema, workspaceAssistantReplySchema, type WorkspaceAssistantRequest } from './workspace-assistant'

const stateSchema = scheduleExplanationStateSchema.extend({ request: savedWorkspaceAssistantRequestSchema.nullish() })

export async function readWorkspaceAssistant(profileId: string, task: WorkspaceAssistantRequest['task'], signal?: AbortSignal, requestId?: string) {
  return stateSchema.parse(await apiJson(`/api/user/workspace-assistant?${new URLSearchParams({ profile_id: profileId, task, ...(requestId ? { request_id: requestId } : {}) })}`, {
    signal, fallbackMessage: copy.v2.workspaceAssistant.failed,
  }))
}

const responseSchema = z.object({ reply: workspaceAssistantReplySchema.nullable(), request: savedWorkspaceAssistantRequestSchema.nullish(), state: scheduleExplanationStateSchema })

export async function askWorkspaceAssistant(request: WorkspaceAssistantRequest, signal: AbortSignal) {
  return responseSchema.parse(await apiJson('/api/user/workspace-assistant', {
    method: 'POST', json: request, signal, timeoutMs: 95_000, fallbackMessage: copy.v2.workspaceAssistant.failed,
  }))
}
