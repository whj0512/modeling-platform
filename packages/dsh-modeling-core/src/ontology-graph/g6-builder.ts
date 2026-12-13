/** Shapes classified ontology statements and metadata into G6 data. */
import { createHash } from 'node:crypto'
import type { G6Edge, G6Node, g6PropertySchema } from '@modeling/dsh-modeling-protocol'
import type { z } from 'zod'

/** Metadata accumulated independently for each graph resource. */
export interface NodeMetadata {
  readonly explicit: Set<string>
  readonly inferred: Set<string>
  readonly properties: Map<string, z.infer<typeof g6PropertySchema>[]>
}

/** One RDF link observed in an explicit or implicit dataset, or both. */
export interface Statement {
  readonly source: string
  readonly predicate: string
  readonly target: string
  explicit: boolean
  inferred: boolean
}

const palette = ['#5B8FF9', '#61DDAA', '#65789B', '#F6BD16', '#7262FD', '#78D3F8', '#9661BC', '#F6903D'] as const
const strokes = { explicit: '#5B8FF9', inferred: '#F6903D', both: '#9661BC' }
const graphemes = new Intl.Segmenter()

/**
 * Extracts the display term of an RDF IRI.
 * @param iri - complete term.
 * @returns local term or the full IRI if no local term exists.
 */
export function localName(iri: string): string {
  return iri.split(/[#/]/).at(-1) || iri
}

/**
 * Identifies the shared statement across both datasets.
 * @param statement - statement whose subject, predicate and object form the key.
 * @returns SHA-256 of the separated RDF terms.
 */
export function statementKey(statement: Pick<Statement, 'source' | 'predicate' | 'target'>): string {
  return createHash('sha256').update([statement.source, statement.predicate, statement.target].join('\x1f')).digest('hex')
}

/**
 * Reads the statement's merged provenance classification.
 * @param statement - graph membership flags.
 * @returns exact provenance of the triple.
 */
export function statementOrigin(statement: Statement): G6Edge['data']['origin'] {
  return statement.explicit ? (statement.inferred ? 'both' : 'explicit') : 'inferred'
}

/**
 * Builds a G6 edge preserving the fact and inference line styles.
 * @param statement - merged RDF link.
 * @returns stable G6 edge.
 */
export function buildEdge(statement: Statement): G6Edge {
  const { source, predicate, target, explicit, inferred } = statement
  const origin = statementOrigin(statement)
  const relationType = localName(predicate)
  return {
    id: statementKey(statement), source, target, type: 'line',
    data: { relationType, predicate: relationType, predicateIri: predicate, origin, isExplicit: explicit, isInferred: inferred },
    style: { stroke: strokes[origin], lineWidth: 2, endArrow: true, label: true, labelText: relationType,
      ...(origin === 'inferred' ? { lineDash: [6, 4] } : {}) },
  }
}

/**
 * Builds a G6 node and optionally links its local source text.
 * @param iri - resource IRI.
 * @param metadata - merged type and literal bindings.
 * @param includeProperties - visibility of the full property table.
 * @param sources - unambiguous source resolution by ontology identifier or name.
 * @returns G6 node with property and provenance data.
 */
export function buildNode(iri: string, metadata: NodeMetadata, includeProperties: boolean, sources: ReadonlyMap<string, string>): G6Node {
  const explicitTypes = [...metadata.explicit].sort()
  const inferredTypes = [...metadata.inferred].sort()
  const rdfTypes = [...new Set([...explicitTypes, ...inferredTypes])].sort()
  const typeIri = explicitTypes.at(-1) ?? inferredTypes.at(-1) ?? null
  const type = typeIri === null ? 'Resource' : localName(typeIri)
  const property = (key: string) => metadata.properties.get(key)?.[0]?.value ?? null
  const name = property('name')
  const identifier = property('identifier')
  const label = name || identifier || localName(iri)
  const sourcePath = (identifier === null ? undefined : sources.get(identifier)) ?? (name === null ? undefined : sources.get(name))
  const colorIndex = createHash('sha256').update(typeIri ?? type).digest()[0] ?? 0
  const origin = explicitTypes.length > 0 ? (inferredTypes.length > 0 ? 'both' : 'explicit') : inferredTypes.length > 0 ? 'inferred' : 'unknown'
  return {
    id: iri, type: 'circle',
    data: {
      label, name, identifier, description: property('description'), iri, type, typeIri, rdfTypes, explicitTypes, inferredTypes, origin,
      properties: includeProperties ? Object.fromEntries(metadata.properties) : {},
      ...(sourcePath === undefined ? {} : { sourcePath }),
    },
    style: { size: 44, fill: palette[colorIndex % palette.length] ?? palette[0], stroke: '#FFFFFF', lineWidth: 2,
      label: true, labelText: [...graphemes.segment(label)].slice(0, 24).map(item => item.segment).join(''), labelPlacement: 'bottom' },
  }
}
