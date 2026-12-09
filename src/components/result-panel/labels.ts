import { copy } from '../../copy/index'

export const RECOVERY_SUPPORT_ICON_SRC = '/building-skills/bskill_dorm_all&one1.png'

export const ROOM_LABELS: Record<string, string> = {
  trading: copy.domain.components_result_panel_labels_001,
  manufacture: copy.domain.components_result_panel_labels_002,
  control: copy.domain.components_result_panel_labels_003,
  meeting: copy.domain.components_result_panel_labels_004,
  power: copy.domain.components_result_panel_labels_005,
  dormitory: copy.domain.components_result_panel_labels_006,
  processing: copy.domain.components_result_panel_labels_007,
  hire: copy.domain.components_result_panel_labels_008,
  training: copy.domain.building_skills.training,
  recycling: copy.domain.recycling.title,
}

export const PRODUCT_LABELS: Record<string, string> = {
  Clue: copy.domain.supportRooms.clue,
  'Recruitment Refresh': copy.domain.supportRooms.recruitmentRefresh,
  LMD: copy.domain.components_result_panel_labels_009,
  Orundum: copy.domain.components_result_panel_labels_010,
  'Pure Gold': copy.domain.components_result_panel_labels_011,
  'Battle Record': copy.domain.components_result_panel_labels_012,
  'Originium Shard': copy.domain.components_result_panel_labels_013,
}

export const DRONE_REASON_LABELS: Record<string, string> = {
  'manual target': copy.domain.components_result_panel_labels_014,
  'tequila priority': copy.domain.components_result_panel_labels_015,
  'proviso priority': copy.domain.components_result_panel_labels_016,
  'highest efficiency': copy.domain.components_result_panel_labels_017,
}
