/**
 * Release configuration checks: module format and manifest hygiene.
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const read = path => readFileSync(new URL(path, import.meta.url), 'utf8').replace(/\r\n/g, '\n');


test('Root package avoids type=module for Forge bundling; tests use the Node module flag', () => {
  const pkg = JSON.parse(read('../package.json'));

  // The Forge Node bundler treats package.json type=module as ESM and
  // miscompiles default imports such as `@forge/resolver`, producing
  // "out_namespaceObject is not a constructor" at runtime. Keep the test
  // runner explicitly in module mode instead of setting package type.
  assert.notEqual(pkg.type, 'module');
  // Every test file is .mjs, so module loading is explicit. The old Node
  // flag is optional because Node 26 removed it; reject loaders/type hacks.
  assert.match(pkg.scripts.test, /^node (?:--experimental-default-type=module )?--test tests\/\*\.test\.mjs$/);
  // CRA keeps its own package type so extensionless imports still build.
  const uiPkg = JSON.parse(read('../static/hello-world/package.json'));
  assert.notEqual(uiPkg.type, 'module');
});


test('Manifest has a unique scope list and the ChangeLens panel title', () => {
  const manifest = read('../manifest.yml');

  assert.match(manifest, /^\s+title: ChangeLens$/m);

  const scopes = manifest
    .split('\n')
    .map(line => line.match(/^\s{4}- ((?:read|write|search|storage):[a-z0-9:-]+)$/))
    .filter(Boolean)
    .map(match => match[1]);

  assert.ok(scopes.length > 0);
  assert.equal(new Set(scopes).size, scopes.length, 'no duplicate scopes');
  assert.ok(scopes.includes('write:jira-work'));
});


test('README describes ChangeLens rather than the template Hello World app', () => {
  const readme = read('../README.md');

  assert.match(readme, /^# ChangeLens/m);
  assert.match(readme, /npm test/);
  assert.match(readme, /forge lint/);
  assert.doesNotMatch(readme, /Hello World/);
});


test('Inline reason and definition-of-done controls have accessible names', () => {
  assert.match(
    read('../static/hello-world/src/components/verification/VerificationItem.js'),
    /aria-label="Reason for withdrawing this verification"/
  );
  assert.match(
    read('../static/hello-world/src/components/knowledge/KnowledgeItem.js'),
    /aria-label="Reason for withdrawing this retained outcome"/
  );
  assert.match(
    read('../static/hello-world/src/components/knowledge/KnowledgeRetentionCard.js'),
    /aria-label="Reason for withdrawing this retained outcome"/
  );
  assert.match(
    read('../static/hello-world/src/components/mitigation/TrackerItem.js'),
    /aria-label="Definition of done"/
  );
  assert.match(
    read('../static/hello-world/src/components/mitigation/TrackerItem.js'),
    /aria-label="Reason for dropping this action"/
  );
});
