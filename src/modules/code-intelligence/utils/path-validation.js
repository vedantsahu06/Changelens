/**
 * Path validation and file classification helpers.
 *
 * All repository paths come from external provider responses. They are
 * treated as untrusted input: no traversal, absolute paths, control
 * characters, unsafe encoded separators or credential files.
 */

import {
  EXCLUDED_FILE_PATTERNS,
  EXCLUDED_PATH_SEGMENTS,
  LANGUAGE_BY_EXTENSION,
  SENSITIVE_PATH_PATTERNS,
  SUPPORTED_SOURCE_EXTENSIONS
} from '../config/code-intelligence.config.js';


function decodePathText(value) {
  return String(value ?? '')
    .replace(/\\/g, '/')
    .trim();
}


/**
 * Normalizes a repository-relative path, rejecting unsafe forms.
 * Returns null when the path is not safe/valid.
 */
export function normalizeRepoPath(value, { allowDirectory = false } = {}) {
  if (typeof value !== 'string') return null;

  const raw = value.trim();
  if (!raw || raw.length > 1000) return null;
  if (/[\u0000-\u001f\u007f]/.test(raw)) return null;

  // Reject encoded path separators/traversal before decoding/trimming.
  if (/%2e|%2f|%5c/i.test(raw)) return null;
  if (raw.includes('\\')) return null;
  // Repository paths are relative; absolute POSIX paths are not accepted.
  if (raw.startsWith('/') || raw.startsWith('~')) return null;

  let path = raw;

  while (path.endsWith('/') && path.length > 1) {
    if (!allowDirectory) return null;
    path = path.slice(0, -1);
  }

  if (!path || path.startsWith('/')) return null;
  if (path.length > 1000) return null;

  const parts = path.split('/');
  if (parts.some(part => part === '' || part === '.' || part === '..')) {
    return null;
  }

  if (path.includes('\0')) return null;
  return parts.join('/');
}


export function pathSegments(path) {
  return String(path || '').split('/').filter(Boolean);
}


export function pathExtension(path) {
  const name = String(path || '').split('/').pop() || '';
  const index = name.lastIndexOf('.');
  return index > 0 ? name.slice(index).toLowerCase() : '';
}


export function languageForPath(path) {
  return LANGUAGE_BY_EXTENSION[pathExtension(path)] || 'unknown';
}


export function isExcludedPath(path, extraPatterns = []) {
  const normalized = normalizeRepoPath(path, { allowDirectory: true });
  if (!normalized) return true;

  const segments = pathSegments(normalized).map(part => part.toLowerCase());
  if (segments.some(segment => EXCLUDED_PATH_SEGMENTS.includes(segment))) {
    return true;
  }

  const name = segments[segments.length - 1] || '';
  if (EXCLUDED_FILE_PATTERNS.some(pattern => pattern.test(name))) return true;
  if ((extraPatterns || []).some(pattern => pattern.test(normalized))) return true;

  return false;
}


export function isSensitivePath(path) {
  const normalized = normalizeRepoPath(path, { allowDirectory: true });
  if (!normalized) return true;
  return SENSITIVE_PATH_PATTERNS.some(pattern => pattern.test(normalized));
}


export function isSupportedSourcePath(path) {
  return SUPPORTED_SOURCE_EXTENSIONS.includes(pathExtension(path));
}


export function isTestPath(path) {
  const normalized = String(path || '').toLowerCase();
  return (
    /(^|\/)(?:__tests__|tests?|spec)\//.test(normalized) ||
    /\.(?:test|spec)\.[cm]?[jt]sx?$/.test(normalized)
  );
}


export function isManifestPath(path) {
  const name = String(path || '').split('/').pop()?.toLowerCase();
  return [
    'package.json',
    'package-lock.json',
    'npm-shrinkwrap.json',
    'yarn.lock',
    'pnpm-lock.yaml',
    'requirements.txt',
    'pyproject.toml',
    'go.mod',
    'pom.xml'
  ].includes(name);
}


