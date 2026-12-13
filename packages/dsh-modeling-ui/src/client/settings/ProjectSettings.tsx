/** Reads effective Host defaults and saves explicit changes without granting GraphDB permissions. */
import { useEffect, useState } from 'react'
import type { AuditRecord, DomainPackSpec, ProjectId, Result } from '@modeling/dsh-modeling-protocol'
import { GraphdbDestinationPicker, isValidGraphdbRepoId, isValidGraphdbUrl, normalizeGraphdbUrlText } from '../graphdb/GraphdbDestinationPicker.tsx'
import { AlertIcon, CheckCircleIcon, DetailsIcon } from '../skills/SkillIcons.tsx'
import type { ModelingClientTransport } from '../transport/client.ts'
import type { Locale } from '../workflow-copy.ts'

interface ProjectSettingsProps {
  readonly workspaceRoot: string
  readonly transport: ModelingClientTransport
  readonly t: Locale
}

function unwrap<T>(result: Result<T>) {
  if (!result.ok) throw new Error(result.error.message)
  return result.value
}

const pageSize = 10

function decisionTone(decision: string) {
  if (decision === 'approved' || decision === 'passed' || decision === 'succeeded') return 'safe'
  if (decision === 'rejected' || decision === 'denied' || decision === 'failed' || decision === 'blocked') return 'danger'
  return undefined
}

