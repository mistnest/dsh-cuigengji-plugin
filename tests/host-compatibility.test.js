import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {evaluatePluginCompatibility} from '@deepseek-ai/dsh-app-boot';
import {satisfies} from 'semver';

test('package managers accept the actual DSH SDK peers including prereleases',async()=>{
  const {devDependencies,peerDependencies}=JSON.parse(await readFile(new URL('../package.json',import.meta.url),'utf8'));
  // The DSH compatibility check includes prereleases. npm and pnpm normally do not.
  for(const [name,range] of Object.entries(peerDependencies)){
    assert.ok(satisfies(devDependencies[name],range),`${name}@${devDependencies[name]} must satisfy ${range}`);
    if(name.startsWith('@deepseek-ai/dsh-')){
      assert.equal(devDependencies[name],devDependencies['@deepseek-ai/dsh']);
      for(const version of ['0.2.0-rc.2','0.2.2-rc.5','0.2.3-alpha.2','0.3.0-rc.1','0.3.0-rc.2'])
        assert.ok(satisfies(version,range),`${name}@${version} must satisfy ${range}`);
      assert.equal(satisfies('0.2.0-rc.1',range),false);
    }
  }
});

test('DSH accepts the minimum host and later stable or prerelease hosts without exemptions',async()=>{
  const manifest=JSON.parse(await readFile(new URL('../package.json',import.meta.url),'utf8'));
  // Later versions exercise declaration semantics, not an actual future-host certification.
  for(const version of ['0.2.0-rc.2','0.2.0-rc.3','0.2.0','0.2.1-rc.2','0.2.1','0.2.2-rc.1','0.2.2-rc.5','0.2.3-alpha.2','0.3.0-alpha.1','0.3.0-rc.1','0.3.0-rc.2','0.3.0','1.0.0']) {
    assert.equal(evaluatePluginCompatibility(manifest,{},version),undefined);
    // The older host decides by dsh peers instead of engines.dsh.
    const {engines,...legacy}=manifest;
    assert.equal(evaluatePluginCompatibility(legacy,{},version),undefined);
  }
  for(const version of ['0.1.9','0.2.0-rc.1']) {
    assert.deepEqual(evaluatePluginCompatibility(manifest,{},version).requirements,{'engines.dsh':'>=0.2.0-rc.2'});
    const {engines,...legacy}=manifest;
    assert.deepEqual(evaluatePluginCompatibility(legacy,{},version).requirements,{
      '@deepseek-ai/dsh-atomic-write':manifest.peerDependencies['@deepseek-ai/dsh-atomic-write'],
      '@deepseek-ai/dsh-tools':manifest.peerDependencies['@deepseek-ai/dsh-tools'],
    });
  }
  const original={...manifest,version:'0.4.3',engines:{dsh:'0.2.0-rc.2'}};
  assert.deepEqual(evaluatePluginCompatibility(original,{},'0.2.1-rc.2').requirements,{'engines.dsh':'0.2.0-rc.2'});
});
