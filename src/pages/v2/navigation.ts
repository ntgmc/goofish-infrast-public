import { routesCopy } from '../../copy/zh-CN/routes'
import type { FeaturePauseNotices, SiteFeatureKey, SiteFeatures } from '../../lib/site-features'
import { isPausableSiteFeature, METERED_BILLING_AVAILABLE } from '../../lib/site-features'

export const V2_SECTIONS = ['overview', 'generation', 'plans', 'lab', 'tools', 'manual-tool', 'schedule-comparison', 'building-ratings', 'value-clock', 'cultivation', 'thanks-recruitment', 'cultivation-projects', 'training-ratio', 'material-demand', 'depot', 'skland', 'profiles', 'add-account', 'inventory', 'commercial', 'balance', 'announcements', 'messages', 'settings', 'help', 'updates', 'terms', 'privacy', 'disclaimer', 'support', 'status', 'pricing', 'purchase', 'benchmarks'] as const
export type V2Section = typeof V2_SECTIONS[number]

export const V2_PUBLIC_SECTIONS: V2Section[] = ['announcements', 'help', 'updates', 'terms', 'privacy', 'disclaimer', 'support', 'status', 'pricing', 'purchase', 'benchmarks', 'building-ratings', 'value-clock']
export const toolGroups = {
  base: ['manual-tool', 'schedule-comparison', 'building-ratings'],
  cultivation: ['cultivation-projects', 'cultivation', 'training-ratio', 'thanks-recruitment'],
  materials: ['material-demand', 'depot'],
} as const satisfies Record<string, readonly V2Section[]>
export type ToolSection = typeof toolGroups[keyof typeof toolGroups][number]
export const toolSections: V2Section[] = Object.values(toolGroups).flat()
export const V2_GUEST_SECTIONS: V2Section[] = ['overview', 'generation', 'tools', 'settings', ...toolSections.filter(id => !V2_PUBLIC_SECTIONS.includes(id)), ...V2_PUBLIC_SECTIONS]

export const sectionLabels: Record<V2Section, string> = routesCopy.labels
export const accountSections: V2Section[] = ['profiles', 'add-account', 'skland', 'inventory', 'messages', 'balance', 'commercial', 'settings']

export function v2Section(params: URLSearchParams, hash = '', pathname = ''): V2Section {
  if (pathname.replace(/\/+$/, '') === '/v2/benchmarks') return 'benchmarks'
  const section = params.get('section')
  if (!section && hash.startsWith('#release-')) return 'updates'
  if (!section && hash.startsWith('#announcement-')) return 'announcements'
  return V2_SECTIONS.find((entry) => entry === section) ?? 'overview'
}

export function v2Path(section: V2Section, profileId?: string | null): string {
  if (section === 'benchmarks') return '/v2/benchmarks'
  const params = new URLSearchParams()
  if (section !== 'overview') params.set('section', section)
  if (profileId) params.set('profile_id', profileId)
  return `/v2${params.size ? `?${params}` : ''}`
}

const sectionFeatures: Record<V2Section, SiteFeatureKey | undefined> = {
  'manual-tool': 'manual_schedule', 'schedule-comparison': 'schedule_comparison', lab: 'scenario_comparison',
  cultivation: 'cultivation_plan', 'cultivation-projects': 'cultivation_projects', 'training-ratio': 'training_ratio',
  'thanks-recruitment': 'thanks_recruitment', 'material-demand': 'material_demand', depot: 'depot_value',
  overview: 'schedule_generation', generation: 'schedule_generation', plans: 'schedule_generation',
  tools: 'tools', profiles: 'profiles', 'add-account': 'profiles', skland: 'skland', inventory: 'inventory',
  messages: 'notifications', balance: 'ai_credits', announcements: 'announcements', commercial: 'metered_billing',
  status: 'service_status', support: 'support', pricing: 'pricing', purchase: 'pricing', help: 'faq', updates: 'changelog',
  // The radar switch controls a chart inside the public ratings page.
  'building-ratings': undefined, 'value-clock': 'base_value_dashboard',
  settings: undefined, terms: undefined, privacy: undefined, disclaimer: undefined, benchmarks: undefined,
}

export function v2SectionFeature(section: V2Section): SiteFeatureKey | undefined {
  return sectionFeatures[section]
}

export function v2SectionPauseNotice(section: V2Section, notices?: FeaturePauseNotices): string | undefined {
  const feature = sectionFeatures[section]
  return feature && isPausableSiteFeature(feature) ? notices?.[feature] : undefined
}

export function v2SectionAvailable(section: V2Section, features: SiteFeatures, access?: Partial<SiteFeatures>): boolean {
  const feature = sectionFeatures[section]
  if (feature && access?.[feature] === false) return false
  switch (section) {
    case 'overview': return true
    case 'profiles': return features.site && features.profiles
    case 'add-account': return features.site && features.profiles && (features.free_preview || features.cdk_redemption)
    case 'generation': case 'plans': return features.site && features.profiles
    case 'skland': return features.site && features.profiles && features.skland
    case 'inventory': return features.site && features.inventory
    case 'messages': return features.site && features.notifications
    case 'commercial': return features.site && METERED_BILLING_AVAILABLE && features.metered_billing
    case 'settings': return features.site
    default: return !feature || features[feature]
  }
}

const legacySections: Record<string, V2Section> = {
  '/': 'overview', '/v1': 'overview', '/tool': 'profiles', '/tool/profiles': 'profiles', '/tool/tools': 'tools',
  '/tool/redeem': 'add-account', '/tool/inventory': 'inventory', '/tool/balance': 'balance',
  '/tool/commercial': 'commercial', '/tool/settings': 'settings', '/tool/announcements': 'announcements', '/tool/invitations': 'profiles',
  '/tool/setup/operators': 'overview', '/tool/setup/config': 'overview', '/tool/setup/cdk': 'add-account',
  '/tool/optimize/overview': 'generation', '/tool/optimize/plans': 'plans', '/tool/optimize/config': 'overview',
  '/tool/optimize/result': 'overview', '/tool/optimize/lab': 'lab',
  '/tools/training-ratio': 'training-ratio',
  '/tools/manual-schedule': 'manual-tool', '/tools/cultivation-plan': 'cultivation', '/tools/thanks-recruitment': 'thanks-recruitment', '/tools/depot-value': 'depot',
  '/announcements': 'announcements', '/faq': 'help', '/changelog': 'updates', '/pricing': 'pricing',
  '/terms': 'terms', '/privacy': 'privacy', '/disclaimer': 'disclaimer', '/support': 'support', '/status': 'status',
}

export function v2Href(href: string, profileId?: string | null): string {
  if (!href.startsWith('/') || href.startsWith('//')) return href
  const source = new URL(href, 'https://navigation.internal')
  const pathname = source.pathname.replace(/\/+$/, '') || '/'
  const section = pathname === '/v2' ? v2Section(source.searchParams, source.hash) : legacySections[pathname] ?? (pathname.startsWith('/tool/') ? 'profiles' : undefined)
  if (!section) return href
  const target = new URL(v2Path(section, source.searchParams.get('profile_id') ?? profileId), source.origin)
  for (const [key, value] of source.searchParams) if (key !== 'section' && key !== 'profile_id') target.searchParams.set(key, value)
  if (pathname === '/tool/invitations') target.searchParams.set('view', 'invitations')
  if (pathname === '/tool/setup/operators') target.searchParams.set('panel', 'operators')
  if (pathname === '/tool/setup/config' || pathname === '/tool/optimize/config') target.searchParams.set('panel', 'config')
  return `${target.pathname}${target.search}${source.hash}`
}
