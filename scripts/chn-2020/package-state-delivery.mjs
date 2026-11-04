import {gzipSync} from 'node:zlib';

/** Render projections come from the same final cell membership and shared edges.
 * No ADM1/source geometry is used to draw a second State boundary. */
export function writeStateIntegrationDelivery({stage,proof,edges,records,write,checkedPin,digest}) {
  const province=[],micro=[];
  for(const edge of edges) {
    if(!edge.right)continue;
    const a=records[edge.left-1],b=records[edge.right-1];
    if(a.countryId!=='CHN'||b.countryId!=='CHN')continue;
    (a.administrativeParentKey===b.administrativeParentKey?micro:province).push(edge);
  }
  const lines=(kind,selected)=>{
    const value={type:'FeatureCollection',features:selected.map(e=>({type:'Feature',id:e.ordinal,properties:{},geometry:e.geometry}))};
    const bytes=gzipSync(Buffer.from(JSON.stringify(value)+'\n'),{level:9});
    const hash=digest(bytes),artifact=write(`display/chn-${kind}-lines-${hash}.geojson.gz`,value);
    if(artifact.sha256!==hash)throw Error('STATE_LINE_ENCODING_CHANGED');
    const bounds=selected.flatMap(e=>e.geometry.coordinates).reduce((b,p)=>[Math.min(b[0],p[0]),Math.min(b[1],p[1]),Math.max(b[2],p[0]),Math.max(b[3],p[1])],[180,90,-180,-90]);
    return {artifact,bounds,minZoom:2.2,maxZoom:7,edgeOrdinals:selected.map(e=>e.ordinal)};
  };
  const stateGeometry=write('detail/states/CHN.geojson.gz',JSON.parse(checkedPin(stage.stateGeometry,'state-unions-delivery')));
  write('metadata/CHN-state-integration.json',{schemaVersion:'chn-state-integration-delivery-v1',membership:stage.membership,
    independentVerification:proof,stateGeometry,province:lines('province',province),micro:lines('micro',micro),
    method:'Exact final shared edges, partitioned by the admitted current province stateId. No smoothing or separate source outlines.'});
}
