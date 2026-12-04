/** Read-only native package metadata, contract and plaintext file preview. */
import { useEffect, useMemo, useState } from 'react'
import type { ReactNode } from 'react'
import { CodeBlock, FileTypeIcon, MarkdownText, languageForPath } from '@deepseek-ai/dsh-client-ui-primitives'
import type { MarkdownLabels } from '@deepseek-ai/dsh-client-ui-primitives'
import type { SkillDetail, SkillPackageEntry, SkillTreeEntry } from '@modeling/dsh-modeling-protocol'

import type { ModelingClientTransport } from '../transport/client.ts'
import { SkillContractCard } from './SkillContractCard.tsx'
import { AlertIcon, ChevronIcon, FileCodeIcon, LockIcon, WorkflowIcon } from './SkillIcons.tsx'
import { skillErrorKeys } from './skill-ui.ts'
import type { SkillErrorKey, SkillTranslator } from './skill-ui.ts'

const securityTones = {
  'read-only': 'safe',
  'workspace-write': 'collab',
  'privileged-auth': 'warn',
} as const

const MARKDOWN_PATH = /\.(?:md|mdx|markdown)$/i
const FRONTMATTER = /^\uFEFF?---[ \t]*\r?\n(?:([\s\S]*?)\r?\n)??(?:---|\.\.\.)[ \t]*(?:\r?\n|$)/u

function splitFrontmatter(text: string): { readonly source: string; readonly body: string } | undefined {
  const match = FRONTMATTER.exec(text)
  if (match === null) return undefined
  return { source: match[1] ?? '', body: text.slice(match[0].length) }
}

/** Selected catalog item and read-only transport binding. */
export interface SkillDetailDrawerProps {
  readonly entry: SkillTreeEntry
  readonly signal: AbortSignal
  readonly transport: ModelingClientTransport
  readonly t: SkillTranslator
}

function packageTree(entries: readonly SkillPackageEntry[]) {
  const tree = new Map<string, SkillPackageEntry[]>()
  for (const entry of entries) {
    const parent = entry.path.slice(0, Math.max(0, entry.path.lastIndexOf('/')))
    const children = tree.get(parent) ?? []
    children.push(entry)
    tree.set(parent, children)
  }
  return tree
}

/**
 * Displays related metadata and reads individual UTF-8 files on demand.
 * @param props - current selected Skill and its read-only transport.
 * @returns contract, references and package browser.
 */
