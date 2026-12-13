/** Edits the selected stage, edge or exposed contract using protocol field schemas. */
import { graphdbOperationSchema, jsonObjectSchema, snapshotTriggerSchema, workflowNodeSchema } from '@modeling/dsh-modeling-protocol'
import type { GateEvaluationRule, GraphdbOperation, SkillIoContract, WorkflowDefinition, WorkflowEdge, WorkflowNode } from '@modeling/dsh-modeling-protocol'
import { useState } from 'react'
import type { ReactNode } from 'react'

import { DEFAULT_GRAPHDB_URL, GraphdbDestinationPicker } from '../graphdb/GraphdbDestinationPicker.tsx'
import { AlertIcon, ChevronIcon } from '../skills/SkillIcons.tsx'
import type { ModelingClientTransport } from '../transport/client.ts'
import type { Locale } from '../workflow-copy.ts'
import { edgeCompatibility, edgeId } from './graph.ts'

type InspectorProps = {
  readonly graph: WorkflowDefinition
  readonly node: WorkflowNode | undefined
  readonly edge: WorkflowEdge | undefined
  readonly releases: readonly WorkflowDefinition[]
  readonly evaluators: readonly string[]
  readonly t: Locale
  readonly contract: (id: string) => SkillIoContract
  readonly onNode: (node: WorkflowNode) => void
  readonly onEdge: (edge: WorkflowEdge) => void
  readonly onContract: (contract: SkillIoContract) => void
  readonly onConnect: (from: string, to: string) => void
  readonly onRemove: () => void
  readonly transport?: ModelingClientTransport
  readonly pluginSignal?: AbortSignal
}
type FieldProps = { readonly label: string; readonly value: string; readonly onChange: (value: string) => void }

const kindLabels = {
  skill: 'studioSkill', subworkflow: 'studioSubworkflow', foreach: 'studioForEach', gate: 'studioGate',
  loop: 'studioLoop', hitl: 'studioHitl', merge: 'studioMerge',
} as const
const kindTones = {
  skill: 'accent', subworkflow: 'accent', foreach: 'collab', loop: 'collab', gate: 'safe', hitl: 'warn', merge: undefined,
} as const

function TextField({ label, value, onChange }: FieldProps) {
  return <label>{label}<input value={value} onChange={(event) => { onChange(event.target.value) }} /></label>
}

function IntegerField({ label, value, min, onChange }: {
  readonly label: string
  readonly value: number | undefined
  readonly min: number
  readonly onChange: (value: number | undefined) => void
}) {
  return <label>{label}<input type="number" min={min} value={value ?? ''} onChange={(event) => {
    const raw = event.target.value
    const number = Number(raw)
    if (raw === '') onChange(undefined)
    else if (Number.isSafeInteger(number) && number >= min) onChange(number)
  }} /></label>
}

function TextEdit({ label, value, onCommit, t }: Omit<FieldProps, 'onChange'> & {
  readonly onCommit: (value: string) => boolean
  readonly t: Locale
}) {
  const [text, setText] = useState<string>()
  const [bad, setBad] = useState(false)
  return <label>{label}<textarea value={text ?? value} aria-invalid={bad} onChange={(event) => {
    const input = event.target.value
    setText(input)
    setBad(!onCommit(input))
  }} />{bad && <small className="modeling-studio-invalid" role="alert">{t('studioInvalid')}</small>}</label>
}

function fields(value: string): readonly string[] {
  return [...new Set(value.split('\n').map(line => line.trim()).filter(Boolean))]
}

function jsonEdit(raw: string, commit: (value: SkillIoContract['params']) => void): boolean {
  try {
    const data = jsonObjectSchema.safeParse(JSON.parse(raw === '' ? '{}' : raw))
    if (!data.success) return false
    commit(data.data)
    return true
  } catch (_error) {
    return false
  }
}

