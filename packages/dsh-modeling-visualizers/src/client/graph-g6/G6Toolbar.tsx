/** Graph exploration controls never accept a repository override. */
import { Button } from '@deepseek-ai/dsh-client-ui-primitives'
import type { GraphdbSyncRecord } from '@modeling/dsh-modeling-protocol'
import { FitViewIcon, GraphDatabaseIcon, RefreshIcon, SearchIcon } from './GraphIcons.tsx'
import type { Labels, Origin } from './graph-model.ts'
import type { Translate } from './types.ts'

type G6ToolbarProps = {
  readonly t: Translate
  readonly record: GraphdbSyncRecord
  readonly depth: number
  readonly origin: Origin
  readonly labels: Labels
  readonly search: string
  readonly setDepth: (value: number) => void
  readonly setOrigin: (value: Origin) => void
  readonly setLabels: (value: Labels) => void
  readonly setSearch: (value: string) => void
  readonly locate: () => void
  readonly refresh: () => void
  readonly fit: () => void
}

const origins = ['all', 'explicit', 'inferred', 'both'] as const
const modes = ['auto', 'show', 'hide'] as const

/** @param props - current controls. @returns source and exploration toolbar. */
export function G6Toolbar(props: G6ToolbarProps) {
  const { t, record } = props
  return <header className="modeling-g6-tools">
    <div className="modeling-g6-source">
      <strong className="modeling-g6-repo-badge">
        <GraphDatabaseIcon size={13} />
        <span>{record.repoId}</span>
      </strong>
      <code className="modeling-g6-repo-url">{record.repoUrl}</code>
      <span className="modeling-g6-sync-time">{t('graphSynced')} {new Date(record.syncedAt).toLocaleString()}</span>
    </div>
    <div className="modeling-g6-controls">
      <form onSubmit={(event) => {
        event.preventDefault()
        props.locate()
      }}>
        <div className="modeling-g6-search-field">
          <SearchIcon size={13} className="modeling-g6-search-icon" />
          <input type="search" maxLength={2048} value={props.search} aria-label={t('graphSearch')} placeholder={t('graphSearch')}
            onChange={(event) => { props.setSearch(event.target.value) }} />
        </div>
        <Button type="submit" size="sm" variant="primary">{t('graphFind')}</Button>
      </form>
      <label className="modeling-g6-filter">{t('graphDepth')}<select value={props.depth}
        onChange={(event) => { props.setDepth(Number(event.target.value)) }}>
        {[1, 2, 3].map(value => <option key={value}>{value}</option>)}
      </select></label>
      <label className="modeling-g6-filter">{t('graphOrigin')}<select value={props.origin} onChange={(event) => {
        props.setOrigin(origins[event.target.selectedIndex] ?? 'all')
      }}>{origins.map(value => <option value={value} key={value}>{t(value)}</option>)}</select></label>
      <label className="modeling-g6-filter">{t('graphLabels')}<select value={props.labels} onChange={(event) => {
        props.setLabels(modes[event.target.selectedIndex] ?? 'auto')
      }}>{modes.map(value => <option value={value} key={value}>{t(value)}</option>)}</select></label>
      <div className="modeling-g6-tool-actions">
        <Button size="sm" variant="outline" onClick={props.refresh}>
          <RefreshIcon size={13} />
          <span>{t('graphRefresh')}</span>
        </Button>
        <Button size="sm" variant="outline" onClick={props.fit}>
          <FitViewIcon size={13} />
          <span>{t('dslFit')}</span>
        </Button>
      </div>
    </div>
  </header>
}