export function SkillDetailDrawer({ entry, transport, signal, t }: SkillDetailDrawerProps): ReactNode {
  const [detail, setDetail] = useState<SkillDetail | null>(null)
  const [path, setPath] = useState('SKILL.md')
  const [preview, setPreview] = useState<{ readonly path: string; readonly content: string } | null>(null)
  const [detailError, setDetailError] = useState<SkillErrorKey | null>(null)
  const [fileError, setFileError] = useState<SkillErrorKey | null>(null)
  const [markdownMode, setMarkdownMode] = useState<'rendered' | 'source'>('rendered')
  const selectedPath = detail?.files.some(file => file.path === path && file.kind === 'file') === true ? path : null
  const isMarkdown = selectedPath !== null && MARKDOWN_PATH.test(selectedPath)

  const copyLabel = t('copyCode')
  const copiedLabel = t('copiedCode')
  const codeLabel = t('codeTitle')
  const wrapLabel = t('wrapLines')
  const unwrapLabel = t('unwrapLines')
  const footnotes = t('footnotes')
  const codeToolbarLabels = useMemo(() => ({ codeLabel, wrapLabel, unwrapLabel }), [codeLabel, wrapLabel, unwrapLabel])
  const markdownLabels = useMemo<MarkdownLabels>(() => ({
    code: { copyLabel, copiedLabel, toolbarLabels: codeToolbarLabels },
    footnotes,
  }), [copyLabel, copiedLabel, codeToolbarLabels, footnotes])

  useEffect(() => {
    const request = new AbortController()
    const active = AbortSignal.any([signal, request.signal])
    void transport.call('modeling.skills.getDetail', { skillName: entry.skillName }, active).then((result) => {
      if (active.aborted) return
      if (result.ok) {
        setDetail(result.value)
        setDetailError(null)
      } else setDetailError(skillErrorKeys[result.error.code])
    }).catch((_error: unknown) => { if (!active.aborted) setDetailError('errorGeneric') })
    return () => { request.abort() }
  }, [transport, signal, entry])

  useEffect(() => {
    if (selectedPath === null) return
    const request = new AbortController()
    const active = AbortSignal.any([signal, request.signal])
    void transport.call('modeling.skills.readPackageFile', { skillName: entry.skillName, path: selectedPath }, active).then((result) => {
      if (active.aborted) return
      if (result.ok) {
        setPreview({ path: selectedPath, content: result.value.content })
        setFileError(null)
      } else setFileError(skillErrorKeys[result.error.code])
    }).catch((_error: unknown) => { if (!active.aborted) setFileError('errorGeneric') })
    return () => { request.abort() }
  }, [transport, signal, entry, selectedPath])

  const tree = packageTree(detail?.files ?? [])
  function renderFiles(parent: string): ReactNode {
    return (
      <ul>
        {(tree.get(parent) ?? []).map((file) => {
          const name = file.path.split('/').at(-1)
          return (
            <li key={file.path}>
              {file.kind === 'directory' ? (
                <details>
                  <summary>
                    <ChevronIcon size={12} className="modeling-summary-chevron" />
                    <FileTypeIcon kind="folder" size={15} />
                    <span>{name}</span>
                  </summary>
                  {renderFiles(file.path)}
                </details>
              ) : (
                <button type="button" className="modeling-package-file-btn" aria-pressed={file.path === selectedPath} onClick={() => {
                  setPath(file.path)
                  setFileError(null)
                }}>
                  <FileTypeIcon path={file.path} size={15} />
                  <span>{name}</span>
                </button>
              )}
            </li>
          )
        })}
      </ul>
    )
  }

  return (
    <article className="modeling-skill-detail">
      <header className="modeling-detail-hero">
        <div className="modeling-detail-hero-head">
          <h2>{entry.displayName}</h2>
          <div className="modeling-detail-badges">
            <span className="modeling-badge" data-tone={securityTones[entry.securityLevel]}>{t(entry.securityLevel)}</span>
            {entry.status === 'archived' && <span className="modeling-badge">{t('archived')}</span>}
            {entry.physicalStatus === 'missing' && (
              <span className="modeling-badge modeling-skill-missing" data-tone="danger" role="status">{t('missing')}</span>
            )}
          </div>
        </div>
        {detail?.description && <p className="modeling-detail-desc">{detail.description}</p>}
        {detailError !== null && <p className="modeling-skill-alert" role="alert"><AlertIcon size={15} /><span>{t(detailError)}</span></p>}
        {detail === null && detailError === null && (
          <p className="modeling-skill-muted" role="status">{t('loadingDetail')}</p>
        )}
      </header>
      <section className="modeling-detail-card">
        <dl className="modeling-skill-meta">
          <div className="modeling-meta-item">
            <dt>{t('nativeName')}</dt>
            <dd><code className="modeling-code-pill">{entry.skillName}</code></dd>
          </div>
          {entry.legacyId !== undefined && (
            <div className="modeling-meta-item">
              <dt>{t('legacyName')}</dt>
              <dd><code className="modeling-code-pill">{entry.legacyId}</code></dd>
            </div>
          )}
          <div className="modeling-meta-item">
            <dt>{t('source')}</dt>
            <dd>{entry.source ?? t('none')}</dd>
          </div>
          <div className="modeling-meta-item">
            <dt>{t('security')}</dt>
            <dd><span className="modeling-badge" data-tone={securityTones[entry.securityLevel]}>{t(entry.securityLevel)}</span></dd>
          </div>
          <div className="modeling-meta-item">
            <dt>{t('updated')}</dt>
            <dd><time dateTime={entry.importedAt}>{new Date(entry.importedAt).toLocaleString()}</time></dd>
          </div>
          {detail?.invocation && (
            <div className="modeling-meta-item">
              <dt>{t('invocation')}</dt>
              <dd className="modeling-invocation-row">
                <span className="modeling-status-pill" data-enabled={detail.invocation.modelInvocable}>
                  {t('modelInvocation')} · {t(detail.invocation.modelInvocable ? 'enabled' : 'disabled')}
                </span>
                <span className="modeling-status-pill" data-enabled={detail.invocation.userInvocable}>
                  {t('userInvocation')} · {t(detail.invocation.userInvocable ? 'enabled' : 'disabled')}
                </span>
              </dd>
            </div>
          )}
        </dl>
      </section>
      <SkillContractCard contract={entry.ioContract} t={t} />
      {detail !== null && (
        <>
          <section className="modeling-detail-card">
            <div className="modeling-section-head">
              <WorkflowIcon size={15} />
              <h3>{t('workflowRefs')}</h3>
            </div>
            {detail.workflows.length === 0 ? <p className="modeling-skill-muted">{t('noWorkflowRefs')}</p> : (
              <ul className="modeling-workflow-list">
                {detail.workflows.map(workflow => (
                  <li key={workflow.workflowId} className="modeling-workflow-item">
                    <WorkflowIcon size={13} />
                    <span>{workflow.label}</span>
                  </li>
                ))}
              </ul>
            )}
          </section>
          <section className="modeling-detail-card">
            <div className="modeling-section-head">
              <FileCodeIcon size={15} />
              <h3>{t('files')}</h3>
            </div>
            {detail.files.length === 0 ? <p className="modeling-skill-muted">{t('noFiles')}</p> : (
              <div className="modeling-package-browser">
                <nav aria-label={t('files')}>{renderFiles('')}</nav>
                {selectedPath !== null && (() => {
                  const content = preview?.path === selectedPath ? preview.content : null
                  const frontmatter = content !== null && isMarkdown ? splitFrontmatter(content) : undefined
                  return (
                    <figure aria-label={t('readOnlyPreview')}>
                      <figcaption>
                        <span className="modeling-package-path-group">
                          <FileTypeIcon path={selectedPath} size={15} />
                          <span className="modeling-package-path">{selectedPath}</span>
                        </span>
                        <span className="modeling-package-header-actions">
                          {isMarkdown && (
                            <span role="group" aria-label={t('readOnlyPreview')} className="modeling-preview-mode-switch">
                              <button type="button" aria-pressed={markdownMode === 'rendered'}
                                onClick={() => { setMarkdownMode('rendered') }}>{t('renderedView')}</button>
                              <button type="button" aria-pressed={markdownMode === 'source'}
                                onClick={() => { setMarkdownMode('source') }}>{t('sourceView')}</button>
                            </span>
                          )}
                          <span className="modeling-badge"><LockIcon size={11} /><span>{t('readOnlyPreview')}</span></span>
                        </span>
                      </figcaption>
                      {fileError !== null ? (
                        <p className="modeling-skill-alert" role="alert"><AlertIcon size={15} /><span>{t(fileError)}</span></p>
                      ) : content === null ? (
                        <p className="modeling-package-status" role="status">{t('loadingDetail')}</p>
                      ) : isMarkdown && markdownMode === 'rendered' ? (
                        <div className="modeling-package-markdown">
                          {frontmatter !== undefined && frontmatter.source.trim() !== '' && (
                            <div className="modeling-package-frontmatter"><pre>{frontmatter.source}</pre></div>
                          )}
                          <MarkdownText text={frontmatter?.body ?? content} labels={markdownLabels} />
                        </div>
                      ) : (
                        <div className="modeling-package-code">
                          <CodeBlock
                            key={selectedPath}
                            className="modeling-code-viewer"
                            code={content}
                            lang={languageForPath(selectedPath)}
                            lineNumbers
                            copyLabel={copyLabel}
                            copiedLabel={copiedLabel}
                            toolbarLabels={codeToolbarLabels}
                          />
                        </div>
                      )}
                    </figure>
                  )
                })()}
              </div>
            )}
          </section>
        </>
      )}
    </article>
  )
}
