import type { PreparedPlan, RoomRow } from './types'
import { copy } from '../../copy/index'

type BoardRoomGroup = {
  key: string;
  label: string;
  indexLabel: string;
  roomType: string;
  product: string;
  rows: RoomRow[];
}

type BoardSlot = {
  key: string;
  label: string;
  row?: RoomRow;
}

export function buildBoardRoomGroups(plans: PreparedPlan[], isRotationMode: boolean): BoardRoomGroup[] {
  const groups = new Map<string, BoardRoomGroup>()

  for (const plan of plans) {
    for (const row of plan.rows) {
      if (isRotationMode && row.roomType === 'dormitory') continue
      const key = `${row.roomType}-${row.roomIndex}`
      const existing = groups.get(key)
      if (existing) {
        existing.rows.push(row)
        existing.product = formatGroupProduct(existing.rows)
        continue
      }

      groups.set(key, {
        key,
        label: row.label,
        indexLabel: row.indexLabel,
        roomType: row.roomType,
        product: row.product,
        rows: [row],
      })
    }
  }

  return [...groups.values()]
}

export function buildBoardSlots(rows: RoomRow[], minimumSlotCount: number, isRotationMode: boolean): BoardSlot[] {
  const occupied = new Map<number, RoomRow>()
  const overflowRows: RoomRow[] = []
  let nextSequentialSlot = 1
  let maxSlot = Math.max(0, minimumSlotCount)

  for (const row of rows) {
    const parsedSlot = getQueueSlotNumber(row.queueLabel) ?? getSlotNumberFromRowKey(row.key)
    let slot = parsedSlot
    if (!slot) {
      while (occupied.has(nextSequentialSlot)) nextSequentialSlot += 1
      slot = nextSequentialSlot
    }

    if (occupied.has(slot)) {
      overflowRows.push(row)
      continue
    }

    occupied.set(slot, row)
    maxSlot = Math.max(maxSlot, slot)
  }

  for (const row of overflowRows) {
    maxSlot += 1
    occupied.set(maxSlot, row)
  }

  return Array.from({ length: maxSlot }, (_, index) => {
    const slotNumber = index + 1
    const row = occupied.get(slotNumber)
    return {
      key: row?.key ?? `empty-${slotNumber}`,
      label: row ? shortQueueLabel(row.queueLabel) : formatSlotLabel(slotNumber, isRotationMode),
      row,
    }
  })
}

function getQueueSlotNumber(label: string): number | undefined {
  const queueMatch = label.match(/队列\s*(\d+)/)
  if (queueMatch?.[1]) return Number(queueMatch[1])
  const shiftMatch = label.match(/(?:第)?\s*(\d+)\s*班|班次\s*(\d+)/)
  const shiftNumber = shiftMatch?.[1] ?? shiftMatch?.[2]
  if (shiftNumber) return Number(shiftNumber)
  return undefined
}

function getSlotNumberFromRowKey(key: string): number | undefined {
  const planIndexMatch = key.match(/^(\d+)-/)
  if (!planIndexMatch?.[1]) return undefined
  return Number(planIndexMatch[1]) + 1
}

function formatSlotLabel(slotNumber: number, isRotationMode: boolean): string {
  return isRotationMode ? `${copy.domain.components_result_panel_ResultBoard_010}${slotNumber}` : `${copy.domain.components_result_panel_ResultBoard_011}${slotNumber}`
}

function shortQueueLabel(label: string): string {
  const slotNumber = getQueueSlotNumber(label)
  if (slotNumber) return label.includes(copy.domain.components_result_panel_ResultBoard_012) ? `${copy.domain.components_result_panel_ResultBoard_013}${slotNumber}` : `${copy.domain.components_result_panel_ResultBoard_014}${slotNumber}`
  return label.replace(/\s+/g, '')
}

function formatGroupProduct(rows: RoomRow[]): string {
  const products = Array.from(new Set(rows.map((row) => row.product).filter((product) => product && product !== '-')))
  if (products.length === 0) return '-'
  if (products.length <= 2) return products.join(' / ')
  return copy.domain.components_result_panel_ResultBoard_015
}
