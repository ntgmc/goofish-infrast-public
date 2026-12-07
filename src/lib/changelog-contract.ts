export type ChangelogTag = 'optimizer' | 'data'

export interface ChangelogAction {
  type: 'regenerate_schedule'
  scope: string
}

export type ChangelogItem = string | {
  text: string
  tags?: readonly ChangelogTag[]
  actions?: readonly ChangelogAction[]
}

export interface ChangelogSection {
  id: string
  kind: 'custom' | 'feature' | 'fix' | 'performance' | 'security'
  title?: string
  items: readonly ChangelogItem[]
}

export interface ChangelogRelease {
  id: string
  version: string | null
  displayVersion: string
  releasedAt: string
  targetSha?: string
  previousTargetSha?: string | null
  kind: 'baseline' | 'release'
  sections: readonly ChangelogSection[]
}

export interface ChangelogPageData {
  releases: readonly ChangelogRelease[]
  page: number
  pageSize: number
  total: number
}
