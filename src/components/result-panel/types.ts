import type { OptimizeResult } from '../../lib/types'

export type RoomOperator = {
  crossStation?: boolean;
  recoverySupport?: boolean;
  name: string;
  id?: string;
  elite?: number;
  level?: number | string;
}

export type RoomRow = {
  key: string;
  label: string;
  indexLabel: string;
  roomType: string;
  roomIndex: number;
  queueLabel: string;
  product: string;
  operators: RoomOperator[];
  operatorText: string;
  efficiency: string;
  speedEfficiency: string;
  detail: string;
  detailItems: string[];
  hasAdjustedSpeed: boolean;
  isAutofill?: boolean;
}

export type PreparedPlan = OptimizeResult['plans'][number] & {
  rows: RoomRow[];
}
