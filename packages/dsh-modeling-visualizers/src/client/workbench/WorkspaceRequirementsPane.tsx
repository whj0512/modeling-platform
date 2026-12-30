/** Searchable feature/requirement explorer with right-pane requirement detail, feature DSL catalog, and DSL editor. */
import { useEffect, useMemo, useRef, useState } from 'react'
import { Button } from '@deepseek-ai/dsh-client-ui-primitives'
import { sessionFileAddress } from '@deepseek-ai/dsh-util-workspace-path'
import type { WorkbenchFeature, WorkspaceWorkbenchSnapshot } from '@modeling/dsh-modeling-protocol'
import type { DslServices } from '../dsl/types.ts'
import type { SelectionQuoteBridge } from '../extensions/SelectionQuoteBridge.ts'
import { WorkbenchDsl } from './WorkbenchDsl.tsx'
import {
  AlignIcon, ArrowLeftIcon, ChevronIcon, DocCodeIcon, EmptyWorkbenchIcon, FileSourceIcon, FolderIcon, GraphLocateIcon, QuoteIcon,
  SearchIcon,
} from './WorkbenchIcons.tsx'
import type { WorkbenchSelection } from './workbench-store.ts'

interface WorkspaceRequirementsPaneProps extends DslServices {
  readonly data: WorkspaceWorkbenchSnapshot
  readonly sessionId: string
  readonly bridge: SelectionQuoteBridge | undefined
  readonly selection: WorkbenchSelection | undefined
  readonly select: (value: WorkbenchSelection) => void
  readonly graph: (root: string) => void
  readonly open: (uri: string, line?: number) => void
}

type Requirement = WorkbenchFeature['requirements'][number]
type LinkedDsl = NonNullable<Requirement['coverage']>['artifacts'][number]

const statuses = ['covered', 'partial', 'missing', 'external-dependency', 'not-applicable', 'non-testable', 'deferred', 'unmapped'] as const
const dimensions = ['IBD', 'ESD', 'SC', 'UI'] as const

function status(item: Requirement) {
  return item.coverage?.status ?? 'unmapped'
}

function featureKey(featureDir: string | null) {
  return featureDir ?? '.'
}

function fileName(relPath: string) {
  return relPath.split('/').at(-1) ?? relPath
}

interface RequirementDetailStageProps {
  readonly feature: WorkbenchFeature
  readonly req: Requirement
  readonly links: readonly LinkedDsl[]
  readonly source: string | undefined
  readonly bridge: SelectionQuoteBridge | undefined
  readonly t: DslServices['t']
  readonly onOpenFeature: () => void
  readonly onOpenSource: () => void
  readonly onQuote: () => void
  readonly onAlign: () => void
  readonly onLocate: () => void
  readonly onPickDsl: (relPath: string, anchor?: string) => void
}

