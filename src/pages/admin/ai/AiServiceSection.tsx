import { useContext, useState } from 'react'
import { copy } from '../../../copy'
import { AdminQueryScope } from '../../../lib/private-query-scope'
import { AdminTabs } from '../shared/AdminTabs'
import AiSettingsSection from './AiSettingsSection'
import AiUsageSection from './AiUsageSection'
import AiPromptsSection from './AiPromptsSection'

export default function AiServiceSection() {
  const scope = useContext(AdminQueryScope)
  const [view, setView] = useState<'usage' | 'settings' | 'prompts'>('usage')
  const [settingsVisited, setSettingsVisited] = useState(false)
  const [promptsVisited, setPromptsVisited] = useState(false)
  return <div className="min-w-0"><AdminTabs label={copy.aiUsage.tabs} value={view}
    items={[{ id: 'usage', label: copy.aiUsage.records }, { id: 'settings', label: copy.aiUsage.settings }, { id: 'prompts', label: copy.aiPrompts.tab }]}
    onChange={(next) => { setView(next); if (next === 'settings') setSettingsVisited(true); if (next === 'prompts') setPromptsVisited(true) }} />
    <AdminQueryScope.Provider value={{ ...scope, active: scope.active && view === 'usage' }}><div hidden={view !== 'usage'}><AiUsageSection /></div></AdminQueryScope.Provider>
    {settingsVisited && <AdminQueryScope.Provider value={{ ...scope, active: scope.active && view === 'settings' }}><div hidden={view !== 'settings'}><AiSettingsSection /></div></AdminQueryScope.Provider>}
    {promptsVisited && <AdminQueryScope.Provider value={{ ...scope, active: scope.active && view === 'prompts' }}><div hidden={view !== 'prompts'}><AiPromptsSection /></div></AdminQueryScope.Provider>}
  </div>
}
