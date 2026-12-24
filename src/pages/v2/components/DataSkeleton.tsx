import { useInterfaceVersion } from '../../../lib/theme'
import './data-skeleton.css'

export function Placeholder({ width, height = '.75rem' }: { width: string; height?: string }) {
  return <span className="v2-placeholder" aria-hidden="true" style={{ width, height }} />
}

function Summary() {
  return <div className="v2-placeholder-stack"><Placeholder width="8rem" height="1.125rem" /><Placeholder width="88%" /><Placeholder width="60%" /></div>
}

function Facts({ count }: { count: number }) {
  return <div className="v2-facts">{Array.from({ length: count }, (_, i) => <div key={i}>
    <Placeholder width="4rem" /><Placeholder width="3rem" height="1.25rem" />
  </div>)}</div>
}

function Records() {
  return <>{[0, 1, 2].map(i => <div className="v2-record" key={i}><div className="v2-record-select">
    <Placeholder width="8rem" /><Placeholder width="65%" height="1rem" /><Placeholder width="85%" />
  </div><Placeholder width="4rem" /></div>)}</>
}

function Reading({ announcement = false }: { announcement?: boolean }) {
  return <div className={announcement ? 'v2-selection-workspace v2-inbox-layout' : 'v2-selection-workspace'}>
    <div className={announcement ? 'v2-inbox-index' : 'v2-release-index'}>{[0, 1, 2, 3].map(i => <div className="v2-placeholder-index" key={i}>
      <Placeholder width={announcement ? '75%' : '45%'} height="1rem" /><Placeholder width="6rem" />
    </div>)}</div>
    {announcement ? <div className="v2-announcement-reading v2-placeholder-stack"><Placeholder width="8rem" /><Placeholder width="60%" height="1.5rem" /><Placeholder width="100%" /><Placeholder width="88%" /><Placeholder width="65%" /></div>
      : <div className="v2-release-detail"><header><Placeholder width="7rem" height="1.5rem" /><Placeholder width="6rem" /></header><section><Summary /></section><section><Summary /></section></div>}
  </div>
}

function Overview() {
  const modern = useInterfaceVersion() === '3'
  return <>
    <div className="v2-overview-metrics">
      <div className="v2-metrics">{[0, 1, 2, 3].map(i => <div key={i} className="v2-metric">
        <div className="v2-metric-top"><span className="v2-metric-icon"><Placeholder width="100%" height="100%" /></span><Placeholder width="5rem" /></div>
        <div className="v2-metric-value"><Placeholder width="65%" height=".85em" /></div>
        {i === 2 && <div className="v2-metric-inventory"><Placeholder width="80%" /></div>}
      </div>)}</div>
      <div className="v2-metrics-meta"><Placeholder width="14rem" /></div>
    </div>
    <div className="v2-result-toolbar">
      <div className="v2-content-tabs">{[0, 1, 2, 3].map(i => <Placeholder key={i} width="min(20%, 5rem)" />)}</div>
      <div className="v2-result-actions"><Placeholder width="5rem" height="2.5rem" /><Placeholder width="6rem" height="2.5rem" /></div>
    </div>
    <div className="v2-schedule">
      <div className="v2-shifts">{[0, 1, 2].map(i => <Placeholder key={i} width="min(65%, 9rem)" />)}</div>
      <div className="v2-board-meta"><Placeholder width="min(80%, 16rem)" /><div className="v2-board-controls"><Placeholder width="45%" height="2.75rem" /><Placeholder width="40%" /></div></div>
      <div className="v2-room-group-title"><Placeholder width="5rem" height="1rem" /></div>
      <div className={modern ? 'v3-duty-sheet' : 'v2-room-grid'}>{[0, 1, 2, 3, 4, 5].map(i => <div key={i} className="v2-room-card v2-placeholder-room">
        <div className="v2-room-header"><Placeholder width="2rem" height="2rem" /><Placeholder width="5rem" /></div>
        <div className="v2-room-operators">{[0, 1, 2].map(j => <div className="v2-operator" key={j}>
          <div className="v2-operator-content"><span className="v2-avatar" /><Placeholder width="2.5rem" /></div>
        </div>)}</div>
        <div className="v2-room-bottom"><Placeholder width="30%" /><Placeholder width="40%" /></div>
      </div>)}</div>
    </div>
  </>
}

function Inventory() {
  return <div className="v2-inventory-workspace">
    <div className="v2-inventory-overview"><Placeholder width="1.5rem" height="1.5rem" /><div><Placeholder width="70%" /></div><strong><Placeholder width="3rem" height="2.5rem" /></strong></div>
    <div className="v2-view-switch"><Placeholder width="10rem" /></div>
    <div className="v2-inventory-filters"><Placeholder width="20rem" /><Placeholder width="18rem" height="2.75rem" /></div>
    <div className="v2-item-shelf">{[0, 1, 2, 3, 4, 5].map(i => <div className="v2-item-tile" key={i}>
      <div className="v2-item-art"><Placeholder width="5rem" height="5rem" /></div><Placeholder width="75%" /><Placeholder width="55%" /><Placeholder width="40%" />
    </div>)}</div>
  </div>
}

function Ledger() {
  return <ol className="v2-balance-ledger">{[0, 1, 2].map(i => <li key={i}><time><Placeholder width="8rem" /></time><Placeholder width="60%" /><Placeholder width="3rem" /><small><Placeholder width="6rem" /></small></li>)}</ol>
}

