/** Contributes a JSON renderer only while this independent plugin is enabled. */
import type { Context } from '@deepseek-ai/cordis'
// Includes the Harness locale contract.
import type {} from '@deepseek-ai/dsh-client-locale/client'
// Includes the Client visualizer registry.
import type {} from '@modeling/dsh-modeling-visualizers/client'
import { SampleReport } from './SampleReport.tsx'

declare module '@deepseek-ai/dsh-client-ui-slots' {
  interface LocaleNamespaceMap {
    /** Sample viewer copy. */
    modelingSample: 'title'
  }
}

/** Client services supplied by Harness and the platform. */
export const inject = ['locale', 'modelingVisualizers']

/** @param ctx - sample Client scope. */
export function apply(ctx: Context): void {
  ctx.effect(() => ctx.locale.register('modelingSample', {
    en: { title: 'Sample report' }, zh: { title: '示例报告' },
  }), 'modeling-sample: dictionary')
  ctx.effect(() => ctx.modelingVisualizers.register({
    id: '@modeling/preview-sample-report', extensions: ['json'], priority: -100,
    title: () => ctx.locale.bind('modelingSample')('title'),
    match: (_path, value) => typeof value === 'object' && value !== null && 'sampleReport' in value && typeof value.sampleReport === 'string',
    component: SampleReport,
  }), 'modeling-sample: JSON report')
}
