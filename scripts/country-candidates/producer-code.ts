/** Common producer runtime files, independent of country lists and old pinned generator receipts. */
export const CANDIDATE_PRODUCER_CODE_PATHS = [
  'scripts/country-candidates/producer-code.ts', 'scripts/country-candidates/producer.ts',
  'scripts/country-candidates/prepare.ts', 'scripts/country-candidates/adapters/source.ts',
  'scripts/country-candidates/registry.ts', 'scripts/country-candidates/adapters/metadata.ts',
  'scripts/country-candidates/contracts.ts', 'scripts/country-candidates/interfaces.ts',
  'scripts/prompt14-catalog-core.mjs', 'scripts/prompt14-catalog-topology.mjs',
  'scripts/prompt14-source-gate.mjs', 'scripts/prompt14-exact-ring.mjs',
  'scripts/prompt14-shared-topology.mjs', 'scripts/prompt14-repair.mjs', 'package-lock.json',
] as const;
