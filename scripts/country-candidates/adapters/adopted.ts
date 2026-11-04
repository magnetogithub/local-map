import {readCurrentGeographyInput} from '../../geography/current-input';
import {createMetadataGeometryAdapters} from './metadata';
import {CandidateArtifactReader} from '../verify';
import type {CandidateCliBindingOptions, CandidateCliBinding} from '../cli';
import {assertRun} from '../storage';

/** Default production registration remains interpretation-only for the adopted profiles. */
export async function createBinding(options: CandidateCliBindingOptions): Promise<CandidateCliBinding> {
  const metadata = readCurrentGeographyInput(options.workspaceRoot), reader = new CandidateArtifactReader(options.workspaceRoot);
  const inputs = new Map([...metadata.fineProfiles.values()].flatMap(p => [p.lock, p.hierarchy])
    .concat(metadata.codePins.filter(p => p.path === 'package-lock.json')).map(pin => [pin.path, {pin, bytes: reader.read(pin)}]));
  const adapters = createMetadataGeometryAdapters({metadata, inputs, codePins: options.codePins});
  const adapter = adapters.find(a => a.descriptor.countryId === options.countryId);
  assertRun(adapter, 'UNREGISTERED_COUNTRY', 'No adopted geometry adapter; provide an explicitly registered source binding');
  const d = adapter.descriptor, p = d.profiles[0];
  return {adapters, request: {schemaVersion: 'country-candidate-request-v1', countryId: d.countryId, runId: options.runId,
    adapter: {adapterId: d.adapterId, adapterVersion: d.version, profileId: p.profileId, profileVersion: p.version},
    mode: options.command === 'interpret' ? 'interpret' : 'generate', scenarioDate: p.scenarioDates[0], sourceLock: p.sourceLocks[0], hierarchy: p.hierarchies[0], inputs: p.inputPins},
    source: {publisher: 'Previously adopted local source profile', directReference: 'Pinned source-lock sources[0]',
      asOf: p.sourceVintage, license: 'See the pinned source-lock license evidence'},
    assertBindingCurrent: () => {metadata.assertUnchanged(); reader.assertUnchanged();}};
}
