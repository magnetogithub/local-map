import type {
  AdapterDescriptor, CandidateBaselineSnapshot, CandidateCompletionManifest, CandidateRequest,
  CandidateRunContext, CandidateVerification, CountryGeometryCandidate, IncrementalCountryCandidate,
  InterpretedCountrySource,
} from './contracts';
import type {GeographyArtifact} from '../../src/lib/geography/state-province-contract';
import type {CountryId} from '../../src/lib/world/country-id';

/** Bytes supplied by the coordinator after physical path, country and byte-pin validation. */
export type PinnedBytes = ReadonlyMap<string, Readonly<{pin: GeographyArtifact; bytes: Uint8Array}>>;
export type {InterpretedCountrySource} from './contracts';
/** Selection/interpretation needs identity and registered countries, not B's polygon snapshot. */
export type CandidateRegistryContext = Readonly<Pick<CandidateBaselineSnapshot, 'base' | 'countryIds'> & {
  target: Readonly<Pick<CandidateBaselineSnapshot['target'], 'countryId'>>;
}>;
export type InterpretationInput = Readonly<{
  request: CandidateRequest; snapshot: CandidateRegistryContext; inputs: PinnedBytes;
}>;
export type ProducerInput = Omit<InterpretationInput, 'snapshot'> & Readonly<{
  snapshot: CandidateBaselineSnapshot;
  interpreted: InterpretedCountrySource;
  // Replay still requires an exact current-base match and independent verification.
  replay: CountryGeometryCandidate | null;
}>;
/** No IO capability is passed to these functions. Inputs are immutable by contract. */
export type CandidateProducer = (input: ProducerInput) => Promise<CountryGeometryCandidate>;
export type CountryGeometryAdapter = Readonly<{
  descriptor: AdapterDescriptor;
  interpret(input: InterpretationInput): Promise<InterpretedCountrySource>;
  produce: CandidateProducer;
}>;

/** In-memory implementation is in registry.ts; synthetic adapters stay in tests. */
export interface CountryGeometryRegistry {
  /** Reject duplicate country OR adapterId, duplicate profile ID, malformed descriptor. No execution. */
  register(adapter: CountryGeometryAdapter): void;
  /** Reject unregistered country, wrong adapter/version/profile/mode/date or source-lock. No execution. */
  select(request: CandidateRequest, snapshot: CandidateRegistryContext): CountryGeometryAdapter;
}

/** Implementation belongs to 22-05. Reads canonical geometry, never live user game state. */
export type ReadCandidateBaseline = (input: Readonly<{
  workspaceRoot: string; countryId: CountryId;
  /** Explicit extra adapter code, physically checked and sealed into the run's baseline. */
  codeDependencies?: readonly GeographyArtifact[];
}>) => Promise<CandidateBaselineSnapshot>;
/** Re-read both pointers and ALL consumed input/code pins; do not compare HEAD alone. */
export type AssertCandidateBaselineCurrent = (input: Readonly<{
  workspaceRoot: string; snapshot: CandidateBaselineSnapshot;
}>) => Promise<void>;

/** 22-06 owns these pins' output bytes. No neighbor geometry or final global edge assembly. */
export type AssembleIncrementalCandidate = (input: Readonly<{
  snapshot: CandidateBaselineSnapshot; candidate: CountryGeometryCandidate;
  snapshotArtifact: GeographyArtifact; candidateArtifact: GeographyArtifact;
  boundaryImpact: IncrementalCountryCandidate['boundaryImpact'];
}>) => Promise<IncrementalCountryCandidate>;

/** 22-07 must independently re-read artifacts and recalculate geometric evidence. */
export type VerifyCandidateArtifacts = (input: Readonly<{
  workspaceRoot: string; countryId: CountryId; runId: string;
  snapshot: GeographyArtifact; candidate: GeographyArtifact; incremental: GeographyArtifact;
}>) => Promise<CandidateVerification>;
/** Does not accept a producer pass flag, an in-memory replacement for the files, or a manifest alone. */
export type AcceptGeometryCandidateHandoff = (input: Readonly<{
  workspaceRoot: string; completion: GeographyArtifact; expectedCountryId: CountryId;
}>) => Promise<Readonly<{
  stage: 'accepted-geometry-candidate'; integrationStatus: 'integration-pending';
  completion: CandidateCompletionManifest; verification: CandidateVerification;
}>>;

/** 22-08 coordinator owns all IO and supplies an isolated context only after physical checks. */
export interface CandidateRunStorage {
  prepare(request: CandidateRequest, processKey: string): Promise<CandidateRunContext>;
  writeStaged(context: CandidateRunContext, name: string, bytes: Uint8Array): Promise<GeographyArtifact>;
  // Verify every artifact, current base/code and independent report before atomic publication.
  complete(context: CandidateRunContext, manifest: CandidateCompletionManifest): Promise<GeographyArtifact>;
  // Reuse only a fully verified same-base/code/input/artifact completion; partial output fails.
  readCompleted(request: CandidateRequest): Promise<CandidateCompletionManifest | null>;
}

export const CANDIDATE_ERROR_EXIT_CODES = {
  INVALID_REQUEST: 2, UNREGISTERED_COUNTRY: 2, DUPLICATE_ADAPTER: 2, UNSUPPORTED_PROFILE: 2,
  INPUT_MISSING: 3, PIN_MISMATCH: 3, UNSAFE_PATH: 3, VERIFICATION_FAILED: 4,
  STALE_BASELINE: 5, OUTPUT_CONFLICT: 6, INCOMPLETE_OUTPUT: 6, INTERNAL_ERROR: 1,
} as const;
export type CandidateErrorCode = keyof typeof CANDIDATE_ERROR_EXIT_CODES;
