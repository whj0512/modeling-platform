/** Pure TypeScript checks shared by the workspace scanner and its regression fixtures. */
import { isBuiltin } from 'node:module'
import { posix } from 'node:path'
import ts from 'typescript'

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
const services = new Set([
  'slots', 'resources', 'documentPreviews', 'sidebarRightTabs', 'inputTriggers', 'tools', 'remote', 'connection', 'locale', 'storageDomain',
])
const registrations = new Set([
  'register', 'registerSource', 'registerGateEvaluator', 'registerWorkflowTemplate', 'inject', 'intercept', 'guard', 'open', '$mount',
])

function unwrap(node: ts.Expression): ts.Expression {
  return ts.isParenthesizedExpression(node) ? unwrap(node.expression) : node
}

function targetName(expression: ts.Expression): string {
  const node = unwrap(expression)
  if (ts.isPropertyAccessExpression(node)) return targetName(node.expression) + '.' + node.name.text
  if (ts.isElementAccessExpression(node) && ts.isStringLiteralLike(node.argumentExpression)) {
    return targetName(node.expression) + '.' + node.argumentExpression.text
  }
  if (ts.isIdentifier(node)) return node.text
  return node.kind === ts.SyntaxKind.ThisKeyword ? 'this' : ''
}

function inEffect(node: ts.Node): boolean {
  for (let parent = node.parent; !ts.isSourceFile(parent); parent = parent.parent) {
    if (!ts.isArrowFunction(parent) && !ts.isFunctionExpression(parent)) continue
    const call = parent.parent
    if (ts.isCallExpression(call) && call.arguments[0] === parent && /(?:^|\.)ctx\.effect$/.test(targetName(call.expression))) return true
  }
  return false
}

function isRegistration(target: string, member: string): boolean {
  if (/(?:^|\.)ctx\.(?:on|provide)$/.test(target) || target.endsWith('.connection.fetch.register')) return true
  const service = /(?:^|\.)ctx\.(\w+)\./.exec(target)?.[1] ?? ''
  return registrations.has(member) && (services.has(service) || service.startsWith('modeling'))
}

/**
 * Check declared dependencies and imports against the same package topology.
 * @param role - owning package or extension role.
 * @param spec - unmodified module specifier.
 * @param report - location-aware diagnostic sink.
 */
export function verifyImport(role: string, spec: string, report: (message: string) => void): void {
  const peer = /^@modeling\/dsh-modeling-([a-z-]+)(?:\/|$)/.exec(spec)?.[1]
  if (peer !== undefined && role !== 'extension' && !roles.get(role)?.includes(peer)) report('Forbidden modeling dependency ' + spec)
  if (['protocol', 'core'].includes(role) && /^(?:@types\/)?react(?:-dom)?(?:\/|$)/.test(spec)) report('React dependency ' + spec)
  if (role === 'protocol' && (spec.startsWith('node:') || isBuiltin(spec) || spec === '@types/node')) report('Node dependency ' + spec)
  if (/^(?:simple-git|isomorphic-git|nodegit)(?:\/|$)/.test(spec)) report('INV-11: Git dependency ' + spec)
  if (/^(?:node:)?vm$/.test(spec)) report('INV-09: dynamic evaluation via ' + spec)
  if (/^(?:antd|@ant-design\/icons)(?:\/|$)/.test(spec)) report('INV-10: forbidden UI dependency ' + spec)
}

function checkCall(node: ts.CallExpression, client: boolean, report: (message: string) => void): void {
  const target = targetName(node.expression)
  const member = target.split('.').at(-1) ?? ''
  const first = node.arguments.at(0)
  const literal = first && ts.isStringLiteralLike(first) ? first.text : ''
  if (forbiddenCalls.has(member) || member === 'Function' || target.endsWith('.rpc.intercept')
    || target.endsWith('.rpc.handle') && literal === '/modeling') report('Forbidden call ' + target)
  if (target.endsWith('.userQuestions.ask')) report('INV-07: use a Root Session checkpoint')
  if (/(?:^|\.)ctx\.systemPrompt(?:\.|$)/.test(target)) report('INV-06: automatic prompt routing')
  if (target.endsWith('.skills.registerProvider')) report('INV-04: use the native Skill provider')
  if (isRegistration(target, member) && !inEffect(node)) report('INV-12: Cordis registration outside ctx.effect: ' + target)
  if (client && member === 'fetch' && !target.startsWith('ctx.connection.')) report('Direct Client fetch')
  if (/^(?:spawn|exec|execFile)(?:Sync)?$/.test(member) && /^(?:.*[/\\])?git(?:\.exe)?(?:\s|$)/i.test(literal)) {
    report('INV-11: Git process')
  }
  if (member === 'setTimeout' && first && ts.isStringLiteralLike(first)) report('INV-09: string timer')
}