const layouts = {
  overview: Overview,
  inventory: Inventory,
  announcements: () => <Reading announcement />,
  updates: Reading,
  tools: () => <div className="v2-tools-directory">
    <div className="v3-tool-controls"><Placeholder width="16rem" height="2.75rem" /><Placeholder width="40%" /></div>
    {[0, 1].map(group => <div key={group}><Placeholder width="7rem" height="1.25rem" /><ul className="v2-tool-list">{[0, 1].map(i => <li key={i}><div className="v2-placeholder-person"><Placeholder width="2.75rem" height="2.75rem" /><Summary /></div></li>)}</ul></div>)}
  </div>,
  plans: () => <><div className="v2-view-switch"><Placeholder width="14rem" /></div><div className="v2-record-toolbar"><Placeholder width="18rem" height="2.75rem" /></div><div className="v2-selection-workspace v2-record-workspace"><div><Records /></div></div></>,
  records: Records,
  campaign: () => <div className="v2-panel space-y-4 p-5 sm:p-6">
    <div className="flex min-w-0 items-center gap-4"><Placeholder width="4rem" height="4rem" /><Summary /></div>
    <Placeholder width="10rem" /><Placeholder width="60%" /><Placeholder width="7rem" height="2.75rem" />
  </div>,
  evidence: () => <div className="benchmark-evidence">
    <Summary />
    <div className="benchmark-switches"><Placeholder width="7rem" height="2.75rem" /><Placeholder width="7rem" height="2.75rem" /></div>
    <div className="benchmark-switches">{[0, 1, 2].map(i => <Placeholder key={i} width="25%" height="2.75rem" />)}</div>
    <table className="benchmark-table benchmark-room-table"><tbody>{[0, 1, 2, 3].map(i => <tr key={i}>
      <th><Placeholder width="75%" /></th><td><Placeholder width="85%" /></td><td><Placeholder width="70%" /></td>
    </tr>)}</tbody></table>
  </div>,
  ledger: Ledger,
  balance: () => <div className="v2-balance-workspace">
    <div className="v2-balance-summary"><Summary /><Facts count={2} /></div>
    <div className="v2-balance-controls"><Summary /><div className="v2-placeholder-stack"><Summary /><Placeholder width="100%" height="2.75rem" /></div></div>
    <Placeholder width="6rem" height="1rem" /><Ledger />
  </div>,
  commercial: () => <div className="v2-commercial-list">{[0, 1, 2].map(i => <article className="v2-placeholder-stack" key={i}><Summary /><Placeholder width="12rem" height="2.5rem" /></article>)}</div>,
  purchase: () => <div className="v2-purchase-overview"><div className="v2-purchase-product v2-placeholder-stack"><Placeholder width="6rem" /><Placeholder width="12rem" height="1.5rem" /><Placeholder width="7rem" height="2rem" /><Placeholder width="80%" /><Placeholder width="9rem" height="2.75rem" /></div></div>,
  depot: () => <div className="v2-depot-result">
    <div className="v2-depot-result-summary"><Summary /><Facts count={3} />
      <ol className="v2-depot-top-items">{[0, 1, 2].map(i => <li key={i}>
        <Placeholder width="2rem" height="2rem" /><div><Placeholder width="45%" /><small><Placeholder width="70%" /></small></div><Placeholder width="4rem" />
      </li>)}</ol>
    </div>
    <div className="v2-depot-share"><Summary /><div className="v2-placeholder v2-placeholder-poster" /></div>
  </div>,
  skland: () => <div className="skland-game skland-overview">
    <div className="v2-view-switch">{[0, 1, 2].map(i => <Placeholder key={i} width="22%" />)}</div>
    <div className="skland-profile"><Summary /><Summary /><div className="skland-collection">{[0, 1, 2, 3].map(i => <Placeholder key={i} width="70%" height="2rem" />)}</div></div>
    <div className="skland-resource-grid">{[0, 1, 2, 3].map(i => <div className="skland-resource" key={i}><Placeholder width="1.5rem" height="1.5rem" /><Placeholder width="60%" /><p><Placeholder width="75%" height="1.5rem" /></p></div>)}</div>
  </div>,
  cultivation: () => <>
    <div className="v2-cultivation-overview"><Facts count={4} /></div>
    <div className="v2-cultivation-conditions"><Placeholder width="10rem" /></div>
    <div className="v2-cultivation-outcome"><div className="v2-view-switch"><Placeholder width="60%" /></div>
      <ol className="v2-cultivation-priorities">{[0, 1].map(i => <li key={i}><div className="v2-cultivation-operator"><Placeholder width="3.5rem" height="3.5rem" /><Placeholder width="5rem" /></div><Summary /></li>)}</ol>
    </div>
  </>,
  projects: () => <div className="v2-project-workbench">
    <div className="v2-project-toolbar"><Placeholder width="45%" /><Placeholder width="6rem" height="2.75rem" /></div>
    <div className="v2-project-targets"><ol className="v2-project-list">{[0, 1, 2].map(i => <li key={i}>
      <div className="v2-placeholder-person"><Placeholder width="3rem" height="3rem" /><Summary /><Placeholder width="4rem" /></div>
    </li>)}</ol></div>
  </div>,
}

export type SkeletonLayout = keyof typeof layouts

export function DataSkeleton({ layout }: { layout: SkeletonLayout }) {
  const Content = layouts[layout]
  return <div className="v2-data-skeleton" data-layout={layout} aria-hidden="true" inert><Content /></div>
}