function ruleForm(rule: GateEvaluationRule, evaluators: readonly string[], t: Locale, set: (rule: GateEvaluationRule) => void) {
  return <>
    <label>{t('studioKind')}<select value={rule.kind} onChange={(event) => {
      const kind = event.target.value
      if (kind === 'json-expr') set({ kind, artifactRelPath: 'result.json', expr: 'passed == true' })
      if (kind === 'exit-code') set({ kind, expectedExitCode: 0 })
      if (kind === 'custom-evaluator') set({ kind, evaluatorId: evaluators[0] ?? 'unassigned' })
    }}>
      <option value="json-expr">{t('studioJson')}</option><option value="exit-code">{t('studioExit')}</option>
      <option value="custom-evaluator">{t('studioEvaluator')}</option>
    </select></label>
    {rule.kind === 'json-expr' && <>
      <TextField label={t('studioPath')} value={rule.artifactRelPath} onChange={(raw) => { set({ ...rule, artifactRelPath: raw }) }} />
      <label>{t('studioExpression')}<textarea value={rule.expr} onChange={(event) => { set({ ...rule, expr: event.target.value }) }} /></label>
    </>}
    {rule.kind === 'exit-code' && <IntegerField label={t('studioExit')} min={-2147483648} value={rule.expectedExitCode}
      onChange={(value) => { set({ ...rule, expectedExitCode: value ?? 0 }) }} />}
    {rule.kind === 'custom-evaluator' && <label>{t('studioEvaluator')}<select value={rule.evaluatorId} onChange={(event) => {
      set({ ...rule, evaluatorId: event.target.value })
    }}>{!evaluators.includes(rule.evaluatorId) && <option>{rule.evaluatorId}</option>}
      {evaluators.map(id => <option key={id}>{id}</option>)}
    </select></label>}
  </>
}

function nodeSelect(label: string, value: string, nodes: readonly WorkflowNode[], t: Locale, onChange: (id: string) => void) {
  return <label>{label}<select value={value} onChange={(event) => { onChange(event.target.value) }}>
    {nodes.every(node => node.nodeId !== value) && <option value={value}>{t('studioUnknown')}</option>}
    {nodes.map(node => <option key={node.nodeId} value={node.nodeId}>{node.label}</option>)}
  </select></label>
}

function referenceFields(node: Extract<WorkflowNode, { kind: 'subworkflow' }>, releases: readonly WorkflowDefinition[],
  latest: WorkflowDefinition | undefined, t: Locale, set: InspectorProps['onNode']) {
  const reference = node.reference
  const selected = reference.kind === 'pinned' ? releases.find(graph => graph.version === reference.version) : latest
  const expected = reference.kind === 'follow-latest' ? reference.expectedContract : undefined
  const pin = (version: string) => { set({ ...node, reference: { kind: 'pinned', workflowId: reference.workflowId, version } }) }
  return <>
    <label>{t('studioKind')}<select value={reference.kind} onChange={(event) => {
      if (event.target.value === 'pinned') pin(selected?.version ?? releases[0]?.version ?? '1.0.0')
      else set({ ...node, reference: { kind: 'follow-latest', workflowId: reference.workflowId,
        ...(selected === undefined ? {} : { expectedContract: selected.exposedContract }) } })
    }}><option value="pinned">{t('studioPinned')}</option><option value="follow-latest">{t('studioFollow')}</option></select></label>
    {reference.kind === 'pinned' && <label>{t('studioVersion')}<select value={reference.version} onChange={(event) => { pin(event.target.value) }}>
      {!releases.some(value => value.version === reference.version) && <option>{reference.version}</option>}
      {releases.map(value => <option key={value.version}>{value.version}</option>)}</select></label>}
    {reference.kind === 'follow-latest' && latest !== undefined && <>
      <p className="modeling-studio-inspector-hint">{t('studioLatest')} · {latest.version}</p>
      {expected !== undefined && <>
        <details className="modeling-studio-contract-diff">
          <summary><ChevronIcon size={12} className="modeling-summary-chevron" /><span>{t('studioImpact')}</span></summary>
          <div className="modeling-studio-inspector-fields">
            <pre>{JSON.stringify(expected, null, 2)}</pre>
            <pre>{JSON.stringify(latest.exposedContract, null, 2)}</pre>
          </div>
        </details>
        <button type="button" onClick={() => { set({ ...node, reference: { ...reference, expectedContract: latest.exposedContract } }) }}>
          {t('studioUseLatest')}
        </button>
        <label>{t('studioPin')}<select value="" onChange={(event) => { if (event.target.value) pin(event.target.value) }}>
          <option value="">—</option>{releases.map(value => <option key={value.version}>{value.version}</option>)}</select></label>
      </>}
    </>}
  </>
}

