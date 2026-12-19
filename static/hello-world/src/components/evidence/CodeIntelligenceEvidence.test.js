import React, { act } from 'react';
import { createRoot } from 'react-dom/client';

import CodeIntelligenceEvidence from './CodeIntelligenceEvidence';

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

let container;
let root;

beforeEach(() => {
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

function snapshot() {
  return {
    sources: {
      bitbucket: {
        status: 'partial',
        reasonCode: null
      }
    },
    context: {
      codeContext: {
        status: 'partial',
        retrievedAt: '2026-01-01T00:00:00.000Z',
        repositories: [{
          id: 'repo-1',
          workspace: 'pay',
          repositorySlug: 'api',
          fullName: 'pay/api',
          defaultCommitHash: 'abc1234'
        }],
        pullRequests: [],
        changedFiles: [{
          id: 'file-1',
          path: 'src/auth.js',
          changeType: 'MODIFIED',
          additions: 2,
          deletions: 1,
          language: 'javascript',
          hunks: [{
            oldStart: 1,
            oldCount: 1,
            newStart: 1,
            newCount: 1,
            changes: [{
              type: 'ADDED',
              newLine: 1,
              content: 'const password = "[REDACTED]"; <script>alert(1)</script>'
            }]
          }]
        }],
        changedSymbols: [{
          symbolId: 'symbol-1',
          name: 'login',
          kind: 'FUNCTION',
          filePath: 'src/auth.js',
          changeType: 'MODIFIED',
          exported: true,
          changedLineRanges: [{ start: 1, end: 3 }]
        }],
        findings: [{
          id: 'code-risk:auth',
          title: 'Authentication code changed',
          severity: 'high',
          confidence: 'MEDIUM',
          description: 'Auth flow changed.',
          recommendation: 'Review it.',
          filePath: 'src/auth.js',
          limitations: ['Heuristic.']
        }],
        dependencies: [],
        historicalChanges: [],
        warnings: [],
        coverage: {
          filesAnalyzed: 1,
          filesSkipped: 0,
          dependenciesResolved: 0,
          sourceBytesRetrieved: 100,
          dependencyGraphComplete: false,
          truncated: false
        }
      }
    }
  };
}

test('renders code findings, redacted diff content and coverage as escaped text', async () => {
  await act(async () => {
    root.render(<CodeIntelligenceEvidence snapshot={snapshot()} />);
  });

  expect(container.textContent).toContain('Authentication code changed');
  expect(container.textContent).toContain('src/auth.js');
  expect(container.textContent).toContain('[REDACTED]');
  // Raw HTML in source must be rendered as text, not executed as markup.
  expect(container.querySelector('script')).toBeNull();
  expect(container.textContent).toContain('<script>alert(1)</script>');
});

test('shows safe gap explanation when Bitbucket is not connected', async () => {
  await act(async () => {
    root.render(
      <CodeIntelligenceEvidence
        snapshot={{
          sources: {
            bitbucket: { status: 'not_integrated', reasonCode: 'NO_REPOSITORY_ASSOCIATION' }
          },
          context: {}
        }}
      />
    );
  });

  expect(container.textContent).toContain('Bitbucket code context unavailable');
  expect(container.textContent).toContain('No Bitbucket repository is associated');
});
