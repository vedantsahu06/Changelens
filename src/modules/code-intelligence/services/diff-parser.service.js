/**
 * Bounded unified diff parser.
 *
 * Parses Bitbucket/git unified diffs into normalized file records with
 * independent source/destination line counters. It supports multiple files
 * and hunks, adds/deletes/context, renames/copies, binary markers, quoted
 * paths, CRLF input, missing-newline markers, malformed/truncated input and
 * size caps. It never executes or evaluates diff content.
 */

const DEFAULT_MAX_BYTES = 512 * 1024;
const DEFAULT_MAX_FILES = 100;

function decodeQuotedPath(token) {

  let raw = token;
  if (raw.startsWith('"') && raw.endsWith('"')) raw = raw.slice(1, -1);

  const bytes = [];

  for (let i = 0; i < raw.length; i += 1) {
    const char = raw[i];

    if (char !== '\\') {
      bytes.push(...Buffer.from(char, 'utf8'));
      continue;
    }

    if (i + 1 >= raw.length) break;
    const next = raw[i + 1];

    if (/[0-7]/.test(next)) {
      let octal = next;
      let consumed = 1;
      while (consumed < 3 && i + 1 + consumed < raw.length && /[0-7]/.test(raw[i + 1 + consumed])) {
        octal += raw[i + 1 + consumed];
        consumed += 1;
      }
      bytes.push(parseInt(octal, 8));
      i += consumed;
      continue;
    }

    i += 1;
    switch (next) {
      case 'n': bytes.push(10); break;
      case 'r': bytes.push(13); break;
      case 't': bytes.push(9); break;
      case 'b': bytes.push(8); break;
      case 'f': bytes.push(12); break;
      case 'v': bytes.push(11); break;
      case '\\': bytes.push(92); break;
      case '"': bytes.push(34); break;
      default: bytes.push(...Buffer.from(next, 'utf8')); break;
    }
  }

  return Buffer.from(bytes).toString('utf8');
}


function tokenizeGitHeader(rest) {

  const tokens = [];
  let i = 0;

  while (i < rest.length) {
    while (rest[i] === ' ') i += 1;
    if (i >= rest.length) break;

    if (rest[i] === '"') {
      let j = i + 1;
      while (j < rest.length) {
        if (rest[j] === '\\') {
          j += 2;
          continue;
        }
        if (rest[j] === '"') {
          j += 1;
          break;
        }
        j += 1;
      }
      tokens.push(decodeQuotedPath(rest.slice(i, j)));
      i = j;
      continue;
    }

    let j = i;
    while (j < rest.length && rest[j] !== ' ') j += 1;
    tokens.push(rest.slice(i, j));
    i = j;
  }

  return tokens;
}


function stripDiffPrefix(path, prefix) {
  if (!path || path === '/dev/null') return null;
  if (path.startsWith(`${prefix}/`)) return path.slice(2);
  return path;
}


function parseFileMarker(line, prefix) {
  const rest = line.replace(/^(?:---|\+\+\+)\s/, '');
  if (!rest) return null;

  if (rest.startsWith('"')) {
    const quoteEnd = rest.lastIndexOf('"');
    const token = quoteEnd >= 0 ? rest.slice(0, quoteEnd + 1) : rest;
    const decoded = decodeQuotedPath(token);
    return decoded === '/dev/null' ? null : stripDiffPrefix(decoded, prefix);
  }

  const withoutTimestamp = rest.split('\t')[0].trim();
  return stripDiffPrefix(withoutTimestamp, prefix);
}


function parseHunkHeader(line) {
  const match = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@(?: ?(.*))?$/.exec(line);
  if (!match) return null;

  return {
    oldStart: Number(match[1]),
    oldCount: match[2] === undefined ? 1 : Number(match[2]),
    newStart: Number(match[3]),
    newCount: match[4] === undefined ? 1 : Number(match[4]),
    section: match[5] || ''
  };
}


function newFile() {
  return {
    oldPath: null,
    newPath: null,
    changeType: 'UNKNOWN',
    additions: 0,
    deletions: 0,
    hunks: [],
    truncated: false,
    binary: false,
    renamed: false,
    copied: false
  };
}


function finalizeFile(file) {
  if (!file) return null;

  if (file.binary) {
    file.changeType = 'BINARY';
  } else if (file.oldPath === null && file.newPath !== null) {
    file.changeType = 'ADDED';
  } else if (file.newPath === null && file.oldPath !== null) {
    file.changeType = 'DELETED';
  } else if (file.copied) {
    file.changeType = 'COPIED';
  } else if (file.renamed || (file.oldPath && file.newPath && file.oldPath !== file.newPath)) {
    file.changeType = 'RENAMED';
  } else if (file.oldPath && file.newPath) {
    file.changeType = 'MODIFIED';
  } else {
    file.changeType = 'UNKNOWN';
  }

  delete file.renamed;
  delete file.copied;
  return file;
}


