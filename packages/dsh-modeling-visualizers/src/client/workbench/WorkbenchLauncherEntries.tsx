/** Native sidebar launchers bind to the Workspace registry's Session membership. */
import { MenuItemButton } from '@deepseek-ai/dsh-client-ui-primitives'
import type { PropsLocale, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots'
import type { WorkbenchTarget } from './workbench-store.ts'

type WorkbenchLauncherEntriesProps = PropsRuntime<'sidebar.workspaces.session.row.action'> & PropsLocale<'modelingFiles'> & {
  readonly launch: (target: WorkbenchTarget) => void
  readonly closeMenu?: () => void
}

/** @returns modeling panel glyph in the native launcher button. */
export function WorkbenchIcon() {
  return <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.65"
    strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <rect x="3" y="3" width="18" height="18" rx="3" /><path d="M9 3v18M9 10h12M5 7h2m-2 4h2" />
  </svg>
}

/** @param props - addressed Session and optional menu dismissal. @returns scoped launch action. */
export function WorkbenchLauncherEntries({ sessionId, t, useSessions, useWorkspaces, launch, closeMenu }: WorkbenchLauncherEntriesProps) {
  const cwd = useSessions(s => s.byId[sessionId]?.cwd)
  const root = useWorkspaces(s => s.items.find(item => item.sessionIds.includes(sessionId))?.path) ?? cwd
  if (!root) return null
  const open = () => { closeMenu?.(); launch({ sessionId, root }) }
  return closeMenu
    ? <MenuItemButton icon={<WorkbenchIcon />} onSelect={open}>{t('wbOpen')}</MenuItemButton>
    : <button type="button" className="modeling-wb-row-action" aria-label={t('wbOpen')} title={t('wbOpen')} onClick={open}>
      <WorkbenchIcon />
    </button>
}

/** @param props - native menu hooks. @returns the matching workspace action. */
export function WorkbenchMenuEntry(props: PropsRuntime<'sidebar.workspaces.session.menu.item'> & WorkbenchLauncherEntriesProps) {
  const [, setOpen] = props.useMenuOpenState()
  return <WorkbenchLauncherEntries {...props} closeMenu={() => { setOpen(false) }} />
}
