import fs from 'node:fs';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {chromium} from '@playwright/test';
const phase=process.argv[2],base=process.argv[3]??'http://127.0.0.1:3004';
assert.ok(['before','after'].includes(phase));assert.ok(/^http:\/\/127\.0\.0\.1:\d+$/.test(base));
const run=process.argv[4]??'';assert.ok(/^[a-z0-9-]*$/.test(run));
const root=`reports/chn-state-integration-20261104/browser-${phase}${run?'-'+run:''}`;fs.mkdirSync(root,{recursive:true});
const sha=b=>createHash('sha256').update(b).digest('hex');
const pin=p=>{const b=fs.readFileSync(p);return {path:p,sha256:sha(b),byteLength:b.length};};
const pointer=JSON.parse(fs.readFileSync('data/runtime/operational-catalog/current.json'));
const report={schemaVersion:'chn-state-browser-verification-v1',phase,pass:false,catalogVersion:pointer.catalogVersion,
  viewport:{width:1440,height:900},DPR:1,locale:'ko-KR',mode:'development / isolated Chromium / software WebGL; same server/OS cache retained, new browser HTTP cache',
  externalAICalls:0,errors:[],externalRequests:[],views:[],requests:[]};
const browser=await chromium.launch({channel:process.env.PLAYWRIGHT_CHROMIUM_CHANNEL??'msedge',headless:true,args:['--enable-unsafe-swiftshader','--enable-precise-memory-info']});
let context,session;
try {
  context=await browser.newContext({viewport:report.viewport,deviceScaleFactor:1,locale:'ko-KR',reducedMotion:'reduce'});
  await context.route('**/*',async route=>{const u=new URL(route.request().url());if(u.origin!==base){report.externalRequests.push(u.href);await route.abort();}else await route.continue();});
  const page=await context.newPage();page.on('pageerror',e=>report.errors.push(e.message));
  page.on('request',r=>report.requests.push(r.url()));
  page.on('response',async r=>{if(r.url()===base+'/api/simulation/game'&&r.request().method()==='POST'&&r.ok()){try{const b=await r.json();if(b.sessionId)session=b.sessionId;}catch{}}});
  await page.addInitScript(()=>{performance.setResourceTimingBufferSize(10000);window.__STATE_QA_LONG_TASKS__=[];try{new PerformanceObserver(l=>window.__STATE_QA_LONG_TASKS__.push(...l.getEntries().map(e=>({startTime:e.startTime,duration:e.duration})))).observe({type:'longtask',buffered:true});}catch{}});
  const settled=()=>page.waitForFunction(()=>window.__PAX_OPERATIONAL_DEBUG__?.isRenderSettled(),null,{timeout:180000,polling:100});
  const start=performance.now();await page.goto(base,{waitUntil:'domcontentloaded',timeout:180000});await settled();report.initialMapReadyMs=performance.now()-start;
  const bootstrap=await (await context.request.get(base+'/api/world/catalog/operational/map')).json();
  assert.equal(bootstrap.catalog.catalogRef.catalogVersion,pointer.catalogVersion);
  const stateEdges=new Set(bootstrap.provincePresentationBoundaryOrdinals);
  report.boundaryEdges=stateEdges.size;report.membershipRoot=bootstrap.provincePresentationRoot;
  for(const [name,center,zoom,debug,select] of [
    ['world',[105,30],1.7,false,null],['china',[105,34],4.2,false,null],['central',[112,31],6.2,false,null],
    ['coast',[120.5,30.8],6.6,false,null],['tianjin-merge',[117.7,38.6],7.2,true,'CHN'],
    ['zayu',[97.0,28.5],6.7,true,'CHN'],['junshan',[113.0,29.4],7.1,true,'CHN'],
    ['weizhou',[109.12,21.04],8,false,'CHN'],['paracel',[111.9,16.6],6.5,false,'CHN'],['central-debug',[112,31],6.2,true,null]]) {
    const began=performance.now();await page.evaluate(({center,zoom,debug,select})=>{const d=window.__PAX_OPERATIONAL_DEBUG__;d.selectCountryDetail(select);d.setDebugBoundaries(debug);d.jumpTo(center,zoom);},{center,zoom,debug,select});await settled();
    const data=await page.evaluate(()=>{const d=window.__PAX_OPERATIONAL_DEBUG__;return {state:d.getState(),stats:d.getUpdateStats(),
      white:d.queryRenderedFeatures({layers:['operational-administrative-border','operational-detail-administrative-border','operational-province-display-lod']}),
      micro:d.queryRenderedFeatures({layers:['operational-cell-grid','operational-detail-cell-grid','operational-micro-display-lod']}),
      front:d.querySourceFeatureIds('world-operational-front')};});
    assert.equal(data.state.catalogRef.catalogVersion,pointer.catalogVersion);assert.equal(data.state.revision,0);assert.equal(data.stats.resyncRequired,false);
    if(!debug)assert.equal(data.micro.length,0,'MICRO_VISIBLE_IN_NORMAL_MODE:'+name);
    assert.ok(data.micro.every(f=>!stateEdges.has(Number(f.id))),'STATE_EDGE_DUPLICATED_AS_MICRO');
    if(['central','coast','central-debug'].includes(name))assert.ok(data.white.some(f=>stateEdges.has(Number(f.id))),'NO_STATE_LINES:'+name);
    const file=`${root}/${name}.png`;await page.screenshot({path:file});
    report.views.push({name,center,zoom,debug,select,readyMs:performance.now()-began,state:data.state,stats:data.stats,whiteIds:[...new Set(data.white.map(f=>f.id))],microFeatures:data.micro.length,screenshot:pin(file)});
    console.log(JSON.stringify({phase,name,white:data.white.length,micro:data.micro.length}));
  }
  if(phase==='after') {
    await page.evaluate(()=>{const d=window.__PAX_OPERATIONAL_DEBUG__;d.selectCountryDetail('CHN');d.setDebugBoundaries(false);d.jumpTo([125,40.5],6.4);});
    await page.locator('aside.panel .panel-kicker').filter({hasText:/CHN/}).waitFor();
    const name=(await page.locator('#country-title').innerText()).trim();
    await page.getByRole('button',{name:`${name}을(를) 플레이 국가로 선택`,exact:true}).click();
    await page.getByTestId('game-screen').waitFor({timeout:180000});await settled();
    // Country glyphs are world-sized polygons at close zoom. Hide their existing
    // layer through the ordinary session setting for unobstructed boundary QA.
    await page.locator('[data-menu-kind="settings"]').click();
    await page.locator('input[data-setting-key="showCountryLabels"]').uncheck();
    await page.locator('[data-menu-kind="settings"]').click();
    report.geometryScreenshotsCountryLabelsHidden=true;
    for (const [name,center,zoom] of [['game-central-debug',[112,31],6.2],['game-tianjin-debug',[117.7,38.6],7.2],['game-zayu-debug',[97,28.5],6.7]]) {
      await page.evaluate(({center,zoom})=>{const d=window.__PAX_OPERATIONAL_DEBUG__;d.selectCountryDetail('CHN');d.setDebugBoundaries(true);d.jumpTo(center,zoom);},{center,zoom});
      await settled();
      // Debug scope follows the actual pointer-hovered country, independently
      // of the selected-country panel. Exercise that existing UI behavior.
      for (const [x,y] of [[600,400],[700,450],[400,350],[800,350]]) {
        await page.mouse.move(x,y);
        try {await page.waitForFunction(()=>window.__PAX_OPERATIONAL_DEBUG__.getState().hoveredCountryId==='CHN',null,{timeout:1000});break;} catch {}
      }
      await page.waitForFunction(()=>window.__PAX_OPERATIONAL_DEBUG__.getUpdateStats().debugBoundaryCountryIds.includes('CHN'),null,{timeout:30000});await settled();
      const data=await page.evaluate(()=>{const d=window.__PAX_OPERATIONAL_DEBUG__;return {stats:d.getUpdateStats(),micro:d.queryRenderedFeatures({layers:['operational-cell-grid','operational-detail-cell-grid','operational-micro-display-lod']})};});
      assert.ok(data.micro.length>0,'GAME_DEBUG_MICRO_MISSING:'+name);
      assert.ok(data.micro.every(f=>!stateEdges.has(Number(f.id))),'STATE_EDGE_DUPLICATED_AS_MICRO');
      const file=`${root}/${name}.png`;await page.screenshot({path:file});report.views.push({name,center,zoom,debug:true,stats:data.stats,microFeatures:data.micro.length,screenshot:pin(file)});
    }
    await page.evaluate(()=>{const d=window.__PAX_OPERATIONAL_DEBUG__;d.selectCountryDetail(null);d.setDebugBoundaries(false);d.jumpTo([125,40.5],6.4);});await settled();
    const state=()=>page.evaluate(()=>window.__PAX_OPERATIONAL_DEBUG__.getState());
    const before=await state();assert.equal(before.revision,0);
    if(!await page.locator('.game-action-overlay').isVisible())await page.locator('[data-menu-kind="action"]').click();
    await page.locator('#game-player-action').fill('[DEBUG_WORLD_EFFECT] 북한과 공유하는 현재 육상 전선의 제한된 범위를 점령한다');
    await page.getByRole('button',{name:'대기열에 추가',exact:true}).click();await page.getByRole('button',{name:'1일',exact:true}).click();
    const began=performance.now();await page.getByRole('button',{name:'진행 시작',exact:true}).click();
    await page.waitForFunction(()=>['committed','failed','cancelled'].includes(document.querySelector('.turn-status')?.getAttribute('data-phase')),null,{timeout:180000});
    assert.equal(await page.locator('.turn-status').getAttribute('data-phase'),'committed');await settled();
    const after=await state();assert.equal(after.revision,1);assert.ok(after.controlCounts.CHN.controlled>before.controlCounts.CHN.controlled);
    assert.equal(after.controlCounts.PRK.owned,before.controlCounts.PRK.owned);
    const turnMs=performance.now()-began;await page.screenshot({path:`${root}/game-occupied.png`});
    while(await page.locator('.game-major-event__acknowledge').isVisible())await page.locator('.game-major-event__acknowledge').click();
    await page.getByRole('button',{name:'마지막 턴 되돌리기',exact:true}).click();
    await page.waitForFunction(expected=>window.__PAX_OPERATIONAL_DEBUG__.getState().controlCounts.CHN.controlled===expected,before.controlCounts.CHN.controlled);
    const undone=await state();await page.getByRole('button',{name:'다시 실행',exact:true}).click();
    await page.waitForFunction(expected=>window.__PAX_OPERATIONAL_DEBUG__.getState().controlCounts.CHN.controlled===expected,after.controlCounts.CHN.controlled);await settled();
    const redone=await state();assert.equal(redone.controlCounts.PRK.owned,before.controlCounts.PRK.owned);
    await page.screenshot({path:`${root}/game-redone.png`});report.gameplay={before,after,undone,redone,turnMs,scriptedProvider:true,externalAICalls:0};
  }
  report.performance=await page.evaluate(()=>({memory:performance.memory??null,longTasks:window.__STATE_QA_LONG_TASKS__,resources:performance.getEntriesByType('resource').map(r=>({name:r.name,transferSize:r.transferSize,decodedBodySize:r.decodedBodySize,duration:r.duration}))}));
  assert.deepEqual(report.errors,[]);assert.deepEqual(report.externalRequests,[]);
  assert.equal(report.requests.filter(u=>u.endsWith('/detail/countries/CHN.geojson.gz')).length,0);
  report.pass=true;
} catch(error) {report.failure=String(error.stack??error);process.exitCode=1;}
finally {
  if(session&&context)report.cleanupStatus=(await context.request.delete(base+'/api/simulation/game',{headers:{'X-Pax-Game':session}})).status();
  await browser.close();fs.writeFileSync(`${root}/verification.json`,JSON.stringify(report,null,2)+'\n');
}
console.log(JSON.stringify({phase,pass:report.pass,report:`${root}/verification.json`,failure:report.failure}));
