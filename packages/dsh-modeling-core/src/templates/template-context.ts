/** Resolves existing workspace inputs using the native itemizer index and project version state. */
import { readFile } from 'node:fs/promises'
import { basename, dirname, extname, join } from 'node:path'
import { relativePathSchema, templateFileFormatSchema } from '@modeling/dsh-modeling-protocol'
import type { GraphdbSyncStatus, ModelingProjectRecord, TemplateAutoContext, TemplateFile } from '@modeling/dsh-modeling-protocol'
import { z } from 'zod'

import { isMissing, managedPath, pathKey } from '../projects/path-safety.ts'
import { activeFiles, fileStatus, readDirectory } from '../projects/workspace-files.ts'

/** Read model of the native itemizer index shared by the workspace projections. */
export const itemizerChunksIndexSchema = z.object({
  chunks: z.array(z.object({
    chunk_id: z.string().optional(),
    chunk_type: z.string(),
    title: z.string().trim().min(1),
    canonical_function_name: z.string().trim().min(1).nullish(),
    source_relative_path: relativePathSchema.nullish(),
    requirement_path: z.array(z.object({ section_id: z.string().min(1), name: z.string().min(1) })).nullish(),
  })),
})

/**
 * Resolves a file picker format from a project path.
 * @param path - Filename or portable path.
 * @returns recognized format, if any.
 */
export function fileFormat(path: string): TemplateFile['format'] | undefined {
  const format = templateFileFormatSchema.safeParse(extname(path).slice(1).toLowerCase())
  return format.data
}

/**
 * Loads the native itemization index with its existing path declarations.
 * @param root - canonical project workspace.
 * @param signal - file read cancellation.
 * @returns the index and its availability.
 */
export async function readChunks(root: string, signal: AbortSignal) {
  try {
    const path = managedPath(root, 'chunks.json')
    if (!(await fileStatus(path))?.isFile()) return { chunksStatus: 'missing' } as const
    const text = await readFile(path, { encoding: 'utf8', signal })
    const parsed = itemizerChunksIndexSchema.safeParse(JSON.parse(text.replace(/^\uFEFF/, '')))
    return parsed.success ? { chunksStatus: 'ready', chunks: parsed.data.chunks } as const : { chunksStatus: 'invalid' } as const
  } catch (error) {
    if (error instanceof SyntaxError) return { chunksStatus: 'invalid' } as const
    if (isMissing(error)) return { chunksStatus: 'missing' } as const
    throw error
  }
}

async function listFiles(project: ModelingProjectRecord, signal: AbortSignal) {
  const root = project.workspaceRoot
  const files: TemplateFile[] = []
  let relationsPath: string | undefined
  for await (const path of activeFiles(root, '', signal)) {
    const format = fileFormat(path)
    if (format !== undefined && relativePathSchema.safeParse(path).success) files.push({ path, format })
    if (path === 'requirement_relations.json') relationsPath = path
  }
  const archived: TemplateFile[] = []
  if (project.activeBaselineId !== null) {
    const source = '.modeling/baselines/' + project.activeBaselineId + '/source'
    for (const entry of await readDirectory(managedPath(root, source))) {
      signal.throwIfAborted()
      const path = source + '/' + entry.name
      const format = fileFormat(path)
      if (entry.isFile() && format !== undefined && relativePathSchema.safeParse(path).success) archived.push({ path, format })
    }
  }
  return { files, archived, relationsPath }
}

function onlyPath(files: readonly TemplateFile[], matches: (file: TemplateFile) => boolean): string | undefined {
  const candidates = files.filter(matches)
  if (candidates.length !== 1) return undefined
  return candidates[0]?.path
}

/**
 * Resolves a native itemizer entry with compatibility for earlier indexes.
 * @param chunk - validated itemizer chunk.
 * @returns the portable entry path when declared.
 */
export function itemizerEntryPath(chunk: z.infer<typeof itemizerChunksIndexSchema>['chunks'][number]): string | undefined {
  if (chunk.source_relative_path != null) return chunk.source_relative_path
  // Older indexes retain the original itemizer tree without the enriched relative path.
  const sanitize = (value: string) => value.replaceAll('/', '／').replaceAll('\\', '＼').replace(/[:*?"<>|]/g, ' ').trim().replace(/\.+$/, '')
  const directories = chunk.requirement_path?.map(node => sanitize(node.section_id) + sanitize(node.name))
  const leaf = directories?.at(-1)
  if (leaf === undefined || directories === undefined) return undefined
  return relativePathSchema.safeParse([...directories, leaf + '.md'].join('/')).data
}

/**
 * Projects the active baseline and verified itemizer paths into the slot bar.
 * @param project - canonical workspace and project metadata.
 * @param sync - version status computed from the local project.
 * @param defaultGraphdb - default destination when the project has none.
 * @param signal - caller cancellation.
 * @returns read-only template context containing only project-scoped paths.
 */
export async function resolveTemplateContext(
  project: ModelingProjectRecord,
  sync: Promise<GraphdbSyncStatus>,
  defaultGraphdb: NonNullable<TemplateAutoContext['graphdbConfig']>,
  signal: AbortSignal,
): Promise<TemplateAutoContext> {
  const root = project.workspaceRoot
  const [index, { files, archived, relationsPath }, graphdb] = await Promise.all([
    readChunks(root, signal), listFiles(project, signal), sync,
  ])
  const featureChunks = index.chunks?.filter(chunk => chunk.chunk_type === 'functional_requirement') ?? []
  const markdowns = new Map(files.filter(file => file.format === 'md').map(file => [pathKey(managedPath(root, file.path)), file.path]))
  const features = new Map<string, TemplateAutoContext['features'][number]>()
  for (const chunk of featureChunks) {
    signal.throwIfAborted()
    const declaredPath = itemizerEntryPath(chunk)
    if (declaredPath === undefined) continue
    const markdown = markdowns.get(pathKey(join(root, declaredPath)))
    if (markdown === undefined || features.has(markdown)) continue
    const directory = dirname(markdown).replaceAll('\\', '/')
    features.set(markdown, {
      label: chunk.canonical_function_name ?? chunk.title, markdown,
      ...(directory === '.' ? {} : { directory }),
    })
  }
  const sourceDoc = onlyPath(archived, file => file.format === 'docx' || file.format === 'pdf')
    ?? onlyPath(files, file => !file.path.includes('/') && (file.format === 'docx' || file.format === 'pdf'))
  const mineruMd = onlyPath(archived, file => file.format === 'md')
    ?? onlyPath(files, file => file.format === 'md' && !file.path.includes('/') && /mineru/i.test(file.path))
  const graphdbConfig = project.graphdbConfig ?? defaultGraphdb
  const previous = graphdb.syncRecord
  const graphdbStatus = previous !== undefined && (previous.repoUrl !== graphdbConfig.repoUrl || previous.repoId !== graphdbConfig.repoId)
    ? 'stale' : graphdb.status
  return {
    workspaceRoot: root, workspaceName: basename(root), chunksStatus: index.chunksStatus,
    featureCount: featureChunks.length, features: [...features.values()], files: [...archived, ...files],
    ...(sourceDoc === undefined ? {} : { sourceDoc }),
    ...(mineruMd === undefined ? {} : { mineruMd }),
    ...(relationsPath === undefined ? {} : { relationsPath }),
    graphdbConfig, graphdbStatus,
  }
}
