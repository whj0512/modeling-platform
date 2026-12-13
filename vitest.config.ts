/** Shared test options for the package-local Vitest runner. */
import type { TestUserConfig } from 'vitest/node'

/** Discover each package's deterministic regression suites. */
export const testConfig = {
  include: ['tests/**/*.spec.ts'],
  // Load the shipped factories verbatim. Vite must not rewrite the bundled worker or external imports.
  server: { deps: { external: [/\/dsh-modeling-(?:ui|visualizers)\/lib\/client\.js$/] } },
} satisfies TestUserConfig
