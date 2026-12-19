import { useState, type ReactNode } from 'react'

export function ReportFilters({ applied, children }: { applied: object; children: ReactNode }) {
  const [expanded] = useState(() => !window.matchMedia?.('(max-width: 48rem)').matches)
  const values = Object.values(applied).filter(Boolean)
  return <details className="admin-report-filters" open={expanded}>
    <summary>查询条件{values.length > 0 && <span className="admin-filter-count">已应用 {values.length} 项</span>}</summary>
    {children}
  </details>
}
