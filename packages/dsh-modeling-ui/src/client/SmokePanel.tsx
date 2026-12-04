/** Displays the current unary connection and SSE heartbeat through the modeling transport. */
import { useEffect, useState } from 'react'
import type { ReactNode } from 'react'
import type { PropsLocale } from '@deepseek-ai/dsh-client-ui-slots'

import type { ModelingClientTransport } from './transport/client.ts'

/** Props assembled by the Harness main slot. */
export interface SmokePanelProps extends PropsLocale<'modeling'> {
  readonly transport: ModelingClientTransport
  readonly pluginSignal: AbortSignal
  readonly back: () => void
}

/**
 * Shows the most recent Host response and heartbeat.
 * @param props - localized slot props and plugin-owned transport.
 * @returns the smoke check main panel.
 */
export function SmokePanel({ transport, pluginSignal, back, t }: SmokePanelProps): ReactNode {
  const [ping, setPing] = useState<'waiting' | 'failed' | 'pong'>('waiting')
  const [heartbeat, setHeartbeat] = useState<number | 'waiting' | 'disconnected' | 'failed'>('waiting')
  useEffect(() => {
    const lifetime = new AbortController()
    const signal = AbortSignal.any([pluginSignal, lifetime.signal])
    void transport.call('modeling.ping', {}, signal).then((result) => {
      if (!signal.aborted) setPing(result.ok ? result.value.message : 'failed')
    }).catch((_error: unknown) => {
      if (!signal.aborted) setPing('failed')
    })
    void transport.subscribeSse('/api/modeling/stream/heartbeat', (frame) => {
      setHeartbeat(frame.ok ? frame.value.count : 'failed')
    }, {
      signal,
      onDisconnect: () => { setHeartbeat('disconnected') },
    }).catch((_error: unknown) => {
      if (!signal.aborted) setHeartbeat('failed')
    })
    return () => { lifetime.abort() }
  }, [transport, pluginSignal])

  return (
    <section className="modeling-smoke">
      <h1>{t('panel')}</h1>
      <dl>
        <dt>{t('rpc')}</dt>
        <dd role="status">{ping === 'pong' ? ping : t(ping)}</dd>
        <dt>{t('stream')}</dt>
        <dd>{typeof heartbeat === 'number' ? heartbeat : t(heartbeat)}</dd>
      </dl>
      <button type="button" onClick={back}>{t('back')}</button>
    </section>
  )
}
