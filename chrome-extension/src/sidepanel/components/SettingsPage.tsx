import { useId, type ReactNode } from "react"
import { resolveSettingsDestination, SETTINGS_DESTINATIONS, type SettingsCategoryId, type SettingsDestinationId } from "../utils/settings-navigation"

import { IconBrain, IconMic, IconKnowledge, IconShield, IconSettings, IconGlobe, IconChevronRight } from "../ui/icons"

const categoryIcons = {
  models: IconBrain, input: IconMic, data: IconKnowledge, privacy: IconShield, tools: IconSettings, connection: IconGlobe,
} satisfies Record<SettingsCategoryId, typeof IconBrain>

export function SettingsCategoryIcon({ category }: { category: SettingsCategoryId }) {
  const Icon = categoryIcons[category]
  return <Icon className="cm-settings-category-icon" size={20} />
}

/** Keep inactive forms mounted so navigation never discards a draft. */
export function SettingsPage({ id, active, badge, children }: {
  id: SettingsDestinationId; active: boolean; badge?: ReactNode; children: ReactNode
}) {
  const { section, title, description } = SETTINGS_DESTINATIONS[id]
  const headingId = resolveSettingsDestination(section) === id ? `settings-page-${section}` : `settings-destination-${id}`
  return <section data-settings-page={section} data-settings-destination={id} hidden={!active} aria-labelledby={headingId}>
    <header className="cm-settings-page-heading">
      <div className="cm-settings-page-title"><h3 id={headingId} tabIndex={-1}>{title}</h3>{badge}</div>
      <p>{description}</p>
    </header>
    {children}
  </section>
}

export function SettingsNavRow({ title, description, current, onClick, category, destination }: {
  title: string
  description: string
  current?: string
  onClick: () => void
  category?: SettingsCategoryId
  destination?: string
}) {
  const descriptionId = useId()
  return <button type="button" className="cm-settings-nav-row" aria-label={title} aria-describedby={descriptionId}
    data-settings-open-category={category} data-settings-open-destination={destination} onClick={onClick}>
    {category && <SettingsCategoryIcon category={category} />}
    <span className="cm-settings-nav-copy">
      <strong>{title}</strong>
      <span id={descriptionId}>
        {current && <span className="cm-settings-nav-current">{current}</span>}
        <span className="cm-settings-nav-description">{description}</span>
      </span>
    </span>
    <IconChevronRight className="cm-settings-arrow" size={16} />
  </button>
}
