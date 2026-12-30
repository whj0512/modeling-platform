/** CLI entry. Run the Web Host in the lock owner's process, including shutdown. */
import { resolve } from 'node:path'
import { launchWeb } from '../packages/dsh-modeling-core/scripts/launch-web.ts'

const root = resolve(import.meta.dirname, '..')
try {
  await launchWeb({
    home: resolve(root, '.dsh-web'),
    harness: resolve(process.env.DSH_HARNESS_ROOT ?? resolve(root, '../deepseek-harness')),
    bundle: resolve(root, 'packages/dsh-modeling-bundle'),
    args: process.argv.slice(2),
  })
} catch (error) {
  console.error('[modeling-web]', error instanceof Error ? error.message : String(error))
  process.exitCode = 1
}
