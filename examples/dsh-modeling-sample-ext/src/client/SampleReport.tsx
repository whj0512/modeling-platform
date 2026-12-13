/** A text-only sample report rendered with React escaping. */
import type { ModelingVisualizerProps } from '@modeling/dsh-modeling-visualizers/client'

type SampleReportProps = ModelingVisualizerProps

/** @param props - matched file content. @returns title and report body. */
export function SampleReport({ filePath, parsedContent }: SampleReportProps) {
  return <article className="modeling-sample-report"><h3>{filePath}</h3>
    <p>{typeof parsedContent === 'object' && parsedContent && 'sampleReport' in parsedContent && String(parsedContent.sampleReport)}</p>
  </article>
}
