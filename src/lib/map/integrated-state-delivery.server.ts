import 'server-only';
import {z} from 'zod';
import type {OperationalCatalog} from '../world/operational-catalog.server';
import {geographyArtifactSchema} from '../geography/state-province-contract';

const line = z.object({artifact: geographyArtifactSchema, bounds: z.tuple([z.number(), z.number(), z.number(), z.number()]),
  minZoom: z.literal(2.2), maxZoom: z.literal(7), edgeOrdinals: z.array(z.number().int().positive())});
const schema = z.object({schemaVersion: z.literal('chn-state-integration-delivery-v1'), membership: geographyArtifactSchema,
  independentVerification: geographyArtifactSchema, stateGeometry: geographyArtifactSchema, province: line, micro: line});

/** Optional versioned projection admitted by the catalog's checked artifact index.
 * Old catalogs keep their original presentation; errors in an indexed file fail. */
export function readIntegratedStateDelivery(catalog: OperationalCatalog) {
  try {catalog.deliveryArtifact('metadata/CHN-state-integration.json');}
  catch (error) {if (error instanceof Error && error.message === 'UNKNOWN_OPERATIONAL_ARTIFACT') return null; throw error;}
  const data = schema.parse(JSON.parse(catalog.readDeliveryAsset('metadata/CHN-state-integration.json').toString('utf8')));
  for (const entry of [data.province, data.micro]) {
    const actual = catalog.deliveryArtifact(entry.artifact.path);
    if (actual.sha256 !== entry.artifact.sha256 || actual.byteLength !== entry.artifact.byteLength ||
      entry.edgeOrdinals.some((n, i, all) => n > catalog.descriptor.counts.edges || i > 0 && n <= all[i - 1])) throw Error('INTEGRATED_STATE_DELIVERY_MISMATCH');
  }
  return data;
}
