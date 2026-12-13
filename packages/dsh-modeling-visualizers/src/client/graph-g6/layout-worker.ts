/** Standalone esbuild entry embedded in the plugin, with no imports at worker runtime. */
import { simulate } from './force-layout.ts'
import type { LayoutInput } from './force-layout.ts'

self.onmessage = ({ data }: MessageEvent<LayoutInput>) => {
  const simulation = simulate(data)
  let result = simulation.next()
  while (!result.done) result = simulation.next()
  self.postMessage(result.value)
}
