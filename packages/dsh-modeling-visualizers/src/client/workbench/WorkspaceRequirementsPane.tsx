/** Searchable requirement groups, source evidence and linked DSL models for one live snapshot. */
import { useEffect, useMemo, useRef, useState } from 'react'
import { Button } from '@deepseek-ai/dsh-client-ui-primitives'
import { sessionFileAddress } from '@deepseek-ai/dsh-util-workspace-path'
import type { WorkbenchFeature, WorkspaceWorkbenchSnapshot } from '@modeling/dsh-modeling-protocol'
import type { DslServices } from '../dsl/types.ts'
import type { SelectionQuoteBridge } from '../extensions/SelectionQuoteBridge.ts'
import { WorkbenchDsl } from './WorkbenchDsl.tsx'
import {
  AlignIcon, ChevronIcon, DocCodeIcon, EmptyWorkbenchIcon, FileSourceIcon, FolderIcon, GraphLocateIcon, QuoteIcon, SearchIcon,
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
const statuses = ['covered', 'partial', 'missing', 'external-dependency', 'not-applicable', 'non-testable', 'deferred', 'unmapped'] as const
function status(item: Requirement) {
  return item.coverage?.status ?? 'unmapped'
}

/** @param props - workspace and project-owned navigation. @returns explorer and wide DSL editor. */
export function WorkspaceRequirementsPane(props: WorkspaceRequirementsPaneProps) {
  const { data, t, sessionId, bridge, selection, select, open } = props
  const selectedRow = useRef<HTMLButtonElement>(null)
  useEffect(() => {
    selectedRow.current?.scrollIntoView({ block: 'nearest' })
  }, [selection])
  const [filter, setFilter] = useState('')
  const [dir, setDir] = useState('')
  const [coverage, setCoverage] = useState('')
  const [type, setType] = useState('')
  const types = useMemo(() => [...new Set(data.features.flatMap(f => f.requirements.map(r => r.requirement_type)))], [data])
  const groups = useMemo(() => {
    const term = filter.trim().toLowerCase()
    return data.features.filter(f => !dir || (f.featureDir ?? '.') === dir).flatMap((feature) => {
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
  const req = group?.items.find(r => r.requirement_id === current?.id) ?? group?.items[0]
  const links = req?.coverage?.artifacts ?? []
  const choice = current?.path && (current.id === undefined || current.id === req?.requirement_id) ? current : undefined
  const file = choice ? feature?.dslFiles.find(f => f.relPath === choice.path) ?? links.find(f => f.relPath === choice.path)
    : links.find(f => f.exists) ?? (!req ? feature?.dslFiles[0] : undefined)
  const anchor = choice ? choice.anchor : links.find(link => link === file)?.anchor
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
          {data.features.map(f => <option key={f.featureDir ?? '.'} value={f.featureDir ?? '.'}>{f.featureDir ?? f.name}</option>)}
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
        {groups.map(({ feature: f, items }) => <section key={f.featureDir ?? '.'}>
          <button type="button" className="modeling-wb-group" title={f.featureDir ?? f.name}
            onClick={() => { select({ dir: f.featureDir }) }}>
            <span className="modeling-wb-group-name">
              <FolderIcon size={13} />
              <span>{f.name}</span>
            </span>
            <small className="modeling-wb-count">{items.length}</small>
          </button>
          {items.map(item => <button type="button" key={item.requirement_id} aria-current={item === req} className="modeling-wb-row"
            ref={item === req ? selectedRow : null}
            onClick={() => { select({ dir: f.featureDir, id: item.requirement_id }) }}>
            <span className="modeling-wb-row-head">
              <strong>{item.requirement_id}</strong>
              <span className="modeling-wb-coverage" data-coverage={status(item)}>{t(status(item))}</span>
            </span>
            <span className="modeling-wb-row-section">{item.source_location.section}</span>
            <small className="modeling-wb-row-meta">{item.requirement_type} · {item.testability} · DSL {item.coverage?.artifacts.length ?? 0}</small>
          </button>)}
        </section>)}
      </div>
      {feature && <section className="modeling-wb-detail">
        {req && <>
          <div className="modeling-wb-detail-head">
            <strong>{req.requirement_id}</strong>
            <button type="button" className="modeling-wb-source-btn" disabled={!source || !bridge} onClick={() => {
              if (source) open(sessionFileAddress(sessionId, source), req.source_location.start_line)
            }}>
              <FileSourceIcon size={12} />
              <span>{t('wbSource')} {req.source_location.start_line}–{req.source_location.end_line}</span>
            </button>
          </div>
          <p className="modeling-wb-source-text">{req.source_text}</p>
          <div className="modeling-wb-buttons">
            <Button size="sm" variant="outline" disabled={!bridge} onClick={() => bridge?.quote(quote)}>
              <QuoteIcon size={13} />
              <span>{t('dslQuote')}</span>
            </Button>
            <Button size="sm" variant="outline" disabled={!bridge} onClick={() => { align(quote) }}>
              <AlignIcon size={13} />
              <span>{t('wbAlign')}</span>
            </Button>
            <Button size="sm" variant="outline" onClick={() => { props.graph(req.requirement_id) }}>
              <GraphLocateIcon size={13} />
              <span>{t('wbLocate')}</span>
            </Button>
          </div>
          <dl className="modeling-wb-specs">{([
            ['wbPre', req.preconditions], ['wbTrigger', [req.trigger]], ['wbExpected', req.expected_results],
            ['wbAssertions', req.coverage?.assertions], ['wbUncovered', req.coverage?.uncovered_assertions],
          ] as const).map(([key, values]) => values?.some(Boolean) && <div className="modeling-wb-spec-item"
            data-tone={key === 'wbUncovered' ? 'warn' : undefined} key={key}>
            <dt>{t(key)}</dt><dd>{values.join('\n')}</dd></div>)}</dl>
          <strong className="modeling-wb-linked-head">{t('wbLinked')}</strong>
          {!links.length && <p className="modeling-wb-no-links">{t('wbNoLinks')}</p>}
          {(['IBD', 'ESD', 'SC', 'UI'] as const).map((dimension) => {
            const list = links.filter(link => link.dimension === dimension)
            return list.length > 0 && <div key={dimension} className="modeling-wb-links">
              <span className="modeling-wb-dim">{dimension}</span>
              {list.map(link => <button type="button" key={JSON.stringify(link)} disabled={!link.exists} title={link.relPath}
                aria-pressed={file?.relPath === link.relPath && anchor === link.anchor} onClick={() => { pick(link.relPath, link.anchor) }}>
                {link.relPath.split('/').at(-1)}{link.anchor && '#' + link.anchor}
              </button>)}
            </div>
          })}
        </>}
        <details className="modeling-wb-all-files" open={!req}>
          <summary>
            <ChevronIcon size={12} className="modeling-wb-chevron" />
            <span>{t('wbAllFiles')} · {feature.dslFiles.length}</span>
          </summary>
          <div className="modeling-wb-all-files-list">
            {feature.dslFiles.map(item => <button type="button" key={item.relPath} disabled={!item.exists}
              onClick={() => { pick(item.relPath) }}>{item.relPath}</button>)}
          </div>
        </details>
      </section>}
    </aside>
    <section className="modeling-wb-editor">
      {file?.exists ? <>
        <div className="modeling-wb-path">
          <DocCodeIcon size={13} />
          <span>{file.relPath}{anchor && '#' + anchor}</span>
        </div>
        <WorkbenchDsl key={file.relPath} revision={data} projectId={data.projectId} transport={props.transport} signal={props.signal} t={t}
          filePath={file.relPath} dimension={file.dimension} requirement={req?.requirement_id ?? ''} anchor={anchor ?? ''}
          {...{ sessionId, bridge, open, align }} />
      </> : <div className="modeling-wb-editor-empty">
        <EmptyWorkbenchIcon size={32} />
        <p>{t('wbPick')}</p>
      </div>}
    </section>
  </div>
}
