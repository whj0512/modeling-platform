/** Translation surface shared by workflow cards and Root Session approvals. */
import type { en } from './locales.ts'

/** Translates one modeling locale key. */
export type Locale = (key: keyof typeof en) => string
