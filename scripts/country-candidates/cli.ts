import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import {createRequire} from 'node:module';
import {execFileSync} from 'node:child_process';
import {createCountryGeometryRegistry} from './registry';
import {prepareRegisteredCountryCandidate} from './prepare';
import {readCandidateBaseline, assertCandidateBaselineCurrent, BASELINE_READER_CODE_PATHS} from './baseline';
import {prepareIncrementalCandidate, readCandidateBoundaryEvidence} from './incremental';
import {CandidateArtifactReader, candidateExecutionCodePins, candidateVerifierCodePins, mergeCandidatePins,
  pinCandidateBytes, createCandidateArtifactVerifier, equalCandidateValue} from './verify';
import {createGeometryCandidateHandoff, checkGeometryCandidateCompletion} from './handoff';
import {captureBaseline} from '../workspaces/validate-country-handoff.cjs';
import {candidateRequestSchema, completionManifestSchema, REQUIRED_GLOBAL_CHECKS,
  type CandidateRequest, type CountryGeometryCandidate} from './contracts';
import {FileCandidateRunStorage, assertRun, candidateJsonBytes, candidateRunContext, CandidateRunError} from './storage';
import {localPath} from './paths.cjs';
import type {CountryGeometryAdapter} from './interfaces';
import type {GeographyArtifact} from '../../src/lib/geography/state-province-contract';

export type CandidateCliBindingOptions = {workspaceRoot: string; countryId: string; runId: string;
  command: 'interpret' | 'generate' | 'verify'; codePins: GeographyArtifact[]};
export type CandidateCliBinding = {adapters: CountryGeometryAdapter[]; request: CandidateRequest;
  source: {publisher: string; directReference: string; asOf: string; license: string}; assertBindingCurrent?: () => void};
type WorkerInput = Omit<CandidateCliBindingOptions, 'codePins'> & {executionRoot: string; processKey: string; binding: string};

