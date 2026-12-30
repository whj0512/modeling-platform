/** Check effective compiler settings and the release bundle without the external Harness checkout. */
import { readFile } from 'node:fs/promises'
import { isAbsolute, join, relative } from 'node:path'
import ts from 'typescript'
import { describe, expect, it } from 'vitest'

const root = join(import.meta.dirname, '../../..')

describe('Agent verification index', () => {
  it('keeps all twelve invariants linked to package tests and all eight regression groups discoverable', async () => {
    const guide = await readFile(join(root, 'AGENTS.md'), 'utf8')
    const rows = guide.split('\n').filter(line => /^\| INV-\d+ \|/.test(line))
    const ids = (prefix: string, count: number) => Array.from({ length: count }, (_, i) => prefix + String(i + 1).padStart(2, '0'))
    expect(rows.map(row => row.split('|')[1]?.trim()).sort()).toEqual(ids('INV-', 12))
    for (const row of rows) expect(row).toMatch(/\]\(packages\/[^)]+\/tests\/[^)]+\.spec\.ts\)/)
    const links = new Set([...guide.matchAll(/\]\(([^)#]+)\)/g)].map(match => match[1]))
    const groups = new Set<string>()
    for (const link of links) {
      if (!link || /^(?:https?:|mailto:)/.test(link)) continue
      const file = join(root, link)
      const local = relative(root, file)
      expect(isAbsolute(link) || isAbsolute(local) || local.startsWith('..')).toBe(false)
      const source = await readFile(file, 'utf8')
      if (link.endsWith('.spec.ts')) {
        for (const match of source.matchAll(/['"](REG-\d{2}) /g)) {
          if (match[1]) groups.add(match[1])
        }
      }
    }
    for (const id of ids('REG-', 8)) {
      expect(guide).toContain(id)
      expect(groups.has(id), id).toBe(true)
    }
  })
})

describe('INV-01 workspace and plugin boundaries', () => {
  it.each(['protocol', 'core', 'ui', 'visualizers', 'bundle'])('keeps the effective %s compiler settings strict', (role) => {
    const directory = join(root, 'packages/dsh-modeling-' + role)
    const configs = role === 'bundle' ? ['tsconfig.check.json'] : ['tsconfig.json', 'tsconfig.check.json']
    for (const file of configs) {
      const config = ts.getParsedCommandLineOfConfigFile(join(directory, file), {}, {
        ...ts.sys,
        onUnRecoverableConfigFileDiagnostic(diagnostic) {
          throw new Error(ts.flattenDiagnosticMessageText(diagnostic.messageText, '\n'))
        },
      })
      if (!config) throw new Error('Missing TypeScript config for ' + role)
      expect(config.errors).toEqual([])
      expect(config.options).toMatchObject({
        strict: true, noUncheckedIndexedAccess: true, exactOptionalPropertyTypes: true,
        noImplicitOverride: true, noFallthroughCasesInSwitch: true, noUnusedLocals: true, noUnusedParameters: true,
        allowImportingTsExtensions: true, rewriteRelativeImportExtensions: true, target: ts.ScriptTarget.ES2024,
      })
      if (role === 'bundle') continue
      if (role === 'ui' || role === 'visualizers') {
        expect(config.options.jsx).toBe(ts.JsxEmit.ReactJSX)
        expect(config.options.lib).toContain('lib.dom.d.ts')
      } else {
        expect(config.options.lib).toBeDefined()
        expect(config.options.lib).not.toContain('lib.dom.d.ts')
      }
    }
  })

  it('ships the three plugin roots with the native Skill scanner enabled', async () => {
    const patch = await readFile(join(root, 'packages/dsh-modeling-bundle/cordis.patch.yml'), 'utf8')
    expect(patch).toMatch(/- id: skill-filesystem\s+disabled: false/)
    const names = [...patch.matchAll(/^\s*name:\s*['"]?(@modeling\/[^'"\s]+)/gm)].map(match => match[1])
    expect(names).toEqual(['@modeling/dsh-modeling-core', '@modeling/dsh-modeling-ui', '@modeling/dsh-modeling-visualizers'])
  })
})
