/** Versioned wire values and the shared Result envelope. */
import { z } from 'zod'

/** Schema version attached to each persisted record. */
export const recordSchemaVersionSchema = z.literal(1)
/** Current record schema version. */
export type RecordSchemaVersion = z.infer<typeof recordSchemaVersionSchema>

/** Stable wire error codes for modeling endpoints. */
export const MODELING_ERROR_CODES = {
  INVALID_INPUT: 'modeling/invalid-input',
  NOT_FOUND: 'modeling/not-found',
  CONFLICT: 'modeling/conflict',
  INTERNAL: 'modeling/internal',
  ORIGINAL_BASELINE_IMMUTABLE: 'modeling/original-baseline-immutable',
  SKILL_IN_USE: 'modeling/skill-in-use',
  ZIP_SLIP_REJECTED: 'modeling/zip-slip-rejected',
  AUTHORIZATION_REQUIRED: 'modeling/authorization-required',
} as const

/** Validates codes emitted across the modeling transport boundary. */
export const modelingErrorCodeSchema = z.enum(MODELING_ERROR_CODES)
/** One stable modeling error code. */
export type ModelingErrorCode = z.infer<typeof modelingErrorCodeSchema>

/** Recursively validates JSON values at protocol boundaries. */
export const jsonValueSchema = z.json()
/** JSON object used where the payload depends on a declared domain contract. */
export const jsonObjectSchema = z.record(z.string(), jsonValueSchema).readonly()

/** Validates the wire representation of a modeling failure. */
export const modelingFailureSchema = z.strictObject({
  code: modelingErrorCodeSchema,
  message: z.string(),
  details: jsonObjectSchema,
}).readonly()
/** A modeling failure with structured details. */
export type ModelingFailure = z.infer<typeof modelingFailureSchema>

/** The failure discriminant shared by RPC, SSE and upload. */
export const failureResultSchema = z.strictObject({ ok: z.literal(false), error: modelingFailureSchema }).readonly()

/**
 * Builds a validator for the modeling wire result.
 * @param value - schema for the endpoint-owned success value.
 * @returns schema for a discriminated result.
 */
export function resultSchema<T extends z.ZodType>(value: T) {
  return z.union([
    z.strictObject({ ok: z.literal(true), value }).readonly(),
    failureResultSchema,
  ])
}

/** A successful value or a structured modeling failure. */
export type Result<T> =
  | Readonly<{ ok: true; value: T }>
  | z.infer<typeof failureResultSchema>

/** Stable identifier segment accepted on disk and in a resource address. */
export const identifierSchema = z.string().min(1).regex(/^[a-zA-Z0-9][a-zA-Z0-9._-]*$/)
/** Offset-bearing ISO timestamp used by persisted records. */
export const timestampSchema = z.iso.datetime({ offset: true })
/** Immutable JSON collection for business-specific projections. */
export const jsonRowsSchema = z.array(jsonObjectSchema).readonly()
