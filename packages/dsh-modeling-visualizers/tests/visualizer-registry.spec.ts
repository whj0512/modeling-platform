/** Extension routing is opt-in, priority-ordered and disposable. */
import { describe, expect, it, vi } from 'vitest'
import { ModelingVisualizerRegistry } from '../src/client/registry.ts'

describe('INV-10 extension registry', () => {
  it('resolves lower priorities first and removes native views exactly once', () => {
    const remove = vi.fn()
    const registry = new ModelingVisualizerRegistry(() => remove)
    expect(registry.resolve('requirements.json', {})).toBeUndefined()
    const spec = {
      id: 'sample', extensions: ['json'], title: () => 'Report', priority: 5, component: () => null, match: () => true,
    }
    const first = registry.register(spec)
    const second = registry.register({ ...spec, id: 'winner', priority: 1, match: (_path, value) => value === 1 })
    expect(registry.resolve('REPORT.JSON', 1)?.id).toBe('winner')
    expect(registry.resolve('report.json', 0)?.id).toBe('sample')
    expect(registry.resolve('report.ttl', 1)).toBeUndefined()
    second()
    second()
    expect(registry.resolve('report.json', 1)?.id).toBe('sample')
    first()
    expect(registry.resolve('report.json')).toBeUndefined()
    expect(remove).toHaveBeenCalledTimes(2)
  })
})
