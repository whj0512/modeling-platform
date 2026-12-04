/** Streams ZIPs into private staging and publishes verified packages by directory rename. */
import { randomBytes } from 'node:crypto'
import { createWriteStream } from 'node:fs'
import { cp, mkdir, mkdtemp, readdir, rename, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { pipeline } from 'node:stream/promises'
import { crc32 } from 'node:zlib'
import { writeFileAtomic } from '@deepseek-ai/dsh-atomic-write'
import {
  KEBAB_SKILL_NAME_RE, ioContractSchema, normalizeToKebabName, relativePathSchema, skillImportFrontmatterSchema, skillNameSchema,
} from '@modeling/dsh-modeling-protocol'
import type { SkillImportPreview, SkillName } from '@modeling/dsh-modeling-protocol'
import { getFileNameLowLevel, openPromise } from 'yauzl'
import type { Entry } from 'yauzl'
import { parseDocument } from 'yaml'

import { projectError } from '../projects/path-safety.ts'
import { builtinSkillContracts, emptySkillContract, legacySkillNames } from './builtin-contracts.ts'
import { managedSkillPath, readSkillText, statEntry } from './package-reader.ts'

const MAX_UPLOAD = 64 * 1024 * 1024
const MAX_EXPANDED = 256 * 1024 * 1024
const MAX_ENTRIES = 4096
const PREVIEW_MS = 15 * 60_000

/** Private archive preparation, retained only until commit, cancel or expiry. */
export interface StagedSkillImport {
  readonly scratch: string
  readonly packageDir: string
  readonly priorTarget: string | null
  readonly preview: SkillImportPreview
}

function entryPath(entry: Entry): { readonly directory: boolean; readonly path: string } {
  const raw = getFileNameLowLevel(entry.generalPurposeBitFlag, entry.fileNameRaw, entry.extraFields, false)
  const directory = raw.endsWith('/')
  const path = directory ? raw.slice(0, -1) : raw
  const kind = (entry.externalFileAttributes >>> 16) & 0o170000
  const reparsePoint = (entry.externalFileAttributes & 0x400) !== 0
  if (!relativePathSchema.safeParse(path).success || path.length > 512 || reparsePoint
    || (kind !== 0 && kind !== (directory ? 0o040000 : 0o100000))) {
    throw projectError('ZIP_SLIP_REJECTED', 'ZIP contains an unsafe path or entry type')
  }
  return { directory, path }
}

function claimEntry(paths: Map<string, string>, path: string): void {
  const key = path.toLowerCase()
  if (paths.has(key)) throw projectError('ZIP_SLIP_REJECTED', 'ZIP contains duplicate or conflicting paths')
  paths.set(key, path)
}

async function unpack(archive: string, target: string, signal: AbortSignal): Promise<void> {
  const zip = await openPromise(archive, { decodeStrings: false, autoClose: false }).catch((error: unknown) => {
    if (!(error instanceof Error)) throw error
    throw projectError('INVALID_INPUT', 'Upload is not a readable ZIP archive')
  })
  try {
    if (zip.entryCount > MAX_ENTRIES) throw projectError('INVALID_INPUT', 'ZIP contains too many entries')
    const seen = new Map<string, string>()
    const parents = new Map<string, string>()
    let expanded = 0
    for await (const entry of zip.eachEntry()) {
      signal.throwIfAborted()
      const { path, directory } = entryPath(entry)
      claimEntry(seen, path)
      const parts = path.split('/')
      for (let i = 1; i <= parts.length; i++) {
        const prefix = parts.slice(0, i).join('/')
        const other = parents.get(prefix.toLowerCase())
        if (other !== undefined && other !== prefix) throw projectError('ZIP_SLIP_REJECTED', 'ZIP contains conflicting path spellings')
        parents.set(prefix.toLowerCase(), prefix)
      }
      expanded += entry.uncompressedSize
      if (expanded > MAX_EXPANDED || !entry.canDecodeFileData()) throw projectError('INVALID_INPUT', 'ZIP exceeds extraction limits or uses an unsupported encoding')
      const output = join(target, path)
      if (directory) {
        await mkdir(output, { recursive: true })
        continue
      }
      await mkdir(dirname(output), { recursive: true })
      let checksum = 0
      const input = await zip.openReadStreamPromise(entry)
      await pipeline(input, async function* (chunks: AsyncIterable<Uint8Array>) {
        for await (const bytes of chunks) {
          checksum = crc32(bytes, checksum)
          yield bytes
        }
      }, createWriteStream(output, { flags: 'wx', mode: 0o600 }), { signal })
      if (checksum !== entry.crc32) throw projectError('INVALID_INPUT', 'ZIP entry checksum is invalid')
    }
  } catch (error) {
    signal.throwIfAborted()
    if (error instanceof Error && 'code' in error && error.code === 'EEXIST') {
      throw projectError('ZIP_SLIP_REJECTED', 'ZIP contains conflicting paths')
    }
    if (error instanceof Error && 'details' in error) throw error
    throw projectError('INVALID_INPUT', 'ZIP could not be extracted')
  } finally {
    zip.close()
  }
}

async function findPackageRoot(extracted: string): Promise<string> {
  if ((await statEntry(join(extracted, 'SKILL.md')))?.isFile() === true) return extracted
  const entries = await readdir(extracted, { withFileTypes: true })
  const [entry] = entries
  if (entries.length === 1 && entry?.isDirectory() === true) {
    const wrapped = join(extracted, entry.name)
    if ((await statEntry(join(wrapped, 'SKILL.md')))?.isFile() === true) return wrapped
  }
  throw projectError('INVALID_INPUT', 'ZIP must contain one Skill package with SKILL.md')
}

async function normalizePackage(packageDir: string, signal: AbortSignal) {
  const instruction = join(packageDir, 'SKILL.md')
  const raw = await readSkillText(instruction, signal)
  const frontmatter = /^---\r?\n([\s\S]*?)^---(?:\r?\n|$)/m.exec(raw)
  if (frontmatter?.index !== 0) throw projectError('INVALID_INPUT', 'SKILL.md must begin with YAML frontmatter')
  const document = parseDocument(frontmatter[1] ?? '')
  if (document.errors.length > 0) throw projectError('INVALID_INPUT', 'SKILL.md frontmatter is invalid YAML')
  let data: unknown
  try {
    data = document.toJS({ maxAliasCount: 32 })
  } catch (error) {
    if (!(error instanceof Error)) throw error
    throw projectError('INVALID_INPUT', 'SKILL.md frontmatter could not be read')
  }
  const front = skillImportFrontmatterSchema.safeParse(data)
  if (!front.success) throw projectError('INVALID_INPUT', 'SKILL.md requires name, description and valid invocation flags')
  const rawName = front.data.name
  const mapped = legacySkillNames.get(rawName)
  const candidate = mapped ?? (KEBAB_SKILL_NAME_RE.test(rawName) ? rawName : normalizeToKebabName(rawName))
  const validated = skillNameSchema.safeParse(candidate)
  if (!validated.success || candidate.length > 128) throw projectError('INVALID_INPUT', 'Skill name cannot be normalized')
  const kebabName = validated.data
  if (kebabName !== rawName || document.get('name') !== kebabName) {
    document.set('name', kebabName)
    const body = raw.slice(frontmatter[0].length)
    await writeFileAtomic(instruction, '---\n' + document.toString() + '---\n' + body, { mode: 0o600 })
  }
  return { kebabName, description: front.data.description, ...(kebabName !== rawName && { legacyId: rawName }) }
}

async function readContract(packageDir: string, skillName: SkillName, signal: AbortSignal) {
  const file = join(packageDir, 'skill.contract.json')
  if ((await statEntry(file)) === undefined) return builtinSkillContracts.get(skillName)?.ioContract ?? emptySkillContract
  const text = await readSkillText(file, signal)
  let data: unknown
  try {
    data = JSON.parse(text)
  } catch (error) {
    if (!(error instanceof SyntaxError)) throw error
    throw projectError('INVALID_INPUT', 'skill.contract.json is invalid JSON')
  }
  const contract = ioContractSchema.safeParse(data)
  if (!contract.success) throw projectError('INVALID_INPUT', 'skill.contract.json requires inputs, outputs and params')
  return contract.data
}

async function targetState(target: string): Promise<string | null> {
  const directory = await statEntry(target)
  if (directory === undefined) return null
  const instruction = directory.isDirectory() ? await statEntry(join(target, 'SKILL.md')) : undefined
  if (instruction?.isFile() !== true) throw projectError('CONFLICT', 'Target is occupied by an unmanaged directory or file')
  return JSON.stringify([directory.dev, directory.ino, directory.mtimeMs, instruction.ino, instruction.mtimeMs, instruction.size])
}

/**
 * Spools the incoming body, validates the whole archive and retains an expiring preview.
 * @param root - native Skill directory.
 * @param body - streamed ZIP bytes.
 * @param signal - upload cancellation.
 * @returns private staging plus the public confirmation payload.
 */
export async function prepareSkillZip(root: string, body: ReadableStream<Uint8Array>, signal: AbortSignal): Promise<StagedSkillImport> {
  const scratch = await mkdtemp(join(tmpdir(), 'modeling-skill-'))
  try {
    const archive = join(scratch, 'upload.zip')
    const extracted = join(scratch, 'package')
    await mkdir(extracted)
    let size = 0
    await pipeline(body, async function* (chunks: AsyncIterable<Uint8Array>) {
      for await (const bytes of chunks) {
        size += bytes.byteLength
        if (size > MAX_UPLOAD) throw projectError('INVALID_INPUT', 'ZIP exceeds the upload limit')
        yield bytes
      }
    }, createWriteStream(archive, { flags: 'wx', mode: 0o600 }), { signal })
    await unpack(archive, extracted, signal)
    await rm(archive)
    const packageDir = await findPackageRoot(extracted)
    const metadata = await normalizePackage(packageDir, signal)
    const ioContract = await readContract(packageDir, metadata.kebabName, signal)
    const priorTarget = await targetState(managedSkillPath(root, metadata.kebabName))
    signal.throwIfAborted()
    const preview = {
      ...metadata, importId: randomBytes(24).toString('hex'), ioContract,
      existsOnDisk: priorTarget !== null, expiresAt: new Date(Date.now() + PREVIEW_MS).toISOString(),
    }
    return { scratch, packageDir, priorTarget, preview }
  } catch (error) {
    await rm(scratch, { recursive: true, force: true })
    throw error
  }
}

/**
 * Publishes a package or removes it under the catalog mutation lock.
 * The previous directory is held outside native discovery until metadata commits.
 * @param target - validated native package path.
 * @param staged - verified archive for an install, or null for deletion.
 * @param signal - request cancellation before the filesystem commit starts.
 * @param persist - durable metadata commit.
 */
export async function replaceSkillPackage(
  target: string, staged: StagedSkillImport | null, signal: AbortSignal, persist: () => Promise<void>,
): Promise<void> {
  const root = dirname(target)
  if (staged !== null) await mkdir(root, { recursive: true })
  const scratch = await mkdtemp(join(dirname(root), '.modeling-skill-'))
  const prior = join(scratch, 'previous')
  const incoming = join(scratch, 'incoming')
  let movedPrior = false
  let movedIncoming = false
  try {
    if (staged !== null) await cp(staged.packageDir, incoming, { recursive: true, force: false, errorOnExist: true })
    const current = await targetState(target)
    if (staged !== null && current !== staged.priorTarget) {
      throw projectError('CONFLICT', 'The installed package changed after ZIP pre-check')
    }
    signal.throwIfAborted()
    if (current !== null) {
      await rename(target, prior)
      movedPrior = true
    }
    if (staged !== null) {
      await rename(incoming, target)
      movedIncoming = true
    }
    await persist()
  } catch (error) {
    try {
      if (movedIncoming) await rename(target, incoming)
      if (movedPrior) await rename(prior, target)
    } catch (restoreError) {
      throw new AggregateError([error, restoreError], 'Skill package rollback failed; staging was retained at ' + scratch)
    }
    await rm(scratch, { recursive: true, force: true, maxRetries: 4 })
    throw error
  }
  await rm(scratch, { recursive: true, force: true, maxRetries: 4 })
}