function operations(label: string, value: readonly GraphdbOperation[], set: (next: readonly GraphdbOperation[]) => void) {
  return <fieldset><legend>{label}</legend>{graphdbOperationSchema.options.map(operation =>
    <label className="modeling-studio-check" key={operation}><input type="checkbox" checked={value.includes(operation)}
      onChange={(event) => { set(event.target.checked ? [...value, operation] : value.filter(item => item !== operation)) }} />
    {operation}</label>)}</fieldset>
}

function hitlFields(
  node: Extract<WorkflowNode, { kind: 'hitl' }>,
  t: Locale,
  set: InspectorProps['onNode'],
  transport?: ModelingClientTransport,
  pluginSignal?: AbortSignal,
) {
  const request = node.request
  return <>
    <label>{t('studioKind')}<select value={request.kind} onChange={(event) => {
      if (event.target.value === 'confirm') set({ ...node, request: { kind: 'confirm', summary: node.label } })
      else set({ ...node, useProjectGraphdb: true, request: { kind: 'graphdb-auth', scope: {
        repoUrl: DEFAULT_GRAPHDB_URL, repoId: 'requirement', allowedOps: ['append-abox'],
        forbiddenOps: ['clear-repo', 'overwrite-schema', 'run-inference'],
      } } })
    }}><option value="confirm">{t('studioConfirm')}</option><option value="graphdb-auth">{t('studioAuthorize')}</option></select></label>
    {request.kind === 'confirm' ? <>
      <TextField label={t('studioSummary')} value={request.summary} onChange={(summary) => { set({ ...node, request: { ...request, summary } }) }} />
      <TextField label={t('studioPath')} value={request.artifactPath ?? ''} onChange={(path) => {
        const { artifactPath: _removed, ...other } = request
        set({ ...node, request: { ...other, ...(path === '' ? {} : { artifactPath: path }) } })
      }} />
    </> : <>
      <label className="modeling-studio-check"><input type="checkbox" checked={node.useProjectGraphdb === true}
        onChange={(event) => { set({ ...node, useProjectGraphdb: event.target.checked }) }} />{t('studioProjectRepo')}</label>
      {node.useProjectGraphdb !== true && (transport !== undefined ? (
        <GraphdbDestinationPicker
          repoUrl={request.scope.repoUrl}
          repoId={request.scope.repoId}
          transport={transport}
          t={t}
          {...(pluginSignal === undefined ? {} : { pluginSignal })}
          onRepoUrlChange={(repoUrl) => {
            set({ ...node, request: { ...request, scope: { ...request.scope, repoUrl } } })
          }}
          onRepoIdChange={(repoId) => {
            set({ ...node, request: { ...request, scope: { ...request.scope, repoId } } })
          }}
        />
      ) : <>
        <TextField label={t('studioUrl')} value={request.scope.repoUrl} onChange={(repoUrl) => {
          set({ ...node, request: { ...request, scope: { ...request.scope, repoUrl } } })
        }} />
        <TextField label={t('studioRepo')} value={request.scope.repoId} onChange={(repoId) => {
          set({ ...node, request: { ...request, scope: { ...request.scope, repoId } } })
        }} />
      </>)}
      {operations(t('studioAllowed'), request.scope.allowedOps, (allowedOps) => {
        const forbiddenOps = request.scope.forbiddenOps.filter(op => !allowedOps.includes(op))
        set({ ...node, request: { ...request, scope: { ...request.scope, allowedOps, forbiddenOps } } })
      })}
      {operations(t('studioForbidden'), request.scope.forbiddenOps, (forbiddenOps) => {
        const allowedOps = request.scope.allowedOps.filter(op => !forbiddenOps.includes(op))
        set({ ...node, request: { ...request, scope: { ...request.scope, forbiddenOps, allowedOps } } })
      })}
    </>}
    <label className="modeling-studio-check"><input type="checkbox" checked={node.lockItemization === true}
      onChange={(event) => { set({ ...node, lockItemization: event.target.checked }) }} />{t('studioLock')}</label>
  </>
}

