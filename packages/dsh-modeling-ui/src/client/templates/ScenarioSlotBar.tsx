/** Renders and submits one Session's manually selected modeling scenario. */
import { useEffect, useId, useRef, useState, useSyncExternalStore } from 'react'
import type { ReactNode } from 'react'
import type { SessionListState } from '@deepseek-ai/dsh-api-session-controller/client'
import type { InputTriggerPick } from '@deepseek-ai/dsh-client-ui-input-trigger/client'
import type { PropsLocale, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots'
import { MODELING_ERROR_CODES } from '@modeling/dsh-modeling-protocol'
import type { PromptTemplateSpec, TemplateAutoContext, TemplateCompileDraft } from '@modeling/dsh-modeling-protocol'

import {
  DEFAULT_GRAPHDB_URL, GraphdbDestinationPicker, isValidGraphdbRepoId, isValidGraphdbUrl, normalizeGraphdbUrlText,
} from '../graphdb/GraphdbDestinationPicker.tsx'
import { AlertIcon, CloseIcon, DetailsIcon, FolderIcon, LockIcon, UploadIcon } from '../skills/SkillIcons.tsx'
import type { SessionUiStore, TemplateSlotDraft } from '../store/session-ui.ts'
import type { ModelingClientTransport } from '../transport/client.ts'
import { slotTitle, templateTitle } from './template-copy.ts'

type SessionId = InputTriggerPick['session']['sessionId']
type Translate = PropsLocale<'modeling'>['t']
type Slot = PromptTemplateSpec['userSlots'][number]
type Value = TemplateCompileDraft['slots'][string]
type Failure = 'scenarioLoadError' | 'scenarioUploadError' | 'scenarioCompileError' | 'scenarioDraftChanged'
type Action = 'preview' | 'submit' | 'upload'
type Dock = PropsRuntime<'conversation.input.dock'>
type Summary = SessionListState['byId'][SessionId]
type SessionList = {
  readonly subscribe: (listener: () => void) => () => void
  readonly getSnapshot: () => { readonly byId: Readonly<Record<SessionId, Pick<Summary, 'cwd'>>> }
}

/** Only the dock fields the template and quote actions consume. */
export interface ScenarioSlotBarProps extends PropsLocale<'modeling'> {
  readonly session: Pick<Dock['session'], 'subagent' | 'removed'>
  readonly input: Pick<Dock['input'], 'phase' | 'draft'>
  readonly inputActions: Pick<Dock['inputActions'], 'captureInsertion' | 'insertText' | 'submit'>
  readonly addressedSessionId: SessionId
  readonly transport: ModelingClientTransport
  readonly store: SessionUiStore
  readonly sessionList: SessionList
  readonly pluginSignal: AbortSignal
}

interface ScenarioTemplateFormProps extends Omit<ScenarioSlotBarProps, 'sessionList'> {
  readonly draft: TemplateSlotDraft
  readonly workspaceRoot: string
}

function defaultValue(slot: Slot, context: TemplateAutoContext): string | undefined {
  switch (slot.key) {
    case 'sourceDoc': return context.sourceDoc
    case 'mineruMd': return context.mineruMd
    case 'repoUrl': return context.graphdbConfig?.repoUrl ?? DEFAULT_GRAPHDB_URL
    case 'repoId': return context.graphdbConfig?.repoId
    case 'outputTtlPath': return slot.placeholder
    default: return undefined
  }
}

// The target Harness exposes insertQuote ahead of the published declaration.
function supportsQuote(actions: object): actions is { insertQuote: (text: string) => boolean } {
  return 'insertQuote' in actions && typeof actions.insertQuote === 'function'
}

function isFilled(value: Value | undefined): boolean {
  return value === true || (typeof value === 'string' && value.trim() !== '') || (Array.isArray(value) && value.length > 0)
}

function errorText(error: unknown, fallback: Failure, t: Translate): string {
  if (!(error instanceof Error)) return t(fallback)
  if ('code' in error && error.code === MODELING_ERROR_CODES.EXPLICIT_AUTH_REQUIRED) return t('scenarioConfirm')
  return t(fallback) + ' ' + error.message
}

interface ScenarioFieldProps {
  readonly slot: Slot
  readonly label: string
  readonly value: Value | undefined
  readonly context: TemplateAutoContext
  readonly disabled: boolean
  readonly t: Translate
  readonly onChange: (value: Value) => void
  readonly onUpload: (file: File) => void
}

function ScenarioField({ slot, label, value, context, disabled, t, onChange, onUpload }: ScenarioFieldProps): ReactNode {
  const id = useId()
  const text = typeof value === 'string' ? value : ''
  let field: ReactNode
  if (slot.type === 'feature-select' || slot.type === 'multi-feature') {
    const choices = new Map(context.features.flatMap((feature) => {
      const path = slot.key === 'featureDir' ? feature.directory : feature.markdown
      return path === undefined ? [] : [[path, feature.label] as const]
    }))
    const multiple = slot.type === 'multi-feature'
    const selected = multiple && Array.isArray(value) ? value.filter((part): part is string => typeof part === 'string') : []
    field = <select id={id} multiple={multiple} disabled={disabled || choices.size === 0} required={slot.required}
      value={multiple ? selected : text} size={multiple ? Math.max(2, Math.min(4, choices.size)) : undefined}
      onChange={(event) => {
        onChange(multiple ? Array.from(event.currentTarget.selectedOptions, option => option.value) : event.currentTarget.value)
      }}>
      {multiple ? null : <option value="">{t('scenarioChoose')}</option>}
      {[...choices].map(([path, name]) => <option key={path} value={path}>{name}</option>)}
    </select>
  } else if (slot.type === 'file-select') {
    const files = context.files.filter(file => slot.fileFormats?.includes(file.format) !== false)
    field = <select id={id} value={text} title={text !== '' ? text : undefined} disabled={disabled} required={slot.required}
      onChange={(event) => { onChange(event.currentTarget.value) }}>
      <option value="">{t('scenarioChoose')}</option>
      {text !== '' && !files.some(file => file.path === text)
        ? <option value={text}>{text.split('/').at(-1)}</option> : null}
      {files.map(file => <option key={file.path} value={file.path}>{file.path}</option>)}
    </select>
  } else {
    field = <input id={id} value={text} disabled={disabled} required={slot.required} placeholder={slot.placeholder}
      type={slot.key === 'repoUrl' ? 'url' : 'text'} onChange={(event) => { onChange(event.currentTarget.value) }} />
  }
  return <div className="modeling-scenario-field">
    <label htmlFor={id} className="modeling-scenario-label">
      <span>{label}</span>
      {slot.required ? <span className="modeling-scenario-required" aria-hidden="true">*</span> : null}
    </label>
    {slot.type === 'file-select' ? (
      <div className="modeling-scenario-file-control">
        {field}
        <label className="modeling-scenario-upload-btn" data-disabled={disabled}>
          <UploadIcon size={13} />
          <span>{t('scenarioPickFile')}</span>
          <input type="file" className="modeling-sr-only" disabled={disabled} aria-label={label + ' · ' + t('scenarioPickFile')}
            accept={slot.fileFormats?.map(format => '.' + format).join(',') ?? '.docx,.pdf,.md,.ttl'}
            onChange={(event) => {
              const input = event.currentTarget
              const file = input.files?.[0]
              input.value = ''
              if (file !== undefined) onUpload(file)
            }} />
        </label>
      </div>
    ) : field}
  </div>
}

function suggestedSlots(draft: TemplateSlotDraft, context: TemplateAutoContext | undefined) {
  const { slots, template } = draft
  if (context === undefined) return slots
  const defaults = template.userSlots.flatMap((slot) => {
    if (Object.hasOwn(slots, slot.key)) return []
    const value = defaultValue(slot, context)
    return value === undefined ? [] : [[slot.key, value] as const]
  })
  return { ...Object.fromEntries(defaults), ...slots }
}

function ScenarioTemplateForm({
  addressedSessionId, draft, input, inputActions, pluginSignal, session, store, t, transport, workspaceRoot,
}: ScenarioTemplateFormProps): ReactNode {
  const [context, setContext] = useState<TemplateAutoContext>()
  const [loadError, setLoadError] = useState('')
  const [actionError, setActionError] = useState('')
  const [action, setAction] = useState<Action>()
  const [preview, setPreview] = useState<{ readonly draft: TemplateSlotDraft; readonly prompt: string }>()
  const request = useRef<AbortController | undefined>(undefined)
  const { template } = draft

  useEffect(() => {
    const controller = new AbortController()
    const signal = AbortSignal.any([controller.signal, pluginSignal])
    void transport.call('modeling.templates.resolveAutoContext', { workspaceRoot, sessionId: addressedSessionId }, signal)
      .then((result) => {
        if (signal.aborted) return
        if (result.ok) setContext(result.value)
        else setLoadError(t('scenarioLoadError') + ' ' + result.error.message)
      })
      .catch((error: unknown) => {
        if (!signal.aborted) setLoadError(errorText(error, 'scenarioLoadError', t))
      })
    return () => {
      controller.abort()
      request.current?.abort()
    }
  }, [addressedSessionId, pluginSignal, transport, workspaceRoot, t])

  const slots = suggestedSlots(draft, context)
  const authorization = template.requiresExplicitAuth
  const isRoot = session.subagent === null
  const repoUrlSlot = template.userSlots.find(slot => slot.key === 'repoUrl')
  const repoIdSlot = template.userSlots.find(slot => slot.key === 'repoId')
  const hasGraphPicker = repoUrlSlot !== undefined && repoIdSlot !== undefined
  const repoUrl = typeof slots.repoUrl === 'string' ? slots.repoUrl : ''
  const repoId = typeof slots.repoId === 'string' ? slots.repoId : ''
  const repoValid = isValidGraphdbUrl(repoUrl) && isValidGraphdbRepoId(repoId)
  const graphSlotReady = !hasGraphPicker
    || (((!repoUrlSlot.required && repoUrl.trim() === '') || isValidGraphdbUrl(repoUrl))
      && ((!repoIdSlot.required && repoId.trim() === '') || isValidGraphdbRepoId(repoId)))
  const isAuthorized = authorization === undefined || (repoValid && isRoot && slots.explicitAuth === true)
  const allFilled = template.userSlots.every(slot => !slot.required || isFilled(slots[slot.key]))
  const enabled = context !== undefined && action === undefined && allFilled && graphSlotReady && isAuthorized && input.phase === 'plain'
  const showDrift = context !== undefined && ['model-ontology-infer', 'model-relations-query'].includes(template.templateId)
    && (context.graphdbStatus === 'stale' || (repoId !== '' && repoId !== context.graphdbConfig?.repoId)
      || (repoUrl !== '' && normalizeGraphdbUrlText(repoUrl) !== normalizeGraphdbUrlText(context.graphdbConfig?.repoUrl ?? ''))
      || (context.graphdbStatus === 'never-synced' && context.files.some(file => file.format === 'ttl')))
  const revealed = preview?.draft === draft ? preview.prompt : undefined
  const regularSlots = template.userSlots.filter(slot =>
    slot.type !== 'auth-confirm' && (!hasGraphPicker || (slot.key !== 'repoUrl' && slot.key !== 'repoId')))

  function run(kind: Action, failure: Failure, operation: (signal: AbortSignal) => Promise<void>): void {
    if (request.current !== undefined) return
    const controller = new AbortController()
    const signal = AbortSignal.any([controller.signal, pluginSignal])
    request.current = controller
    setAction(kind)
    setActionError('')
    void operation(signal).finally(() => {
      if (request.current === controller) request.current = undefined
      if (!signal.aborted) setAction(undefined)
    }).catch((error: unknown) => {
      if (!signal.aborted) setActionError(errorText(error, failure, t))
    })
  }

  function compile(kind: 'preview' | 'submit'): void {
    if (!enabled) return
    const compileDraft = { templateId: template.templateId, workspaceRoot, slots }
    const original = inputActions.captureInsertion()
    run(kind, 'scenarioCompileError', async (signal) => {
      const result = kind === 'preview'
        ? await transport.call('modeling.templates.compilePreview', compileDraft, signal)
        : await transport.call('modeling.templates.compileAndPreparePrompt', { sessionId: addressedSessionId, draft: compileDraft }, signal)
      if (signal.aborted || store.get(addressedSessionId) !== draft) return
      if (!result.ok) throw Object.assign(new Error(result.error.message), { code: result.error.code })
      if (kind === 'preview') {
        setPreview({ draft, prompt: result.value.prompt })
        return
      }
      const additional = input.draft.trim() === '' ? '' : '\n\n' + t('scenarioAdditional') + '\n'
      if (!inputActions.insertText(result.value.prompt + additional, { start: 0, end: 0, draftRev: original.draftRev })) {
        setActionError(t('scenarioDraftChanged'))
        return
      }
      inputActions.submit()
      store.closeDraft(addressedSessionId)
    })
  }

  function upload(slot: Slot, file: File): void {
    run('upload', 'scenarioUploadError', async (signal) => {
      const query = new URLSearchParams({
        sessionId: addressedSessionId, workspaceRoot, templateId: template.templateId, slotKey: slot.key, filename: file.name,
      })
      const result = await transport.uploadStream('/api/modeling/upload/template-input', file, { query, signal })
      if (signal.aborted || store.get(addressedSessionId) !== draft) return
      if (!result.ok) throw new Error(result.error.message)
      store.setSlot(addressedSessionId, slot.key, result.value.path)
    })
  }

  return <section className="modeling-scenario" aria-label={t('scenarioSection')}>
    <header className="modeling-scenario-header">
      <div className="modeling-scenario-title">
        <strong>{templateTitle(template, t)}</strong>
        <code className="modeling-scenario-slash">{'/' + template.slashName}</code>
      </div>
      <button type="button" className="modeling-scenario-close" aria-label={t('close')}
        onClick={() => { store.closeDraft(addressedSessionId) }}>
        <CloseIcon size={15} />
      </button>
    </header>
    {context === undefined ? (
      <div className="modeling-scenario-body">
        {loadError ? (
          <p className="modeling-scenario-alert" role="alert"><AlertIcon size={14} /><span>{loadError}</span></p>
        ) : (
          <p className="modeling-scenario-status" role="status">
            <span className="modeling-status-dot" aria-hidden="true" />
            <span>{t('scenarioLoading')}</span>
          </p>
        )}
      </div>
    ) : <div className="modeling-scenario-body">
      <div className="modeling-scenario-context">
        <span className="modeling-badge" title={context.workspaceRoot}>
          <FolderIcon size={12} />
          <span>{t('scenarioWorkspace')} · {context.workspaceName}</span>
        </span>
        <span className="modeling-badge"
          data-tone={context.chunksStatus === 'ready' ? 'safe' : context.chunksStatus === 'invalid' ? 'danger' : undefined}>
          {context.chunksStatus === 'ready' ? 'chunks.json · ' + String(context.featureCount) + ' ' + t('scenarioFeatureCount')
            : t(context.chunksStatus === 'invalid' ? 'scenarioChunksInvalid' : 'scenarioChunksMissing')}
        </span>
        {template.autoContextBindings.includes('graphdb-config') ? (
          <span className="modeling-badge"
            data-tone={context.graphdbStatus === 'synced' ? 'safe' : context.graphdbStatus === 'stale' ? 'warn' : undefined}>
            GraphDB · {t(context.graphdbStatus)}
          </span>
        ) : null}
      </div>
      {showDrift ? <p className="modeling-scenario-warning" role="status"><AlertIcon size={14} /><span>{t('scenarioDrift')}</span></p> : null}
      {regularSlots.length === 0 ? null : (
        <div className="modeling-scenario-fields">
          {regularSlots.map(slot => <ScenarioField key={slot.key}
            slot={slot} value={slots[slot.key]} label={slotTitle(template, slot, t)} context={context} disabled={action !== undefined} t={t}
            onChange={(value) => { store.setSlot(addressedSessionId, slot.key, value) }} onUpload={(file) => { upload(slot, file) }} />)}
        </div>
      )}
      {!hasGraphPicker ? null : (
        <GraphdbDestinationPicker
          repoUrl={repoUrl}
          repoId={repoId}
          transport={transport}
          t={t}
          disabled={action !== undefined}
          requiredUrl={repoUrlSlot.required}
          requiredRepo={repoIdSlot.required}
          pluginSignal={pluginSignal}
          onRepoUrlChange={(value) => { store.setSlot(addressedSessionId, 'repoUrl', value) }}
          onRepoIdChange={(value) => { store.setSlot(addressedSessionId, 'repoId', value) }}
        />
      )}
      {authorization === undefined ? null : <fieldset className="modeling-scenario-auth">
        <legend><LockIcon size={13} /><span>{t('scenarioAuthScope')}</span></legend>
        <div className="modeling-scenario-auth-meta">
          <span>{t('scenarioRepoUrl')} · <code className="modeling-code-pill">{repoUrl || '—'}</code></span>
          <span>{t('scenarioRepoId')} · <code className="modeling-code-pill">{repoId || '—'}</code></span>
        </div>
        <div className="modeling-scenario-auth-ops">
          <span className="modeling-scenario-auth-row">
            <span className="modeling-scenario-auth-key">{t('scenarioAllowed')}</span>
            {authorization.operations.map(op => <span key={op} className="modeling-badge" data-tone="safe">{t(op)}</span>)}
          </span>
          <span className="modeling-scenario-auth-row">
            <span className="modeling-scenario-auth-key">{t('scenarioForbidden')}</span>
            {authorization.forbiddenByDefault.map(op => <span key={op} className="modeling-badge" data-tone="danger">{t(op)}</span>)}
          </span>
        </div>
        {isRoot ? null : <p className="modeling-scenario-alert" role="alert"><AlertIcon size={14} /><span>{t('scenarioRootOnly')}</span></p>}
        <label className="modeling-checkbox-label">
          <input type="checkbox" checked={slots.explicitAuth === true} disabled={action !== undefined || !repoValid || !isRoot}
            onChange={(event) => { store.setSlot(addressedSessionId, 'explicitAuth', event.currentTarget.checked) }} />
          <span>{t('scenarioConfirm')}</span>
        </label>
      </fieldset>}
      {actionError !== '' ? <p className="modeling-scenario-alert" role="alert"><AlertIcon size={14} /><span>{actionError}</span></p> : null}
      {revealed === undefined ? null : <pre tabIndex={0} className="modeling-scenario-preview">{revealed}</pre>}
    </div>}
    {context === undefined ? null : (
      <div className="modeling-scenario-actions">
        <button type="button" className="modeling-scenario-button" disabled={!enabled}
          aria-expanded={revealed !== undefined} onClick={() => { if (revealed === undefined) compile('preview'); else setPreview(undefined) }}>
          <DetailsIcon size={13} />
          <span>{t(revealed === undefined ? 'scenarioPreview' : 'scenarioHidePreview')}</span>
        </button>
        {action === undefined ? null : (
          <span className="modeling-scenario-progress" role="status">
            <span className="modeling-status-dot" aria-hidden="true" />
            <span>{t(action === 'upload' ? 'scenarioUploading' : 'scenarioCompiling')}</span>
          </span>
        )}
        <button type="button" className="modeling-scenario-button modeling-scenario-send" disabled={!enabled}
          onClick={() => { compile('submit') }}>{t('scenarioSend')}</button>
      </div>
    )}
  </section>
}

/**
 * Mounts the slot form only when this Session has an active template.
 * @param props - exact dock owner and injected Session services.
 * @returns the current Session's template form or nothing.
 */
export function ScenarioSlotBar({ sessionList, ...props }: ScenarioSlotBarProps): ReactNode {
  const { addressedSessionId, session, store, t } = props
  const draft = useSyncExternalStore(
    listener => store.subscribe(addressedSessionId, listener),
    () => store.get(addressedSessionId),
  )
  const workspace = useSyncExternalStore(sessionList.subscribe, () => sessionList.getSnapshot().byId[addressedSessionId]?.cwd)
  const pending = useSyncExternalStore(
    listener => store.subscribe(addressedSessionId, listener),
    () => store.pending(addressedSessionId),
  )
  const { inputActions } = props
  useEffect(() => {
    if (!pending?.quote || store.pending(addressedSessionId) !== pending || session.removed) return
    if (supportsQuote(inputActions) && inputActions.insertQuote(pending.quote)) {
      store.dismiss(addressedSessionId)
    }
  }, [pending, inputActions, addressedSessionId, store, session.removed])
  if (session.removed) return null
  const hint = pending && <div role="status" className="modeling-selection-hint">
    <span className="modeling-selection-hint-text">
      <DetailsIcon size={14} />
      <span>{pending.quote ? t('selectionRetry') : t('selectionPick') + ' /' + (pending.template ?? '')}</span>
    </span>
    <span className="modeling-selection-hint-actions">
      {pending.quote && <button type="button" onClick={() => { store.stage(addressedSessionId, { ...pending }) }}>{t('selectionAgain')}</button>}
      <button type="button" onClick={() => { store.dismiss(addressedSessionId) }}>{t('close')}</button>
    </span>
  </div>
  if (draft === undefined) return hint ?? null
  if (workspace === undefined || workspace === '') {
    return <section className="modeling-scenario modeling-scenario-notice" aria-label={t('scenarioSection')}>
      <p className="modeling-scenario-status" role="status">
        <FolderIcon size={14} />
        <span>{t('scenarioNoWorkspace')}</span>
      </p>
      <button type="button" className="modeling-scenario-close" aria-label={t('close')}
        onClick={() => { store.closeDraft(addressedSessionId) }}>
        <CloseIcon size={15} />
      </button>
    </section>
  }
  return <>{hint}<ScenarioTemplateForm key={String(draft.generation) + ':' + workspace} {...props} workspaceRoot={workspace} draft={draft} /></>
}