export async function runCandidateCli(input: WorkerInput) {
  try {return await executeCandidateCli(input);} catch (error) {throw candidateCliError(error);}
}
async function executeCandidateCli(input: WorkerInput) {
  const context = candidateRunContext(input.workspaceRoot, input.countryId, input.runId, input.processKey);
  assertRun(/^scripts\/country-candidates\/(?:adapters|test-only)\/[a-z0-9-]+\.ts$/.test(input.binding), 'UNSAFE_PATH', 'Binding must be an explicit trusted adapter module, never submitted artifact code');
  const entries = ['scripts/country-candidates/cli.ts', 'scripts/country-candidates/run.cjs', 'scripts/country-candidates/paths.cjs', input.binding, ...BASELINE_READER_CODE_PATHS];
  const sharedCode = mergeCandidatePins(candidateExecutionCodePins(input.executionRoot, entries), candidateVerifierCodePins(input.executionRoot));
  const initialReader = new CandidateArtifactReader(input.workspaceRoot); sharedCode.forEach(p => initialReader.read(p));
  const load = createRequire(path.join(input.executionRoot, 'scripts/country-candidates/run.cjs'));
  const bindingModule = load(localPath(input.executionRoot, input.binding)) as {createBinding: (options: CandidateCliBindingOptions) => Promise<CandidateCliBinding>};
  assertRun(typeof bindingModule.createBinding === 'function', 'INVALID_REQUEST', 'Binding must export createBinding');
  const binding = await bindingModule.createBinding({...input, codePins: sharedCode});
  const request = candidateRequestSchema.parse(binding.request);
  assertRun(request.countryId === input.countryId && request.runId === input.runId && request.mode === (input.command === 'interpret' ? 'interpret' : 'generate'), 'INVALID_REQUEST', 'Binding request differs from CLI assignment');
  const codePins = mergeCandidatePins(sharedCode, ...binding.adapters.flatMap(a => a.descriptor.profiles.map(p => p.codePins)));
  codePins.forEach(p => initialReader.read(p));
  const runtime = [{kind: 'executable' as const, name: 'node', version: process.versions.node},
    ...['zod', 'polygon-clipping', 'jsts'].map(name => ({kind: 'node-package' as const, name,
      version: JSON.parse(fs.readFileSync(path.join(input.executionRoot, 'node_modules', name, 'package.json'), 'utf8')).version as string}))];
  const registry = createCountryGeometryRegistry({runtime}); binding.adapters.forEach(a => registry.register(a));
  const readBaseline = (args: Parameters<typeof readCandidateBaseline>[0]) => readCandidateBaseline({...args, codeDependencies: codePins});
  const snapshot = await readBaseline({workspaceRoot: input.workspaceRoot, countryId: request.countryId});
  registry.select(request, snapshot);
  const assertCurrent = async () => {initialReader.assertUnchanged(); binding.assertBindingCurrent?.(); await assertCandidateBaselineCurrent({workspaceRoot: input.workspaceRoot, snapshot});};
  const verify = createCandidateArtifactVerifier({executionRoot: input.executionRoot, dependencyPins: sharedCode, readBaseline,
    async resolveSource(candidate: CountryGeometryCandidate) {
      assertRun(equalCandidateValue(candidate.adapter, request.adapter), 'UNSUPPORTED_PROFILE', 'Submitted candidate does not match this explicit binding');
      return {adapter: registry.select(request, snapshot), request};
    }});
  const observation = {countryId: request.countryId, runId: request.runId, processKey: context.processKey,
    osTmpdir: os.tmpdir(), expectedOsTmpdir: path.join(input.workspaceRoot, context.tempRoot),
    nodeCompileCache: process.env.NODE_COMPILE_CACHE, cacheRoot: context.cacheRoot, outputRoot: context.outputRoot,
    pointers: [snapshot.base.catalogPointer, snapshot.base.geographyPointer], base: snapshot.base.contentRoot};
  assertRun(path.resolve(os.tmpdir()) === path.resolve(observation.expectedOsTmpdir)
    && process.env.NODE_COMPILE_CACHE === path.join(input.workspaceRoot, context.cacheRoot), 'UNSAFE_PATH', 'Worker temp/cache environment escaped its process context');
  fs.writeFileSync(localPath(input.workspaceRoot, `${context.logsRoot}/observed-paths.json`), candidateJsonBytes(observation), {flag: 'wx'});
  const storage = new FileCandidateRunStorage(input.workspaceRoot, async manifest => {
    await checkGeometryCandidateCompletion(verify, {workspaceRoot: input.workspaceRoot, expectedCountryId: request.countryId, completion: manifest});
    await assertCurrent();
  }, snapshot.base);
  const completed = await storage.readCompleted(request);
  if (completed) {
    assertRun(equalCandidateValue(completed.base, snapshot.base), 'STALE_BASELINE', 'Completed candidate belongs to a previous base; generate again with a new runId');
    const completion = pinCandidateBytes(`${context.outputRoot}/completion.json`, fs.readFileSync(localPath(input.workspaceRoot, `${context.outputRoot}/completion.json`)));
    await createGeometryCandidateHandoff(verify)({workspaceRoot: input.workspaceRoot, completion, expectedCountryId: request.countryId});
    await assertCurrent(); return {status: 'accepted-geometry-candidate', reused: true, completion, integrationStatus: 'integration-pending', observation};
  }
  assertRun(input.command !== 'verify', 'INCOMPLETE_OUTPUT', 'No completed candidate exists for verification');
  const owned = await storage.prepare(request, input.processKey);
  const reader = new CandidateArtifactReader(input.workspaceRoot);
  const inputs = new Map(request.inputs.map(pin => [pin.path, {pin, bytes: reader.read(pin)}]));
  const result = await prepareRegisteredCountryCandidate({registry, request, snapshot, inputs, context: owned, assertCurrent});
  if (result.status === 'interpreted-source') {
    const features = result.interpreted.features, families = (rows: typeof features) => new Set(rows.map(f => JSON.stringify([f.source.sourceId, f.source.sourceFeatureId]))).size;
    const summary = {status: result.status, countryId: request.countryId, runId: request.runId, mode: 'interpret', adapter: request.adapter,
      originalFeatures: families(features), components: features.length, verifiedParentFeatures: families(features.filter(f => f.parent.status === 'verified')),
      unassignedParentFeatures: families(features.filter(f => f.parent.status === 'unassigned')), currentCells: snapshot.target.cells.length,
      preservation: snapshot.preservation, fineCountryInputs: snapshot.fineCountryInputs,
      base: snapshot.base, candidateGenerated: false, completionWritten: false, limitations: result.interpreted.limitations, observation};
    await assertCurrent(); fs.writeFileSync(localPath(input.workspaceRoot, `${context.logsRoot}/interpretation.json`), candidateJsonBytes(summary), {flag: 'wx'});
    return summary;
  }
  const stagedSnapshot = await storage.writeStaged(owned, 'snapshot.json', candidateJsonBytes(snapshot));
  const stagedCandidate = await storage.writeStaged(owned, 'candidate.json', candidateJsonBytes(result.candidate));
  const boundary = await readCandidateBoundaryEvidence({workspaceRoot: input.workspaceRoot, snapshot});
  const stagedEdges = await storage.writeStaged(owned, 'old-target-edges.json', candidateJsonBytes(boundary.oldTargetTouchingEdges));
  const prepared = await prepareIncrementalCandidate({workspaceRoot: input.workspaceRoot, snapshotArtifact: stagedSnapshot, candidateArtifact: stagedCandidate,
    boundaryImpact: {oldTargetTouchingEdges: stagedEdges, neighborCellIds: boundary.neighborCellIds, proposals: []}});
  const stagedIncremental = await storage.writeStaged(owned, 'incremental.json', candidateJsonBytes(prepared.incremental));
  const stagedReport = await verify({workspaceRoot: input.workspaceRoot, countryId: request.countryId, runId: request.runId,
    snapshot: stagedSnapshot, candidate: stagedCandidate, incremental: stagedIncremental});
  fs.writeFileSync(localPath(input.workspaceRoot, `${context.logsRoot}/staged-verification.json`), candidateJsonBytes(stagedReport), {flag: 'wx'});
  assertRun(stagedReport.status === 'passed', 'VERIFICATION_FAILED', `Staged independent checks failed: ${JSON.stringify(stagedReport.checks)}`);
  const finalPin = (p: GeographyArtifact) => ({...p, path: `${context.outputRoot}/${path.posix.basename(p.path)}`});
  const finalIncremental = {...prepared.incremental, snapshot: finalPin(stagedSnapshot), candidate: finalPin(stagedCandidate),
    boundaryImpact: {...prepared.incremental.boundaryImpact, oldTargetTouchingEdges: finalPin(stagedEdges)}};
  storage.rewriteIncremental(owned, stagedIncremental, candidateJsonBytes(finalIncremental));
  await assertCurrent(); storage.publishArtifacts(owned);
  const snapshotPin = finalPin(stagedSnapshot), candidatePin = finalPin(stagedCandidate), edgesPin = finalPin(stagedEdges);
  const incremental = pinCandidateBytes(`${context.outputRoot}/incremental.json`, candidateJsonBytes(finalIncremental));
  const report = await verify({workspaceRoot: input.workspaceRoot, countryId: request.countryId, runId: request.runId, snapshot: snapshotPin, candidate: candidatePin, incremental});
  assertRun(report.status === 'passed', 'VERIFICATION_FAILED', 'Final artifact independent verification failed');
  const verification = storage.writeOutput(owned, 'verification.json', report);
  const required = mergeCandidatePins(report.inputPins, report.codePins), workspace = captureBaseline(input.workspaceRoot, required.map(p => p.path));
  const codeCommit = execFileSync('git', ['-C', input.workspaceRoot, 'rev-parse', 'HEAD'], {encoding: 'utf8', windowsHide: true}).trim();
  const command = `node scripts/country-candidates/run.cjs generate --country ${request.countryId} --run-id ${request.runId} --binding ${input.binding}`;
  const envelope = {schemaVersion: 'country-workspace-handoff-v1', contracts: workspace.contracts, stage: 'source-preparation', countryId: request.countryId,
    baseCommit: codeCommit, catalogRef: snapshot.base.catalogRef, metadataRef: snapshot.base.metadataRef, dependencies: workspace.dependencies,
    inputs: result.candidate.inputPins, outputs: [snapshotPin, candidatePin, incremental, verification, edgesPin], producer: {command, codeCommit},
    source: {status: 'researched', ...binding.source, sourceLock: request.sourceLock, hierarchyEvidence: [request.hierarchy]},
    ownership: {ownedPaths: [context.outputRoot], sharedChanges: [], nonTargetImpact: 'Pinned non-target features, records, parents, source/hierarchy/name roots and fine-country inputs preserved.'},
    quality: {names: 'partial', parents: 'partial', coverage: 'partial', limitations: result.candidate.limitations},
    verification: [{check: 'country-geometry-candidate', command: 'Independent file verifier inside the shared country candidate CLI', cwd: '.', codeCommit, status: 'passed', exitCode: 0,
      dependencies: workspace.dependencies, artifacts: [verification], reason: null}], revalidation: {nextChecks: [...REQUIRED_GLOBAL_CHECKS]}, impactReview: null};
  const handoff = storage.writeOutput(owned, 'workspace-handoff.json', envelope);
  const manifest = completionManifestSchema.parse({schemaVersion: 'country-candidate-completion-v1', status: 'candidate-complete', countryId: request.countryId, runId: request.runId,
    base: snapshot.base, adapter: request.adapter, snapshot: snapshotPin, candidate: candidatePin, incremental, verification,
    artifacts: [snapshotPin, candidatePin, incremental, verification, edgesPin, handoff], inputPins: report.inputPins, codePins: report.codePins,
    integrationStatus: 'integration-pending', requiredGlobalChecks: REQUIRED_GLOBAL_CHECKS, globalOrdinalsAssigned: false, runtimePublication: false});
  reader.assertUnchanged();
  const completion = await storage.complete(owned, manifest);
  return {status: 'accepted-geometry-candidate', reused: false, completion, integrationStatus: 'integration-pending', replacement: prepared.summary, observation};
}

/** Normalize unexpected IO failures without ever manufacturing completion or handoff evidence. */
export function candidateCliError(error: unknown) {
  if (error instanceof CandidateRunError) return error;
  const code = (error as {code?: string})?.code;
  const prefix = String(error instanceof Error ? error.message : error).match(/^(INPUT_MISSING|PIN_MISMATCH|UNSAFE_PATH|STALE_BASELINE|OUTPUT_CONFLICT|INCOMPLETE_OUTPUT):/)?.[1];
  const selected = code ?? prefix;
  if (selected === 'ENOENT' || selected === 'ENOTDIR') return new CandidateRunError('INPUT_MISSING', String(error));
  if (selected && ['INVALID_REQUEST', 'UNREGISTERED_COUNTRY', 'DUPLICATE_ADAPTER', 'UNSUPPORTED_PROFILE', 'INPUT_MISSING', 'PIN_MISMATCH', 'UNSAFE_PATH', 'STALE_BASELINE', 'OUTPUT_CONFLICT', 'INCOMPLETE_OUTPUT'].includes(selected)) {
    return new CandidateRunError(selected as ConstructorParameters<typeof CandidateRunError>[0], String(error));
  }
  return new CandidateRunError('VERIFICATION_FAILED', String(error));
}