function RequirementDetailStage(props: RequirementDetailStageProps) {
  const { feature, req, links, source, bridge, t, onOpenFeature, onOpenSource, onQuote, onAlign, onLocate, onPickDsl } = props
  const specs = ([
    ['wbPre', req.preconditions],
    ['wbTrigger', [req.trigger]],
    ['wbExpected', req.expected_results],
    ['wbAssertions', req.coverage?.assertions],
    ['wbUncovered', req.coverage?.uncovered_assertions],
  ] as const).filter(([, values]) => values?.some(Boolean))
  return <>
    <div className="modeling-wb-stage-bar">
      <nav className="modeling-wb-crumbs" aria-label={req.requirement_id}>
        <button type="button" className="modeling-wb-crumb-btn" onClick={onOpenFeature}>
          <FolderIcon size={12} />
          <span>{feature.name}</span>
        </button>
        <span className="modeling-wb-crumb-sep" aria-hidden="true">/</span>
        <span className="modeling-wb-crumb-current modeling-wb-crumb-code">{req.requirement_id}</span>
      </nav>
      <button type="button" className="modeling-wb-feature-link" onClick={onOpenFeature}>
        <DocCodeIcon size={12} />
        <span>{t('wbFeatureDsls')} · {feature.dslFiles.length}</span>
        <ChevronIcon size={11} />
      </button>
    </div>
    <div className="modeling-wb-stage-scroll">
      <div className="modeling-wb-stage-inner">
        <section className="modeling-wb-req-hero">
          <div className="modeling-wb-req-hero-head">
            <div className="modeling-wb-req-title-group">
              <h3>{req.requirement_id}</h3>
              <span className="modeling-wb-coverage" data-coverage={status(req)}>{t(status(req))}</span>
            </div>
            <button type="button" className="modeling-wb-source-btn" disabled={!source || !bridge} onClick={onOpenSource}>
              <FileSourceIcon size={12} />
              <span>{t('wbSource')} {req.source_location.start_line}–{req.source_location.end_line}</span>
            </button>
          </div>
          <div className="modeling-wb-req-meta">
            <span className="modeling-wb-req-section">{req.source_location.section}</span>
            <span className="modeling-wb-meta-tag">{req.requirement_type}</span>
            <span className="modeling-wb-meta-tag">{req.testability}</span>
          </div>
          <p className="modeling-wb-source-text">{req.source_text}</p>
          <div className="modeling-wb-buttons">
            <Button size="sm" variant="outline" disabled={!bridge} onClick={onQuote}>
              <QuoteIcon size={13} />
              <span>{t('dslQuote')}</span>
            </Button>
            <Button size="sm" variant="outline" disabled={!bridge} onClick={onAlign}>
              <AlignIcon size={13} />
              <span>{t('wbAlign')}</span>
            </Button>
            <Button size="sm" variant="outline" onClick={onLocate}>
              <GraphLocateIcon size={13} />
              <span>{t('wbLocate')}</span>
            </Button>
          </div>
        </section>
        {specs.length > 0 && <dl className="modeling-wb-specs-grid">
          {specs.map(([key, values]) => <div className="modeling-wb-spec-item"
            data-tone={key === 'wbUncovered' ? 'warn' : undefined} key={key}>
            <dt>{t(key)}</dt>
            <dd>{values?.join('\n')}</dd>
          </div>)}
        </dl>}
        <section className="modeling-wb-linked-card">
          <div className="modeling-wb-section-head">
            <div className="modeling-wb-section-title">
              <h4>{t('wbLinked')}</h4>
              <small className="modeling-wb-count">{links.length}</small>
            </div>
            {links.length > 0 && <span className="modeling-wb-section-hint">{t('wbViewDslHint')}</span>}
          </div>
          {!links.length && <p className="modeling-wb-no-links">{t('wbNoLinks')}</p>}
          {links.length > 0 && <div className="modeling-wb-linked-groups">
            {dimensions.map((dimension) => {
              const list = links.filter(link => link.dimension === dimension)
              return list.length > 0 && <div key={dimension} className="modeling-wb-links">
                <span className="modeling-wb-dim">{dimension}</span>
                <div className="modeling-wb-link-chips">
                  {list.map(link => <button type="button" key={JSON.stringify(link)} className="modeling-wb-link-chip"
                    disabled={!link.exists} title={link.relPath} onClick={() => { onPickDsl(link.relPath, link.anchor) }}>
                    <DocCodeIcon size={12} />
                    <span>{fileName(link.relPath)}{link.anchor && '#' + link.anchor}</span>
                    <ChevronIcon size={11} className="modeling-wb-card-arrow" />
                  </button>)}
                </div>
              </div>
            })}
          </div>}
        </section>
      </div>
    </div>
  </>
}

interface FeatureArtifactsStageProps {
  readonly feature: WorkbenchFeature
  readonly source: string | undefined
  readonly bridge: SelectionQuoteBridge | undefined
  readonly t: DslServices['t']
  readonly onOpenSource: () => void
  readonly onPickDsl: (relPath: string) => void
}