/**
 * Parses a unified diff.
 * @returns {{files: object[], truncated: boolean, warnings: object[]}}
 */
export function parseUnifiedDiff(input, {
  maxBytes = DEFAULT_MAX_BYTES,
  maxFiles = DEFAULT_MAX_FILES,
  truncated: inputTruncated = false
} = {}) {

  const warnings = [];
  let text = typeof input === 'string' ? input : '';
  let truncated = Boolean(inputTruncated);

  if (Buffer.byteLength(text, 'utf8') > maxBytes) {
    text = Buffer.from(text, 'utf8').subarray(0, maxBytes).toString('utf8');
    truncated = true;
    warnings.push({ code: 'DIFF_TRUNCATED', message: 'Diff input exceeded the configured size limit.' });
  }

  const lines = text.replace(/\r\n/g, '\n').replace(/\r/g, '\n').split('\n');
  const files = [];
  let current = null;
  let activeHunk = null;
  let oldRemaining = 0;
  let newRemaining = 0;

  function ensureFile() {
    if (!current) {
      current = newFile();
      files.push(current);
    }
    return current;
  }

  function finishHunkIfIncomplete() {
    if (!activeHunk) return;
    if (oldRemaining > 0 || newRemaining > 0) {
      current.truncated = true;
      truncated = true;
      warnings.push({
        code: 'HUNK_TRUNCATED',
        message: 'A diff hunk ended before its declared line counts were satisfied.'
      });
    }
    activeHunk = null;
    oldRemaining = 0;
    newRemaining = 0;
  }

  function finishCurrent() {
    finishHunkIfIncomplete();
    if (current) {
      current = finalizeFile(current);
    }
  }

  let i = 0;
  while (i < lines.length) {
    const line = lines[i];

    // A hunk body is line-count driven so content lines that look like
    // headers (for example "--- foo") are parsed as removed content.
    if (activeHunk && (oldRemaining > 0 || newRemaining > 0)) {
      if (line.startsWith('\\')) {
        i += 1;
        continue;
      }

      const prefix = line[0];
      const content = line.length > 0 ? line.slice(1) : '';

      if (prefix === '+' && newRemaining > 0) {
        activeHunk.changes.push({
          type: 'ADDED',
          oldLine: null,
          newLine: activeHunk._newCursor,
          content
        });
        activeHunk._newCursor += 1;
        newRemaining -= 1;
        current.additions += 1;
        i += 1;
        continue;
      }

      if (prefix === '-' && oldRemaining > 0) {
        activeHunk.changes.push({
          type: 'DELETED',
          oldLine: activeHunk._oldCursor,
          newLine: null,
          content
        });
        activeHunk._oldCursor += 1;
        oldRemaining -= 1;
        current.deletions += 1;
        i += 1;
        continue;
      }

      if (prefix === ' ' && oldRemaining > 0 && newRemaining > 0) {
        activeHunk.changes.push({
          type: 'CONTEXT',
          oldLine: activeHunk._oldCursor,
          newLine: activeHunk._newCursor,
          content
        });
        activeHunk._oldCursor += 1;
        activeHunk._newCursor += 1;
        oldRemaining -= 1;
        newRemaining -= 1;
        i += 1;
        continue;
      }

      // Some diff producers omit the leading space on an empty context line.
      if (line === '' && oldRemaining > 0 && newRemaining > 0) {
        activeHunk.changes.push({
          type: 'CONTEXT',
          oldLine: activeHunk._oldCursor,
          newLine: activeHunk._newCursor,
          content: ''
        });
        activeHunk._oldCursor += 1;
        activeHunk._newCursor += 1;
        oldRemaining -= 1;
        newRemaining -= 1;
        i += 1;
        continue;
      }

      // A new file/hunk header arrived before the declared hunk finished.
      if (
        line.startsWith('diff --git ') ||
        line.startsWith('@@ ') ||
        (line.startsWith('--- ') && lines[i + 1]?.startsWith('+++ '))
      ) {
        finishHunkIfIncomplete();
        continue;
      }

      // Unknown line inside a hunk: record warning and stop this hunk
      // rather than misclassifying it as source content.
      current.truncated = true;
      truncated = true;
      warnings.push({
        code: 'HUNK_MALFORMED',
        message: 'An unexpected line was found inside a diff hunk.'
      });
      finishHunkIfIncomplete();
      i += 1;
      continue;
    }

    if (activeHunk && oldRemaining === 0 && newRemaining === 0) {
      activeHunk = null;
    }

    if (line.startsWith('diff --git ')) {
      finishCurrent();
      current = newFile();
      files.push(current);
      const tokens = tokenizeGitHeader(line.slice('diff --git '.length));
      if (tokens.length >= 2) {
        current.oldPath = stripDiffPrefix(decodeQuotedPath(tokens[0]), 'a');
        current.newPath = stripDiffPrefix(decodeQuotedPath(tokens[1]), 'b');
      }
      if (files.length > maxFiles) {
        truncated = true;
        warnings.push({ code: 'FILE_LIMIT_REACHED', message: 'Diff file limit reached.' });
        current = null;
        break;
      }
      i += 1;
      continue;
    }

    if (line.startsWith('--- ') && lines[i + 1]?.startsWith('+++ ')) {
      // A new file section without a diff --git line. If a current file
      // was started by a diff --git header it has no hunks yet, so reuse
      // it instead of creating a duplicate file record.
      if (current && current.hunks.length > 0) {
        finishCurrent();
        current = null;
        if (files.length > maxFiles) {
          truncated = true;
          break;
        }
      }
      ensureFile();
      current.oldPath = parseFileMarker(line, 'a');
      current.newPath = parseFileMarker(lines[i + 1], 'b');
      i += 2;
      continue;
    }

    if (line.startsWith('new file mode ')) {
      ensureFile();
      current.oldPath = null;
      i += 1;
      continue;
    }

    if (line.startsWith('deleted file mode ')) {
      ensureFile();
      current.newPath = null;
      i += 1;
      continue;
    }

    if (line.startsWith('rename from ')) {
      ensureFile();
      current.oldPath = decodeQuotedPath(line.slice('rename from '.length).trim());
      current.renamed = true;
      i += 1;
      continue;
    }

    if (line.startsWith('rename to ')) {
      ensureFile();
      current.newPath = decodeQuotedPath(line.slice('rename to '.length).trim());
      current.renamed = true;
      i += 1;
      continue;
    }

    if (line.startsWith('copy from ')) {
      ensureFile();
      current.oldPath = decodeQuotedPath(line.slice('copy from '.length).trim());
      current.copied = true;
      i += 1;
      continue;
    }

    if (line.startsWith('copy to ')) {
      ensureFile();
      current.newPath = decodeQuotedPath(line.slice('copy to '.length).trim());
      current.copied = true;
      i += 1;
      continue;
    }

    if (line.startsWith('Binary files ') && line.endsWith(' differ')) {
      ensureFile();
      current.binary = true;
      i += 1;
      continue;
    }

    if (line === 'GIT binary patch') {
      ensureFile();
      current.binary = true;
      i += 1;
      continue;
    }

    if (line.startsWith('@@ ')) {
      ensureFile();
      const header = parseHunkHeader(line);
      if (!header) {
        current.truncated = true;
        truncated = true;
        warnings.push({ code: 'HUNK_MALFORMED', message: 'A diff hunk header was malformed.' });
        i += 1;
        continue;
      }

      const hunk = {
        oldStart: header.oldStart,
        oldCount: header.oldCount,
        newStart: header.newStart,
        newCount: header.newCount,
        section: header.section || null,
        changes: [],
        _oldCursor: header.oldStart,
        _newCursor: header.newStart
      };
      current.hunks.push(hunk);
      activeHunk = hunk;
      oldRemaining = header.oldCount;
      newRemaining = header.newCount;
      i += 1;
      continue;
    }

    if (line.startsWith('\\ No newline at end of file')) {
      i += 1;
      continue;
    }

    i += 1;
  }

  finishHunkIfIncomplete();

  if (current) {
    current = finalizeFile(current);
  }

  const cleaned = files
    .filter(Boolean)
    .slice(0, maxFiles)
    .map(file => ({
      oldPath: file.oldPath,
      newPath: file.newPath,
      changeType: file.changeType,
      additions: file.additions,
      deletions: file.deletions,
      hunks: file.hunks.map(hunk => {
        const { _oldCursor, _newCursor, ...publicHunk } = hunk;
        return publicHunk;
      }),
      truncated: Boolean(file.truncated),
      binary: Boolean(file.binary)
    }));

  if (cleaned.length < files.length) truncated = true;

  return {
    files: cleaned,
    truncated,
    warnings
  };
}