function stageFields(node: WorkflowNode, props: InspectorProps & { readonly latest: WorkflowDefinition | undefined }): ReactNode {
  const { graph, t, onNode: set, releases, latest, evaluators } = props
  const claimed = new Set(graph.nodes.flatMap(entry => (entry.kind === 'foreach' || entry.kind === 'loop') && entry.nodeId !== node.nodeId
    ? [entry.bodyNodeId] : []))
  const candidates = graph.nodes.filter(entry => !claimed.has(entry.nodeId)
    && (entry.kind === 'skill' || node.kind === 'foreach' && entry.kind === 'subworkflow'))
  switch (node.kind) {
    case 'skill': return <>
      <TextEdit key={node.nodeId} label={t('studioParams')} value={JSON.stringify(node.args ?? {}, null, 2)} t={t}
        onCommit={raw => jsonEdit(raw, (args) => { set({ ...node, args }) })} />
      {(['snapshotBefore', 'snapshotAfter'] as const).map(field => <label key={field}>{t(field === 'snapshotBefore' ? 'studioBefore' : 'studioAfter')}
        <select value={node[field] ?? ''} onChange={(event) => {
          const { [field]: _old, ...rest } = node
          const trigger = snapshotTriggerSchema.safeParse(event.target.value)
          set(trigger.success ? { ...rest, [field]: trigger.data } : rest)
        }}><option value="">—</option>{snapshotTriggerSchema.options.map(value => <option key={value}>{value}</option>)}</select>
      </label>)}
      <label className="modeling-studio-check"><input type="checkbox" checked={node.lockItemization === true}
        onChange={(event) => { set({ ...node, lockItemization: event.target.checked }) }} />{t('studioLock')}</label>
    </>
    case 'subworkflow': return referenceFields(node, releases, latest, t, set)
    case 'foreach': return <>
      {nodeSelect(t('studioBody'), node.bodyNodeId, candidates, t, (bodyNodeId) => { set({ ...node, bodyNodeId }) })}
      <TextField label={t('studioCollection')} value={node.itemsBinding} onChange={(itemsBinding) => { set({ ...node, itemsBinding }) }} />
      <IntegerField label={t('studioConcurrency')} min={1} value={node.concurrency} onChange={(concurrency) => {
        const { concurrency: _old, ...rest } = node
        set(concurrency === undefined ? rest : { ...rest, concurrency })
      }} />
      <label className="modeling-studio-check"><input type="checkbox" checked={node.mergeRelationDeltas === true}
        onChange={(event) => { set({ ...node, mergeRelationDeltas: event.target.checked }) }} />{t('studioInlineMerge')}</label>
    </>
    case 'loop': return <>
      {nodeSelect(t('studioBody'), node.bodyNodeId, candidates, t, (bodyNodeId) => { set({ ...node, bodyNodeId }) })}
      <IntegerField label={t('studioRetry')} min={0} value={node.maxRetries} onChange={(maxRetries) => {
        const { maxRetries: _old, ...rest } = node
        set(maxRetries === undefined ? rest : { ...rest, maxRetries })
      }} />
      {ruleForm(node.until, evaluators, t, (until) => { set({ ...node, until }) })}
    </>
    case 'gate': return ruleForm(node.rule, evaluators, t, (rule) => { set({ ...node, rule }) })
    case 'hitl': return hitlFields(node, t, set, props.transport, props.pluginSignal)
    case 'merge': return nodeSelect(t('studioBatch'), node.batchNodeId, graph.nodes.filter(entry => entry.kind === 'foreach'), t,
      (batchNodeId) => { set({ ...node, batchNodeId }) })
  }
}

function edgeFields(edge: WorkflowEdge, { contract, t, onEdge: set }: InspectorProps) {
  const { condition: _condition, ...unconditional } = edge
  const source = contract(edge.fromNodeId)
  const target = contract(edge.toNodeId)
  const tone = edgeCompatibility(source, target, edge.bindings).tone
  return <>
    <p className="modeling-studio-edge-banner" data-tone={tone}>
      {t(tone === 'compatible' ? 'studioCompatible' : tone === 'partial' ? 'studioPartial' : 'studioConflict')}
    </p>
    <label>{t('studioCondition')}<select value={edge.condition ?? ''} onChange={(event) => {
      const condition = event.target.value
      if (condition === '') set(unconditional)
      else if (condition === 'pass' || condition === 'block' || condition === 'loop' || condition === 'approve' || condition === 'reject') set({ ...edge, condition })
    }}>
      <option value="">{t('studioAlways')}</option>
      <option value={edge.condition === 'passed' ? 'passed' : 'pass'}>{t('studioPass')}</option>
      <option value={edge.condition === 'blocked' ? 'blocked' : 'block'}>{t('studioBlock')}</option>
      <option value="loop">{t('studioRepair')}</option><option value="approve">{t('studioApprove')}</option>
      <option value="reject">{t('studioReject')}</option>
    </select></label>
    <h4>{t('studioMapping')}</h4>
    {[...new Set([...target.inputs.map(input => input.replace(/\?$/, '')), ...Object.keys(target.params), ...Object.keys(edge.bindings ?? {})])].map(input =>
      <label key={input}>{input}<select value={edge.bindings?.[input] ?? ''} onChange={(event) => {
        const { [input]: _old, ...other } = edge.bindings ?? {}
        set({ ...edge, bindings: event.target.value === '' ? other : { ...other, [input]: event.target.value } })
      }}><option value="">—</option>
        {[...new Set([...source.outputs, ...Object.values(edge.bindings ?? {})])].map(output => <option key={output}>{output}</option>)}
      </select></label>)}
  </>
}

