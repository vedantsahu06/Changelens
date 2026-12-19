import React from 'react';

import EvidenceCard from './EvidenceCard';
import EvidenceField from './EvidenceField';
import EvidenceDetails from './EvidenceDetails';
import EvidenceEmpty from './EvidenceEmpty';


const SEVERITY_WORDS = {
  critical: 'Critical',
  high: 'High',
  medium: 'Medium',
  low: 'Low',
  informational: 'Informational',
  unknown: 'Unknown'
};

const STATUS_WORDS = {
  collected: 'Collected',
  partial: 'Partly collected',
  unavailable: 'Unavailable',
  failed: 'Failed',
  authorization_required: 'Authorization required',
  not_integrated: 'Not connected',
  'not-collected': 'Not collected'
};

const OUTCOME_WORDS = {
  OBSERVED_VERIFICATION: 'Observed verification evidence',
  DOCUMENTED_MITIGATION: 'Documented mitigation',
  MERGED_IMPLEMENTATION: 'Merged implementation only (not proof of success)',
  UNKNOWN_EFFECTIVENESS: 'Effectiveness unknown'
};

const STRATEGY_WORDS = {
  REUSE: 'Reuse as a starting point',
  ADAPT: 'Adapt the historical approach',
  REFERENCE: 'Reference only',
  GENERATE: 'Design a new approach'
};


function sourceStatus(snapshot) {
  const source = snapshot?.sources?.bitbucket;
  return STATUS_WORDS[source?.status] || source?.status || 'Unavailable';
}


function gapExplanation(source) {
  switch (source?.reasonCode) {
    case 'NO_REPOSITORY_ASSOCIATION':
      return 'No Bitbucket repository is associated with this issue yet. Link a Bitbucket pull request or add a repository association.';
    case 'AUTHORIZATION_REQUIRED':
    case 'AUTHORIZATION_EXPIRED':
    case 'DISCONNECTED':
      return 'Connect Bitbucket in the Overview section to collect read-only repository code evidence.';
    case 'REPOSITORY_ACCESS_DENIED':
      return 'The current user does not have access to the associated Bitbucket repository.';
    default:
      return 'No authorized Bitbucket code evidence was collected for this snapshot.';
  }
}


function DiffHunks({ hunks }) {
  if (!Array.isArray(hunks) || hunks.length === 0) return null;
  const lines = [];
  for (const hunk of hunks) {
    lines.push({
      type: 'header',
      key: `h-${hunk.oldStart}-${hunk.newStart}`,
      text: `@@ -${hunk.oldStart},${hunk.oldCount} +${hunk.newStart},${hunk.newCount} @@`
    });
    for (const change of hunk.changes || []) {
      const prefix = change.type === 'ADDED' ? '+' : change.type === 'DELETED' ? '-' : ' ';
      const lineNumber = change.type === 'ADDED' ? change.newLine : change.oldLine;
      lines.push({
        type: change.type,
        key: `${change.type}-${lineNumber}-${lines.length}`,
        text: `${prefix}${lineNumber ?? ''} ${change.content || ''}`
      });
    }
  }

  return (
    <pre className="cl-code-diff" aria-label="Redacted change preview">
      {lines.map(line => (
        <div
          key={line.key}
          className={
            line.type === 'ADDED'
              ? 'cl-code-diff-added'
              : line.type === 'DELETED'
                ? 'cl-code-diff-deleted'
                : undefined
          }
        >
          {line.text}
        </div>
      ))}
    </pre>
  );
}


/**
 * Evidence for the read-only M0 Bitbucket Code Intelligence subsystem.
 * All values are rendered as escaped React text; source is never executed.
 */
