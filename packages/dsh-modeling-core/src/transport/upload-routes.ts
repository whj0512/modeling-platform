/** Connects raw baseline uploads to the authenticated streaming Host transport. */
import { baselineUploadQuerySchema } from '@modeling/dsh-modeling-protocol'

import { projectError } from '../projects/path-safety.ts'
import type { ProjectVersionStore } from '../projects/version-store.ts'
import type { ModelingHostTransport } from './rpc-bridge.ts'

/**
 * Installs the versioned source document upload without decoding the body as JSON.
 * @param transport - owner-authenticated Host transport.
 * @param versions - receiver of the backpressured document stream.
 */
export function registerBaselineUpload(transport: ModelingHostTransport, versions: ProjectVersionStore): void {
  transport.registerUpload('/api/modeling/upload/baseline-doc', async (request, signal) => {
    const query = baselineUploadQuerySchema.safeParse(Object.fromEntries(new URL(request.url).searchParams))
    if (!query.success || request.body === null) {
      throw projectError('INVALID_INPUT', 'Expected projectId, baselineId, filename and a document body')
    }
    return versions.uploadBaseline(query.data, request.body, signal)
  })
}
