/** Isolated Skill packs and in-memory storage for deterministic catalog tests. */
import { mkdir, mkdtemp, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { SkillSummary } from '@deepseek-ai/dsh-skill'
import type { SkillFolderRecord, SkillMetaRecord, SkillName, WorkflowRecord } from '@modeling/dsh-modeling-protocol'
import { strToU8, zipSync } from 'fflate'
import type { ZipOptions } from 'fflate'
import { onTestFinished, vi } from 'vitest'
import type { Mock } from 'vitest'

import { ModelingSkillCatalogService } from '../src/skills/catalog-service.ts'

interface SkillFixture {
  readonly home: string
  readonly root: string
  readonly add: (name: string) => Promise<void>
  readonly catalog: ModelingSkillCatalogService
  readonly list: Mock<() => Promise<SkillSummary[]>>
  readonly metadata: ReturnType<typeof table<SkillName, SkillMetaRecord>>
  readonly signal: AbortSignal
}

function table<K extends string, V>() {
  const records = new Map<K, V>()
  return {
    get: (key: K) => records.get(key),
    entries: () => records.entries(),
    put: vi.fn(async (key: K, value: V) => { records.set(key, value) }),
    delete: async (key: K) => records.delete(key),
  }
}

/**
 * Provides an isolated home and native discovery fixture.
 * @param find - optional simulated workflow references.
 * @returns fresh filesystem, service and storage doubles.
 */
export async function skillFixture(find?: (names: ReadonlySet<SkillName>) => readonly WorkflowRecord[]): Promise<SkillFixture> {
  const home = await mkdtemp(join(tmpdir(), 'modeling-catalog-test-'))
  const root = join(home, 'skills')
  await mkdir(root)
  const folders = table<string, SkillFolderRecord>()
  const metadata = table<SkillName, SkillMetaRecord>()
  const list = vi.fn(async (): Promise<SkillSummary[]> => {
    const names = await readdir(root)
    return names.map(name => ({
      name, description: 'Fixture', provider: 'fixture', source: 'user-dsh',
      path: join(root, name, 'SKILL.md'), resourceBase: { kind: 'directory', path: join(root, name) },
      invocation: { modelInvocable: true, userInvocable: true },
    }))
  })
  const report = vi.fn()
  const catalog = new ModelingSkillCatalogService(folders, metadata, { list }, root, report, find)
  onTestFinished(async () => {
    await catalog.close()
    await rm(home, { recursive: true, force: true })
  })
  const add = async (name: string) => {
    const path = join(root, name)
    await mkdir(join(path, 'scripts'), { recursive: true })
    await writeFile(join(path, 'SKILL.md'), instructions(name))
    await writeFile(join(path, 'scripts', 'check.py'), 'print(1)\n')
  }
  return { home, root, add, catalog, list, metadata, signal: new AbortController().signal }
}

/**
 * Builds native-compatible instructions for a fixture.
 * @param name - frontmatter name.
 * @param body - optional instructions.
 * @returns Markdown Skill contents.
 */
export function instructions(name: string, body = 'Example instructions'): string {
  return `---\nname: ${name}\ndescription: Fixture\n---\n${body}\n`
}

/**
 * Creates a stream containing a small ZIP fixture.
 * @param files - archive names paired with text entries.
 * @returns complete ZIP body.
 */
export function zipBody(files: Readonly<Record<string, string | [Uint8Array, ZipOptions]>>): ReadableStream<Uint8Array> {
  const bytes = zipSync(Object.fromEntries(Object.entries(files).map(([path, body]) => [path, typeof body === 'string' ? strToU8(body) : body])))
  return new ReadableStream({
    start(controller) {
      controller.enqueue(bytes.subarray(0, 7))
      controller.enqueue(bytes.subarray(7))
      controller.close()
    },
  })
}
