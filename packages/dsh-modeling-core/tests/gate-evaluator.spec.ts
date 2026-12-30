/** Gate rules operate only on declared evidence and must fail before unsafe work. */
import { MODELING_ERROR_CODES } from '@modeling/dsh-modeling-protocol'
import { describe, expect, it, vi } from 'vitest'

import { evaluateGate, validateGateExpression } from '../src/workflows/gate-evaluator.ts'

describe('INV-09 deterministic gates', () => {
  it.each([
    'summary.constructor', 'summary.__proto__', 'item.prototype',
    'run()', 'summary.missing = 0', 'true || run()', '('.repeat(257) + 'true' + ')'.repeat(257),
  ])('rejects unsupported predicate %s at validation time', (expr) => {
    expect(() => { validateGateExpression(expr) }).toThrow(expect.objectContaining({ code: MODELING_ERROR_CODES.INVALID_WORKFLOW }))
  })

  it('requires a registered evaluator and propagates cancellation before lookup', async () => {
    const rule = { kind: 'custom-evaluator', evaluatorId: 'fixture' } as const
    const abort = new AbortController()
    const context = { signal: abort.signal, root: '.' }
    const lookup = vi.fn(() => undefined)
    await expect(evaluateGate(rule, context, lookup)).rejects.toMatchObject({ code: MODELING_ERROR_CODES.INVALID_WORKFLOW })
    expect(lookup).toHaveBeenCalledWith('fixture')
    abort.abort(new Error('Stopped'))
    await expect(evaluateGate(rule, context, lookup)).rejects.toThrow('Stopped')
    expect(lookup).toHaveBeenCalledOnce()
  })
})
