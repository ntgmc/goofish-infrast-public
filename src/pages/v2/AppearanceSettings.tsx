import { useId, useState } from 'react'
import ThemeSwitcher from '../../components/ThemeSwitcher'
import { Switch } from '../../components/ui/switch'
import { copy } from '../../copy'
import { isChristmasSnowSeason, setChristmasSnowDisabled, setChristmasSnowSpeed, useChristmasSnowDisabled, useChristmasSnowSpeed } from '../../lib/christmas-snow'
import { useMotionPreference } from '../../lib/motion-preference'
import { useSiteFeatures } from '../../lib/site-feature-context'
import { useOptionalTheme } from '../../lib/theme'
import GenerationProgressDemo from './GenerationProgressDemo'

export default function AppearanceSettings() {
  const theme = useOptionalTheme()
  const { grayFeatures } = useSiteFeatures()
  const preference = useMotionPreference()
  const [snowSeason] = useState(() => isChristmasSnowSeason())
  const snowDisabled = useChristmasSnowDisabled()
  const snowSpeed = useChristmasSnowSpeed()
  const id = useId()
  const text = copy.v2.appearance
  return <div className="v2-appearance-settings">
    {theme && theme.versions.length > 1 && <section className="v2-appearance-theme">
      <h3 id={`${id}-version`}>{text.version}</h3>
      <div className="v2-motion-options v2-version-options" role="radiogroup" aria-labelledby={`${id}-version`}>
        {theme.versions.map(({ value: version, feature }) => <label key={version}>
          <input className="sr-only" type="radio" name={`${id}-version`} value={version} checked={version === theme.version} onChange={() => theme.setVersion(version)} />
          <span><span aria-hidden="true" className="v2-motion-check">✓</span>{text.versions[version]}
            {feature && grayFeatures?.includes(feature) && <small>{copy.features.rollout.badge}</small>}
          </span>
        </label>)}
      </div>
    </section>}
    <section className="v2-appearance-theme">
      <h3>{copy.v2.appearance.theme}</h3>
      <ThemeSwitcher />
    </section>
    {theme?.christmasSkinAvailable && <section aria-labelledby={`${id}-skin`}>
      <div className="v2-appearance-theme">
        <h3 id={`${id}-skin`}>{text.skin.title}</h3>
        <Switch aria-label={text.skin.title} aria-describedby={`${id}-skin-help`} checked={theme.christmasSkin}
          onChange={(event) => theme.setChristmasSkin(event.target.checked)} />
      </div>
      <p id={`${id}-skin-help`} className="mt-2 text-sm leading-6 text-ink-secondary">{text.skin.help}</p>
    </section>}
    {preference && <section>
      <div className="v2-appearance-theme">
        <h3 id={`${id}-title`}>{copy.dashboard.animation.title}</h3>
        <div className="v2-motion-options" role="radiogroup" aria-labelledby={`${id}-title`} aria-describedby={`${id}-help`}>
          {(['full', 'reduced', 'off'] as const).map((mode) => <label key={mode}>
            <input className="sr-only" type="radio" name={id} value={mode} checked={preference.motionMode === mode}
              disabled={preference.systemReducedMotion && mode !== 'off'}
              onChange={() => preference.setMotionMode(mode)} />
            <span><span aria-hidden="true" className="v2-motion-check">✓</span>{text.motionModes[mode]}</span>
          </label>)}
        </div>
      </div>
      <p id={`${id}-help`} className="mt-2 text-sm leading-6 text-ink-secondary">{preference.systemReducedMotion ? copy.dashboard.animation.system : text.motionHelp}</p>
      {preference.storageError && <p className="mt-2 text-sm text-error" role="status">{copy.dashboard.animation.storageError}</p>}
    </section>}
    {snowSeason && <section aria-labelledby={`${id}-snow`}>
      <div className="v2-appearance-theme">
        <h3 id={`${id}-snow`}>{text.snow.title}</h3>
        <Switch aria-label={text.snow.title} aria-describedby={`${id}-snow-help`} checked={!snowDisabled}
          onChange={(event) => setChristmasSnowDisabled(!event.target.checked)} />
      </div>
      <p id={`${id}-snow-help`} className="mt-2 text-sm leading-6 text-ink-secondary">{preference?.systemReducedMotion ? text.snow.systemHelp : preference?.reducedMotion ? text.snow.motionHelp : text.snow.help}</p>
      <div className="v2-appearance-theme mt-3">
        <h3 id={`${id}-snow-speed`}>{text.snow.speed}</h3>
        <div className="v2-motion-options" role="radiogroup" aria-labelledby={`${id}-snow-speed`}>
          {(['slow', 'normal', 'fast'] as const).map((mode) => <label key={mode}>
            <input className="sr-only" type="radio" name={`${id}-snow-speed`} value={mode} checked={snowSpeed === mode} disabled={snowDisabled}
              onChange={() => setChristmasSnowSpeed(mode)} />
            <span><span aria-hidden="true" className="v2-motion-check">✓</span>{text.snow.speeds[mode]}</span>
          </label>)}
        </div>
      </div>
    </section>}
    <GenerationProgressDemo />
  </div>
}
