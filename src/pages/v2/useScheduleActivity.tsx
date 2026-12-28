import { useEffect, useState } from 'react'
import { LoadingIcon, StopIcon } from '../../components/icons'
import { copy } from '../../copy'
import { isScheduleGeneration, type OptimizationJobListItem } from '../../lib/optimization-contracts'
import { mergeOptimizeJobProgress } from '../tool/optimize/job-progress'
import { toLegacyJobView } from '../tool/optimize/optimization-api'
import type { OptimizationTaskCenterController } from '../tool/optimize/useOptimizationTaskCenter'
import V2GenerationProgress from './V2GenerationProgress'
import type { V2Workflow } from './WorkspaceSections'

const text = copy.v2.scheduleActivity

function isActive(job: OptimizationJobListItem): job is Extract<OptimizationJobListItem, { status: 'queued' | 'running' }> {
  return job.status === 'queued' || job.status === 'running'
}

export function useScheduleActivity(workflow: V2Workflow, tasks: OptimizationTaskCenterController, onOpenResult: (job: OptimizationJobListItem) => void, onReview: () => void) {
  const { progress, loading, historyItem, currentResult, finalResult } = workflow.state
  const [observedId, setObservedId] = useState<string>()
  const [reviewedId, setReviewedId] = useState<string>()
  const local = loading && Boolean(progress)
  // A list entry doesn't prove which inputs the other tab submitted. Never attach it to this draft's signature.
  const background = tasks.jobs.filter(isActive).filter(job => isScheduleGeneration(job)
    && job.id !== progress?.jobId && job.id !== workflow.view.inlineError?.jobId)
  const activeId = background[0]?.id
  const observed = tasks.jobs.find(job => job.id === observedId)
  useEffect(() => {
    if (activeId) setObservedId(activeId)
    else if (local || (observed?.historyResultId && historyItem?.id === observed.historyResultId)) setObservedId(undefined)
  }, [activeId, local, observed?.historyResultId, historyItem?.id])

  const running = Boolean(local || activeId)
  const cancelled = !running && progress?.estimatePhase === 'cancelled' && progress.jobId !== reviewedId
  const finished = !running && observed && !isActive(observed) ? observed : null
  const checking = !running && !finished && !cancelled && !loading && (tasks.loading || tasks.readFailed)
  const checkingTasks = checking && tasks.loading
  const showActivity = Boolean(running || cancelled || finished || checking)

  function stop(job?: OptimizationJobListItem) {
    if (!job?.canCancel) return null
    const stopping = tasks.busyJobId === job.id || job.cancellationRequested
    return <button type="button" className="v2-button v2-button-secondary v2-stop-schedule" disabled={stopping} aria-busy={stopping}
      onClick={() => void tasks.cancel(job)}>{stopping ? <LoadingIcon size={16} className="v2-spin" aria-hidden="true" /> : <StopIcon size={16} aria-hidden="true" />}{stopping ? copy.v2.stopping : copy.v2.stopSchedule}</button>
  }
  const review = () => {
    setObservedId(undefined)
    setReviewedId(progress?.jobId)
    onReview()
  }
  const reviewButton = <button type="button" className={`v2-button ${cancelled ? 'v2-button-primary' : 'v2-button-secondary'}`} onClick={review}>{text.review}</button>
  const content = <>
    {showActivity && <p className="v2-muted v2-activity-profile">{workflow.queries.profile.display_name}</p>}
    {checkingTasks && <p role="status">{text.checking}</p>}
    {progress && (local || cancelled || (!showActivity && progress.estimatePhase !== 'cancelled')) && <V2GenerationProgress progress={progress}
      resultReady={Boolean(currentResult || finalResult || historyItem)} action={cancelled ? reviewButton : local && stop(tasks.jobs.find(job => job.id === progress.jobId))} />}
    {background.map(job => <V2GenerationProgress key={job.id}
      progress={mergeOptimizeJobProgress(null, toLegacyJobView(job), 'generate', Date.parse(job.estimate.updatedAt))} resultReady={false} action={stop(job)} />)}
    {showActivity && tasks.error && <p role="alert" className="v2-error">{tasks.error}</p>}
    {finished && workflow.view.workspaceError && <p role="alert" className="v2-error">{workflow.view.workspaceError}</p>}
    {showActivity && tasks.readFailed && <button type="button" className="v2-button v2-button-secondary" disabled={tasks.refreshing} onClick={() => void tasks.refresh()}>{text.retry}</button>}
    {finished && <p className="v2-feedback" role="status">
      {finished.status !== 'succeeded' ? finished.error.message : finished.resultAvailable && finished.historyResultId ? text.completed : copy.optimize.pages_tool_optimize_OptimizationTaskCenter_041}
    </p>}
    {finished?.status === 'succeeded' && finished.resultAvailable && finished.historyResultId && <button type="button" className="v2-button v2-button-primary"
      disabled={Boolean(workflow.state.workspaceBusyAction)} onClick={() => onOpenResult(finished)}>{copy.optimize.pages_tool_optimize_OptimizationTaskCenter_037}</button>}
    {finished && !cancelled && reviewButton}
  </>
  return { running, checkingTasks, showActivity, content: showActivity || progress ? content : null }
}
