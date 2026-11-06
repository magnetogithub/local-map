import 'server-only';
import {z} from 'zod';
import type {OperationalCatalog} from '../world/operational-catalog.server';
import {geographyArtifactSchema} from '../geography/state-province-contract';

const line = z.object({artifact: geographyArtifactSchema, bounds: z.tuple([z.number(), z.number(), z.number(), z.number()]),
  minZoom: z.literal(2.2), maxZoom: z.literal(7), edgeOrdinals: z.array(z.number().int().positive())});
const schema = z.object({schemaVersion: z.literal('chn-state-integration-delivery-v1'), membership: geographyArtifactSchema,
  independentVerification: geographyArtifactSchema, stateGeometry: geographyArtifactSchema, province: line, micro: line,
  boundaryPolicy: z.object({schemaVersion: z.literal('chn-simplified-state-boundaries-v1'),
    acceptedDisplay: geographyArtifactSchema, acceptedPresentation: geographyArtifactSchema})});

/** Optional versioned projection admitted by the catalog's checked artifact index.
 * Old catalogs keep their original presentation; errors in an indexed file fail. */
export function readIntegratedStateDelivery(catalog: OperationalCatalog) {
  try {catalog.deliveryArtifact('metadata/CHN-state-integration.json');}
  catch (error) {if (error instanceof Error && error.message === 'UNKNOWN_OPERATIONAL_ARTIFACT') return null; throw error;}
  const data = schema.parse(JSON.parse(catalog.readDeliveryAsset('metadata/CHN-state-integration.json').toString('utf8')));
  if (data.boundaryPolicy.acceptedDisplay.sha256 !== '56b7e7dee436df260de72144c5357f62192ea6e485238e1774761e53847097a1' ||
      data.boundaryPolicy.acceptedPresentation.sha256 !== '8b7fa995667410d4d2be83b04d5147f3600162167740f1c28e873b609d9d9615' ||
      data.province.artifact.sha256 !== 'a79203aa2d83f39a08d7d6a2f4b7e0358592967ab3aee82b5df34c743e8d42a7' ||
      data.micro.artifact.sha256 !== '4a6aa41ff3b448ddf887b79aa34c424364e6f53fec3e146757a25aebd16551af') throw Error('INTEGRATED_SIMPLIFIED_BOUNDARY_POLICY_CHANGED');
  for (const entry of [data.province, data.micro]) {
    const actual = catalog.deliveryArtifact(entry.artifact.path);
    if (actual.sha256 !== entry.artifact.sha256 || actual.byteLength !== entry.artifact.byteLength ||
      entry.edgeOrdinals.some((n, i, all) => n > catalog.descriptor.counts.edges || i > 0 && n <= all[i - 1])) throw Error('INTEGRATED_STATE_DELIVERY_MISMATCH');
  }
  return data;
}