export function isMigrationOrSchemaPath(path) {
  const normalized = String(path || '').toLowerCase();
  return (
    /(^|\/)(?:migrations?|schema|schemas|database|db)\//.test(normalized) ||
    /\.sql$/.test(normalized) ||
    /(?:schema|migration)[^/]*\.(?:[cm]?[jt]sx?|json|ya?ml|sql)$/.test(normalized)
  );
}


export function isConfigPath(path) {
  const normalized = String(path || '').toLowerCase();
  const ext = pathExtension(normalized);
  return (
    ['json', 'yml', 'yaml', 'ini', 'toml', 'properties', 'conf'].includes(ext.slice(1)) ||
    /(^|\/)(?:config|configs|settings)(\/|\.)/.test(normalized)
  );
}


export function isApiRoutePath(path) {
  const normalized = String(path || '').toLowerCase();
  return /(^|\/)(?:routes?|controllers?|handlers?|api|endpoints?|middleware)\//.test(normalized) ||
    /\.(?:route|controller|handler|api)\.[cm]?[jt]sx?$/.test(normalized);
}


export function isAuthPath(path) {
  const normalized = String(path || '').toLowerCase();
  return /(^|\/)(?:auth|authentication|authorization|security|iam|oauth|session|permissions?)\//.test(normalized) ||
    /(?:^|[-_.\/])(?:auth|login|logout|oauth|jwt|token|session|password|permission|credential)(?:[-_.\/]|$)/.test(normalized);
}


export function isRetryPath(path) {
  const normalized = String(path || '').toLowerCase();
  return /(?:retry|backoff|redelivery)/.test(normalized);
}


export function isTransactionPath(path) {
  const normalized = String(path || '').toLowerCase();
  return /(?:transaction|unitofwork|rollback|commit)/.test(normalized);
}


export function resolveLocalImportCandidate(sourcePath, specifier, knownPaths) {
  if (typeof specifier !== 'string' || !specifier.startsWith('.')) return null;
  if (specifier.includes('\\') || /%2f|%5c|%2e/i.test(specifier)) return null;

  const baseParts = String(sourcePath || '').split('/').slice(0, -1);
  const rawParts = specifier.split('/');
  const segments = [...baseParts];

  for (const part of rawParts) {
    if (!part || part === '.') continue;
    if (part === '..') {
      if (segments.length === 0) return null;
      segments.pop();
      continue;
    }
    if (part.includes('\0') || part.includes('\\')) return null;
    segments.push(part);
  }

  if (segments.length === 0) return null;

  const base = segments.join('/');
  const candidates = [base];
  const extensions = ['.js', '.jsx', '.mjs', '.cjs', '.ts', '.tsx', '.json'];

  if (!pathExtension(base)) {
    for (const extension of extensions) candidates.push(`${base}${extension}`);
    for (const extension of extensions) candidates.push(`${base}/index${extension}`);
  }

  const known = knownPaths instanceof Set
    ? knownPaths
    : new Set(knownPaths || []);

  return candidates.find(candidate => known.has(candidate)) || null;
}

export function localImportCandidates(sourcePath, specifier) {

  if (typeof specifier !== 'string' || !specifier.startsWith('.')) return [];
  if (specifier.includes('\\') || /%2f|%5c|%2e/i.test(specifier)) return [];

  const baseParts = String(sourcePath || '').split('/').slice(0, -1);
  const segments = [...baseParts];

  for (const part of specifier.split('/')) {
    if (!part || part === '.') continue;
    if (part === '..') {
      if (segments.length === 0) return [];
      segments.pop();
      continue;
    }
    if (part.includes('\0') || part.includes('\\')) return [];
    segments.push(part);
  }

  if (segments.length === 0) return [];

  const base = segments.join('/');
  const extensions = ['.js', '.jsx', '.mjs', '.cjs', '.ts', '.tsx', '.json'];
  const candidates = [base];

  if (!pathExtension(base)) {
    for (const extension of extensions) candidates.push(`${base}${extension}`);
    for (const extension of extensions) candidates.push(`${base}/index${extension}`);
  }

  return [...new Set(candidates)];
}
