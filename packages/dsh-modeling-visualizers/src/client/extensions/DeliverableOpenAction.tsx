/** Resolves a native file or a presented event coordinate without opening a second HTTP route. */
import type { Context } from '@deepseek-ai/cordis'
// Supplies the deliverables action owner contract.
import type {} from '@deepseek-ai/dsh-client-ui-deliverables/client'
import { Button } from '@deepseek-ai/dsh-client-ui-primitives'
import type { PropsLocale, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots'
import { fileAddressFor, parseFileAddress } from '@deepseek-ai/dsh-util-workspace-path'
import { relativePathSchema } from '@modeling/dsh-modeling-protocol'
import { z } from 'zod'
import type { WorkbenchTarget } from '../workbench/workbench-store.ts'

type DeliverableOpenActionProps = (PropsRuntime<'deliverables.file.actions'> | PropsRuntime<'sidebar.right.tab.document.actions'>)
  & PropsLocale<'modelingFiles'> & {
    readonly sessions: Context['sessions']
    readonly launch: (target: WorkbenchTarget) => void
  }

const presented = z.object({ type: z.literal('deliverables/presented'), seq: z.number(), data: z.object({
  files: z.array(z.object({ path: z.string() })),
}) })

function resolve(props: DeliverableOpenActionProps) {
  if ('absolutePath' in props) return props.absolutePath
  const query = new URLSearchParams(props.actionUrl.split('?')[1])
  if (query.get('sessionId') !== props.sessionId || !query.has('index') || !query.has('seq')) return undefined
  const seq = Number(query.get('seq'))
  const window = props.sessions.binding(props.sessionId)?.eventSource.getSnapshot()
  const event = window?.entries.find(entry => entry.event.seq === seq)?.event
  return presented.safeParse(event).data?.data.files[Number(query.get('index'))]?.path
}

/** @param props - native session file action. @returns DSL launcher for the exact workspace path. */
export function DeliverableOpenAction(props: DeliverableOpenActionProps) {
  const { sessionId, t, useSessions, launch } = props
  const root = useSessions(s => s.byId[sessionId]?.cwd)
  const file = resolve(props)
  if (!file || !root || !/\.dsl$/i.test(file)) return null
  const path = parseFileAddress(fileAddressFor(sessionId, root, file))?.path
  if (!path || !relativePathSchema.safeParse(path).success) return null
  return <Button size="sm" variant="ghost" title={t('wbAction')} onClick={() => { launch({ root, sessionId, path }) }}>{t('wbAction')}</Button>
}
