/** Resolves the active workspace and remounts isolated settings on project changes. */
import { useState } from 'react'
// Adds the settings section and workspace selector to the root Slot contract.
import type {} from '@deepseek-ai/dsh-client-ui-settings/client'
// Supplies the Harness workspace list.
import type {} from '@deepseek-ai/dsh-client-ui-workspace/client'
import type { PropsLocale, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots'
import { FolderIcon, SlidersIcon } from '../skills/SkillIcons.tsx'
import type { ModelingClientTransport } from '../transport/client.ts'
import { ProjectSettings } from './ProjectSettings.tsx'

type ModelingSettingsSectionProps = PropsRuntime<'settings.section'> & PropsLocale<'modeling'> & {
  readonly transport: ModelingClientTransport
}

/** @param props - root workspace and session hooks. @returns project-scoped settings and audit history. */
export function ModelingSettingsSection({ t, transport, useWorkspaces, useSessions }: ModelingSettingsSectionProps) {
  const items = useWorkspaces(state => state.items)
  const active = useSessions(state => Object.values(state.byId).find(item => item.retainedBy.mainView)?.id)
  const [selected, select] = useState('')
  const root = items.find(item => item.path === selected)?.path
    ?? items.find(item => active && item.sessionIds.includes(active))?.path ?? items[0]?.path
  return <section className="modeling-settings">
    <header className="modeling-settings-header">
      <SlidersIcon size={17} />
      <h2>{t('settingsTitle')}</h2>
    </header>
    {root ? <>
      <div className="modeling-settings-workspace">
        <label>
          <span className="modeling-settings-workspace-label">
            <FolderIcon size={14} />
            <span>{t('settingsRoot')}</span>
          </span>
          <select value={root} onChange={(event) => { select(event.target.value) }}>
            {items.map(item => <option key={item.workspaceId} value={item.path}>{item.path}</option>)}
          </select>
        </label>
      </div>
      <ProjectSettings key={root} workspaceRoot={root} transport={transport} t={t} />
    </> : <p className="modeling-settings-empty">{t('settingsEmpty')}</p>}
  </section>
}
