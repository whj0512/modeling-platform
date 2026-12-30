/** Checks platform package boundaries, effect ownership and staged-project text conventions. */
import { readdir, readFile } from 'node:fs/promises'
import { join, relative, sep } from 'node:path'
import ts from 'typescript'

import { sourceIssues, verifyImport } from './invariant-rules.ts'

const root = join(import.meta.dirname, '..')
const issues: string[] = []

async function* files(directory: string): AsyncGenerator<string> {
  for (const item of await readdir(directory, { withFileTypes: true })) {
    // The private Web profile contains user conversations, credentials and third-party Skills.
    if (directory === root && item.isDirectory() && /^\.dsh-web(?:\.import-[a-zA-Z0-9]{6})?$/.test(item.name)) continue
    const path = join(directory, item.name)
    if (item.isDirectory() && !['.git', 'lib', 'node_modules', 'coverage'].includes(item.name)) yield* files(path)
    if (item.isFile() && /\.(?:md|tsx?|[cm]?js|json|ya?ml|css)$/.test(item.name)) yield path
  }
}

for await (const file of files(root)) {
  const path = relative(root, file).split(sep).join('/')
  const content = await readFile(file, 'utf8')
  const role = /^packages\/dsh-modeling-([a-z-]+)\//.exec(path)?.[1]
  if (/\r|[\t ]+$/m.test(content) || !content.endsWith('\n') || content.endsWith('\n\n')) {
    issues.push(path + ' must use LF with one final newline and no trailing whitespace')
  }
  if (/^(?:packages|examples)\/[^/]+\/(?:src|tests)\/.*\.tsx?$/.test(path) || /^scripts\/.*\.ts$/.test(path)) {
    issues.push(...sourceIssues(path, content))
  }
  if (/^(?:(?:packages|examples)\/[^/]+\/)?package\.json$/.test(path)) {
    const manifest = ts.parseConfigFileTextToJson(path, content)
    const spec: unknown = manifest.config
    if (spec !== null && typeof spec === 'object') {
      for (const property of ['dependencies', 'devDependencies', 'peerDependencies']) {
        const section: unknown = Reflect.get(spec, property)
        if (section !== null && typeof section === 'object') {
          for (const name of Object.keys(section)) {
            // Shared React version peers belong only to the Client packages.
            verifyImport(role ?? 'extension', name, (message) => { issues.push(path + ' ' + message) })
            const version: unknown = Reflect.get(section, name)
            if (/^(?:@types\/)?react(?:-dom)?$/.test(name) && !/^[~^]?18\./.test(String(version))) {
              issues.push(path + ' INV-10: ' + name + ' must target React 18')
            }
            if (name === 'zod' && !/^[~^]?4\./.test(String(version))) issues.push(path + ' must target Zod 4')
          }
        }
      }
    }
  }
  if (path.endsWith('/cordis.patch.yml') && /name:\s*['"]?@modeling\/\S+\/client\b/.test(content)) {
    issues.push(path + ' must name plugin package roots')
  }
}

if (issues.length > 0) {
  for (const issue of issues) console.error(issue)
  process.exitCode = 1
} else {
  console.log('Modeling platform invariant checks passed')
}