export default function CodeIntelligenceEvidence({ snapshot }) {

  const codeContext = snapshot?.context?.codeContext;
  const source = snapshot?.sources?.bitbucket;

  if (!codeContext) {
    return (
      <EvidenceEmpty
        title="Bitbucket code context unavailable"
        description={gapExplanation(source)}
        status={sourceStatus(snapshot)}
      />
    );
  }

  const coverage = codeContext.coverage || {};
  const repositories = codeContext.repositories || [];
  const pullRequests = codeContext.pullRequests || [];
  const changedFiles = codeContext.changedFiles || [];
  const changedSymbols = codeContext.changedSymbols || [];
  const dependencies = codeContext.dependencies || [];
  const findings = codeContext.findings || [];
  const historical = codeContext.historicalChanges || [];
  const warnings = codeContext.warnings || [];

  return (
    <>

      <EvidenceCard
        title="Code intelligence summary"
        subtitle="Read-only Bitbucket Cloud repository analysis"
      >
        <EvidenceField label="Collection status" value={STATUS_WORDS[codeContext.status] || codeContext.status} />
        <EvidenceField label="Retrieved" value={codeContext.retrievedAt} />
        <EvidenceField label="Repositories" value={repositories.length} />
        <EvidenceField label="Pull requests" value={pullRequests.length} />
        <EvidenceField label="Changed files" value={changedFiles.length} />
        <EvidenceField label="Changed symbols" value={changedSymbols.length} />
        <EvidenceField label="Code risk findings" value={findings.length} />
        <EvidenceField label="Resolved dependencies" value={coverage.dependenciesResolved} />
        <EvidenceField label="Files analysed" value={coverage.filesAnalyzed} />
        <EvidenceField label="Files skipped" value={coverage.filesSkipped} />
        <EvidenceField label="Source bytes retrieved" value={coverage.sourceBytesRetrieved} />
        <EvidenceField
          label="Dependency graph"
          value={coverage.dependencyGraphComplete === true ? 'Complete for collected files' : 'Incomplete or unresolved imports'}
        />
        <EvidenceField
          label="Truncated"
          value={coverage.truncated === true ? 'Yes - configured limits reached' : 'No'}
        />
        <p className="cl-evidence-text cl-evidence-muted">
          ChangeLens parses source to an AST without executing it. Code findings are deterministic heuristics, not proof of defects or vulnerabilities.
        </p>
      </EvidenceCard>


      <EvidenceCard title="Repositories">
        {repositories.length === 0 && (
          <p className="cl-evidence-text">No authorized repository metadata was collected.</p>
        )}
        {repositories.map(repo => (
          <EvidenceDetails
            key={repo.id}
            title={repo.fullName || `${repo.workspace}/${repo.repositorySlug}`}
          >
            <EvidenceField label="Workspace" value={repo.workspace} />
            <EvidenceField label="Repository" value={repo.repositorySlug} />
            <EvidenceField label="Private" value={repo.isPrivate} />
            <EvidenceField label="Main branch" value={repo.mainBranch} />
            <EvidenceField label="Commit analysed" value={repo.defaultCommitHash} />
          </EvidenceDetails>
        ))}
      </EvidenceCard>


      <EvidenceCard title="Bitbucket pull requests">
        {pullRequests.length === 0 && (
          <p className="cl-evidence-text">No Bitbucket pull request was linked to this change.</p>
        )}
        {pullRequests.map(pr => (
          <EvidenceDetails
            key={pr.id}
            title={`#${pr.pullRequestId} ${pr.title || 'Untitled pull request'}`}
          >
            <EvidenceField label="State" value={pr.state || pr.status} />
            <EvidenceField label="Source branch" value={pr.sourceBranch} />
            <EvidenceField label="Destination branch" value={pr.destinationBranch} />
            <EvidenceField label="Source commit" value={pr.sourceCommit} />
            <EvidenceField label="Fork" value={pr.fork} />
            {pr.url && (
              <EvidenceField label="Bitbucket URL" value={pr.url} />
            )}
          </EvidenceDetails>
        ))}
      </EvidenceCard>


      <EvidenceCard
        title="Changed files"
        subtitle="Bounded, redacted change previews"
      >
        {changedFiles.length === 0 && (
          <p className="cl-evidence-text">No changed files were observed in the authorized repository.</p>
        )}
        {changedFiles.map(file => (
          <EvidenceDetails
            key={file.id || `${file.path}-${file.commitHash}`}
            title={`${file.path} - ${file.changeType} (+${file.additions || 0}/-${file.deletions || 0})`}
          >
            <div className="cl-code-file-head">
              <span>{file.language || 'unknown language'}</span>
              {file.testFile && <span>test file</span>}
              {file.truncated && <span>preview truncated</span>}
            </div>
            <EvidenceField label="Old path" value={file.oldPath} />
            <EvidenceField label="Commit" value={file.commitHash} />
            <DiffHunks hunks={file.hunks || []} />
          </EvidenceDetails>
        ))}
      </EvidenceCard>


      <EvidenceCard title="Changed symbols">
        {changedSymbols.length === 0 && (
          <p className="cl-evidence-text">No changed AST symbols were mapped to the changed lines.</p>
        )}
        {changedSymbols.map(symbol => (
          <EvidenceDetails
            key={`${symbol.symbolId}-${symbol.changeType}`}
            title={`${symbol.kind} ${symbol.name}`}
          >
            <EvidenceField label="File" value={symbol.filePath} />
            <EvidenceField label="Change" value={symbol.changeType} />
            <EvidenceField label="Exported" value={symbol.exported} />
            <EvidenceField
              label="Changed lines"
              value={(symbol.changedLineRanges || []).map(range => `${range.start}-${range.end}`)}
            />
          </EvidenceDetails>
        ))}
      </EvidenceCard>


      <EvidenceCard
        title="Code risk findings"
        subtitle="Deterministic, evidence-backed rules"
      >
        {findings.length === 0 && (
          <p className="cl-evidence-text">No code risk rule matched the collected changed files.</p>
        )}
        {findings.map(finding => (
          <div
            key={finding.id}
            className={`cl-evidence-card cl-code-finding--${String(finding.severity || '').toLowerCase()}`}
          >
            <EvidenceField label="Severity" value={SEVERITY_WORDS[String(finding.severity || '').toLowerCase()] || finding.severity} />
            <EvidenceField label="Confidence" value={finding.confidence} />
            <EvidenceField label="File" value={finding.filePath} />
            <EvidenceField label="Finding" value={finding.title} />
            <p className="cl-evidence-text">{finding.description}</p>
            <EvidenceField label="Recommendation" value={finding.recommendation} />
            <EvidenceField label="Limitation" value={finding.limitations} />
          </div>
        ))}
      </EvidenceCard>


      <EvidenceCard title="Local dependencies">
        {dependencies.length === 0 && (
          <p className="cl-evidence-text">No static imports were extracted from the collected files.</p>
        )}
        {dependencies.slice(0, 60).map(dep => (
          <EvidenceDetails
            key={dep.id}
            title={`${dep.sourcePath} -> ${dep.targetPath || dep.packageName || dep.target || 'dynamic import'}`}
          >
            <EvidenceField label="Resolution" value={dep.resolutionStatus} />
            <EvidenceField label="Import kind" value={dep.importKind} />
            <EvidenceField label="Line" value={dep.evidence?.line} />
          </EvidenceDetails>
        ))}
      </EvidenceCard>


      {historical.length > 0 && (
        <EvidenceCard title="Historical code comparison">
          {historical.map(change => (
            <EvidenceDetails
              key={change.id}
              title={`${change.issueKey || 'Historical change'} - ${change.percent ?? 'n/a'}% similarity`}
            >
              <EvidenceField label="Pull request" value={change.pullRequestId} />
              <EvidenceField label="Outcome" value={OUTCOME_WORDS[change.outcome] || change.outcome} />
              <EvidenceField label="Strategy" value={STRATEGY_WORDS[change.strategy] || change.strategy} />
              <EvidenceField label="Caution" value={change.caution} />
              <EvidenceField label="Changed files" value={change.changedFiles} />
              <EvidenceField label="Symbols" value={change.symbols} />
            </EvidenceDetails>
          ))}
        </EvidenceCard>
      )}


      {warnings.length > 0 && (
        <EvidenceCard title="Code collection warnings">
          <ul className="cl-evidence-sentences">
            {warnings.map((warning, index) => (
              <li key={`${warning.code}-${index}`}>{warning.message || warning.code}</li>
            ))}
          </ul>
        </EvidenceCard>
      )}

    </>
  );
}
