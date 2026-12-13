/** Source-aware cursor for the DSL visualization subset. */
import { MODELING_ERROR_CODES } from '@modeling/dsh-modeling-protocol'

/** An identifier together with its source offset for reference diagnostics. */
export interface DslName {
  readonly text: string
  readonly offset: number
}

/** A source-positioned diagnostic, with UTF-16 columns for the editor. */
export class DslReader {
  private readonly text: string
  private offset = 0

  /**
   * Starts a cursor on a DSL buffer.
   * @param source - editor text with optional UTF-8 BOM.
   */
  constructor(source: string) {
    this.text = source.replace(/^\uFEFF/, '')
  }

  /**
   * Reports a syntax or reference failure.
   * @param message - diagnostic for the editor.
   * @param offset - offset of the failing token.
   */
  fail(message: string, offset = this.position()): never {
    const lines = this.text.slice(0, offset).split(/\r\n|\n|\r/)
    throw Object.assign(new Error(message), {
      code: MODELING_ERROR_CODES.INVALID_INPUT,
      details: { line: lines.length, column: (lines.at(-1)?.length ?? 0) + 1, message },
    })
  }

  private position(): number {
    for (;;) {
      this.scan(/\s+/y)
      if (this.text.startsWith('//', this.offset)) {
        this.scan(/\/\/[^\r\n]*/y)
      } else if (this.text.startsWith('/*', this.offset)) {
        const end = this.text.indexOf('*/', this.offset + 2)
        if (end === -1) this.fail('Unterminated block comment', this.offset)
        this.offset = end + 2
      } else {
        return this.offset
      }
    }
  }

  private scan(pattern: RegExp): string | undefined {
    pattern.lastIndex = this.offset
    const found = pattern.exec(this.text)
    if (found === null) return undefined
    this.offset = pattern.lastIndex
    return found[0]
  }

  /**
   * Consumes a punctuation token when present.
   * @param token - punctuation to look for.
   * @returns whether it was consumed.
   */
  take(token: string): boolean {
    this.position()
    if (!this.text.startsWith(token, this.offset)) return false
    this.offset += token.length
    return true
  }

  /**
   * Consumes required syntax punctuation.
   * @param token - required punctuation.
   */
  expect(token: string): void {
    if (!this.take(token)) this.fail('Expected ' + token)
  }

  /**
   * Consumes a complete keyword if present.
   * @param word - keyword.
   * @returns whether it was consumed.
   */
  keyword(word: string): boolean {
    this.position()
    if (!this.text.startsWith(word, this.offset) || /[\p{L}\p{N}_%-]/u.test(this.text[this.offset + word.length] ?? '')) return false
    this.offset += word.length
    return true
  }

  /**
   * Consumes a required keyword.
   * @param word - required keyword.
   */
  expectKeyword(word: string): void {
    if (!this.keyword(word)) this.fail('Expected ' + word)
  }

  /**
   * Reads a DSL identifier including the punctuation used in native Skill output.
   * @returns the identifier with its source position.
   */
  name(): DslName {
    const offset = this.position()
    const text = this.scan(/[\p{L}\p{N}_/][\p{L}\p{N}_/%()\-]*/uy)
    if (text === undefined) this.fail('Expected a name', offset)
    return { text, offset }
  }

  /**
   * Reads a quoted string and preserves unknown escape sequences.
   * @returns the unquoted value.
   */
  string(): string {
    const offset = this.position()
    const text = this.scan(/"(?:\\[\s\S]|[^"\\\r\n])*"|'(?:\\[\s\S]|[^'\\\r\n])*'/y)
    if (text === undefined) this.fail('Expected a quoted string', offset)
    if (text.startsWith('"')) {
      try {
        const value: unknown = JSON.parse(text)
        if (typeof value === 'string') return value
      } catch (_error) {
        // Native DSL may contain script strings with escapes outside JSON.
      }
    }
    return text.slice(1, -1).replace(/\\(['"\\nrt])/g, (_match, escaped: string) => {
      switch (escaped) {
        case 'n': return '\n'
        case 'r': return '\r'
        case 't': return '\t'
        default: return escaped
      }
    })
  }

