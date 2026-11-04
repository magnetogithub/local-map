const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const childProcess = require('node:child_process');
const ts = require('typescript');
const Module = require('node:module');

test('fresh registry/source producer/metadata bridge import does not read project artifacts, write, spawn or fetch', async () => {
  const originalLoader = require.extensions['.ts'], originalResolve = Module._resolveFilename, read = fs.readFileSync;
  const saved = {write: fs.writeFileSync, mkdir: fs.mkdirSync, spawn: childProcess.spawn, spawnSync: childProcess.spawnSync, exec: childProcess.exec, execFile: childProcess.execFile, fetch: global.fetch};
  const attempts = [];
  const forbid = kind => () => {attempts.push(kind); throw Error(`Unexpected import effect: ${kind}`);};
  try {
    // Same alias resolution as the existing offline frontier/workspace checks.
    Module._resolveFilename = function(request, ...args) {
      return originalResolve.call(this, request.startsWith('@/') ? path.resolve('src', request.slice(2)) : request, ...args);
    };
    require.extensions['.ts'] = (mod, file) => mod._compile(ts.transpileModule(read(file, 'utf8'), {
      compilerOptions: {module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true, resolveJsonModule: true}, fileName: file,
    }).outputText, file);
    fs.readFileSync = (file, ...args) => {
      const relative = path.relative(process.cwd(), String(file)).split(path.sep).join('/');
      if (/^(data|reports|public\/data)\//.test(relative)) return forbid(`artifact-read:${relative}`)();
      return read(file, ...args);
    };
    fs.writeFileSync = forbid('write'); fs.mkdirSync = forbid('mkdir');
    childProcess.spawn = forbid('spawn'); childProcess.spawnSync = forbid('spawnSync');
    childProcess.exec = forbid('exec'); childProcess.execFile = forbid('execFile'); global.fetch = forbid('fetch');
    const {createCountryGeometryRegistry} = require('./registry.ts');
    const bridge = require('./adapters/metadata.ts');
    assert.equal(typeof bridge.createMetadataGeometryAdapters, 'function');
    // JS geometry kernels are ESM; loading their explicit producer module is still side-effect free.
    assert.equal(typeof require('./adapters/source.ts').createSourceGeometryAdapter, 'function');
    assert.equal(typeof require('./prepare.ts').prepareRegisteredCountryCandidate, 'function');
    const f = require('./test-only/fixtures.ts').createCandidateContractFixture();
    let callbacks = 0;
    const registry = createCountryGeometryRegistry();
    registry.register({...f.adapter, interpret() {callbacks++; throw Error('interpret executed');}, produce() {callbacks++; throw Error('produce executed');}});
    assert.equal(registry.select(f.request, f.snapshot).descriptor.countryId, 'AAA');
    assert.equal(callbacks, 0); assert.deepEqual(attempts, []);
  } finally {
    Module._resolveFilename = originalResolve;
    if (originalLoader) require.extensions['.ts'] = originalLoader; else delete require.extensions['.ts'];
    fs.readFileSync = read; fs.writeFileSync = saved.write; fs.mkdirSync = saved.mkdir;
    childProcess.spawn = saved.spawn; childProcess.spawnSync = saved.spawnSync;
    childProcess.exec = saved.exec; childProcess.execFile = saved.execFile; global.fetch = saved.fetch;
  }
});
