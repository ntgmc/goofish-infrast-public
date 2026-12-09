import { useEffect, useId, useRef } from 'react'
import { Popover, PopoverAnchor, PopoverContent } from '../ui/popover'
import { copy } from '../../copy/index'
import { operatorBuildingSkills } from './building-skills'
import { ROOM_LABELS } from './labels'

export default function OperatorSkillTooltip({ target, onClose, onEnter, onLeave }: {
  target: HTMLElement; onClose: () => void; onEnter: () => void; onLeave: () => void;
}) {
  const anchor = useRef(target)
  anchor.current = target
  const id = useId()
  const label = copy.domain.building_skills
  const skills = operatorBuildingSkills({
    id: target.dataset.operatorId, name: target.dataset.operatorName ?? '',
    elite: target.dataset.operatorElite === undefined ? undefined : Number(target.dataset.operatorElite),
    level: target.dataset.operatorLevel === undefined ? undefined : Number(target.dataset.operatorLevel),
  })
  useEffect(() => {
    if (!skills.length) return
    const described = target.closest('button') ?? target
    const previous = described.getAttribute('aria-describedby')
    described.setAttribute('aria-describedby', [previous, id].filter(Boolean).join(' '))
    return () => {
      if (previous === null) described.removeAttribute('aria-describedby')
      else described.setAttribute('aria-describedby', previous)
    }
  }, [target, id, skills.length])
  return <Popover open={skills.length > 0} onOpenChange={(open) => { if (!open) onClose() }}>
    <PopoverAnchor virtualRef={anchor} />
    <PopoverContent id={id} role="tooltip" data-skill-preview side="top" align="center"
      className="z-[90] max-h-[65dvh] w-80 overflow-y-auto text-xs"
      onOpenAutoFocus={(event) => event.preventDefault()} onCloseAutoFocus={(event) => event.preventDefault()}
      onPointerEnter={onEnter} onPointerLeave={onLeave}>
      <p className="font-semibold text-ink-primary">{target.dataset.operatorName} · {label.title}</p>
      {skills.map((skill) => (
        <div key={skill.id} className={`border-t border-surface-3 pt-2 ${skill.state === 'upgraded' ? 'opacity-55' : ''}`}>
          <div className="flex items-center gap-2">
            <img src={`/building-skills/${skill.icon}.png`} alt="" width={32} height={32}
              className="h-8 w-8 shrink-0 rounded-md bg-slate-800 p-1" />
            <div className="min-w-0">
              <p className="font-semibold text-ink-primary">{skill.name}</p>
              <p className="text-ink-muted">{ROOM_LABELS[skill.room] ?? label.training} · {label.unlock(skill.elite, skill.level)}
                {skill.state !== 'unknown' && <span className={skill.state === 'active' ? 'text-success' : 'text-ink-muted'}> · {label[skill.state as 'active' | 'locked' | 'upgraded']}</span>}
              </p>
            </div>
          </div>
          <p className="mt-1.5 whitespace-pre-line leading-5">{skill.description}</p>
        </div>
      ))}
    </PopoverContent>
  </Popover>
}
