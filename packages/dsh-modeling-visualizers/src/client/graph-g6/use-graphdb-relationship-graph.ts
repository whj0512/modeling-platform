/** One request owner per confirmed upload. Older replies cannot enter a newer neighborhood. */
import { useCallback, useEffect, useRef, useState } from 'react'
import type { G6GraphResponse, GraphdbSyncRecord } from '@modeling/dsh-modeling-protocol'
import { mergeGraphData } from './graph-model.ts'
import type { Origin } from './graph-model.ts'
import type { GraphdbRelationshipPanelProps } from './types.ts'

/** @param record - confirmed upload. @returns stable identity across unrelated SSE updates. */
export function uploadKey(record: GraphdbSyncRecord) {
  return JSON.stringify([record.repoUrl, record.repoId, record.snapshotId, record.ttlSha256, record.syncedAt])
}

type Query = { readonly root: string; readonly expand: boolean; readonly depth: number; readonly origin: Origin }

/**
 * @param props - workbench owner.
 * @param upload - identity of the confirmed destination and snapshot.
 * @returns graph data, incremental lookup controls and retry state.
 */
export function useGraphdbRelationshipGraph(props: GraphdbRelationshipPanelProps, upload: string) {
  const { projectId, transport, initialRoot = '', signal } = props
  const [graph, setGraph] = useState<G6GraphResponse>()
  const [busy, setBusy] = useState<Query>()
  const [failed, setFailed] = useState<Query>()
  const [selected, select] = useState<string | null>(null)
  const [focus, setFocus] = useState<{ readonly id: string } | null>(null)
  const pending = useRef<AbortController>()
  const load = useCallback((query: Query) => {
    pending.current?.abort()
    const controller = new AbortController()
    pending.current = controller
    const control = AbortSignal.any([controller.signal, signal])
    if (control.aborted) return
    setBusy(query)
    setFailed(undefined)
    async function read(root: string, nodeTypes: readonly string[]) {
      const result = await transport.call('modeling.graph.queryGraphdb', {
        projectId, root: root || null, depth: query.depth, origin: query.origin, nodeTypes,
        nodeLimit: 300, edgeLimit: 1000, predicates: [], includeProperties: true,
      }, control)
      control.throwIfAborted()
      if (!result.ok) throw new Error(result.error.message)
      const status = result.value.meta.syncStatus
      if (status.status === 'never-synced' || !status.syncRecord || uploadKey(status.syncRecord) !== upload) {
        throw new Error('GraphDB upload changed')
      }
      return result.value
    }
    async function run() {
      let page = await read(query.root, query.root ? [] : ['Requirement'])
      if (!query.root && !page.edges.length) {
        const first = page.nodes[0]
        const neighborhood = await read(first?.id ?? '', [])
        page = first ? mergeGraphData(page, neighborhood) : neighborhood
      }
      if (control.aborted) return
      const root = page.meta.root ?? query.root
      const id = page.nodes.find(node => node.id === root || node.data.identifier === root || node.data.name === root)?.id
      setGraph(current => current && query.expand ? mergeGraphData(current, page) : page)
      select(id ?? null)
      if (!query.expand) setFocus(id ? { id } : null)
      setBusy(undefined)
    }
    void run().catch(() => {
      if (!control.aborted) {
        setFailed(query)
        setBusy(undefined)
      }
    })
  }, [projectId, transport, signal, upload])

  useEffect(() => {
    load({ root: initialRoot.trim(), expand: false, depth: 1, origin: 'all' })
    return () => { pending.current?.abort() }
  }, [load, initialRoot])

  function locate(id: string) {
    select(id)
    setFocus({ id })
  }
  return { graph, busy, failed, selected, focus, select, locate, load }
}
