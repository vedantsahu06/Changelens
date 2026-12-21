/**
 * Configuration and conservative budgets for Bitbucket Code Intelligence.
 *
 * Code Intelligence is a read-only subsystem of M0. All limits are
 * application-level budgets: they keep collection deterministic and bounded
 * inside a Forge invocation so a large repository or a slow provider cannot
 * exhaust the runtime or storage.
 */

export const CODE_INTELLIGENCE_VERSION = '1.0.0';

export const CODE_CONTEXT_SCHEMA_VERSION = '1.0.0';

export const CODE_INTELLIGENCE_LIMITS = Object.freeze({
  maxRepositories: 3,
  maxPullRequests: 5,
  maxDiscoveryRepositories: 8,
  maxDiscoveryPullRequests: 5,
  maxDiscoveryCommitMatches: 4,
  maxChangedFiles: 40,
  maxSourceFiles: 25,
  maxFileBytes: 128 * 1024,
  maxDiffBytes: 512 * 1024,
  maxTotalSourceBytes: 1024 * 1024,
  maxStoredDiffBytes: 32 * 1024,
  maxApiRequests: 70,
  maxConcurrency: 3,
  maxDependencyDepth: 2,
  maxHistoricalCommits: 10,
  maxHistoricalComparisons: 5,
  maxResponseBytes: 2 * 1024 * 1024,
  maxPaginationPages: 2,
  maxRedirects: 2,
  timeoutMs: 4000,
  maxAttempts: 3
});

export const SUPPORTED_SOURCE_EXTENSIONS = Object.freeze([
  '.js',
  '.jsx',
  '.mjs',
  '.cjs',
  '.ts',
  '.tsx'
]);

export const LANGUAGE_BY_EXTENSION = Object.freeze({
  '.js': 'javascript',
  '.jsx': 'javascript',
  '.mjs': 'javascript',
  '.cjs': 'javascript',
  '.ts': 'typescript',
  '.tsx': 'typescript',
  '.json': 'json',
  '.yml': 'yaml',
  '.yaml': 'yaml',
  '.sql': 'sql'
});

export const EXCLUDED_PATH_SEGMENTS = Object.freeze([
  '.git',
  'node_modules',
  'vendor',
  'dist',
  'build',
  'coverage'
]);

export const EXCLUDED_FILE_PATTERNS = Object.freeze([
  /^\.env(?:\.|$)/i,
  /\.(?:pem|key|p12|pfx)$/i,
  /\.min\.(?:js|css)$/i,
  /\.(?:png|jpe?g|gif|webp|ico|pdf|zip|tar|gz|woff2?|ttf|eot|mp4|mov)$/i
]);

export const SENSITIVE_PATH_PATTERNS = Object.freeze([
  /(^|\/)(?:secrets?|credentials?|keys?)(?:\/|\.|$)/i,
  /\.(?:pem|key|p12|pfx)$/i,
  /^\.env(?:\.|$)/i
]);

export const HISTORICAL_SIMILARITY_WEIGHTS = Object.freeze({
  fileOverlap: 0.30,
  symbolOverlap: 0.25,
  implementationPattern: 0.25,
  dependencyOverlap: 0.10,
  historicalOutcomeEvidence: 0.10
});

export const RISK_SEVERITIES = Object.freeze([
  'critical',
  'high',
  'medium',
  'low',
  'informational'
]);

export const RISK_CONFIDENCES = Object.freeze(['HIGH', 'MEDIUM', 'LOW']);

export const CODE_FINDING_LIMITS = Object.freeze({
  maxFindings: 40,
  maxEvidencePerFinding: 8,
  maxDescriptionLength: 600
});

