import { copy } from '../../copy'
import { normalizeConfig } from '../../lib/config'
import { hasCapability } from '../../lib/product-catalog'
import type { LicenseConfig, LicenseOperator } from '../../lib/types'
import { getEffectiveProfilePermission, isFreePreviewProfile } from '../tool/tool-utils'
import V2Dashboard from './V2Dashboard'
import type { V2Session } from './OptionsDrawer'
import { SAMPLE_CONFIG, SAMPLE_OPERATORS } from './sample-result'
import { useTaskDraft } from '../../lib/task-drafts'

export { loadOverview } from './V2Dashboard'

export default function GuestDashboard({ session }: { session: V2Session }) {
  const [config, setConfig] = useTaskDraft<LicenseConfig>('guest:config', () => normalizeConfig(SAMPLE_CONFIG))
  const [operators, setOperators] = useTaskDraft('guest:operators', SAMPLE_OPERATORS)
  const [changed, setChanged] = useTaskDraft('guest:changed', false)
  const activeConfig = session.configOverride ?? session.workspace?.config ?? config
  const profile = session.activeProfile
  const permission = profile ? getEffectiveProfilePermission(profile) : undefined
  const updateConfig = (mutate: (config: LicenseConfig) => void) => {
    const next = normalizeConfig(activeConfig)
    mutate(next)
    if (session.user && session.activeProfile) session.setConfigOverride(normalizeConfig(next))
    else setConfig(normalizeConfig(next))
    setChanged(true)
  }
  async function importOperators(next: LicenseOperator[]) {
    if (session.user && session.activeProfile) {
      if (!await session.flushConfigSave()) throw new Error(copy.v2.saveFailed)
      await session.persistWorkspacePatch({ operators: next, elite_overrides: {}, ...(!session.workspace?.config ? { config: activeConfig } : {}) })
    } else {
      setOperators(next)
      setChanged(true)
    }
  }
  return <V2Dashboard session={session} result={null} operators={session.workspace?.operators ?? operators} config={activeConfig}
    sample sampleOperators={!session.workspace?.operators && operators === SAMPLE_OPERATORS} configChanged={changed} onUpdateConfig={updateConfig} onImportOperators={importOperators}
    permission={permission} canEditConfig={!profile || hasCapability({ permission }, 'edit_full_config')}
    canUseIntermediateConfig={!profile || isFreePreviewProfile(profile) || hasCapability({ permission }, 'use_intermediate_auto_config')}
    canViewAnalysis={!profile || hasCapability({ kind: profile.kind, permission }, 'view_full_data')} />
}
