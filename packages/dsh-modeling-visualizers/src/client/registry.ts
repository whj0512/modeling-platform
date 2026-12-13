/** Optional document contributions. Lower numeric priorities win among matching live renderers. */
import type { ComponentType } from 'react'

/** Text and optional structured content supplied to a contributed renderer. */
export interface ModelingVisualizerProps {
  readonly filePath: string
  readonly text: string
  readonly parsedContent?: unknown
}

/** Client-only extension contract. */
export interface ModelingVisualizerSpec {
  readonly id: string
  readonly extensions: readonly string[]
  readonly priority: number
  readonly match: (filePath: string, parsedContent?: unknown) => boolean
  readonly title: () => string
  readonly component: ComponentType<ModelingVisualizerProps>
}

declare module '@deepseek-ai/cordis' {
  interface Context {
    /** Live, disposable document visualizers contributed by client plugins. */
    modelingVisualizers: ModelingVisualizerRegistry
  }
}

/** Routes extension-owned document previews without installing platform JSON handlers. */
export class ModelingVisualizerRegistry {
  private readonly entries = new Map<string, ModelingVisualizerSpec>()
  private readonly listeners = new Set<() => void>()

  /** @param mount - Harness slot adapter. */
  constructor(private readonly mount: (spec: ModelingVisualizerSpec) => () => void = () => () => {}) {}

  /** @param listener - mounted preview invalidation. @returns cleanup function. */
  readonly subscribe = (listener: () => void) => {
    this.listeners.add(listener)
    return () => { this.listeners.delete(listener) }
  }

  /** @param spec - unique renderer. @returns idempotent release of its native preview. */
  register(spec: ModelingVisualizerSpec): () => void {
    if (this.entries.has(spec.id) || !spec.extensions.length || !Number.isFinite(spec.priority)) throw new TypeError('Invalid visualizer: ' + spec.id)
    const dispose = this.mount(spec)
    this.entries.set(spec.id, spec)
    for (const listener of this.listeners) listener()
    return () => {
      if (this.entries.get(spec.id) !== spec) return
      this.entries.delete(spec.id)
      dispose()
      for (const listener of this.listeners) listener()
    }
  }

  /** @param filePath - document path. @param parsedContent - optional decoded JSON. @returns highest priority eligible renderer. */
  resolve(filePath: string, parsedContent?: unknown) {
    const path = filePath.toLowerCase()
    return [...this.entries.values()].sort((a, b) => a.priority - b.priority).find(spec =>
      spec.extensions.some(ext => path.endsWith('.' + ext.toLowerCase())) && spec.match(filePath, parsedContent))
  }
}
