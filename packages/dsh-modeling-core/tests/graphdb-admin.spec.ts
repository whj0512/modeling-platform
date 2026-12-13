/** Verifies GraphDB repository probing, creation, conflict checks and optional schema seeding. */
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { MODELING_ERROR_CODES } from '@modeling/dsh-modeling-protocol'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { buildGraphdbRepoConfigTurtle, GraphdbAdminService } from '../src/ontology-graph/graphdb-admin-service.ts'

const cleanup: (() => Promise<void>)[] = []
afterEach(async () => {
  for (const dispose of cleanup.splice(0).reverse()) await dispose()
})

function requestUrl(input: Parameters<typeof fetch>[0]): string {
  if (typeof input === 'string') return input
  return input instanceof URL ? input.href : input.url
}

describe('GraphdbAdminService', () => {
  it('lists repositories sorted with writable entries first and handles unreachable servers cleanly', async () => {
    const controller = new AbortController()
    const okFetch = vi.fn<typeof fetch>((url, init) => {
      expect(requestUrl(url)).toBe('http://localhost:7200/rest/repositories')
      expect(init?.method).toBe('GET')
      expect(init?.redirect).toBe('error')
      return Promise.resolve(Response.json([
        { id: 'readonly_z', title: 'Readonly', readable: true, writable: false, state: 'RUNNING' },
        { id: 'zeta', title: 'Zeta repo', readable: true, writable: true },
        { id: 'alpha', title: null, readable: true, writable: true },
      ]))
    })
    const admin = new GraphdbAdminService(undefined, okFetch)
    const listed = await admin.listRepositories({ repoUrl: 'http://localhost:7200/' }, controller.signal)
    expect(listed).toEqual({
      repoUrl: 'http://localhost:7200',
      reachable: true,
      repositories: [
        { id: 'alpha', title: '', readable: true, writable: true },
        { id: 'zeta', title: 'Zeta repo', readable: true, writable: true },
        { id: 'readonly_z', title: 'Readonly', readable: true, writable: false, state: 'RUNNING' },
      ],
    })

    const downFetch = vi.fn<typeof fetch>(() => Promise.reject(new Error('connect ECONNREFUSED 127.0.0.1:7200')))
    const offline = new GraphdbAdminService(undefined, downFetch)
    const unreachable = await offline.listRepositories({ repoUrl: 'http://localhost:7200' }, controller.signal)
    expect(unreachable.reachable).toBe(false)
    expect(unreachable.repositories).toEqual([])
    expect(unreachable.error).toContain('ECONNREFUSED')

    await expect(admin.listRepositories({ repoUrl: 'http://user:pass@localhost:7200' }, controller.signal))
      .rejects.toMatchObject({ code: MODELING_ERROR_CODES.INVALID_INPUT })
  })

  it('creates a new repository with Turtle config, seeds TBox/SHACL schema, and rejects duplicates', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'modeling-graphdb-schema-'))
    cleanup.push(() => rm(dir, { recursive: true, force: true }))
    const tboxPath = join(dir, 'requirement-ontology.ttl')
    const shaclPath = join(dir, 'requirement-shapes.ttl')
    await writeFile(tboxPath, '@prefix ro: <http://example.org/requirement-ontology#> .\n', 'utf8')
    await writeFile(shaclPath, '@prefix sh: <http://www.w3.org/ns/shacl#> .\n', 'utf8')

    const uploadedStatements: string[] = []
    let uploadedConfig = ''
    const existingIds = new Set(['requirement'])
    const mockFetch = vi.fn<typeof fetch>(async (url, init) => {
      const target = requestUrl(url)
      if (target.endsWith('/rest/repositories') && init?.method === 'GET') {
        return Response.json([...existingIds].map(id => ({ id, title: '', readable: true, writable: true })))
      }
      if (target.endsWith('/rest/repositories') && init?.method === 'POST') {
        expect(init.body).toBeInstanceOf(FormData)
        const file = (init.body as FormData).get('config')
        expect(file).toBeInstanceOf(Blob)
        uploadedConfig = await (file as Blob).text()
        existingIds.add('vehicle_v2')
        return new Response(null, { status: 201 })
      }
      if (target.endsWith('/repositories/vehicle_v2/statements') && init?.method === 'POST') {
        const body = init.body instanceof Uint8Array ? Buffer.from(init.body).toString('utf8') : ''
        uploadedStatements.push(body)
        return new Response(null, { status: 204 })
      }
      return new Response('unexpected', { status: 404 })
    })

    const admin = new GraphdbAdminService(
      () => Promise.resolve([
        { name: 'requirement-ontology.ttl', path: tboxPath },
        { name: 'requirement-shapes.ttl', path: shaclPath },
      ]),
      mockFetch,
    )
    const signal = new AbortController().signal

    await expect(admin.createRepository({ repoUrl: 'http://localhost:7200', repoId: 'requirement' }, signal))
      .rejects.toMatchObject({ code: MODELING_ERROR_CODES.CONFLICT })

    const created = await admin.createRepository({
      repoUrl: 'http://localhost:7200/', repoId: 'vehicle_v2', title: 'Vehicle "V2"', initializeSchema: true,
    }, signal)
    expect(created).toEqual({
      repoUrl: 'http://localhost:7200', repoId: 'vehicle_v2', title: 'Vehicle "V2"', created: true, schemaInitialized: true,
    })
    expect(uploadedConfig).toContain('rep:repositoryID "vehicle_v2"')
    expect(uploadedConfig).toContain('rdfs:label "Vehicle \\"V2\\""')
    expect(uploadedConfig).toContain('graphdb:ruleset "rdfsplus-optimized"')
    expect(uploadedStatements).toHaveLength(2)
    expect(uploadedStatements[0]).toContain('requirement-ontology#')
    expect(uploadedStatements[1]).toContain('ns/shacl#')

    const ttl = buildGraphdbRepoConfigTurtle({ repoId: '测试009', title: 'Demo', ruleset: 'C:\\rules\\custom.pie' })
    expect(ttl).toContain('rep:repositoryID "测试009"')
    expect(ttl).toContain('graphdb:ruleset "C:/rules/custom.pie"')
  })
})
