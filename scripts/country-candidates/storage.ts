import fs from 'node:fs';
import path from 'node:path';
import {candidateRunContextSchema, completionManifestSchema, type CandidateRunContext, type CandidateCompletionManifest, type CandidateRequest, type CandidateBaselineRef} from './contracts';
import {CandidateArtifactReader, pinCandidateBytes, equalCandidateValue} from './verify';
import type {GeographyArtifact} from '../../src/lib/geography/state-province-contract';
import {CANDIDATE_ERROR_EXIT_CODES, type CandidateErrorCode, type CandidateRunStorage} from './interfaces';
import {localPath} from './paths.cjs';

export class CandidateRunError extends Error {
  readonly exitCode: number;
  constructor(readonly code: CandidateErrorCode, message: string) {super(`${code}:${message}`); this.exitCode = CANDIDATE_ERROR_EXIT_CODES[code];}
}
export function assertRun(ok: unknown, code: CandidateErrorCode, message: string): asserts ok {if (!ok) throw new CandidateRunError(code, message);}
export const candidateJsonBytes = (value: unknown) => Buffer.from(JSON.stringify(value, null, 2) + '\n');
export function candidateRunContext(root: string, countryId: string, runId: string, processKey: string): CandidateRunContext {
  const prefix = `.tmp/country-prep/${countryId}/${runId}/${processKey}`;
  return candidateRunContextSchema.parse({workspaceRoot: fs.realpathSync(root), countryId, runId, processKey,
    outputRoot: `data/derived/country-prep/${countryId}/${runId}/candidate`, stagingRoot: `${prefix}/staging`,
    tempRoot: `${prefix}/os-temp`, cacheRoot: `${prefix}/cache`, logsRoot: `${prefix}/logs`});
}
/** Immutable run lease and no-replace marker: failed/partial runs require a new runId. */
export class FileCandidateRunStorage implements CandidateRunStorage {
  private context?: CandidateRunContext;
  constructor(readonly root: string, readonly beforeComplete: (manifest: CandidateCompletionManifest) => Promise<void>, readonly currentBase?: CandidateBaselineRef) {}
  async prepare(request: CandidateRequest, processKey: string) {
    const c = candidateRunContext(this.root, request.countryId, request.runId, processKey);
    const lease = localPath(this.root, `.tmp/country-prep/${c.countryId}/${c.runId}/lease`);
    localPath(this.root, `.tmp/country-prep/${c.countryId}/${c.runId}`, true);
    try {fs.mkdirSync(lease);} catch (e) {if ((e as NodeJS.ErrnoException).code === 'EEXIST') throw new CandidateRunError('OUTPUT_CONFLICT', 'Run is leased or incomplete; use a new runId'); throw e;}
    assertRun(!fs.existsSync(localPath(this.root, c.outputRoot)), 'INCOMPLETE_OUTPUT', 'Output exists without reusable completion; preserve it and use a new runId');
    for (const name of ['stagingRoot', 'tempRoot', 'cacheRoot', 'logsRoot'] as const) localPath(this.root, c[name], true);
    fs.writeFileSync(path.join(lease, 'owner.json'), candidateJsonBytes({countryId: c.countryId, runId: c.runId, processKey}), {flag: 'wx'});
    this.context = c; return c;
  }
  private owned(context: CandidateRunContext) {assertRun(this.context && equalCandidateValue(context, this.context), 'UNSAFE_PATH', 'Storage context differs from the acquired lease');}
  private write(relative: string, name: string, bytes: Uint8Array) {
    assertRun(/^[a-z][a-z0-9-]*\.json$/.test(name) && name !== 'completion.json', 'UNSAFE_PATH', 'Invalid artifact name');
    const file = `${relative}/${name}`;
    fs.writeFileSync(localPath(this.root, file), bytes, {flag: 'wx'}); return pinCandidateBytes(file, bytes);
  }
  async writeStaged(context: CandidateRunContext, name: string, bytes: Uint8Array) {this.owned(context); return this.write(context.stagingRoot, name, bytes);}
  rewriteIncremental(context: CandidateRunContext, prior: GeographyArtifact, bytes: Uint8Array) {
    this.owned(context); assertRun(prior.path === `${context.stagingRoot}/incremental.json`, 'UNSAFE_PATH', 'Only verified staged incremental references may be rebound');
    new CandidateArtifactReader(this.root).read(prior);
    const temp = `${context.stagingRoot}/incremental-final.json`; fs.writeFileSync(localPath(this.root, temp), bytes, {flag: 'wx'});
    fs.renameSync(localPath(this.root, temp), localPath(this.root, prior.path));
  }
  publishArtifacts(context: CandidateRunContext) {
    this.owned(context);
    localPath(this.root, path.posix.dirname(context.outputRoot), true);
    const output = localPath(this.root, context.outputRoot);
    assertRun(!fs.existsSync(output), 'OUTPUT_CONFLICT', 'Final output already exists');
    fs.renameSync(localPath(this.root, context.stagingRoot), output);
  }
  writeOutput(context: CandidateRunContext, name: string, value: unknown) {this.owned(context); return this.write(context.outputRoot, name, candidateJsonBytes(value));}
  async complete(context: CandidateRunContext, input: CandidateCompletionManifest) {
    this.owned(context); const manifest = completionManifestSchema.parse(input);
    assertRun(manifest.countryId === context.countryId && manifest.runId === context.runId, 'INVALID_REQUEST', 'Completion country/run mismatch');
    assertRun(!fs.existsSync(localPath(this.root, `${context.outputRoot}/completion.json`)), 'OUTPUT_CONFLICT', 'Completion marker already exists');
    await this.beforeComplete(manifest);
    const reader = new CandidateArtifactReader(this.root);
    for (const p of [...manifest.artifacts, ...manifest.inputPins, ...manifest.codePins]) reader.read(p);
    const bytes = candidateJsonBytes(manifest), pending = localPath(this.root, `${context.outputRoot}/completion-pending.json`);
    const target = `${context.outputRoot}/completion.json`;
    const fd = fs.openSync(pending, 'wx'); try {fs.writeFileSync(fd, bytes); fs.fsyncSync(fd);} finally {fs.closeSync(fd);}
    // Hard-link creation is atomic and refuses an existing destination, including on Windows.
    fs.linkSync(pending, localPath(this.root, target)); fs.unlinkSync(pending);
    return pinCandidateBytes(target, bytes);
  }
  async readCompleted(request: CandidateRequest) {
    const output = `data/derived/country-prep/${request.countryId}/${request.runId}/candidate`, file = localPath(this.root, `${output}/completion.json`);
    if (!fs.existsSync(file)) {
      assertRun(!fs.existsSync(localPath(this.root, output)), 'INCOMPLETE_OUTPUT', 'Partial final output has no completion marker; use a new runId'); return null;
    }
    const manifest = completionManifestSchema.parse(JSON.parse(fs.readFileSync(file, 'utf8')));
    assertRun(!this.currentBase || equalCandidateValue(manifest.base, this.currentBase), 'STALE_BASELINE', 'Completed candidate belongs to a previous base; use a new runId and regenerate');
    assertRun(manifest.countryId === request.countryId && manifest.runId === request.runId && equalCandidateValue(manifest.adapter, request.adapter), 'OUTPUT_CONFLICT', 'Completed request differs');
    const reader = new CandidateArtifactReader(this.root);
    for (const p of [...manifest.artifacts, ...manifest.inputPins, ...manifest.codePins]) reader.read(p);
    assertRun(request.inputs.every(p => manifest.inputPins.some(q => equalCandidateValue(p, q))), 'OUTPUT_CONFLICT', 'Completed input set differs');
    return manifest;
  }
}
