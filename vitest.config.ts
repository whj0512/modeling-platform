/** Shared test options for the package-local Vitest runner. */
import type { TestUserConfig } from 'vitest/node'

/** Discover each package's deterministic regression suites. */
export const testConfig = { include: ['tests/**/*.spec.ts'] } satisfies TestUserConfig
