/** Filesystem projection of native Skill requirements and their linked DSL files. */
import { readFile } from 'node:fs/promises'
import { isAbsolute, posix, relative, sep } from 'node:path'
import { featureDslMapSchema, featureRequirementsSchema, relativePathSchema } from '@modeling/dsh-modeling-protocol'
import type { DslDimension, ModelingProjectRecord, WorkbenchFeature } from '@modeling/dsh-modeling-protocol'
import type { z } from 'zod'
import { isExcluded, isMissing, managedPath } from '../projects/path-safety.ts'
import { readDirectory } from '../projects/workspace-files.ts'

const ignored = new Set(['output', 'alignment_output', 'alignment_backup', '_old_backup', '_staging', '__pycache__'])
const requirementsNames = ['requirements.json', 'requirement.json']
const mappingName = 'requirement_dsl_map.json'
type Coverage = NonNullable<WorkbenchFeature['requirements'][number]['coverage']>

const coverageStatus: Record<z.infer<typeof featureDslMapSchema>['coverage'][number]['status'], Coverage['status']> = {
  covered: 'covered', partial: 'partial', missing: 'missing', not_applicable: 'not-applicable',
  external_dependency: 'external-dependency', non_testable: 'non-testable', deferred: 'deferred',
}

/**
 * Classifies the active workspace artifacts by their standard Skill paths.
 * @param path - portable workspace path.
 * @returns DSL dimension, if supported.
 */
export function artifactDimension(path: string): DslDimension | undefined {
  const lower = path.toLowerCase()
  if (posix.basename(lower) === 'environment.dsl') return 'IBD'
  if (!lower.endsWith('.dsl')) return undefined
  switch (posix.basename(posix.dirname(lower))) {
    case 'externalscenarios': return 'ESD'
    case 'statecharts': return 'SC'
    case 'dialogmaps': return 'UI'
    default: return undefined
  }
}

/**
 * Determines whether any part of a path is outside the workbench scan.
 * @param path - portable workspace path.
 * @returns whether the scanner ignores the path.
 */
export function isWorkbenchExcluded(path: string): boolean {
  return path.split('/').some(part => isExcluded(part) || ignored.has(part.toLowerCase()))
}

function featureOf(path: string, dimension: DslDimension | undefined) {
  const parent = posix.dirname(path)
  return dimension !== undefined && dimension !== 'IBD' ? posix.dirname(parent) : parent
}

function resolveSource(value: string | undefined, root: string, feature: string, present: ReadonlySet<string>) {
  if (value === undefined) return undefined
  const portable = (isAbsolute(value) ? relative(root, value).split(sep).join('/') : value.replaceAll('\\', '/'))
  const path = relativePathSchema.safeParse(portable).data
  if (path === undefined || !/\.md$/i.test(path)) return undefined
  const local = posix.join(feature, path)
  if (!isAbsolute(value) && present.has(local)) return { path: local }
  return present.has(path) ? { path } : undefined
}

async function input<T>(schema: z.ZodType<T>, root: string, path: string | undefined, signal: AbortSignal, warnings: string[]) {
  if (path === undefined) return undefined
  try {
    const content = await readFile(managedPath(root, path), { encoding: 'utf8', signal })
    const data = schema.safeParse(JSON.parse(content.replace(/^\uFEFF/, '')))
    if (data.success) return data.data
    warnings.push(path + ': ' + (data.error.issues[0]?.message ?? 'Invalid artifact'))
    return undefined
  } catch (error) {
    if (error instanceof SyntaxError || isMissing(error)) {
      warnings.push(path + ': ' + (isMissing(error) ? 'Artifact disappeared during scan' : 'Invalid JSON'))
      return undefined
    }
    throw error
  }
}

