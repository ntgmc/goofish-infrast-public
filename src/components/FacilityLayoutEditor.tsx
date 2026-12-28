import { type Ref, useEffect, useId, useRef, useState } from 'react'
import { SelectedIcon as Check, ExpandIcon as ChevronDown, ManufactureIcon as Factory, TradingStationIcon as Store, PowerPlantIcon as Zap, SuccessIcon } from './icons'
import { copy } from '../copy'
import { getFacilityIds, hasConfirmedFacilityLayout } from '../lib/facility-layout'
import type { LicenseConfig } from '../lib/types'
import { Dialog, DialogContent, DialogDescription, DialogTitle } from './ui/dialog'
import './FacilityLayoutEditor.css'

const FACILITIES = {
  trading: { label: copy.common.facilityLayoutTrading, icon: Store },
  manufacture: { label: copy.common.facilityLayoutManufacture, icon: Factory },
  power: { label: copy.common.facilityLayoutPower, icon: Zap },
}
type FacilityType = keyof typeof FACILITIES
type Room = { id: string; type: FacilityType; level: number }
const TYPES = Object.keys(FACILITIES) as FacilityType[]
const positionLabel = (position: number) => `B${Math.floor(position / 3) + 1} · ${copy.common.facilityLayoutColumns[position % 3]}`