function FeatureArtifactsStage(props: FeatureArtifactsStageProps) {
  const { feature, source, bridge, t, onOpenSource, onPickDsl } = props
  const reqCountByFile = useMemo(() => {
    const counts = new Map<string, number>()
    for (const item of feature.requirements) {
      const seen = new Set<string>()
      for (const art of item.coverage?.artifacts ?? []) {
        if (!seen.has(art.relPath)) {
          seen.add(art.relPath)
          counts.set(art.relPath, (counts.get(art.relPath) ?? 0) + 1)
        }
      }
    }
    return counts
  }, [feature])
  const covered = feature.requirements.filter(r => status(r) === 'covered').length
  const partial = feature.requirements.filter(r => status(r) === 'partial').length
  const missing = feature.requirements.filter(r => status(r) === 'missing').length
  return <>
    <div className="modeling-wb-stage-bar">
      <div className="modeling-wb-crumbs">
        <span className="modeling-wb-crumb-current">
          <FolderIcon size={13} />
          <span>{feature.name}</span>
        </span>
        {feature.featureDir && <code className="modeling-wb-crumb-dir">{feature.featureDir}</code>}
      </div>
      {source && <button type="button" className="modeling-wb-source-btn" disabled={!bridge} onClick={onOpenSource}>
        <FileSourceIcon size={12} />
        <span>{t('wbOpenSource')}</span>
      </button>}
    </div>
    <div className="modeling-wb-stage-scroll">
      <div className="modeling-wb-stage-inner">
        <section className="modeling-wb-feature-hero">
          <div className="modeling-wb-feature-hero-title">
            <span className="modeling-wb-feature-emblem" aria-hidden="true"><FolderIcon size={16} /></span>
            <div>
              <h3>{feature.name}</h3>
              {(feature.source?.path ?? feature.featureDir) && (
                <code className="modeling-wb-feature-path">{feature.source?.path ?? feature.featureDir}</code>
              )}
            </div>
          </div>
          <div className="modeling-wb-feature-kpis">
            <span className="modeling-wb-metric">{t('wbRequirements')} <b>{feature.requirements.length}</b></span>
            {covered > 0 && <span className="modeling-wb-coverage" data-coverage="covered">{t('covered')} {covered}</span>}
            {partial > 0 && <span className="modeling-wb-coverage" data-coverage="partial">{t('partial')} {partial}</span>}
            {missing > 0 && <span className="modeling-wb-coverage" data-coverage="missing">{t('missing')} {missing}</span>}
            <span className="modeling-wb-metric">{t('wbAllFiles')} <b>{feature.dslFiles.length}</b></span>
          </div>
        </section>
        <section className="modeling-wb-feature-dsls">
          <div className="modeling-wb-section-head">
            <div className="modeling-wb-section-title">
              <h4>{t('wbFeatureOverview')}</h4>
              <small className="modeling-wb-count">{feature.dslFiles.length}</small>
            </div>
            {feature.dslFiles.length > 0 && <span className="modeling-wb-section-hint">{t('wbViewDslHint')}</span>}
          </div>
          {!feature.dslFiles.length && <p className="modeling-wb-no-links">{t('wbNoDslFiles')}</p>}
          {feature.dslFiles.length > 0 && <div className="modeling-wb-dsl-groups">
            {dimensions.map((dimension) => {
              const list = feature.dslFiles.filter(item => item.dimension === dimension)
              return list.length > 0 && <div key={dimension} className="modeling-wb-dsl-group">
                <div className="modeling-wb-dsl-group-head">
                  <span className="modeling-wb-dim">{dimension}</span>
                  <small className="modeling-wb-count">{list.length}</small>
                </div>
                <div className="modeling-wb-dsl-grid">
                  {list.map((item) => {
                    const linkedCount = reqCountByFile.get(item.relPath) ?? 0
                    return <button type="button" key={item.relPath} className="modeling-wb-dsl-card"
                      disabled={!item.exists} title={item.relPath} onClick={() => { onPickDsl(item.relPath) }}>
                      <span className="modeling-wb-dsl-card-head">
                        <DocCodeIcon size={14} className="modeling-wb-dsl-card-icon" />
                        <strong className="modeling-wb-dsl-card-name">{fileName(item.relPath)}</strong>
                        <ChevronIcon size={12} className="modeling-wb-card-arrow" />
                      </span>
                      <code className="modeling-wb-dsl-card-path">{item.relPath}</code>
                      {linkedCount > 0 && (
                        <span className="modeling-wb-dsl-card-meta">{linkedCount} {t('wbLinkedCount')}</span>
                      )}
                    </button>
                  })}
                </div>
              </div>
            })}
          </div>}
        </section>
      </div>
    </div>
  </>
}

