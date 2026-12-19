/**
 * Deterministic, evidence-backed code risk rules.
 *
 * Rules combine syntax-level signals (paths, AST symbols, changed lines,
 * resolved imports/cycles) and never execute repository code. Every finding
 * references evidence IDs generated from collected files/symbols/dependencies
 * and carries explicit confidence and limitations. Missing or unsupported
 * evidence produces no fabricated risk claim.
 */

import { createHash } from 'node:crypto';

import {
  CODE_FINDING_LIMITS,
  CODE_RISK_RULES
} from '../config/code-intelligence.config.js';
import {
  dependencyEvidenceId,
  fileEvidenceId,
  symbolEvidenceId
} from '../contracts/code-context.contract.js';
import {
  isApiRoutePath,
  isAuthPath,
  isConfigPath,
  isManifestPath,
  isMigrationOrSchemaPath,
  isRetryPath,
  isSupportedSourcePath,
  isTestPath,
  isTransactionPath,
  localImportCandidates
} from '../utils/path-validation.js';
import { redactSecrets } from '../utils/secret-redaction.js';


const SEVERITY_ORDER = ['critical', 'high', 'medium', 'low', 'informational'];

function hashId(value) {
  return createHash('sha256').update(JSON.stringify(value)).digest('hex').slice(0, 18);
}

function clip(value, limit = CODE_FINDING_LIMITS.maxDescriptionLength) {
  const text = String(value || '').replace(/\s+/g, ' ').trim();
  return text.length > limit ? `${text.slice(0, limit - 1)}…` : text;
}

function nonCommentLines(fileDiff) {
  const lines = [];
  for (const hunk of fileDiff.hunks || []) {
    for (const change of hunk.changes || []) {
      if (change.type !== 'ADDED' && change.type !== 'DELETED') continue;
      const trimmed = String(change.content || '').trim();
      if (!trimmed || trimmed.startsWith('//') || trimmed.startsWith('/*') || trimmed.startsWith('*')) continue;
      lines.push({
        line: change.type === 'ADDED' ? change.newLine : change.oldLine,
        type: change.type,
        content: change.content || ''
      });
    }
  }
  return lines;
}

function filePathForDiff(file) {
  return file.newPath || file.oldPath || null;
}

function testFileCovers(changedPath, testPath, testAnalysis) {
  const changedName = changedPath.split('/').pop().replace(/\.[^.]+$/, '');
  const baseName = changedName.replace(/\.(?:service|controller|handler|client|repository)$/i, '');
  const testName = testPath.split('/').pop();

  if (baseName && testName.toLowerCase().includes(baseName.toLowerCase())) return true;

  for (const item of testAnalysis?.imports || []) {
    if (typeof item.specifier !== 'string' || !item.specifier.startsWith('.')) continue;
    for (const candidate of localImportCandidates(testPath, item.specifier)) {
      if (candidate === changedPath) return true;
    }
  }

  return false;
}


export class CodeRiskService {

  constructor({ limits = CODE_FINDING_LIMITS } = {}) {
    this.limits = limits;
  }


