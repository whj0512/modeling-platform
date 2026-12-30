/** Validate the selected Harness installation, then inspect its settled Cordis context. */
import { readFileSync, realpathSync } from 'node:fs'
import { createRequire } from 'node:module'
import { join, resolve } from 'node:path'
import { z } from 'zod'

const dsh = '0.2.1-rc.3'
const cordis = '4.0.5'
const workspace = '@deepseek-ai/dsh-workspace'
const resolution = z.object({
  entries: z.array(z.object({ name: z.string(), packageDir: z.string(), version: z.string().optional() })),
})
const entry = z.object({
  id: z.string().optional(), name: z.string(), disabled: z.unknown().optional(), config: z.unknown().optional(),
})
const callable = z.custom<(...args: unknown[]) => unknown>(value => typeof value === 'function')

/**
 * Keep external package loading relative to the chosen CLI. Never resolve Host services from plugin dependencies.
 * @param target - runtime package or service owner.
 * @param key - method on the pinned Host surface.
 * @returns receiver-bound method with an unknown result to validate at the boundary.
 */
function method(target: unknown, key: string) {
  if (!target || typeof target !== 'object') throw new Error('缺少 Harness 接口 ' + key)
  return callable.parse(Reflect.get(target, key)).bind(target)
}

/**
 * @param name - package or runtime identifier.
 * @param actual - version from the loaded installation.
 * @param expected - compatible version for this launcher.
 */
function assertVersion(name: string, actual: unknown, expected: string): void {
  if (actual !== expected) {
    throw new Error(name + ' 版本 ' + (typeof actual === 'string' ? actual : '未知') +
      ' 不兼容，需要 ' + expected + '。请将 DSH_HARNESS_ROOT 指向已构建的 22ddee3 基座')
  }
}

/**
 * @param input - installation resolution from Harness, including transitive packages.
 * @returns the selected workspace module directory.
 */
export function verifyPackages(input: unknown): string {
  const { entries } = resolution.parse(input)
  const packages = new Map(entries.map(item => [item.name, item]))
  for (const name of ['@deepseek-ai/dsh-app-boot', '@deepseek-ai/dsh-web-app', '@deepseek-ai/cordis']) {
    assertVersion(name, packages.get(name)?.version, name === '@deepseek-ai/cordis' ? cordis : dsh)
  }
  const owner = packages.get(workspace)
  if (!owner) throw new Error('未找到宿主工作区包 ' + workspace)
  assertVersion(workspace, owner.version, dsh)
  return owner.packageDir
}

/**
 * Reject storage redirection even when the isolated directory itself passed validation.
 * @param entries - effective entries from the native profile composer.
 * @param home - checked directory.
 * @returns whether the composition includes a directory picker backend.
 */
export function verifyComposition(entries: unknown, home: string): boolean {
  const rows = z.array(entry).parse(entries)
  for (const [key, folder] of [['storage-json', 'storages'], ['session-persistence-jsonl', 'sessions']] as const) {
    const row = rows.find(item => item.id === key)
    const config = z.object({ root: z.union([z.string(), z.object({ __jsExpr: z.string() })]) }).safeParse(row?.config)
    const root = config.success ? config.data.root : undefined
    const correct = typeof root === 'string' ? resolve(root) === join(home, folder)
      : root?.__jsExpr === `dshHomePath('${folder}')`
    if (!correct || row?.name !== '@deepseek-ai/dsh-' + key) {
      throw new Error(key + ' 配置偏离已检查的 Web 目录，请恢复原生 dshHomePath 配置')
    }
  }
  if (rows.find(row => row.id === 'workspace')?.name !== workspace) throw new Error('工作区宿主包已被替换')
  return rows.some(row => row.disabled !== true && row.name.startsWith('@deepseek-ai/dsh-host-directory-picker-'))
}

