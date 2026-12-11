import { copy } from '../../copy'
import { operatorProfession } from './building-skills'
import type { RoomOperator } from './types'

export default function OperatorProfessionIcon({ operator, className }: { operator: RoomOperator; className: string }) {
  const profession = operatorProfession(operator)
  return profession ? <img src={`/operator-professions/${profession}.png`} alt={copy.domain.result_board_v2.professions[profession]}
    title={copy.domain.result_board_v2.professions[profession]} className={className} /> : null
}