  analyze({
    repositoryId,
    commitHash,
    changedFiles = [],
    sourceFiles = [],
    analyses = {},
    symbols = [],
    changedSymbols = [],
    dependencies = [],
    cycles = [],
    historicalChanges = []
  }) {

    const findings = [];
    const seenIds = new Set();
    const analysisByPath = analyses instanceof Map
      ? analyses
      : new Map(Object.entries(analyses || {}));
    const sourceByPath = new Map((sourceFiles || []).map(file => [file.path, file]));

    const symbolsByPath = new Map();
    for (const symbol of symbols || []) {
      if (!symbolsByPath.has(symbol.filePath)) symbolsByPath.set(symbol.filePath, []);
      symbolsByPath.get(symbol.filePath).push(symbol);
    }

    const changedSymbolsByPath = new Map();
    for (const symbol of changedSymbols || []) {
      if (!changedSymbolsByPath.has(symbol.filePath)) changedSymbolsByPath.set(symbol.filePath, []);
      changedSymbolsByPath.get(symbol.filePath).push(symbol);
    }

    const addFinding = (ruleId, {
      filePath = null,
      evidenceIds = [],
      description = null,
      recommendation = null,
      details = null,
      confidence = null,
      severity = null
    } = {}) => {

      const rule = CODE_RISK_RULES[ruleId];
      if (!rule) return;

      const uniqueEvidence = [...new Set(evidenceIds.filter(Boolean))].slice(
        0,
        this.limits.maxEvidencePerFinding
      );

      const id = `code-risk:${ruleId.toLowerCase()}:${hashId([
        repositoryId || '',
        commitHash || '',
        filePath || '',
        details || ''
      ])}`;

      if (seenIds.has(id)) return;
      seenIds.add(id);

      findings.push({
        id,
        category: ruleId,
        ruleId,
        severity: String(severity || rule.severity).toUpperCase(),
        confidence: String(confidence || rule.confidence).toUpperCase(),
        relationship: 'POTENTIAL_RISK',
        title: rule.title,
        description: clip(description || rule.description),
        recommendation: clip(recommendation || this.recommendationFor(ruleId)),
        evidenceIds: uniqueEvidence,
        repositoryId: repositoryId || null,
        commitHash: commitHash || null,
        filePath: filePath || null,
        basis: 'deterministic-code-analysis',
        limitations: [rule.limitation],
        ...(details ? { details } : {})
      });
    };

    const sourceChangedFiles = changedFiles.filter(file => file && file.changeType !== 'DELETED');

    for (const file of sourceChangedFiles) {

      const path = file.path || filePathForDiff(file);
      if (!path) continue;
      const production = !isTestPath(path);
      const attachedSymbols = changedSymbolsByPath.get(path) || [];
      const changedLines = nonCommentLines(file);
      const fileEvidence = fileEvidenceId(
        file.repositoryId || repositoryId,
        file.commitHash || commitHash,
        path
      );

      // PUBLIC_API_CHANGED
      const publicSymbols = attachedSymbols.filter(symbol => symbol.exported || symbol.apiHandler);
      if (production && (isApiRoutePath(path) || publicSymbols.length > 0)) {
        addFinding('PUBLIC_API_CHANGED', {
          filePath: path,
          evidenceIds: [
            fileEvidence,
            ...publicSymbols.map(symbol => symbol.evidenceIds?.[1] || null)
          ],
          details: publicSymbols.length > 0
            ? `Changed exported/API symbols: ${publicSymbols.map(symbol => symbol.name).join(', ')}`
            : `Changed API/route file: ${path}`,
          description: 'An exported interface or observed API handler was modified. Review compatibility and consumers.',
          recommendation: 'Check callers, compatibility tests and documentation for the changed interface or route.'
        });
      }

      // DATABASE_SCHEMA_CHANGED
      const schemaLine = changedLines.find(line =>
        /\b(?:CREATE|ALTER|DROP|RENAME)\s+(?:TABLE|INDEX|VIEW|SCHEMA|COLUMN)\b/i.test(line.content)
      );
      if (production && (isMigrationOrSchemaPath(path) || schemaLine)) {
        addFinding('DATABASE_SCHEMA_CHANGED', {
          filePath: path,
          evidenceIds: [fileEvidence],
          details: schemaLine ? `Schema statement changed near line ${schemaLine.line}` : `Migration/schema file changed: ${path}`,
          recommendation: 'Verify migration forward/rollback steps, data compatibility and deployment ordering.',
          confidence: isMigrationOrSchemaPath(path) ? 'HIGH' : 'MEDIUM'
        });
      }

      // DEPENDENCY_CHANGED
      if (isManifestPath(path)) {
        addFinding('DEPENDENCY_CHANGED', {
          filePath: path,
          evidenceIds: [fileEvidence],
          details: `Dependency manifest changed: ${path}`,
          recommendation: 'Review dependency versions, licences, lockfile consistency and vulnerability scan results.'
        });
      }

      // AUTHENTICATION_CODE_CHANGED
      const authSymbols = attachedSymbols.filter(symbol =>
        /(?:auth|login|logout|oauth|jwt|token|password|credential|session|permission)/i.test(symbol.name || '')
      );
      const authLine = changedLines.find(line =>
        /\b(?:authenticate|authorize|passport|jsonwebtoken|bcrypt|oauth|jwt|session|cookie|permission|credential)\b/i.test(line.content)
      );
      if (production && (isAuthPath(path) || authSymbols.length > 0 || authLine)) {
        addFinding('AUTHENTICATION_CODE_CHANGED', {
          filePath: path,
          evidenceIds: [
            fileEvidence,
            ...authSymbols.map(symbol => symbol.evidenceIds?.[1] || null)
          ],
          details: authSymbols.length > 0
            ? `Authentication-related symbols changed: ${authSymbols.map(symbol => symbol.name).join(', ')}`
            : authLine
              ? `Authentication-related token changed near line ${authLine.line}`
              : `Authentication-related path changed: ${path}`,
          recommendation: 'Request a security review and verify access-control, token and negative-path behaviour.'
        });
      }

      // RETRY_POLICY_CHANGED
      const retrySymbols = attachedSymbols.filter(symbol =>
        /(?:retry|backoff|idempot|attempt)/i.test(symbol.name || '')
      );
      const retryLine = changedLines.find(line =>
        /\b(?:retry|retries|backoff|maxAttempts|retryable|idempotencyKey)\b/i.test(line.content)
      );
      if (production && (isRetryPath(path) || retrySymbols.length > 0 || retryLine)) {
        addFinding('RETRY_POLICY_CHANGED', {
          filePath: path,
          evidenceIds: [
            fileEvidence,
            ...retrySymbols.map(symbol => symbol.evidenceIds?.[1] || null)
          ],
          details: retrySymbols.length > 0
            ? `Retry-related symbols changed: ${retrySymbols.map(symbol => symbol.name).join(', ')}`
            : retryLine
              ? `Retry-related token changed near line ${retryLine.line}`
              : `Retry-related path changed: ${path}`,
          recommendation: 'Validate retry bounds, idempotency keys, timeout recovery and concurrent execution.'
        });
      }

      // TRANSACTION_LOGIC_CHANGED
      const transactionSymbols = attachedSymbols.filter(symbol =>
        /(?:transaction|rollback|commit|atomic|unitofwork)/i.test(symbol.name || '')
      );
      const transactionLine = changedLines.find(line =>
        /\b(?:transaction|beginTransaction|rollback|commit|atomic|unitOfWork)\b/i.test(line.content)
      );
      if (production && (isTransactionPath(path) || transactionSymbols.length > 0 || transactionLine)) {
        addFinding('TRANSACTION_LOGIC_CHANGED', {
          filePath: path,
          evidenceIds: [
            fileEvidence,
            ...transactionSymbols.map(symbol => symbol.evidenceIds?.[1] || null)
          ],
          details: transactionSymbols.length > 0
            ? `Transaction-related symbols changed: ${transactionSymbols.map(symbol => symbol.name).join(', ')}`
            : transactionLine
              ? `Transaction-related token changed near line ${transactionLine.line}`
              : `Transaction-related path changed: ${path}`,
          recommendation: 'Verify transaction boundaries, rollback behaviour and partial-failure tests.'
        });
      }

      // ERROR_HANDLING_CHANGED
      const errorLine = changedLines.find(line =>
        /\b(?:catch\s*\(|throw\s+|\.catch\s*\(|finally\s*\{)/.test(line.content)
      );
      if (production && isSupportedSourcePath(path) && errorLine) {
        addFinding('ERROR_HANDLING_CHANGED', {
          filePath: path,
          evidenceIds: [fileEvidence],
          details: `Error-handling statement changed near line ${errorLine.line}`,
          recommendation: 'Verify failure paths, error propagation and user-visible messages.',
          severity: 'medium'
        });
      }

      // CONFIGURATION_CHANGED
      if (production && isConfigPath(path) && !isManifestPath(path)) {
        addFinding('CONFIGURATION_CHANGED', {
          filePath: path,
          evidenceIds: [fileEvidence],
          details: `Configuration file changed: ${path}`,
          recommendation: 'Validate configuration schema, defaults, environment overrides and rollout.',
          confidence: 'MEDIUM'
        });
      }

      // SECRET_EXPOSURE_DETECTED — only added lines, values redacted.
      const secretLines = [];
      for (const hunk of file.hunks || []) {
        for (const change of hunk.changes || []) {
          if (change.type !== 'ADDED' || typeof change.content !== 'string') continue;
          const redacted = redactSecrets(change.content);
          if (redacted.redactedCount > 0) {
            secretLines.push({
              line: change.newLine,
              patternNames: redacted.patternNames,
              redactedCount: redacted.redactedCount
            });
          }
        }
      }
      if (secretLines.length > 0) {
        addFinding('SECRET_EXPOSURE_DETECTED', {
          filePath: path,
          evidenceIds: [fileEvidence],
          details: `Potential credential material detected in ${secretLines.length} added line(s); values were redacted.`,
          description: 'A credential-like pattern was added in changed code. The value was redacted and must not be committed.',
          recommendation: 'Remove the credential, rotate it if it was ever committed, and load secrets from approved storage.',
          severity: 'critical',
          confidence: 'MEDIUM'
        });
      }
    }

    // TEST_COVERAGE_UNVERIFIED
    const observedTestFiles = (sourceFiles || [])
      .filter(file => isTestPath(file.path))
      .map(file => ({ file, analysis: analysisByPath.get(file.path) }));

    const productionChanged = sourceChangedFiles.filter(file =>
      file.path &&
      !isTestPath(file.path) &&
      isSupportedSourcePath(file.path) &&
      !isManifestPath(file.path)
    );

    const uncovered = [];
    for (const file of productionChanged) {
      if (sourceFiles.length > 0 && !sourceByPath.has(file.path)) {
        // If the changed source file itself could not be retrieved, do not
        // claim a test-coverage gap from missing evidence.
        continue;
      }
      const covered = observedTestFiles.some(({ file: testFile, analysis }) =>
        testFileCovers(file.path, testFile.path, analysis)
      );
      // Also look in changed files for test paths (even if the test file
      // was not fetched due to a source budget).
      const coveredByChangedTest = changedFiles.some(testFile =>
        testFile.path && isTestPath(testFile.path) &&
        testFileCovers(file.path, testFile.path, null)
      );
      if (!covered && !coveredByChangedTest) uncovered.push(file);
    }

    if (uncovered.length > 0) {
      addFinding('TEST_COVERAGE_UNVERIFIED', {
        filePath: uncovered[0].path,
        evidenceIds: uncovered.map(file => fileEvidenceId(
          file.repositoryId || repositoryId,
          file.commitHash || commitHash,
          file.path
        )),
        details: `No related test file was observed for ${uncovered.length} changed production file(s).`,
        description: 'Production code changed and no related test file was observed in the collected code. Existing tests may cover this code outside the bounded collection; this is not proof that tests are missing.',
        recommendation: 'Identify and run the existing test suite covering these files; add verification evidence for changed behaviour.',
        confidence: 'LOW',
        severity: 'medium'
      });
    }

    // POTENTIAL_CIRCULAR_DEPENDENCY
    const dependencyByFiles = new Map();
    for (const dependency of dependencies || []) {
      if (dependency.resolutionStatus !== 'RESOLVED') continue;
      dependencyByFiles.set(`${dependency.sourcePath}|${dependency.targetPath}`, dependency);
    }

    for (const cycle of cycles || []) {
      if (!Array.isArray(cycle.files) || cycle.files.length < 2) continue;
      const evidenceIds = [];
      for (let index = 0; index < cycle.files.length - 1; index += 1) {
        const dependency = dependencyByFiles.get(`${cycle.files[index]}|${cycle.files[index + 1]}`);
        if (dependency) evidenceIds.push(dependencyEvidenceId(dependency));
      }
      addFinding('POTENTIAL_CIRCULAR_DEPENDENCY', {
        filePath: cycle.files[0],
        evidenceIds,
        details: `Resolved local import cycle: ${cycle.files.join(' -> ')}`,
        description: `A circular dependency was detected across ${cycle.files.length - 1} local file(s).`,
        recommendation: 'Break the cycle by extracting a shared module or inverting one dependency.',
        confidence: 'HIGH',
        severity: 'medium'
      });
    }

    findings.sort((a, b) => {
      const severityDiff =
        SEVERITY_ORDER.indexOf(a.severity.toLowerCase()) -
        SEVERITY_ORDER.indexOf(b.severity.toLowerCase());
      return severityDiff || a.id.localeCompare(b.id);
    });

    return findings.slice(0, this.limits.maxFindings);
  }


  recommendationFor(ruleId) {
    switch (ruleId) {
      case 'PUBLIC_API_CHANGED':
        return 'Check consumers, compatibility tests and public documentation for the changed interface.';
      case 'DATABASE_SCHEMA_CHANGED':
        return 'Verify forward and rollback migrations, data compatibility and deployment ordering.';
      case 'DEPENDENCY_CHANGED':
        return 'Review versions, licence/compatibility impact and vulnerability scan results.';
      case 'AUTHENTICATION_CODE_CHANGED':
        return 'Request a security review and test authorization and negative paths.';
      case 'TEST_COVERAGE_UNVERIFIED':
        return 'Run the existing tests that cover these files and record verification evidence.';
      case 'RETRY_POLICY_CHANGED':
        return 'Verify retry limits, idempotency, timeout recovery and concurrent execution.';
      case 'TRANSACTION_LOGIC_CHANGED':
        return 'Verify transaction boundaries, rollback and partial-failure behaviour.';
      case 'ERROR_HANDLING_CHANGED':
        return 'Verify failure propagation and user-visible error handling.';
      case 'POTENTIAL_CIRCULAR_DEPENDENCY':
        return 'Break the cycle by extracting a shared module or inverting a dependency.';
      case 'CONFIGURATION_CHANGED':
        return 'Validate configuration schema, defaults and environment-specific values.';
      case 'SECRET_EXPOSURE_DETECTED':
        return 'Remove the credential, rotate it if committed, and use approved secret storage.';
      default:
        return 'Review the changed code and add verification evidence.';
    }
  }
}
