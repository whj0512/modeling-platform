/** Read-only evidence drawer, with navigation scoped to the owning workspace session. */
import { Button } from '@deepseek-ai/dsh-client-ui-primitives'
import { fileAddressFor } from '@deepseek-ai/dsh-util-workspace-path'
import { REQUIREMENT_ONTOLOGY_NS } from '@modeling/dsh-modeling-protocol'
import type { G6Node } from '@modeling/dsh-modeling-protocol'
import { CloseIcon, ExternalDocIcon, QuoteIcon, SparkCheckIcon } from './GraphIcons.tsx'
import type { Element, GraphdbRelationshipPanelProps } from './types.ts'

type G6PropertiesPanelProps = Pick<GraphdbRelationshipPanelProps,
  't' | 'sessionId' | 'openResource' | 'onJumpToRequirement' | 'onQuoteElement' | 'onTriggerAction'> & {
    readonly element: Element
    readonly nodes: readonly G6Node[]
    readonly locate: (id: string) => void
    readonly close: () => void
  }

/** @param props - selected statement or RDF resource. @returns property and provenance detail. */
export function G6PropertiesPanel(props: G6PropertiesPanelProps) {
  const { element, t, onQuoteElement, onTriggerAction } = props
  const node = element.type === 'circle' ? element : undefined
  const source = node?.data.sourcePath
  const requirement = node && (node.data.type === 'Requirement' || node.data.rdfTypes.includes(REQUIREMENT_ONTOLOGY_NS + 'Requirement'))
  function endpoint(id: string) {
    return <Button size="sm" variant="ghost" className="modeling-g6-endpoint-btn" onClick={() => { props.locate(id) }}>
      {props.nodes.find(value => value.id === id)?.data.label ?? id}
    </Button>
  }
  return <aside className="modeling-g6-drawer" aria-label={t('graphProperties')}>
    <header className="modeling-g6-drawer-head">
      <div className="modeling-g6-drawer-title">
        <strong>{element.type === 'circle' ? element.data.label : element.data.relationType}</strong>
        {node ? <span className="modeling-g6-kind-pill">{node.data.type}</span>
          : <span data-origin={element.data.origin}>{t(element.data.origin)}</span>}
      </div>
      <Button variant="ghost" size="sm" onClick={props.close}>
        <CloseIcon size={13} />
        <span>{t('close')}</span>
      </Button>
    </header>
    <div className="modeling-g6-drawer-body">
      {node && <dl className="modeling-g6-props">
        <div className="modeling-g6-prop-row">
          <dt>{t('graphName')}</dt>
          <dd>{node.data.name ?? node.data.label}</dd>
        </div>
        <div className="modeling-g6-prop-row">
          <dt>{t('graphIdentifier')}</dt>
          <dd>{node.data.identifier ? <code className="modeling-g6-code">{node.data.identifier}</code> : '—'}</dd>
        </div>
        <div className="modeling-g6-prop-row">
          <dt>{t('graphType')}</dt>
          <dd>{node.data.type}</dd>
        </div>
        <div className="modeling-g6-prop-row">
          <dt>{t('graphIri')}</dt>
          <dd><code className="modeling-g6-code">{node.data.iri}</code></dd>
        </div>
        {node.data.rdfTypes.map((type) => {
          const inferred = node.data.inferredTypes.includes(type)
          const origin = node.data.explicitTypes.includes(type) ? inferred ? 'both' : 'explicit' : 'inferred'
          return <dd className="modeling-g6-type-row" key={type}>
            <span data-origin={origin}>{t(origin)}</span>
            <code className="modeling-g6-code">{type}</code>
          </dd>
        })}
        {node.data.description && <div className="modeling-g6-prop-row">
          <dt>{t('graphDescription')}</dt>
          <dd>{node.data.description}</dd>
        </div>}
        {Object.entries(node.data.properties).map(([key, values]) => <div className="modeling-g6-prop-group" key={key}>
          <dt>{key}</dt>
          {values.map((value, i) => <dd key={String(i)} title={value.predicateIri}>
            {value.value}{value.language && ' @' + value.language}
          </dd>)}
        </div>)}
      </dl>}
      {element.type === 'line' && <dl className="modeling-g6-props">
        <div className="modeling-g6-prop-row">
          <dt>{t('graphRelation')}</dt>
          <dd>{element.data.relationType}</dd>
        </div>
        <div className="modeling-g6-prop-row">
          <dt>{t('graphPredicate')}</dt>
          <dd><code className="modeling-g6-code">{element.data.predicateIri}</code></dd>
        </div>
        <div className="modeling-g6-prop-row">
          <dt>{t('graphOrigin')}</dt>
          <dd><span data-origin={element.data.origin}>{t(element.data.origin)}</span></dd>
        </div>
        <div className="modeling-g6-prop-row">
          <dt>{t('graphFrom')}</dt>
          <dd>{endpoint(element.source)}</dd>
        </div>
        <div className="modeling-g6-prop-row">
          <dt>{t('graphTo')}</dt>
          <dd>{endpoint(element.target)}</dd>
        </div>
      </dl>}
    </div>
    <div className="modeling-g6-actions">
      {requirement && <Button size="sm" variant="primary" onClick={() => { props.onJumpToRequirement(node) }}>
        <ExternalDocIcon size={13} />
        <span>{t('graphJump')}</span>
      </Button>}
      {source && /\.md$/i.test(source) && <Button size="sm" variant="outline" onClick={() => {
        props.openResource(fileAddressFor(props.sessionId, undefined, source))
      }}>
        <ExternalDocIcon size={13} />
        <span>{t('graphSource')}</span>
      </Button>}
      {onQuoteElement && <Button size="sm" variant="outline" onClick={() => { onQuoteElement(element) }}>
        <QuoteIcon size={13} />
        <span>{t('dslQuote')}</span>
      </Button>}
      {onTriggerAction && <Button size="sm" variant="outline" onClick={() => {
        onTriggerAction(element, element.type === 'circle' ? element : props.nodes.find(item => item.id === element.source))
      }}>
        <SparkCheckIcon size={13} />
        <span>{t('graphCheck')}</span>
      </Button>}
    </div>
  </aside>
}