/** @param props - workspace and scoped transport. @returns destination, workflow controls and read-only records. */
export function ProjectSettings({ workspaceRoot, transport, t }: ProjectSettingsProps) {
  const [loaded, setLoaded] = useState<{
    readonly projectId: ProjectId
    readonly signal: AbortSignal
    readonly packs: readonly DomainPackSpec[]
  }>()
  const [saved, setSaved] = useState({ url: '', repo: '', pack: '', limit: 0 })
  const [url, setUrl] = useState('')
  const [repo, setRepo] = useState('')
  const [pack, setPack] = useState('')
  const [limit, setLimit] = useState('')
  const [records, setRecords] = useState<readonly AuditRecord[]>([])
  const [page, setPage] = useState(0)
  const [busy, setBusy] = useState(false)
  const [notice, notify] = useState('')
  const [error, fail] = useState('')
  useEffect(() => {
    const controller = new AbortController()
    const { signal } = controller
    async function load() {
      const { projectId } = unwrap(await transport.call('modeling.projects.resolveByWorkspace', { workspaceRoot }, signal))
      const [settings, catalog] = await Promise.all([
        transport.call('modeling.projects.getSettings', { projectId }, signal),
        transport.call('modeling.domainPacks.list', { projectId }, signal),
      ])
      if (signal.aborted) return
      const config = unwrap(settings)
      const { packs, selected } = unwrap(catalog)
      setUrl(config.graphdbConfig.repoUrl)
      setRepo(config.graphdbConfig.repoId)
      setLimit(String(config.maxConcurrency))
      setPack(selected?.id ?? '')
      setSaved({
        url: normalizeGraphdbUrlText(config.graphdbConfig.repoUrl), repo: config.graphdbConfig.repoId,
        pack: selected?.id ?? '', limit: config.maxConcurrency,
      })
      setLoaded({ projectId, packs, signal })
    }
    void load().catch((cause: unknown) => { if (!signal.aborted) fail(String(cause)) })
    return () => { controller.abort() }
  }, [workspaceRoot, transport])
  useEffect(() => {
    if (!loaded) return
    const controller = new AbortController()
    const { signal } = controller
    setRecords([])
    void transport.call('modeling.projects.listAuditRecords', {
      projectId: loaded.projectId, offset: page * pageSize, limit: pageSize + 1,
    }, signal).then((result) => {
      if (!signal.aborted) setRecords(unwrap(result))
    }).catch((cause: unknown) => { if (!signal.aborted) fail(String(cause)) })
    return () => { controller.abort() }
  }, [loaded, page, transport])

  const repoUrl = normalizeGraphdbUrlText(url)
  const repoId = repo.trim()
  const maxConcurrency = Number(limit)
  const destinationChanged = repoUrl !== saved.url || repoId !== saved.repo
  const changed = destinationChanged || maxConcurrency !== saved.limit || pack !== saved.pack

  async function save() {
    if (!loaded || busy) return
    const { projectId, signal } = loaded
    setBusy(true)
    notify('')
    fail('')
    try {
      if (destinationChanged) {
        unwrap(await transport.call('modeling.projects.updateGraphdbConfig', {
          projectId, graphdbConfig: { repoUrl, repoId },
        }, signal))
        if (signal.aborted) return
        setSaved(previous => ({ ...previous, url: repoUrl, repo: repoId }))
      }
      if (maxConcurrency !== saved.limit) {
        unwrap(await transport.call('modeling.projects.updateConcurrency', { projectId, maxConcurrency }, signal))
        if (signal.aborted) return
        setSaved(previous => ({ ...previous, limit: maxConcurrency }))
      }
      if (pack !== saved.pack) {
        unwrap(await transport.call('modeling.domainPacks.select', { projectId, packId: pack || null }, signal))
        if (signal.aborted) return
        setSaved(previous => ({ ...previous, pack }))
      }
      notify(t('settingsSaved'))
    } finally {
      if (!signal.aborted) setBusy(false)
    }
  }
  const valid = (!destinationChanged || (isValidGraphdbUrl(url) && isValidGraphdbRepoId(repo)))
    && Number.isSafeInteger(maxConcurrency) && maxConcurrency > 0
  return <div className="modeling-settings modeling-settings-nested">
    {error && <p className="modeling-settings-alert" role="alert"><AlertIcon size={14} /><span>{t('settingsError')} · {error}</span></p>}
    {!loaded ? !error && <p className="modeling-settings-status" role="status">
      <span className="modeling-status-dot" aria-hidden="true" />
      <span>{t('settingsLoading')}</span>
    </p> : <>
      <div className="modeling-settings-card">
        <fieldset disabled={busy} onChange={() => { notify('') }}>
          <GraphdbDestinationPicker repoUrl={url} repoId={repo} transport={transport} t={t} disabled={busy}
            pluginSignal={loaded.signal} onRepoUrlChange={setUrl} onRepoIdChange={setRepo} />
          <div className="modeling-settings-grid">
            <label className="modeling-settings-field">{t('settingsLimit')}
              <input type="number" min={1} value={limit} onChange={(e) => { setLimit(e.target.value) }} />
            </label>
            <label className="modeling-settings-field">{t('settingsPack')}
              <select value={pack} onChange={(e) => { setPack(e.target.value) }}>
                <option value="">{t('settingsDefault')}</option>
                {loaded.packs.map(item => <option value={item.id} key={item.id}>{item.name}</option>)}
              </select>
            </label>
          </div>
          <div className="modeling-settings-save-row">
            <button type="button" className="modeling-settings-primary" disabled={!valid || !changed} onClick={() => {
              void save().catch((cause: unknown) => { if (!loaded.signal.aborted) fail(String(cause)) })
            }}>{t('settingsSave')}</button>
            <output className="modeling-settings-saved">
              {notice && <><CheckCircleIcon size={13} /><span>{notice}</span></>}
            </output>
          </div>
        </fieldset>
      </div>
      <div className="modeling-settings-card">
        <div className="modeling-settings-card-head">
          <DetailsIcon size={15} />
          <h3>{t('settingsAudit')}</h3>
        </div>
        {!records.length ? <p className="modeling-settings-empty">{t('settingsNoAudit')}</p> : <div className="modeling-settings-table-wrap">
          <table className="modeling-settings-table">
            <thead>
              <tr>
                <th>{t('settingsTime')}</th>
                <th>{t('settingsActor')}</th>
                <th>{t('settingsTarget')}</th>
                <th>{t('settingsDecision')}</th>
              </tr>
            </thead>
            <tbody>{records.slice(0, pageSize).map(row => <tr key={row.auditId}>
              <td className="modeling-settings-time">{new Date(row.timestamp).toLocaleString()}</td>
              <td>{row.actor}</td>
              <td>
                <span>{row.category} · {row.targetResource}</span>
                {row.scopeSummary && <span className="modeling-settings-scope">{row.scopeSummary}</span>}
              </td>
              <td><span className="modeling-badge" data-tone={decisionTone(row.decision)}>{row.decision}</span></td>
            </tr>)}</tbody>
          </table>
        </div>}
        <div className="modeling-settings-pager">
          <button type="button" disabled={!page} onClick={() => { setPage(page - 1) }}>{t('settingsPrev')}</button>
          <span className="modeling-settings-page">{page + 1}</span>
          <button type="button" disabled={records.length <= pageSize} onClick={() => { setPage(page + 1) }}>{t('settingsNext')}</button>
        </div>
      </div>
    </>}
  </div>
}