/** @param props - workspace and project-owned navigation. @returns explorer tree and right-pane detail, catalog, or DSL editor. */
export function WorkspaceRequirementsPane(props: WorkspaceRequirementsPaneProps) {
  const { data, t, sessionId, bridge, selection, select, open } = props
  const selectedRow = useRef<HTMLButtonElement>(null)
  const [filter, setFilter] = useState('')
  const [dir, setDir] = useState('')
  const [coverage, setCoverage] = useState('')
  const [type, setType] = useState('')
  const [collapsed, setCollapsed] = useState<ReadonlySet<string>>(() => new Set())
  useEffect(() => {
    if (!selection?.id) return
    const key = featureKey(selection.dir)
    setCollapsed((prev) => {
      if (!prev.has(key)) return prev
      const next = new Set(prev)
      next.delete(key)
      return next
    })
  }, [selection?.dir, selection?.id])
  useEffect(() => {
    if (filter.trim() || coverage || type) {
      setCollapsed(prev => (prev.size ? new Set() : prev))
    }
  }, [filter, coverage, type])
  useEffect(() => {
    selectedRow.current?.scrollIntoView({ block: 'nearest' })
  }, [selection])
  const types = useMemo(() => [...new Set(data.features.flatMap(f => f.requirements.map(r => r.requirement_type)))], [data])
  const groups = useMemo(() => {
    const term = filter.trim().toLowerCase()
    return data.features.filter(f => !dir || featureKey(f.featureDir) === dir).flatMap((feature) => {
      const items = feature.requirements.filter(r =>
        (!type || r.requirement_type === type) && (!coverage || status(r) === coverage)
        && (!term || [feature.name, r.requirement_id, r.source_text, r.source_location.section, ...r.coverage?.assertions ?? []]
          .some(text => text.toLowerCase().includes(term))))
      return items.length || (!feature.requirements.length && !coverage && !type && feature.name.toLowerCase().includes(term))
        ? [{ feature, items }] : []
    })
  }, [data, type, dir, filter, coverage])
  const group = groups.find(g => g.feature.featureDir === selection?.dir
    && (!selection.id || g.items.some(r => r.requirement_id === selection.id))) ?? groups[0]
  const feature = group?.feature
  const current = selection?.dir === feature?.featureDir ? selection : undefined
  const explicitFeature = current !== undefined && current.id === undefined
  const req = explicitFeature ? undefined : (group?.items.find(r => r.requirement_id === current?.id) ?? group?.items[0])
  const links = req?.coverage?.artifacts ?? []
  const choice = current?.path && (current.id === undefined || current.id === req?.requirement_id) ? current : undefined
  const activeFile = choice
    ? feature?.dslFiles.find(f => f.relPath === choice.path) ?? links.find(f => f.relPath === choice.path)
    : undefined
  const anchor = choice?.anchor
  const source = feature?.source?.path
  const quote = req && feature ? [feature.name, req.requirement_id, req.source_location.section, req.source_text].join('\n') : ''
  const align = (focusIssues: string) => { bridge?.prefill('model-dsl-align', {
    ...(feature?.featureDir ? { featureDir: feature.featureDir } : {}), focusIssues,
  }) }
  function pick(path: string, target?: string) {
    if (feature) select({
      dir: feature.featureDir, path, ...(req ? { id: req.requirement_id } : {}), ...(target ? { anchor: target } : {}),
    })
  }
  function toggleFeature(key: string) {
    setCollapsed((prev) => {
      const next = new Set(prev)
      if (next.has(key)) next.delete(key)
      else next.add(key)
      return next
    })
  }
  return <div className="modeling-wb-body">
    <aside className="modeling-wb-explorer">
      <div className="modeling-wb-filters">
        <div className="modeling-wb-search-field">
          <SearchIcon size={13} className="modeling-wb-search-icon" />
          <input type="search" aria-label={t('wbSearch')} placeholder={t('wbSearch')} value={filter}
            onChange={(e) => { setFilter(e.target.value) }} />
        </div>
        <select aria-label={t('wbFeatures')} value={dir} onChange={(e) => { setDir(e.target.value) }}>
          <option value="">{t('wbFeatures')}</option>
          {data.features.map(f => <option key={featureKey(f.featureDir)} value={featureKey(f.featureDir)}>
            {f.featureDir ?? f.name}
          </option>)}
        </select>
        <select aria-label={t('wbCoverage')} value={coverage} onChange={(e) => { setCoverage(e.target.value) }}>
          <option value="">{t('wbCoverage')}</option>
          {statuses.map(key => <option key={key} value={key}>{t(key)}</option>)}
        </select>
        <select aria-label={t('wbTypes')} value={type} onChange={(e) => { setType(e.target.value) }}>
          <option value="">{t('wbTypes')}</option>
          {types.map(key => <option key={key}>{key}</option>)}
        </select>
      </div>
      <div className="modeling-wb-list">
        {!groups.length && <p className="modeling-wb-list-empty">{t(data.features.length ? 'wbNone' : 'wbEmpty')}</p>}
        {groups.map(({ feature: f, items }) => {
          const key = featureKey(f.featureDir)
          const expanded = !collapsed.has(key)
          const isFeatureActive = feature === f && !req
          return <section key={key} className="modeling-wb-group-section">
            <div className="modeling-wb-group-row" data-active={isFeatureActive ? 'true' : undefined}>
              <button type="button" className="modeling-wb-group-toggle" disabled={!items.length}
                aria-expanded={items.length > 0 ? expanded : undefined}
                aria-label={`${t(expanded ? 'wbCollapseFeature' : 'wbExpandFeature')} ${f.name}`}
                title={t(expanded ? 'wbCollapseFeature' : 'wbExpandFeature')}
                onClick={() => { toggleFeature(key) }}>
                <ChevronIcon size={12} className="modeling-wb-group-chevron" />
              </button>
              <button type="button" className="modeling-wb-group-btn" aria-current={isFeatureActive ? 'true' : undefined}
                title={f.featureDir ?? f.name} onClick={() => { select({ dir: f.featureDir }) }}>
                <span className="modeling-wb-group-name">
                  <FolderIcon size={13} />
                  <span>{f.name}</span>
                </span>
                <span className="modeling-wb-group-badges">
                  <small className="modeling-wb-count">{items.length}</small>
                  {f.dslFiles.length > 0 && <small className="modeling-wb-dsl-badge" title={`${t('wbAllFiles')} · ${f.dslFiles.length}`}>
                    <DocCodeIcon size={10} />
                    <span>{f.dslFiles.length}</span>
                  </small>}
                </span>
              </button>
            </div>
            {expanded && items.length > 0 && <div className="modeling-wb-group-items">
              {items.map(item => <button type="button" key={item.requirement_id}
                aria-current={item === req ? 'true' : undefined} className="modeling-wb-row"
                ref={item === req ? selectedRow : null}
                onClick={() => { select({ dir: f.featureDir, id: item.requirement_id }) }}>
                <span className="modeling-wb-row-head">
                  <strong>{item.requirement_id}</strong>
                  <span className="modeling-wb-coverage" data-coverage={status(item)}>{t(status(item))}</span>
                </span>
                <span className="modeling-wb-row-section">{item.source_location.section}</span>
                <small className="modeling-wb-row-meta">{item.requirement_type} · {item.testability} · DSL {item.coverage?.artifacts.length ?? 0}</small>
              </button>)}
            </div>}
          </section>
        })}
      </div>
    </aside>
    <section className="modeling-wb-editor">
      {activeFile?.exists && feature ? <>
        <div className="modeling-wb-stage-bar">
          <Button size="sm" variant="outline" onClick={() => {
            select({ dir: feature.featureDir, ...(req ? { id: req.requirement_id } : {}) })
          }}>
            <ArrowLeftIcon size={13} />
            <span>{t(req ? 'wbBackDetail' : 'wbBackFeature')}</span>
          </Button>
          <nav className="modeling-wb-crumbs" aria-label={activeFile.relPath}>
            <button type="button" className="modeling-wb-crumb-btn" onClick={() => { select({ dir: feature.featureDir }) }}>
              <FolderIcon size={12} />
              <span>{feature.name}</span>
            </button>
            {req && <>
              <span className="modeling-wb-crumb-sep" aria-hidden="true">/</span>
              <button type="button" className="modeling-wb-crumb-btn modeling-wb-crumb-code"
                onClick={() => { select({ dir: feature.featureDir, id: req.requirement_id }) }}>
                {req.requirement_id}
              </button>
            </>}
            <span className="modeling-wb-crumb-sep" aria-hidden="true">/</span>
            <span className="modeling-wb-crumb-file" title={activeFile.relPath}>
              <DocCodeIcon size={12} />
              <span>{activeFile.relPath}{anchor && '#' + anchor}</span>
            </span>
          </nav>
        </div>
        <WorkbenchDsl key={activeFile.relPath} revision={data} projectId={data.projectId} transport={props.transport}
          signal={props.signal} t={t} filePath={activeFile.relPath} dimension={activeFile.dimension}
          requirement={req?.requirement_id ?? ''} anchor={anchor ?? ''} {...{ sessionId, bridge, open, align }} />
      </> : feature && req ? <RequirementDetailStage
        feature={feature} req={req} links={links} source={source} bridge={bridge} t={t}
        onOpenFeature={() => { select({ dir: feature.featureDir }) }}
        onOpenSource={() => { if (source) open(sessionFileAddress(sessionId, source), req.source_location.start_line) }}
        onQuote={() => { bridge?.quote(quote) }}
        onAlign={() => { align(quote) }}
        onLocate={() => { props.graph(req.requirement_id) }}
        onPickDsl={pick} />
        : feature ? <FeatureArtifactsStage
          feature={feature} source={source} bridge={bridge} t={t}
          onOpenSource={() => { if (source) open(sessionFileAddress(sessionId, source)) }}
          onPickDsl={(relPath) => { pick(relPath) }} />
          : <div className="modeling-wb-editor-empty">
            <EmptyWorkbenchIcon size={32} />
            <p>{t(data.features.length ? 'wbNone' : 'wbEmpty')}</p>
          </div>}
    </section>
  </div>
}
