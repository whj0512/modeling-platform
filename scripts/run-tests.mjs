/** Run Vitest with the named workspace config in the current package. */
import { startVitest } from 'vitest/node'
import { testConfig } from '../vitest.config.ts'

await startVitest('test', [], { ...testConfig, run: true, config: false })
