/** Web process supervisor. Only finite CLI maintenance commands run as subprocesses. */
import { spawnSync } from 'node:child_process'
import { once } from 'node:events'
import { existsSync, realpathSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { inspectWebHome, withWebHome } from './web-home.ts'
import { inspectHarness } from './web-runtime.ts'

/** Paths are supplied by the repository entry, never inferred from a Desktop profile. */
type LaunchOptions = {
  readonly home: string
  readonly harness: string
  readonly bundle: string
  readonly args: readonly string[]
}

/**
 * Preserve leading --patch arguments and leave all Web app flags to the Host.
 * @param argv - original CLI tail, relative to the Harness checkout.
 * @returns resolved overlay paths and remaining native arguments.
 */
function separateFlags(argv: readonly string[]) {
  const args = [...argv]
  const patches: string[] = []
  while (args[0] === '--patch' || args[0]?.startsWith('--patch=')) {
    const option = args.shift()
    const value = option === '--patch' ? args.shift() : option?.slice('--patch='.length)
    if (!value) throw new Error('--patch 需要配置文件路径')
    patches.push(resolve(value))
  }
  return { patches, args }
}

/**
 * @param cli - verified native CLI.
 * @param args - finite CLI operation.
 */
function runCommand(cli: string, args: string[]): void {
  const child = spawnSync(process.execPath, [cli, ...args], { stdio: 'inherit' })
  if (child.error) throw child.error
  if (child.status !== 0) throw new Error('Harness 命令失败，退出状态 ' + String(child.status ?? child.signal))
}

/**
 * Hold admission through the complete server lifetime, including plugin installation and diagnostic teardown.
 * @param options - launch locations and CLI arguments.
 */
export async function launchWeb(options: LaunchOptions): Promise<void> {
  await withWebHome(options.home, async (home) => {
    const storage = inspectWebHome(home)
    const harness = realpathSync.native(options.harness)
    process.env.DSH_HOME = home
    process.chdir(harness)
    const runtime = await inspectHarness(harness, home)
    const { patches, args } = separateFlags(options.args)
    if (args.some(arg => arg === '--from-default-profile' || arg.startsWith('--from-default-profile='))) {
      throw new Error('独立 Web 启动入口不支持重置 Profile，请先备份现有目录')
    }
    let start = await runtime.prepare(patches)
    if (!existsSync(join(home, 'profiles/web/node_modules/@modeling/dsh-modeling-bundle/cordis.patch.yml'))) {
      runCommand(runtime.cli, ['plugin', '--profile', 'web', 'add', options.bundle])
      start = await runtime.prepare(patches)
    }
    const diagnostics = ['--dump-config', '--dump-default-config', '--dump-config-schema', '--version', '-V', '--help', '-h']
    if (diagnostics.includes(args[0] ?? '')) {
      runCommand(runtime.cli, ['--profile', 'web', ...options.args])
      return
    }
    inspectWebHome(home)
    const services = await start(args)
    console.info('[modeling-web] 就绪', { home, storage, services })
    await once(process, 'beforeExit')
  })
}