async function* workbenchFiles(root: string, prefix: string, signal: AbortSignal): AsyncGenerator<string> {
  signal.throwIfAborted()
  const entries = await readDirectory(prefix === '' ? root : managedPath(root, prefix))
  entries.sort((a, b) => a.name.localeCompare(b.name))
  for (const entry of entries) {
    signal.throwIfAborted()
    if (isWorkbenchExcluded(entry.name) || !relativePathSchema.safeParse(entry.name).success) continue
    const path = prefix === '' ? entry.name : prefix + '/' + entry.name
    if (entry.isDirectory()) yield* workbenchFiles(root, path, signal)
    if (entry.isFile()) yield path
  }
}

function linkedArtifact(raw: string, feature: string, present: ReadonlySet<string>) {
  const index = raw.indexOf('#')
  const name = index === -1 ? raw : raw.slice(0, index)
  const anchor = index === -1 ? undefined : raw.slice(index + 1)
  const path = relativePathSchema.safeParse(name).data
  if (path === undefined || isWorkbenchExcluded(path)) return undefined
  const dimension = artifactDimension(path)
  if (dimension === undefined) return undefined
  const local = posix.join(feature, path)
  const relPath = !present.has(local) && featureOf(path, dimension) === feature ? path : local
  return { relPath, dimension, exists: present.has(relPath), ...(anchor ? { anchor } : {}) }
}

/**
 * Recursively indexes every feature with requirements, coverage or supported DSL output.
 * @param project - registered project.
 * @param signal - scan cancellation.
 * @returns workbench feature rows, along with invalid artifact diagnostics.
 */
export async function scanFeatures(project: ModelingProjectRecord, signal: AbortSignal) {
  const root = project.workspaceRoot
  const present = new Set<string>()
  const directories = new Map<string, { inputs: Map<string, string>; dslFiles: WorkbenchFeature['dslFiles'][number][] }>()
  for await (const path of workbenchFiles(root, '', signal)) {
    const dimension = artifactDimension(path)
    const name = posix.basename(path).toLowerCase()
    present.add(path)
    if (dimension === undefined && name !== mappingName && !requirementsNames.includes(name)) continue
    const directory = featureOf(path, dimension)
    let found = directories.get(directory)
    if (found === undefined) {
      found = { inputs: new Map(), dslFiles: [] }
      directories.set(directory, found)
    }
    if (dimension === undefined) found.inputs.set(name, path)
    else found.dslFiles.push({ relPath: path, dimension, exists: true })
  }

  const features: WorkbenchFeature[] = []
  const warnings: string[] = []
  for (const [directory, { inputs, dslFiles }] of directories) {
    const primary = inputs.get('requirements.json') ?? inputs.get('requirement.json')
    const [requirements, mapping] = await Promise.all([
      input(featureRequirementsSchema, root, primary, signal, warnings),
      input(featureDslMapSchema, root, inputs.get(mappingName), signal, warnings),
    ])
    const map = new Map<string, Coverage>()
    for (const { requirement_id, status, artifacts, ...coverage } of mapping?.coverage ?? []) {
      if (map.has(requirement_id)) {
        warnings.push((inputs.get(mappingName) ?? mappingName) + ': duplicate coverage for ' + requirement_id)
        continue
      }
      map.set(requirement_id, { ...coverage, status: coverageStatus[status], artifacts: artifacts.flatMap((raw) => {
        const artifact = linkedArtifact(raw, directory, present)
        if (artifact !== undefined) return [artifact]
        warnings.push((inputs.get(mappingName) ?? mappingName) + ': invalid DSL reference ' + raw)
        return []
      }) })
    }
    const name = directory === '.' ? posix.basename(root.replaceAll('\\', '/')) : posix.basename(directory)
    const source = resolveSource(requirements?.source?.path, root, directory, present)
      ?? resolveSource(name + '.md', root, directory, present)
    features.push({
      featureDir: directory === '.' ? null : directory, name, dslFiles,
      ...(requirements?.feature_id === undefined ? {} : { featureId: requirements.feature_id }),
      ...(source === undefined ? {} : { source }),
      requirements: (requirements?.requirements ?? []).map(requirement => ({
        ...requirement, coverage: map.get(requirement.requirement_id) ?? null,
      })),
    })
  }
  return { features, warnings }
}
