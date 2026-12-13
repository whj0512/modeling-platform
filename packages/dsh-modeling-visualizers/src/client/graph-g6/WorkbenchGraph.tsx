/** Live binding for the main workbench. One provider owns all modeling SSE addresses. */
import type { UseResource } from '@deepseek-ai/dsh-client-resources/client'
import { buildModelingResourceUri } from '@modeling/dsh-modeling-protocol'
import { GraphdbRelationshipPanel } from './GraphdbRelationshipPanel.tsx'
import { AlertTriangleIcon } from './GraphIcons.tsx'
import type { GraphdbRelationshipPanelProps } from './types.ts'

type WorkbenchGraphProps = Omit<GraphdbRelationshipPanelProps, 'syncStatus' | 'graphdbConfig'> &
  { readonly useResource: UseResource }

/** @param props - workbench session and resource hook. @returns graph for the current project only. */
export function WorkbenchGraph({ useResource, ...props }: WorkbenchGraphProps) {
  const { projectId, t } = props
  const resource = useResource<'modeling'>(buildModelingResourceUri({ kind: 'graph', projectId }))
  const value = resource.value
  if (resource.status === 'failed') return <section className="modeling-g6 modeling-g6-empty">
    <p className="modeling-g6-state-card" data-tone="alert" role="alert">
      <AlertTriangleIcon size={15} />
      <span>{t('graphDisconnected')}</span>
    </p>
  </section>
  if (!value || !('syncStatus' in value) || value.projectId !== projectId) return <section className="modeling-g6 modeling-g6-empty">
    <p className="modeling-g6-state-card" role="status">
      <span className="modeling-g6-pulse" aria-hidden="true" />
      <span>{t('graphLoading')}</span>
    </p>
  </section>
  return <GraphdbRelationshipPanel {...props} graphdbConfig={value.graphdbConfig} syncStatus={value.syncStatus} />
}