export default function FacilityLayoutEditor({ config, onUpdate, readOnly = false, showLayoutPreview = false, confirmRef }: {
  confirmRef?: Ref<HTMLButtonElement>
  readOnly?: boolean
  showLayoutPreview?: boolean
  config: LicenseConfig
  onUpdate: (mutate: (config: LicenseConfig) => void) => void
}) {
  const roomFor = (id: string): Room => {
    const type = id.split('_')[0] as FacilityType
    const levels = type === 'trading' ? config.trading_station_levels : config.manufacturing_station_levels
    return { id, type, level: type === 'power' ? 3 : levels?.[Number(id.split('_')[1]) - 1] ?? 3 }
  }
  const layoutId = useId()
  const facilityIds = getFacilityIds(config)
  const savedLayout = hasConfirmedFacilityLayout(config) ? config.facility_layout!.join(',') : ''
  const [editing, setEditing] = useState(false)
  const [reviewed, setReviewed] = useState(false)
  const collapsed = Boolean(savedLayout) && !editing
  const editButtonRef = useRef<HTMLButtonElement | null>(null)
  const [rooms, setRooms] = useState(() => (savedLayout ? config.facility_layout! : facilityIds).map(roomFor))
  const [selectedPosition, setSelectedPosition] = useState<number | null>(null)
  const [errors, setErrors] = useState<string[]>([])
  const triggerRef = useRef<HTMLButtonElement | null>(null)
  const statusRef = useRef<HTMLDivElement | null>(null)
  const expected = facilityIds.map(roomFor)
  const expectedSignature = JSON.stringify(expected)
  const idsSignature = facilityIds.join(',')
  useEffect(() => { if (readOnly) setSelectedPosition(null) }, [readOnly])

  useEffect(() => {
    if (savedLayout) {
      const requirements = JSON.parse(expectedSignature) as Room[]
      setRooms(savedLayout.split(',').map((id) => requirements[idsSignature.split(',').indexOf(id)]))
      setErrors([])
    }
  }, [savedLayout, expectedSignature, idsSignature])

  const updateRoom = (position: number, change: Partial<Room>) => {
    setReviewed(false)
    setRooms((current) => current.map((room, index) => index === position ? { ...room, ...change } : room))
    setErrors([])
    // A draft must never leave the previously confirmed layout available for generation.
    onUpdate((next) => { delete next.facility_layout })
  }
  const confirm = () => {
    const issues = TYPES.flatMap((type) => {
      const actualLevels = rooms.filter((room) => room.type === type).map((room) => room.level).sort()
      const requiredLevels = expected.filter((room) => room.type === type).map((room) => room.level).sort()
      return actualLevels.join() === requiredLevels.join() ? [] : [
        copy.common.facilityLayoutMismatch(FACILITIES[type].label, requiredLevels.join('/'), actualLevels.join('/')),
      ]
    })
    setErrors(issues)
    if (issues.length) {
      setReviewed(false)
      requestAnimationFrame(() => statusRef.current?.focus())
      return
    }
    if (!reviewed) {
      setReviewed(true)
      return
    }
    const matches = (room: Room, id: string) => {
      const candidate = roomFor(id)
      return candidate.type === room.type && candidate.level === room.level
    }
    // Reserve unchanged 252 stations first so equal-level rooms keep their products.
    const reserved = new Set(rooms.filter(room => config.manufacturing_station_levels && matches(room, room.id)).map(room => room.id))
    const available = facilityIds.filter(id => !reserved.has(id))
    const layout = rooms.map((room) => {
      if (reserved.has(room.id)) return room.id
      const index = available.findIndex(id => matches(room, id))
      return available.splice(index, 1)[0]
    })
    onUpdate((next) => { next.facility_layout = layout })
    setReviewed(false)
    setEditing(false)
    requestAnimationFrame(() => editButtonRef.current?.focus())
  }
  const displayRooms = collapsed ? config.facility_layout!.map(roomFor) : rooms
  const status = <span className={`tool-status ${savedLayout ? 'tool-status--success' : 'tool-status--warning'}`}>
    {savedLayout ? copy.common.facilityLayoutSaved : copy.common.facilityLayoutDraft}
  </span>
  const editButton = <button ref={editButtonRef} type="button" disabled={readOnly} className="tool-secondary-action min-h-11 px-4"
    aria-expanded={false} onClick={() => {
      setEditing(true)
      setReviewed(false)
      onUpdate((next) => { delete next.facility_layout })
      requestAnimationFrame(() => {
        const editor = document.getElementById(`${layoutId}-editor`)
        editor?.focus({ preventScroll: showLayoutPreview })
        if (showLayoutPreview && editor?.getClientRects().length) editor.scrollIntoView({ block: 'nearest', behavior: 'instant' })
      })
    }}>{copy.common.facilityLayoutEdit}</button>
  return (
    <section className={`facility-layout ${showLayoutPreview ? 'facility-layout--preview' : 'mt-5 border-t border-surface-3/60 pt-5'}`} aria-labelledby={`${layoutId}-heading`}>
      <div className="facility-layout-heading">
        <div className="facility-layout-title">
          <h3 id={`${layoutId}-heading`} className="font-semibold text-ink-primary">{copy.common.facilityLayoutTitle}</h3>
          {status}
        </div>
        {showLayoutPreview && collapsed && !readOnly && editButton}
      </div>
      <fieldset disabled={readOnly} className="min-w-0 border-0 p-0">
      {collapsed && !showLayoutPreview && (
        <div className="facility-layout-summary">
          <p role="status" className="flex items-center gap-2 font-semibold text-ink-primary">
            <SuccessIcon size={18} aria-hidden="true" />{copy.common.facilityLayoutComplete}
          </p>
          {editButton}
        </div>
      )}
      {(!collapsed || showLayoutPreview) && <div id={`${layoutId}-editor`} className={showLayoutPreview && !collapsed ? 'facility-layout-editing config-review-anchor' : undefined} tabIndex={collapsed ? undefined : -1}>
      {!collapsed && <p className="mt-2 text-sm leading-6 text-ink-secondary">{copy.common.facilityLayoutHelp}</p>}
      <div className="facility-layout-grid">
        {[0, 1, 2].map((floor) => <div key={floor} className="facility-layout-floor">
          <h4 className="facility-layout-floor-label">B{floor + 1}</h4>
          <div className="facility-layout-floor-rooms">
            {displayRooms.slice(floor * 3, floor * 3 + 3).map((room, column) => {
              const position = floor * 3 + column
              const { label, icon: Icon } = FACILITIES[room.type]
              const identity = <span className="facility-card-identity">
                <Icon className="facility-card-icon" aria-hidden="true" />
                <span className="facility-card-name">{label}</span>
              </span>
              return (
                <div key={position} className={`facility-card facility-card--${room.type}`}>
                  {collapsed ? <div className="facility-card-preview">{identity}<small>{room.level}{copy.common.facilityLayoutLevel}</small></div> :
                  <button type="button" className="facility-card-select"
                    aria-label={`${positionLabel(position)} · ${label} · ${room.level}${copy.common.facilityLayoutLevel}`}
                    aria-haspopup="dialog"
                    onClick={(event) => { triggerRef.current = event.currentTarget; setSelectedPosition(position) }}>
                    <span className="facility-card-position">{copy.common.facilityLayoutColumns[column]}<span>{room.level}{copy.common.facilityLayoutLevel}</span></span>
                    {identity}
                    <span className="facility-card-edit"><ChevronDown size={14} aria-hidden="true" /></span>
                  </button>}
                </div>
              )
            })}
          </div>
        </div>)}
      </div>
      {!collapsed && <div className="facility-layout-footer">
        <div className="facility-layout-counts" aria-label={copy.common.facilityLayoutCounts}>
          {TYPES.map((type) => <span key={type}>{FACILITIES[type].label} <strong>{rooms.filter((room) => room.type === type).length}</strong> / {expected.filter((room) => room.type === type).length}</span>)}
        </div>
        <button ref={confirmRef} type="button" className="tool-primary-action min-h-11 px-4" onClick={confirm}>
          {reviewed ? copy.common.facilityLayoutConfirmCollapse : copy.common.facilityLayoutConfirm}
        </button>
      </div>}
      {reviewed && <p role="status" className="tool-alert mt-3">{copy.common.facilityLayoutReviewHelp}</p>}
      {errors.length > 0 && (
        <div ref={statusRef} role="alert" tabIndex={-1} className="tool-alert tool-alert--warning mt-3">
          <p className="font-medium">{copy.common.facilityLayoutInvalid}</p>
          <ul className="mt-1 list-inside list-disc">{errors.map((error) => <li key={error}>{error}</li>)}</ul>
        </div>
      )}
      </div>}
      </fieldset>
      <Dialog open={selectedPosition !== null && !readOnly} onOpenChange={(open) => { if (!open) setSelectedPosition(null) }}>
        <DialogContent showCloseButton closeLabel={copy.common.facilityLayoutClose}
          onCloseAutoFocus={(event) => { event.preventDefault(); triggerRef.current?.focus() }}>
          <DialogTitle>{copy.common.facilityLayoutChoose}{selectedPosition !== null ? ` · ${positionLabel(selectedPosition)}` : ''}</DialogTitle>
          <DialogDescription>{copy.common.facilityLayoutDialogHelp}</DialogDescription>
          <div className="facility-picker">
            {TYPES.map((type) => {
              const { label, icon: Icon } = FACILITIES[type]
              const selected = selectedPosition !== null && rooms[selectedPosition].type === type
              return (
                <button type="button" key={type} className={`tool-secondary-action facility-picker-option facility-card--${type} ${selected ? 'tool-option-selected' : ''}`}
                  aria-pressed={selected} onClick={() => {
                    if (selectedPosition !== null && !selected) updateRoom(selectedPosition, { type })
                  }}>
                  <Icon className="facility-card-icon" aria-hidden="true" />
                  <span>{label}</span>
                  <span className="facility-picker-check">{selected ? <Check size={16} aria-hidden="true" /> : null}</span>
                </button>
              )
            })}
          </div>
          {selectedPosition !== null && <section className="facility-picker-level-section" aria-labelledby="facility-picker-level-heading">
            <h3 id="facility-picker-level-heading">{copy.common.facilityLayoutLevelLabel}</h3>
            <div className="facility-picker-levels" role="group" aria-label={`${positionLabel(selectedPosition)} · ${copy.common.facilityLayoutLevelLabel}`}>
              {[1, 2, 3].map((level) => <button key={level} type="button" className="tool-secondary-action" aria-pressed={rooms[selectedPosition].level === level}
                onClick={() => { if (rooms[selectedPosition].level !== level) updateRoom(selectedPosition, { level }) }}>
                {level}{copy.common.facilityLayoutLevel}
              </button>)}
            </div>
          </section>}
          <div className="facility-picker-actions"><button type="button" className="tool-primary-action" onClick={() => setSelectedPosition(null)}>{copy.common.facilityLayoutRoomDone}</button></div>
        </DialogContent>
      </Dialog>
    </section>
  )
}
