const fs = require('node:fs');
const path = require('node:path');
const {spawn} = require('node:child_process');
const {localPath} = require('./paths.cjs');

function options(args) {
  const command = args.shift();
  if (!['interpret', 'generate', 'verify'].includes(command)) throw Error('INVALID_REQUEST: Usage: node scripts/country-candidates/run.cjs interpret|generate|verify --country ID --run-id ID [--workspace-root ABS] [--binding scripts/...ts]');
  const result = {command};
  while (args.length) {
    const key = args.shift(), value = args.shift();
    if (!['--country', '--run-id', '--workspace-root', '--binding'].includes(key) || !value || value.startsWith('--') || result[key]) throw Error('INVALID_REQUEST:Unknown, duplicate or missing option');
    result[key] = value;
  }
  if (!/^[A-Z][A-Z0-9]{2}$/.test(result['--country'] || '') || !/^[a-z0-9][a-z0-9-]{0,63}$/.test(result['--run-id'] || '')) throw Error('INVALID_REQUEST:Provide country and run-id');
  return result;
}
async function main() {
  const args = options(process.argv.slice(2)), executionRoot = path.resolve(__dirname, '../..');
  const root = fs.realpathSync(args['--workspace-root'] || process.cwd());
  const processKey = `p-${process.pid}-${Date.now()}`;
  const prefix = `.tmp/country-prep/${args['--country']}/${args['--run-id']}/${processKey}`;
  for (const leaf of ['os-temp', 'cache', 'logs']) localPath(root, `${prefix}/${leaf}`, true);
  const workerInput = {workspaceRoot: root, executionRoot, countryId: args['--country'], runId: args['--run-id'], processKey,
    command: args.command, binding: args['--binding'] || 'scripts/country-candidates/adapters/adopted.ts'};
  // A fresh Node process observes its OS temp before loading any TS, geometry or adapter module.
  const worker = `const fs=require('node:fs'),path=require('node:path'),Module=require('node:module'),ts=require('typescript');
const original=Module._resolveFilename;
Module._resolveFilename=function(request,...args){return original.call(this,request.startsWith('@/')?path.join(${JSON.stringify(executionRoot)},'src',request.slice(2)):request,...args)};
require.extensions['.ts']=(mod,file)=>mod._compile(ts.transpileModule(fs.readFileSync(file,'utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022,esModuleInterop:true,resolveJsonModule:true},fileName:file}).outputText,file);
require('./scripts/country-candidates/cli.ts').runCandidateCli(JSON.parse(process.env.COUNTRY_CANDIDATE_WORKER_INPUT)).then(r=>console.log(JSON.stringify(r))).catch(e=>{console.error(JSON.stringify({status:'failed',code:e.code||'VERIFICATION_FAILED',error:e.message}));process.exitCode=e.exitCode||({INVALID_REQUEST:2,UNREGISTERED_COUNTRY:2,UNSUPPORTED_PROFILE:2,INPUT_MISSING:3,PIN_MISMATCH:3,UNSAFE_PATH:3,STALE_BASELINE:5,OUTPUT_CONFLICT:6,INCOMPLETE_OUTPUT:6}[e.code])||4;});`;
  const stdoutFile = localPath(root, `${prefix}/logs/stdout.log`), stderrFile = localPath(root, `${prefix}/logs/stderr.log`);
  const out = fs.openSync(stdoutFile, 'wx'), err = fs.openSync(stderrFile, 'wx');
  const startedAt = new Date().toISOString();
  const code = await new Promise((resolve, reject) => {
    const child = spawn(process.execPath, ['-e', worker], {cwd: executionRoot, windowsHide: true,
      env: {...process.env, TEMP: path.join(root, prefix, 'os-temp'), TMP: path.join(root, prefix, 'os-temp'), TMPDIR: path.join(root, prefix, 'os-temp'),
        COUNTRY_CANDIDATE_WORKER_INPUT: JSON.stringify(workerInput), NODE_COMPILE_CACHE: path.join(root, prefix, 'cache')}, stdio: ['ignore', out, err]});
    child.once('error', reject); child.once('exit', (status, signal) => resolve(status ?? (signal ? 1 : 0)));
  }).finally(() => {fs.closeSync(out); fs.closeSync(err);});
  fs.writeFileSync(localPath(root, `${prefix}/logs/execution.json`), JSON.stringify({startedAt, finishedAt: new Date().toISOString(), exitCode: code,
    command: args.command, countryId: workerInput.countryId, runId: workerInput.runId, processKey}, null, 2) + '\n', {flag: 'wx'});
  process.stdout.write(fs.readFileSync(stdoutFile)); process.stderr.write(fs.readFileSync(stderrFile)); process.exitCode = code;
}
if (require.main === module) main().catch(e => {console.error(e.message); process.exitCode = e.code === 'UNSAFE_PATH' ? 3 : 2;});
module.exports = {options};
