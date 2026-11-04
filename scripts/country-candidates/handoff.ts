import {
  candidateEnvelopeSchema, candidateVerificationSchema, completionManifestSchema,
  type CandidateCompletionManifest,
} from './contracts';
import type {AcceptGeometryCandidateHandoff, VerifyCandidateArtifacts} from './interfaces';
import {execFileSync, spawnSync} from 'node:child_process';
import {captureBaseline, validateCountryHandoff} from '../workspaces/validate-country-handoff.cjs';
import {
  CandidateArtifactReader, equalCandidateValue, mergeCandidatePins, requireCandidate,
} from './verify';

function requireExecutedCodeCommit(root: string, commit: string, paths: string[]) {
  requireCandidate(/^[a-f0-9]{40}$/.test(commit), 'HANDOFF_EXECUTED_CODE_COMMIT');
  const tracked = new Set(execFileSync('git', ['-C', root, 'ls-files', '-z', '--', ...paths], {encoding: 'utf8', windowsHide: true}).split('\0'));
  requireCandidate(paths.every(file => tracked.has(file)), 'HANDOFF_UNTRACKED_EXECUTED_CODE');
  // Git applies checkout attributes, preserving the existing LF/CRLF policy when comparing bytes to commit.
  const checked = spawnSync('git', ['-C', root, 'diff', '--quiet', commit, '--', ...paths], {windowsHide: true});
  requireCandidate(checked.status === 0, 'HANDOFF_EXECUTED_CODE_DIFFERS_FROM_COMMIT');
}

/** Geometry sub-contract of Prompt21. The legacy helper still sees a source-preparation envelope. */
export function createGeometryCandidateHandoff(verify: VerifyCandidateArtifacts): AcceptGeometryCandidateHandoff {
  return async input => {
    const reader = new CandidateArtifactReader(input.workspaceRoot);
    const completion = completionManifestSchema.parse(reader.json(input.completion));
    const prefix = `data/derived/country-prep/${completion.countryId}/${completion.runId}/candidate/`;
    requireCandidate(input.expectedCountryId === completion.countryId && input.completion.path === `${prefix}completion.json`, 'HANDOFF_COUNTRY_OR_COMPLETION_PATH');
    const result = await checkGeometryCandidateCompletion(verify, {...input, completion});
    reader.assertUnchanged();
    return result;
  };
}

/** Same acceptance checks before atomically writing the completion marker; never treats a manifest as proof. */
export async function checkGeometryCandidateCompletion(verify: VerifyCandidateArtifacts, input: {
  workspaceRoot: string; completion: CandidateCompletionManifest; expectedCountryId: CandidateCompletionManifest['countryId'];
}) {
    const reader = new CandidateArtifactReader(input.workspaceRoot);
    const completion = completionManifestSchema.parse(input.completion);
    const prefix = `data/derived/country-prep/${completion.countryId}/${completion.runId}/candidate/`;
    requireCandidate(input.expectedCountryId === completion.countryId, 'HANDOFF_COUNTRY_OR_COMPLETION_PATH');
    for (const pin of mergeCandidatePins(completion.artifacts, completion.inputPins, completion.codePins)) reader.read(pin);
    const candidate = candidateEnvelopeSchema.parse(reader.json(completion.candidate));
    const stored = candidateVerificationSchema.parse(reader.json(completion.verification));
    requireCandidate(stored.status === 'passed', 'HANDOFF_FAILED_OR_INCOMPLETE_VERIFICATION');
    // A parseable report, completion marker or producer flag can never replace this call.
    const verification = await verify({workspaceRoot: input.workspaceRoot, countryId: completion.countryId, runId: completion.runId,
      snapshot: completion.snapshot, candidate: completion.candidate, incremental: completion.incremental});
    requireCandidate(verification.status === 'passed' && equalCandidateValue(stored, verification), 'HANDOFF_INDEPENDENT_REVERIFICATION_FAILED');
    requireCandidate(equalCandidateValue(completion.base, verification.base) && equalCandidateValue(completion.adapter, candidate.adapter)
      && equalCandidateValue(completion.inputPins, verification.inputPins) && equalCandidateValue(completion.codePins, verification.codePins), 'HANDOFF_BASE_ADAPTER_OR_PIN_INVENTORY');
    const envelopePin = completion.artifacts.find(p => p.path === `${prefix}workspace-handoff.json`);
    requireCandidate(envelopePin, 'HANDOFF_WORKSPACE_ENVELOPE_REQUIRED');
    const envelope = reader.json(envelopePin) as {
      stage?: unknown; countryId?: unknown; outputs?: unknown[]; dependencies?: {path: string}[];
      producer?: {codeCommit: string}; verification?: {check: string; artifacts: unknown[]; codeCommit: string}[];
    };
    requireCandidate(envelope.stage === 'source-preparation' && envelope.countryId === completion.countryId, 'HANDOFF_WORKSPACE_STAGE');
    const requiredPins = mergeCandidatePins(verification.inputPins, verification.codePins);
    requireCandidate(Array.isArray(envelope.dependencies) && requiredPins.every(p => envelope.dependencies!.some(d => equalCandidateValue(d, p))), 'HANDOFF_MISSING_EXECUTED_DEPENDENCIES');
    requireCandidate([completion.snapshot, completion.candidate, completion.incremental, completion.verification].every(p => envelope.outputs?.some(o => equalCandidateValue(o, p))), 'HANDOFF_MISSING_GEOMETRY_OUTPUTS');
    requireCandidate(envelope.verification?.some(v => v.check === 'country-geometry-candidate' && v.artifacts.some(p => equalCandidateValue(p, completion.verification))), 'HANDOFF_GEOMETRY_EXECUTION_EVIDENCE');
    const execution = envelope.verification!.find(v => v.check === 'country-geometry-candidate')!;
    requireCandidate(envelope.producer, 'HANDOFF_PRODUCER_CODE_COMMIT');
    requireExecutedCodeCommit(input.workspaceRoot, execution.codeCommit, verification.codePins.map(p => p.path));
    requireExecutedCodeCommit(input.workspaceRoot, envelope.producer.codeCommit, candidate.codePins.map(p => p.path));
    const baseline = captureBaseline(input.workspaceRoot, requiredPins.map(p => p.path));
    const workspace = validateCountryHandoff(envelope, {root: input.workspaceRoot, baseline, expectedCountryId: input.expectedCountryId});
    requireCandidate(workspace.ok && workspace.verdict === 'accepted-source-preparation', `HANDOFF_WORKSPACE_REJECTED:${JSON.stringify(workspace)}`);
    reader.assertUnchanged();
    return {stage: 'accepted-geometry-candidate' as const, integrationStatus: 'integration-pending' as const, completion, verification};
}
