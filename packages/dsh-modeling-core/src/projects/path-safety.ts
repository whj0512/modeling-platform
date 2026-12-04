/** Resolves workspace paths without trusting aliases or platform-specific spellings. */
import { lstatSync, realpathSync } from 'node:fs'
import { dirname, isAbsolute, join, parse, relative, resolve, sep } from 'node:path'
import { MODELING_ERROR_CODES, relativePathSchema } from '@modeling/dsh-modeling-protocol'

const excludedNames = new Set(['.modeling', '.git', 'node_modules'])
const windows = process.platform === 'win32'

/**
 * Constructs an error with the fields the Host bridge can forward.
 * @param code - protocol error key.
 * @param message - explanation safe to show to the owner.
 * @param details - JSON diagnostic fields.
 * @returns a typed business failure.
 */
export function projectError(
  code: keyof typeof MODELING_ERROR_CODES, message: string,
  details: Readonly<Record<string, string | readonly string[]>> = {},
) {
  return Object.assign(new Error(message), { code: MODELING_ERROR_CODES[code], details })
}

/**
 * Recognizes a missing file without masking access errors.
 * @param error - filesystem failure.
 * @returns whether the path was missing.
 */
export function isMissing(error: unknown): boolean {
  return error instanceof Error && 'code' in error && error.code === 'ENOENT'
}

/**
 * Compares native absolute paths with the Host's filesystem case convention.
 * @param path - native path.
 * @returns normalized comparison key.
 */
export function pathKey(path: string): string {
  const clean = resolve(path)
  return windows ? clean.toLowerCase() : clean
}

/**
 * Checks component-based containment, including equality.
 * @param parent - containing native path.
 * @param child - candidate native path.
 * @returns whether the child is in the parent.
 */
export function containsPath(parent: string, child: string): boolean {
  const suffix = relative(pathKey(parent), pathKey(child))
  return suffix !== '..' && !suffix.startsWith('..' + sep) && !isAbsolute(suffix)
}

/**
 * Resolves an existing path or its nearest existing ancestor. Broken links
 * and inaccessible components fail closed.
 * @param absolute - path to resolve.
 * @returns physical spelling with any nonexistent suffix reattached.
 */
export function physicalPath(absolute: string): string {
  const suffix: string[] = []
  let cursor = absolute
  for (;;) {
    try {
      return join(realpathSync.native(cursor), ...suffix)
    } catch (error) {
      if (!isMissing(error)) throw error
      try {
        lstatSync(cursor)
      } catch (statError) {
        if (!isMissing(statError)) throw statError
        const parent = dirname(cursor)
        if (parent === cursor) throw error
        suffix.unshift(cursor.slice(parent.length).replace(/^[\\/]+/, ''))
        cursor = parent
        continue
      }
      throw error
    }
  }
}

/**
 * Resolves a tool argument as both lexical and physical paths.
 * @param cwd - native tool working directory.
 * @param path - parsed path argument.
 * @returns spellings to inspect before allowing a write.
 */
export function toolPaths(cwd: string, path: string): readonly string[] {
  const lexical = toolLexicalPath(cwd, path)
  const raw = windows || isAbsolute(path) ? lexical : cwd + sep + path
  return [lexical, physicalPath(raw)]
}

/**
 * Computes the lexical spelling without touching the filesystem.
 * @param cwd - native tool working directory.
 * @param path - parsed path argument.
 * @returns normalized absolute spelling.
 */
export function toolLexicalPath(cwd: string, path: string): string {
  if (windows) {
    const plain = path.replace(/^\\\\\?\\UNC\\/i, '\\\\').replace(/^\\\\\?\\(?=[a-z]:)/i, '')
    const root = parse(plain).root
    const parts = plain.slice(root.length).split(/[\\/]/).map(part =>
      part === '.' || part === '..' ? part : part.replace(/[:].*$/, '').replace(/[. ]+$/, ''))
    return resolve(cwd, root + parts.join(sep))
  }
  return resolve(cwd, path)
}

/**
 * Identifies a subtree reserved by the version engine or excluded from scans.
 * @param name - a single path component.
 * @returns whether the name is excluded from workspace snapshots.
 */
export function isExcluded(name: string): boolean {
  return excludedNames.has(name.toLowerCase())
}

/**
 * Checks a project-relative active path before it can reach host I/O.
 * @param path - portable active relative path.
 */
export function assertActivePath(path: string): void {
  if (!relativePathSchema.safeParse(path).success || path.split('/').some(isExcluded)) {
    throw projectError('INVALID_INPUT', 'Expected a path within the active workspace', { path })
  }
}

/**
 * Validates a native root and canonicalizes aliases before deriving project identity.
 * @param input - absolute workspace path.
 * @returns physical workspace root.
 */
export function workspaceRootPath(input: string): string {
  if (!isAbsolute(input)) throw projectError('INVALID_INPUT', 'Workspace root must be absolute')
  try {
    const root = realpathSync.native(input)
    if (root === parse(root).root || root.split(sep).some(isExcluded) || !lstatSync(root).isDirectory()) {
      throw projectError('INVALID_INPUT', 'Expected a workspace directory')
    }
    return root
  } catch (error) {
    if (!isMissing(error)) throw error
    throw projectError('NOT_FOUND', 'Workspace directory does not exist')
  }
}

/**
 * Verifies containment and rejects symlinks throughout a managed path, including
 * at the workspace root. Managed writes must use their original directory entries.
 * @param root - canonical workspace root.
 * @param path - relative path inside the root.
 * @returns a native Host path for I/O.
 */
export function managedPath(root: string, path: string): string {
  if (!relativePathSchema.safeParse(path).success) {
    throw projectError('INVALID_INPUT', 'Expected a portable relative path', { path })
  }
  let target = root
  for (const part of ['', ...path.split('/')]) {
    target = join(target, part)
    try {
      if (lstatSync(target).isSymbolicLink()) {
        throw projectError('CONFLICT', 'Symbolic links are not valid managed paths', { path })
      }
    } catch (error) {
      if (!isMissing(error)) throw error
      break
    }
  }
  target = join(root, path)
  if (pathKey(target) !== pathKey(physicalPath(target))) {
    throw projectError('CONFLICT', 'Managed path does not resolve to its workspace entry', { path })
  }
  return target
}