/**
 * Inspect a workspace source file without evaluating its contents.
 * @param path - repository-relative path with forward slashes.
 * @param content - TypeScript input.
 * @returns diagnostics with file and one-based line number.
 */
export function sourceIssues(path: string, content: string): string[] {
  const issues: string[] = []
  const role = /^packages\/dsh-modeling-([a-z-]+)\//.exec(path)?.[1] ?? 'extension'
  const production = path.includes('/src/')
  const client = (['ui', 'visualizers'].includes(role) || path.includes('/src/client/')) && !path.includes('/transport/')
  const source = ts.createSourceFile(path, content, ts.ScriptTarget.Latest, true)
  function visit(node: ts.Node): void {
    const report = (message: string) => {
      const line = source.getLineAndCharacterOfPosition(node.getStart(source)).line + 1
      issues.push(path + ':' + String(line) + ' ' + message)
    }
    if (ts.isAsExpression(node) || ts.isTypeAssertionExpression(node)) {
      const inner = unwrap(node.expression)
      if ((ts.isAsExpression(inner) || ts.isTypeAssertionExpression(inner)) && inner.type.kind === ts.SyntaxKind.UnknownKeyword) {
        report('Double assertion through unknown')
      }
    }
    if (ts.isVoidExpression(node)) {
      const call = unwrap(node.expression)
      if (ts.isCallExpression(call) && (!targetName(call.expression).endsWith('.catch') || !call.arguments.length)) {
        report('Await the call or handle rejection with .catch(handler)')
      }
    }
    if (ts.isExportAssignment(node)
      || ts.canHaveModifiers(node) && ts.getModifiers(node)?.some(m => m.kind === ts.SyntaxKind.DefaultKeyword)) {
      report('Use named exports')
    }
    if ((ts.isPropertyAccessExpression(node) || ts.isElementAccessExpression(node))
      && /^(?:it|test|describe|suite)(?:\.\w+)*\.(only|skip)$/.test(targetName(node))) {
      report('Focused or skipped test')
    }
    if (production) {
      if (ts.isStringLiteralLike(node)) {
        if (forbiddenSlots.has(node.text)) report('INV-12: unavailable Harness slot ' + node.text)
        if (node.text === '@modeling/tab-graph') report('INV-10: GraphDB belongs in the modeling workbench')
        if (/^@modeling\/tab-skills?$/.test(node.text)) report('INV-05: Skill assets belong in the main panel')
        if (node.text === 'conversation.input.left' || node.text === 'modeling_propose_scenario') report('INV-06: manual slash trigger only')
        if (node.text.startsWith('modeling-workflow/')) report('INV-02: custom Session event')
        if (/^modeling\/[a-z][\w-]*$/.test(node.text) && !path.endsWith('/dsh-modeling-protocol/src/common.ts')) {
          report('Use MODELING_ERROR_CODES')
        }
      }
      if (ts.isNewExpression(node) && targetName(node.expression).split('.').at(-1) === 'Function') report('Dynamic Function construction')
      if (ts.isCallExpression(node)) checkCall(node, client, report)
      if (role === 'core' && ts.isImportDeclaration(node) && ts.isStringLiteral(node.moduleSpecifier)
        && /^(?:node:)?fs(?:\/promises)?$/.test(node.moduleSpecifier.text)) {
        const bindings = node.importClause?.namedBindings
        if (bindings && ts.isNamedImports(bindings)
          && bindings.elements.some(item => /^writeFile(?:Sync)?$/.test((item.propertyName ?? item.name).text))) {
          report('INV-11: use writeFileAtomic for replacement writes')
        }
      }
      const spec = moduleName(node)
      if (spec !== undefined) {
        verifyImport(role, spec, report)
        if (spec.startsWith('.') && !/\.(?:tsx?|css\?inline)$/.test(spec)) report('Missing source extension ' + spec)
        if (spec.startsWith('.') && !posix.join(posix.dirname(path), spec).startsWith(path.split('/').slice(0, 2).join('/') + '/')) {
          report('Use package names for cross-package imports')
        }
      }
    }
    ts.forEachChild(node, visit)
  }
  visit(source)
  return issues
}

function moduleName(node: ts.Node): string | undefined {
  if ((ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) && node.moduleSpecifier && ts.isStringLiteral(node.moduleSpecifier)) {
    return node.moduleSpecifier.text
  }
  if (ts.isImportTypeNode(node) && ts.isLiteralTypeNode(node.argument) && ts.isStringLiteral(node.argument.literal)) {
    return node.argument.literal.text
  }
  if (ts.isCallExpression(node) && node.expression.kind === ts.SyntaxKind.ImportKeyword) {
    const spec = node.arguments.at(0)
    if (spec && ts.isStringLiteralLike(spec)) return spec.text
  }
  return undefined
}