/**
 * Require active instances. A failed registry can leave a listening server and an active native backend.
 * @param booted - result of the public CLI runProfile function.
 * @param picker - whether the profile declares a picker.
 * @returns service names actually checked, for a non-sensitive readiness message.
 */
export async function verifyServices(booted: unknown, picker: boolean): Promise<string[]> {
  const { ctx, shutdown } = z.object({ ctx: z.unknown(), shutdown: z.unknown() }).parse(booted)
  try {
    const get = method(ctx, 'get')
    const required = ['workspaceRegistry', 'workspaceController', 'sessionController']
    if (picker || get('directoryPicker')) required.push('directoryPicker', 'directoryPickerController')
    const missing = required.filter(key => !get(key))
    if (missing.length) throw new Error('Web 服务未就绪：' + missing.join(', ') + '。请查看宿主启动日志中的首个失败项')
    return required
  } catch (error) {
    await method(shutdown, 'shutdown')(1)
    throw error
  }
}

/**
 * Inspect actual installed packages and the compiled domain descriptor before even invoking plugin add.
 * @param harness - real path of the development checkout.
 * @param home - isolated directory, possibly not created yet.
 * @returns native entry points from this installation only.
 */
export async function inspectHarness(harness: string, home: string) {
  const cli = realpathSync.native(join(harness, 'apps/cli/lib/bin.js'))
  const load = createRequire(cli)
  const installAnchor = realpathSync.native(join(harness, 'apps/cli/package.json'))
  if (realpathSync.native(load.resolve('@deepseek-ai/dsh/package.json')) !== installAnchor) {
    throw new Error('CLI 与包清单来自不同安装，请检查 DSH_HARNESS_ROOT')
  }
  const manifest = z.object({ name: z.literal('@deepseek-ai/dsh'), version: z.string() })
    .parse(JSON.parse(readFileSync(installAnchor, 'utf8')))
  assertVersion('DSH CLI', manifest.version, dsh)
  const app: unknown = load('@deepseek-ai/dsh-app-boot')
  assertVersion('DSH runtime', method(app, 'getDshRuntimeVersion')(), dsh)
  const resolved = await method(app, 'createRuntimeResolution')({ installAnchor, home })
  const directory = verifyPackages(resolved)
  const owner: unknown = load(directory)
  const spec = z.object({ workspaceDomainSpec: z.object({ name: z.literal('workspace'), version: z.int() }) }).parse(owner)
  if (spec.workspaceDomainSpec.version !== 2) throw new Error('宿主构建产物未使用工作区 v2，请核对基座并重新构建')
  const profile: unknown = load('@deepseek-ai/dsh/profile-boot')
  const runProfile = method(profile, 'runProfile')
  /**
   * Resolve the actual profile, including user overlays, before installation and after any change.
   * @param patches - native CLI overlays.
   * @returns a launcher bound to the validated composition.
   */
  async function prepare(patches: string[]) {
    const dir = join(home, 'profiles/web')
    const loaded = method(app, 'loadProfile')('dsh', 'web', installAnchor, home)
    const effective = await method(app, 'createRuntimeResolution')({ installAnchor, home, profile: loaded })
    if (verifyPackages(effective) !== directory) throw new Error('Web Profile 替换了基座工作区包，请恢复原生配置')
    const overlays = patches.flatMap(file => z.array(z.unknown()).parse(method(app, 'loadOverlayPatches')('dsh', file)))
    const layers = method(app, 'readProfilePatches')('dsh', { dir, home, installAnchor, overlays }, loaded)
    const picker = verifyComposition(method(app, 'composeEntries')([layers]), home)
    return async (args: string[]) => {
      const environment = method(app, 'loadLayeredEnv')('dsh')
      const resolvedProfile = { profile: loaded, installAnchor }
      const booted = await runProfile({ profile: 'web', resolvedProfile, environment, patchFiles: patches, args })
      return await verifyServices(booted, picker)
    }
  }
  return { cli, prepare }
}
