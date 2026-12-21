import test from 'node:test';
import assert from 'node:assert/strict';

import {
  parseUnifiedDiff
} from '../src/modules/code-intelligence/services/diff-parser.service.js';


const MULTI_DIFF = `diff --git a/src/a.js b/src/a.js
index 1111111..2222222 100644
--- a/src/a.js
+++ b/src/a.js
@@ -1,3 +1,4 @@ function start
 line one
-old line
+new line
+added line
 line three
@@ -10,2 +11,1 @@
 context
-removed
diff --git a/src/new name.js "b/src/new name.js"
new file mode 100644
--- /dev/null
+++ b/src/new name.js
@@ -0,0 +1,2 @@
+one
+two
diff --git a/src/old.js b/src/renamed.js
similarity index 80%
rename from src/old.js
rename to src/renamed.js
--- a/src/old.js
+++ b/src/renamed.js
@@ -1,1 +1,1 @@
-a
+b
diff --git a/assets/logo.png b/assets/logo.png
Binary files a/assets/logo.png and b/assets/logo.png differ
`;


test('Parses multiple files, hunks and independent line counters', () => {
  const result = parseUnifiedDiff(MULTI_DIFF);

  assert.equal(result.truncated, false);
  assert.equal(result.files.length, 4);

  const [first, added, renamed, binary] = result.files;
  assert.equal(first.newPath, 'src/a.js');
  assert.equal(first.changeType, 'MODIFIED');
  assert.equal(first.hunks.length, 2);
  assert.equal(first.additions, 2);
  assert.equal(first.deletions, 2);

  const hunk = first.hunks[0];
  assert.equal(hunk.oldStart, 1);
  assert.equal(hunk.newStart, 1);
  assert.deepEqual(hunk.changes.map(change => [change.type, change.oldLine, change.newLine]), [
    ['CONTEXT', 1, 1],
    ['DELETED', 2, null],
    ['ADDED', null, 2],
    ['ADDED', null, 3],
    ['CONTEXT', 3, 4]
  ]);

  assert.equal(added.changeType, 'ADDED');
  assert.equal(added.newPath, 'src/new name.js');
  assert.equal(renamed.changeType, 'RENAMED');
  assert.equal(renamed.oldPath, 'src/old.js');
  assert.equal(renamed.newPath, 'src/renamed.js');
  assert.equal(binary.changeType, 'BINARY');
});


test('Handles CRLF, quoted paths and header-looking content inside hunks', () => {
  const crlf = MULTI_DIFF.replace(/\n/g, '\r\n');
  const result = parseUnifiedDiff(crlf);
  assert.equal(result.files.length, 4);
  assert.equal(result.files[0].hunks[0].changes[1].content, 'old line');

  const tricky = `diff --git "a/src/space name.js" "b/src/space name.js"
--- "a/src/space name.js"
+++ "b/src/space name.js"
@@ -1,1 +1,2 @@
 keep
+--- not a header
`;
  const parsed = parseUnifiedDiff(tricky);
  assert.equal(parsed.files.length, 1);
  assert.equal(parsed.files[0].newPath, 'src/space name.js');
  assert.equal(parsed.files[0].hunks[0].changes[1].content, '--- not a header');
});


test('Truncated and malformed hunks produce warnings rather than invented content', () => {
  const truncated = `diff --git a/src/a.js b/src/a.js
--- a/src/a.js
+++ b/src/a.js
@@ -1,5 +1,5 @@
 one
+two
`;
  const result = parseUnifiedDiff(truncated);
  assert.equal(result.truncated, true);
  assert.equal(result.files[0].truncated, true);
  assert.ok(result.warnings.some(warning => warning.code === 'HUNK_TRUNCATED'));

  const malformed = `diff --git a/src/a.js b/src/a.js
--- a/src/a.js
+++ b/src/a.js
@@ not a valid header
';
`;
  const malformedResult = parseUnifiedDiff(malformed);
  assert.ok(malformedResult.warnings.some(warning => warning.code === 'HUNK_MALFORMED'));
  assert.equal(malformedResult.files[0].hunks.length, 0);
});


test('Enforces byte and file limits without throwing', () => {
  const byteLimited = parseUnifiedDiff(MULTI_DIFF, { maxBytes: 200 });
  assert.equal(byteLimited.truncated, true);
  assert.ok(byteLimited.warnings.some(warning => warning.code === 'DIFF_TRUNCATED'));

  const fileLimited = parseUnifiedDiff(MULTI_DIFF, { maxFiles: 1 });
  assert.equal(fileLimited.files.length, 1);
  assert.equal(fileLimited.truncated, true);
  assert.ok(fileLimited.warnings.some(warning => warning.code === 'FILE_LIMIT_REACHED'));
});


test('Handles deletion-only and binary GIT patch sections', () => {
  const deletion = `diff --git a/src/gone.js b/src/gone.js
deleted file mode 100644
--- a/src/gone.js
+++ /dev/null
@@ -1,2 +0,0 @@
-a
-b
`;
  const result = parseUnifiedDiff(deletion);
  assert.equal(result.files[0].changeType, 'DELETED');
  assert.equal(result.files[0].newPath, null);
  assert.equal(result.files[0].deletions, 2);

  const patch = `diff --git a/a.bin b/a.bin
GIT binary patch
literal 10
`;
  const binary = parseUnifiedDiff(patch);
  assert.equal(binary.files[0].binary, true);
  assert.equal(binary.files[0].changeType, 'BINARY');
});
