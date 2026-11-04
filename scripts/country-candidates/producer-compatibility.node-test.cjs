const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const {createHash} = require('node:crypto');
const {spawnSync} = require('node:child_process');

test('historical KOR/PRK exported function and positional CLI keep the same explicit refusal and pointers', async () => {
  const files = ['data/runtime/operational-catalog/current.json', 'data/runtime/geography/current.json'];
  const sha = file => createHash('sha256').update(fs.readFileSync(file)).digest('hex');
  const before = files.map(sha);
  const {preparePrompt19Country} = await import('../prepare-prompt19-country.mjs');
  for (const countryId of ['KOR', 'PRK']) {
    assert.throws(() => preparePrompt19Country(countryId, process.cwd()), /PROMPT19_GENERATOR_CONTRACT_REQUIRED/);
    const child = spawnSync(process.execPath, ['scripts/prepare-prompt19-country.mjs', countryId], {cwd: path.resolve('.'), encoding: 'utf8', windowsHide: true});
    assert.notEqual(child.status, 0); assert.match(child.stderr, /PROMPT19_GENERATOR_CONTRACT_REQUIRED/);
    assert.equal(child.stdout, '');
  }
  assert.deepEqual(files.map(sha), before);
});
