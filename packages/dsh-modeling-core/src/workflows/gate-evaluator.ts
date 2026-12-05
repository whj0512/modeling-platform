/** Evaluates declared predicates over Skill output without interpreting executable code. */
import { readFile } from 'node:fs/promises'
import { assertNever, jsonValueSchema } from '@modeling/dsh-modeling-protocol'
import type { GateEvaluationRule, WorkflowRunCheckpoint } from '@modeling/dsh-modeling-protocol'

import { assertActivePath, managedPath, projectError } from '../projects/path-safety.ts'

type Json = ReturnType<typeof jsonValueSchema.parse>
type Details = WorkflowRunCheckpoint['gateResults'][number]['details']
type Comparison = '==' | '!=' | '<' | '<=' | '>' | '>='
type Expression =
  | { readonly kind: 'literal'; readonly value: Json }
  | { readonly kind: 'path'; readonly segments: readonly string[] }
  | { readonly kind: 'not'; readonly operand: Expression }
  | { readonly kind: 'and' | 'or'; readonly left: Expression; readonly right: Expression }
  | { readonly kind: 'comparison'; readonly operator: Comparison; readonly left: Expression; readonly right: Expression }
  | { readonly kind: 'every' | 'some'; readonly array: Expression; readonly predicate: Expression }

const lexeme = /\s+|"(?:[^"\\\r\n]|\\.)*"|'(?:[^'\\\r\n]|\\.)*'|\d+(?:\.\d+)?|[A-Za-z_$][\w$-]*|==|!=|<=|>=|&&|\|\||[!<>()\[\].-]/gy
const comparisons: ReadonlySet<string> = new Set(['==', '!=', '<', '<=', '>', '>='])
const properties = /^[\w$-]+$/
const inaccessible = new Set(['constructor', 'prototype', '__proto__'])

function invalid(message: string) {
  return projectError('INVALID_WORKFLOW', message)
}

function tokenize(input: string): string[] {
  if (input.length > 4096) throw invalid('Gate expression exceeds the length limit')
  const tokens: string[] = []
  let offset = 0
  while (offset < input.length) {
    lexeme.lastIndex = offset
    const token = lexeme.exec(input)?.[0]
    if (token === undefined) throw invalid('Invalid character in gate expression')
    offset += token.length
    if (token.trim() !== '') tokens.push(token)
  }
  if (tokens.length > 256) throw invalid('Gate expression exceeds the token limit')
  return tokens
}

class Parser {
  private index = 0

  constructor(private readonly tokens: readonly string[]) {}

  parse(): Expression {
    const expression = this.or()
    if (this.tokens[this.index] !== undefined) throw invalid('Unexpected gate expression token')
    return expression
  }

  private take(token: string): boolean {
    if (this.tokens[this.index] !== token) return false
    this.index++
    return true
  }

  private expect(token: string): void {
    if (!this.take(token)) throw invalid('Expected ' + token + ' in gate expression')
  }

  private or(): Expression {
    let left = this.and()
    while (this.take('||')) left = { kind: 'or', left, right: this.and() }
    return left
  }

  private and(): Expression {
    let left = this.compare()
    while (this.take('&&')) left = { kind: 'and', left, right: this.compare() }
    return left
  }

  private compare(): Expression {
    const left = this.unary()
    const operator = this.tokens[this.index]
    if (operator === undefined || !comparisons.has(operator)) return left
    this.index++
    return { kind: 'comparison', operator: operator as Comparison, left, right: this.unary() }
  }

