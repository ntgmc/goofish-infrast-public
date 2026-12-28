import { describe, expect, it } from 'vitest'
import { DEFAULT_SITE_FEATURES } from '../../lib/site-features'
import { accountSections, sectionLabels, toolSections, V2_GUEST_SECTIONS, V2_PUBLIC_SECTIONS, V2_SECTIONS, v2Href, v2Path, v2Section, v2SectionAvailable, v2SectionFeature, type V2Section } from './navigation'

const publicPages = ['announcements', 'help', 'updates', 'terms', 'privacy', 'disclaimer', 'support', 'status', 'pricing', 'purchase', 'benchmarks', 'building-ratings', 'value-clock']
const preview = ['overview', 'generation', 'settings', 'tools', 'manual-tool', 'schedule-comparison', 'cultivation', 'cultivation-projects', 'thanks-recruitment', 'training-ratio', 'material-demand', 'depot']
const signedIn = ['plans', 'lab', 'skland', 'profiles', 'add-account', 'inventory', 'messages', 'balance', 'commercial']
const open = { ...DEFAULT_SITE_FEATURES }
for (const key of Object.keys(open) as (keyof typeof open)[]) open[key] = true

describe('workspace entry contracts', () => {
  it('classifies every section and keeps account shortcuts distinct from tools', () => {
    expect([...publicPages, ...preview, ...signedIn].sort()).toEqual([...V2_SECTIONS].sort())
    expect([...V2_PUBLIC_SECTIONS].sort()).toEqual([...publicPages].sort())
    expect([...V2_GUEST_SECTIONS].sort()).toEqual([...preview, ...publicPages].sort())
    expect(toolSections.filter(id => accountSections.includes(id))).toEqual([])
    expect(new Set(toolSections).size).toBe(toolSections.length)
  })

  it.each(V2_SECTIONS)('round trips %s and honors its feature audience with or without a profile', section => {
    expect(sectionLabels[section]).toBeTruthy()
    for (const profile of [null, 'profile']) {
      const url = new URL(v2Path(section, profile), 'https://example.test')
      expect(v2Section(url.searchParams, url.hash, url.pathname)).toBe(section)
      expect(url.searchParams.get('profile_id')).toBe(section === 'benchmarks' ? null : profile)
    }
    const feature = v2SectionFeature(section)
    expect(v2SectionAvailable(section, open)).toBe(section !== 'commercial')
    if (!feature) {
      expect(['terms', 'privacy', 'disclaimer', 'settings', 'benchmarks', 'building-ratings']).toContain(section)
      return
    }
    expect(v2SectionAvailable(section, open, { [feature]: false })).toBe(false)
    const previewWhilePaused: V2Section[] = ['overview', 'plans', 'generation']
    expect(v2SectionAvailable(section, { ...open, [feature]: false })).toBe(previewWhilePaused.includes(section))
  })

  it('preserves old invitation, tool and retired billing links without enabling sales', () => {
    expect(v2Href('/tool/invitations', 'p')).toBe('/v2?section=profiles&profile_id=p&view=invitations')
    expect(v2Href('/tools/cultivation-plan', 'p')).toBe('/v2?section=cultivation&profile_id=p')
    expect(v2Href('/tool/commercial')).toBe('/v2?section=commercial')
    expect(v2SectionAvailable('commercial', open)).toBe(false)
  })
})