  /**
   * Reads a signed integer.
   * @returns the numeric value.
   */
  integer(): number {
    const offset = this.position()
    const value = Number(this.scan(/[+-]?\d+/y))
    if (!Number.isSafeInteger(value)) this.fail('Expected an integer', offset)
    return value
  }

  /**
   * Reads an explicit boolean keyword.
   * @returns the boolean value.
   */
  boolean(): boolean {
    if (this.keyword('true')) return true
    if (this.keyword('false')) return false
    return this.fail('Expected true or false')
  }

  /**
   * Reads a balanced ESD condition for display, without evaluating it.
   * @returns condition text with white space trimmed.
   */
  condition(): string {
    this.expect('(')
    const start = this.offset
    const closing = [')']
    while (closing.length > 0) {
      const pos = this.position()
      const char = this.text[pos]
      if (char === "'" || char === '"') {
        this.string()
        continue
      }
      if (char === '(' || char === '[') closing.push(char === '(' ? ')' : ']')
      if (char === ')' || char === ']') {
        if (char !== closing.pop()) this.fail('Unbalanced condition', pos)
      }
      if (char === undefined || char === '{' || char === '}') this.fail('Expected end of condition', pos)
      this.offset++
    }
    const condition = this.text.slice(start, this.offset - 1).trim()
    if (condition === '') this.fail('Expected a condition', start)
    return condition
  }

  /**
   * Parses an array with the native comma-optional layout.
   * @param item - item reader.
   * @returns array contents.
   */
  list<T>(item: () => T): T[] {
    this.expect('[')
    const items: T[] = []
    while (!this.take(']')) {
      items.push(item())
      this.take(',')
    }
    return items
  }

  /**
   * Reads a field block with optional commas and checks duplicate names.
   * @param readers - supported field names and value readers.
   * @param withoutColon - legacy fields that permit omission of the colon.
   * @returns declared fields by name.
   */
  fields<T extends Record<string, unknown>>(readers: { [K in keyof T]: () => T[K] }, withoutColon?: keyof T): Partial<T> {
    this.expect('{')
    const result: Partial<T> = {}
    while (!this.take('}')) {
      const key = this.name()
      if (!Object.hasOwn(readers, key.text)) this.fail('Unexpected field ' + key.text, key.offset)
      const name = key.text as keyof T
      if (Object.hasOwn(result, name)) this.fail('Duplicate field ' + key.text, key.offset)
      if (name === withoutColon) this.take(':')
      else this.expect(':')
      result[name] = readers[name]()
      this.take(',')
    }
    return result
  }

  /**
   * Requires a field needed to render a model.
   * @param value - optional parsed result.
   * @param field - expected field name.
   * @param offset - owning declaration offset.
   * @returns the populated field.
   */
  required<T>(value: T | undefined, field: string, offset?: number): T {
    if (value === undefined) this.fail('Missing ' + field, offset)
    return value
  }

  /** Requires the end of the document after its root block. */
  end(): void {
    if (this.position() !== this.text.length) this.fail('Unexpected text after the model')
  }
}

/**
 * Registers a model element under a unique source name.
 * @param reader - diagnostic source.
 * @param table - owning symbol table.
 * @param name - declaration name.
 * @param value - model element.
 */
export function declareName<T>(reader: DslReader, table: Map<string, T>, name: DslName, value: T): void {
  if (table.has(name.text)) reader.fail('Duplicate name ' + name.text, name.offset)
  table.set(name.text, value)
}

/**
 * Resolves a reference in the model's declaration table.
 * @param reader - diagnostic source.
 * @param table - owning symbol table.
 * @param name - reference token.
 * @returns the declared element.
 */
export function resolveName<T>(reader: DslReader, table: ReadonlyMap<string, T>, name: DslName): T {
  const value = table.get(name.text)
  if (value === undefined) reader.fail('Unknown reference ' + name.text, name.offset)
  return value
}
