/** Localized names and connection states for the Phase 0 smoke panel. */

/** English dictionary for the modeling namespace. */
export const en = {
  panel: 'Modeling connection check',
  rpc: 'Host RPC',
  stream: 'SSE heartbeat',
  waiting: 'Connecting…',
  disconnected: 'Reconnecting…',
  failed: 'Connection failed',
  back: 'Back to conversation',
} as const

/** Simplified Chinese dictionary with the same message keys. */
export const zh: Readonly<Record<keyof typeof en, string>> = {
  panel: '建模连接检查',
  rpc: 'Host RPC',
  stream: 'SSE 心跳',
  waiting: '正在连接…',
  disconnected: '正在重连…',
  failed: '连接失败',
  back: '返回会话',
}
