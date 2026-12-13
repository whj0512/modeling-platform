/** Checks platform package boundaries, effect ownership and staged-project text conventions. */
import { readdir, readFile } from 'node:fs/promises'
import { join, relative, sep } from 'node:path'
import ts from 'typescript'

const root = join(import.meta.dirname, '..')
const issues: string[] = []
const roles = new Map([
  ['protocol', []],
  ['core', ['protocol']],
  ['ui', ['protocol']],
  ['visualizers', ['protocol', 'ui']],
  ['bundle', ['core', 'ui', 'visualizers']],
])
const forbiddenSlots = new Set([
  'hoc', 'conversation.chat.markdown.fence', 'conversation.chat.user.before',
  'conversation.hero.frame', 'useContextMenu',
])
const forbiddenCalls = new Set(['appendPluginRecord', '$on', 'eval', 'randomUUID'])
const cordisServices = new Set([
  'slots', 'resources', 'documentPreviews', 'inputTriggers', 'tools', 'remote', 'connection', 'locale', 'storageDomain',
])
const cordisServicePattern = /^(?:this\.)?ctx\.(\w+)\./
const registrationCalls = new Set(['register', 'registerSource', 'inject', 'intercept', 'guard', 'open', '$mount'])

async function* files(directory: string): AsyncGenerator<string> {
  for (const item of await readdir(directory, { withFileTypes: true })) {
    const path = join(directory, item.name)
    if (item.isDirectory() && !['.git', 'lib', 'node_modules', 'coverage'].includes(item.name)) yield* files(path)
    if (item.isFile() && /\.(?:md|tsx?|[cm]?js|json|ya?ml|css)$/.test(item.name)) yield path
  }
}

function inEffect(node: ts.Node): boolean {
  for (let parent = node.parent; !ts.isSourceFile(parent); parent = parent.parent) {
    if (ts.isCallExpression(parent) && /^(?:this\.)?ctx\.effect$/.test(parent.expression.getText())) return true
  }
  return false
}

function verifyImport(role: string, spec: string, report: (message: string) => void): void {
  const peer = /^@modeling\/dsh-modeling-([a-z-]+)(?:\/|$)/.exec(spec)?.[1]
  if (peer !== undefined && !roles.get(role)?.includes(peer)) report('Forbidden modeling dependency ' + spec)
  if (['protocol', 'core'].includes(role) && /^react(?:-dom)?(?:\/|$)/.test(spec)) report('React dependency ' + spec)
  if (role === 'protocol' && spec.startsWith('node:')) report('Node dependency ' + spec)
  if (/^(?:simple-git|isomorphic-git|nodegit)(?:\/|$)/.test(spec)) report('Git dependency ' + spec)
}

function verifySource(path: string, content: string, role: string): void {
  const source = ts.createSourceFile(path, content, ts.ScriptTarget.Latest, true)
  const visit = (node: ts.Node) => {
    const line = source.getLineAndCharacterOfPosition(node.getStart(source)).line + 1
    const report = (message: string) => { issues.push(`${path}:${line} ${message}`) }
    if ((ts.isImportDeclaration(node) || ts.isExportDeclaration(node))
      && node.moduleSpecifier && ts.isStringLiteral(node.moduleSpecifier)) {
      verifyImport(role, node.moduleSpecifier.text, report)
    }
    if (ts.isStringLiteral(node) && forbiddenSlots.has(node.text)) report('Unavailable Harness slot ' + node.text)
    if (ts.isStringLiteralLike(node) && node.text === '@modeling/tab-graph') {
      report('INV-10: GraphDB relationship graphs belong in the modeling workbench')
    }
    if (ts.isNewExpression(node) && node.expression.getText() === 'Function') report('Dynamic Function construction')
    if (ts.isCallExpression(node)) {
      const member = ts.isPropertyAccessExpression(node.expression) ? node.expression.name.text : node.expression.getText()
      const target = node.expression.getText()
      if (forbiddenCalls.has(member) || target.endsWith('.rpc.intercept')) report('Forbidden call ' + target)
      const service = cordisServicePattern.exec(target)?.[1] ?? ''
      const registration = registrationCalls.has(member) && (cordisServices.has(service) || service.startsWith('modeling'))
      if ((registration || target === 'ctx.on') && !inEffect(node)) {
        report('Cordis registration outside ctx.effect: ' + target)
      }
      if (member === 'fetch' && ['ui', 'visualizers'].includes(role)
        && !path.includes('/transport/') && !target.startsWith('ctx.connection.')) report('Direct Client fetch')
      if (node.expression.kind === ts.SyntaxKind.ImportKeyword) {
        for (const argument of node.arguments.slice(0, 1)) {
          if (ts.isStringLiteral(argument)) verifyImport(role, argument.text, report)
        }
      }
    }
    ts.forEachChild(node, visit)
  }
  visit(source)
}

for await (const file of files(root)) {
  const path = relative(root, file).split(sep).join('/')
  const content = await readFile(file, 'utf8')
  const role = /^packages\/dsh-modeling-([a-z-]+)\//.exec(path)?.[1]
  if (path !== 'AGENTS.md' && (/\r|[\t ]+$/m.test(content) || !content.endsWith('\n') || content.endsWith('\n\n'))) {
    issues.push(path + ' must use LF with one final newline and no trailing whitespace')
  }
  if (role !== undefined && /\/src\/.*\.tsx?$/.test(path)) verifySource(path, content, role)
  if (role !== undefined && /\/package\.json$/.test(path)) {
    const manifest = ts.parseConfigFileTextToJson(path, content)
    const spec: unknown = manifest.config
    if (spec !== null && typeof spec === 'object') {
      for (const property of ['dependencies', 'devDependencies', 'peerDependencies']) {
        const section: unknown = Reflect.get(spec, property)
        if (section !== null && typeof section === 'object') {
          for (const name of Object.keys(section)) {
            // Shared React version peers belong only to the Client packages.
            verifyImport(role, name, (message) => { issues.push(path + ' ' + message) })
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
