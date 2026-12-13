/** Identifies supported documents without shadowing native non-DSL previews. */
import { describe, expect, it } from 'vitest'
import { detectDimension } from '../src/client/dsl/dsl-dimension-detect.ts'

describe('DSL dimension detection', () => {
  it.each([
    ['Environment.dsl', 'Environment {', 'IBD'],
    ['Feature\\ExternalScenarios\\A.dsl', 'Scenario A {', 'ESD'],
    ['Statecharts/B.dsl', 'Statechart B {', 'SC'],
    ['Feature/DialogMaps/C.dsl', 'DialogMap C {', 'UI'],
  ])('prefers %s over conflicting source and supports header fallback', (path, header, dimension) => {
    expect(detectDimension(path, 'DialogMap Foreign {')).toBe(dimension)
    expect(detectDimension('unknown.dsl', '\uFEFF /* Environment { */\n// header\n' + header)).toBe(dimension)
  })
  it('rejects corrupted and misleading input', () => {
    for (const text of ['', '/* Scenario X {', 'ScenarioSuffix X', 'garbage Environment {']) {
      expect(detectDimension('unknown.dsl', text)).toBeNull()
    }
  })
})