/**
 * @param props - selected graph stage or edge and editing callbacks.
 * @returns localized node and workflow inspector.
 */
export function NodeInspectorDrawer(props: InspectorProps & { readonly latest: WorkflowDefinition | undefined }) {
  const { graph, node, edge, t, onNode, onRemove, onContract, onConnect } = props
  const [connection, setConnection] = useState('')
  const owned = new Set(graph.nodes.flatMap(entry => entry.kind === 'foreach' || entry.kind === 'loop' ? [entry.bodyNodeId] : []))
  return <aside className="modeling-studio-inspector" aria-label={t('studioInspector')}>
    <div className="modeling-studio-inspector-head">
      <h3>{t('studioInspector')}</h3>
      {node !== undefined && <span className="modeling-badge" data-tone={kindTones[node.kind]}>{t(kindLabels[node.kind])}</span>}
    </div>
    {node !== undefined ? <div className="modeling-studio-inspector-fields">
      <TextField label={t('studioLabel')} value={node.label} onChange={(label) => { onNode({ ...node, label }) }} />
      {stageFields(node, props)}
      {!workflowNodeSchema.safeParse(node).success && <p className="modeling-studio-alert" role="alert">
        <AlertIcon size={14} /><span>{t('studioInvalid')}</span>
      </p>}
      <div className="modeling-studio-inspector-footer">
        {!owned.has(node.nodeId) && <>
          {nodeSelect(t('studioConnection'), connection,
            graph.nodes.filter(entry => entry.nodeId !== node.nodeId && !owned.has(entry.nodeId)), t, setConnection)}
          <button type="button" disabled={!graph.nodes.some(entry => entry.nodeId === connection && entry.nodeId !== node.nodeId && !owned.has(connection))}
            onClick={() => { onConnect(node.nodeId, connection); setConnection('') }}>{t('studioConnect')}</button>
        </>}
        <button type="button" className="modeling-studio-danger" onClick={onRemove}>{t('studioDeleteNode')}</button>
      </div>
    </div> : edge !== undefined ? <div key={edgeId(edge)} className="modeling-studio-inspector-fields">
      {edgeFields(edge, props)}
      <div className="modeling-studio-inspector-footer">
        <button type="button" className="modeling-studio-danger" onClick={onRemove}>{t('studioDeleteEdge')}</button>
      </div>
    </div> : <div className="modeling-studio-inspector-fields">
      <p className="modeling-studio-inspector-hint">{t('studioSelect')}</p>
      <h4>{t('studioEntry')}</h4>
      <small className="modeling-studio-inspector-hint">{t('studioContractHint')}</small>
      <TextEdit label={t('studioInputs')} value={graph.exposedContract.inputs.join('\n')} t={t} onCommit={(value) => {
        onContract({ ...graph.exposedContract, inputs: fields(value) }); return true
      }} />
      <TextEdit label={t('studioOutputs')} value={graph.exposedContract.outputs.join('\n')} t={t} onCommit={(value) => {
        onContract({ ...graph.exposedContract, outputs: fields(value) }); return true
      }} />
      <TextEdit label={t('studioParams')} value={JSON.stringify(graph.exposedContract.params, null, 2)} t={t}
        onCommit={value => jsonEdit(value, (params) => { onContract({ ...graph.exposedContract, params }) })} />
    </div>}
  </aside>
}