export const CODE_RISK_RULES = Object.freeze({
  PUBLIC_API_CHANGED: {
    id: 'PUBLIC_API_CHANGED',
    title: 'Public API surface changed',
    description: 'An exported symbol or observed API handler was changed.',
    languages: ['javascript', 'typescript'],
    severity: 'high',
    confidence: 'MEDIUM',
    limitation: 'API detection uses exported symbols and common route/handler file conventions; it is not a full route-graph analysis.'
  },
  DATABASE_SCHEMA_CHANGED: {
    id: 'DATABASE_SCHEMA_CHANGED',
    title: 'Database schema or migration changed',
    description: 'A migration or schema-related file was modified.',
    languages: ['javascript', 'typescript', 'sql'],
    severity: 'high',
    confidence: 'HIGH',
    limitation: 'Schema detection is based on migration/schema file paths and syntax-level statements in collected files.'
  },
  DEPENDENCY_CHANGED: {
    id: 'DEPENDENCY_CHANGED',
    title: 'Dependency manifest changed',
    description: 'A package manifest or lockfile was changed.',
    languages: ['json', 'javascript', 'typescript'],
    severity: 'medium',
    confidence: 'HIGH',
    limitation: 'Only dependency files included in collected evidence are inspected; transitive install resolution is not performed.'
  },
  AUTHENTICATION_CODE_CHANGED: {
    id: 'AUTHENTICATION_CODE_CHANGED',
    title: 'Authentication or authorization code changed',
    description: 'Authentication-related paths, symbols or changed lines were modified.',
    languages: ['javascript', 'typescript'],
    severity: 'high',
    confidence: 'MEDIUM',
    limitation: 'Detection relies on path/symbol names and syntax-aware changed lines; custom naming conventions may be missed.'
  },
  TEST_COVERAGE_UNVERIFIED: {
    id: 'TEST_COVERAGE_UNVERIFIED',
    title: 'Changed production code has no observed related test',
    description: 'Production code changed and no related test file was observed in the collected code; this does not prove tests are missing.',
    languages: ['javascript', 'typescript'],
    severity: 'medium',
    confidence: 'LOW',
    limitation: 'Existing tests may cover this code without being present in the changed files or bounded collected source set.'
  },
  RETRY_POLICY_CHANGED: {
    id: 'RETRY_POLICY_CHANGED',
    title: 'Retry or timeout implementation modified',
    description: 'Retry/backoff/timeout-related code was modified.',
    languages: ['javascript', 'typescript'],
    severity: 'high',
    confidence: 'MEDIUM',
    limitation: 'Detection is syntax-level and filename/symbol based; it cannot prove retry semantics or idempotency.'
  },
  TRANSACTION_LOGIC_CHANGED: {
    id: 'TRANSACTION_LOGIC_CHANGED',
    title: 'Transaction logic modified',
    description: 'Transaction, commit or rollback-related implementation was modified.',
    languages: ['javascript', 'typescript', 'sql'],
    severity: 'high',
    confidence: 'MEDIUM',
    limitation: 'Detection is heuristic and does not prove atomicity or isolation behaviour.'
  },
  ERROR_HANDLING_CHANGED: {
    id: 'ERROR_HANDLING_CHANGED',
    title: 'Error handling modified',
    description: 'Error-handling branches or statements were changed in production code.',
    languages: ['javascript', 'typescript'],
    severity: 'medium',
    confidence: 'MEDIUM',
    limitation: 'Syntax-level detection covers common try/catch/throw patterns but not all control flow.'
  },
  POTENTIAL_CIRCULAR_DEPENDENCY: {
    id: 'POTENTIAL_CIRCULAR_DEPENDENCY',
    title: 'Potential circular dependency detected',
    description: 'A cycle was detected in the resolved local dependency graph.',
    languages: ['javascript', 'typescript'],
    severity: 'medium',
    confidence: 'HIGH',
    limitation: 'Only the collected bounded local subgraph is analysed; dynamic or unresolved imports are excluded.'
  },
  CONFIGURATION_CHANGED: {
    id: 'CONFIGURATION_CHANGED',
    title: 'Runtime configuration changed',
    description: 'A configuration file was changed.',
    languages: ['json', 'yaml', 'javascript', 'typescript'],
    severity: 'medium',
    confidence: 'MEDIUM',
    limitation: 'Configuration impact depends on how the application loads the file, which is not executed.'
  },
  SECRET_EXPOSURE_DETECTED: {
    id: 'SECRET_EXPOSURE_DETECTED',
    title: 'Potential secret material in changed code',
    description: 'A high-confidence credential pattern was detected; the value is redacted.',
    languages: ['javascript', 'typescript', 'json', 'yaml'],
    severity: 'critical',
    confidence: 'MEDIUM',
    limitation: 'Heuristic secret pattern detection cannot guarantee detection of every proprietary or sensitive value.'
  }
});

export const CODE_RISK_RULE_LIST = Object.freeze(
  Object.values(CODE_RISK_RULES)
);