  private unary(): Expression {
    if (this.take('!')) return { kind: 'not', operand: this.unary() }
    if (this.take('(')) {
      const expression = this.or()
      this.expect(')')
      return expression
    }
    const token = this.tokens[this.index++]
    if (token === undefined) throw invalid('Expected a gate expression operand')
    if (token === 'true' || token === 'false' || token === 'null' || /^\d/.test(token) || token.startsWith('"')) {
      return { kind: 'literal', value: jsonValueSchema.parse(JSON.parse(token)) }
    }
    if (token.startsWith("'")) return { kind: 'literal', value: token.slice(1, -1).replace(/\\(['\\])/g, '$1') }
    if (token === '-') {
      const number = this.tokens[this.index++]
      if (number === undefined || !/^\d/.test(number)) throw invalid('Expected a numeric literal after minus')
      return { kind: 'literal', value: -Number(number) }
    }
    const segments = [token]
    this.checkProperty(token)
    while (this.tokens[this.index] === '.' || this.tokens[this.index] === '[') {
      if (this.take('[')) {
        const segment = this.tokens[this.index++]
        if (segment === undefined || !/^\d+$/.test(segment)) throw invalid('Expected a numeric array index')
        segments.push(segment)
        this.expect(']')
        continue
      }
      this.expect('.')
      const segment = this.tokens[this.index++]
      if (segment === undefined) throw invalid('Expected a gate property')
      this.checkProperty(segment)
      if ((segment === 'every' || segment === 'some') && this.take('(')) {
        const predicate = this.or()
        this.expect(')')
        return { kind: segment, array: { kind: 'path', segments }, predicate }
      }
      segments.push(segment)
    }
    return { kind: 'path', segments }
  }

  private checkProperty(property: string): void {
    if (!properties.test(property) || inaccessible.has(property)) throw invalid('Invalid gate property')
  }
}

function readProperty(value: Json | undefined, segment: string): Json | undefined {
  if (typeof value === 'string') return segment === 'length' ? value.length : undefined
  if (Array.isArray(value)) {
    if (segment === 'length') return value.length
    return /^\d+$/.test(segment) ? value[Number(segment)] : undefined
  }
  return value !== null && typeof value === 'object' && Object.hasOwn(value, segment) ? value[segment] : undefined
}

function boolean(value: Json | undefined): boolean {
  if (typeof value !== 'boolean') throw invalid('Gate predicates must evaluate to a boolean')
  return value
}

function compare(operator: Comparison, left: Json | undefined, right: Json | undefined): boolean {
  if (left === undefined || right === undefined) throw invalid('Gate operand is missing from the artifact')
  if (typeof left === 'object' && left !== null || typeof right === 'object' && right !== null) {
    throw invalid('Gate comparisons require scalar operands')
  }
  if (operator === '==') return left === right
  if (operator === '!=') return left !== right
  if (typeof left !== 'number' || typeof right !== 'number') throw invalid('Ordered gate comparisons require numbers')
  switch (operator) {
    case '<': return left < right
    case '<=': return left <= right
    case '>': return left > right
    case '>=': return left >= right
    default: return assertNever(operator)
  }
}

function evaluate(expression: Expression, root: Json, item?: Json): Json | undefined {
  switch (expression.kind) {
    case 'literal': return expression.value
    case 'path': {
      const [first, ...rest] = expression.segments
      if (first === undefined) return undefined
      const start = first === '$' ? root : first === 'item' ? item : readProperty(item === undefined ? root : item, first)
      return rest.reduce<Json | undefined>(readProperty, start)
    }
    case 'not': return !boolean(evaluate(expression.operand, root, item))
    case 'and': return boolean(evaluate(expression.left, root, item)) && boolean(evaluate(expression.right, root, item))
    case 'or': return boolean(evaluate(expression.left, root, item)) || boolean(evaluate(expression.right, root, item))
    case 'comparison': return compare(expression.operator, evaluate(expression.left, root, item), evaluate(expression.right, root, item))
    case 'every':
    case 'some': {
      const array = evaluate(expression.array, root, item)
      if (!Array.isArray(array)) throw invalid('Gate quantifiers require a JSON array')
      const check = (entry: Json) => boolean(evaluate(expression.predicate, root, entry))
      return expression.kind === 'every' ? array.every(check) : array.some(check)
    }
    default: return assertNever(expression)
  }
}

/**
 * Rejects invalid syntax at workflow publication or Dry-Run.
 * @param expression - declarative JSON predicate.
 */
export function validateGateExpression(expression: string): void {
  new Parser(tokenize(expression)).parse()
}

/** Context supplied to deterministic gate evaluators. */
export interface GateContext {
  readonly root: string
  readonly artifactDirectory?: string
  readonly exitCode?: number
  readonly signal: AbortSignal
}

/** Result of a custom or built-in gate rule. */
export interface GateEvaluation {
  readonly passed: boolean
  readonly details: Details
}

/** In-process extension evaluator for deterministic gate decisions. */
export type GateEvaluator = (context: GateContext) => Promise<GateEvaluation>

/**
 * Evaluates one gate using only the declared evidence.
 * @param rule - predicate, exit code or registered evaluator reference.
 * @param context - workspace and upstream execution facts.
 * @param lookup - registered deterministic extensions.
 * @returns the decision and its evidence.
 */
export async function evaluateGate(
  rule: GateEvaluationRule, context: GateContext, lookup: (id: string) => GateEvaluator | undefined,
): Promise<GateEvaluation> {
  context.signal.throwIfAborted()
  switch (rule.kind) {
    case 'exit-code': return {
      passed: context.exitCode === rule.expectedExitCode,
      details: { actual: context.exitCode ?? null, expected: rule.expectedExitCode },
    }
    case 'custom-evaluator': {
      const custom = lookup(rule.evaluatorId)
      if (custom === undefined) throw invalid('Gate evaluator is not registered: ' + rule.evaluatorId)
      return custom(context)
    }
    case 'json-expr': {
      const path = context.artifactDirectory === undefined ? rule.artifactRelPath : context.artifactDirectory + '/' + rule.artifactRelPath
      assertActivePath(path)
      const text = await readFile(managedPath(context.root, path), { encoding: 'utf8', signal: context.signal })
      const artifact = jsonValueSchema.parse(JSON.parse(text.replace(/^\uFEFF/, '')))
      const passed = boolean(evaluate(new Parser(tokenize(rule.expr)).parse(), artifact))
      const metrics = readProperty(artifact, 'summary')
      const blockers = readProperty(artifact, 'blocking_requirement_ids') ?? readProperty(artifact, 'blocking_items')
        ?? readProperty(artifact, 'issues') ?? readProperty(artifact, 'failed')
      return {
        passed, details: {
          artifactPath: path, ...(metrics === undefined ? {} : { metrics }),
          ...(Array.isArray(blockers) ? { blockers: blockers.slice(0, 100), blockerCount: blockers.length } : {}),
        },
      }
    }
    default: return assertNever(rule)
  }
}
