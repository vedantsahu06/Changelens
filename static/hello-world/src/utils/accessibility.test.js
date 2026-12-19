// Run with: CI=true npx react-scripts test --watchAll=false   (inside static/hello-world)
//
// Lightweight accessibility checks that need no extra dependency:
//   1. DOM behaviour for tab navigation, confirmation dialogs and proof lists.
//   2. A source scan for common JSX accessibility regressions:
//      - every button declares its type,
//      - every image has alt text,
//      - every form control has an accessible name (wrapped label or ARIA/id),
//      - click handlers are on native interactive elements (or custom components).

import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import fs from 'fs';
import path from 'path';

import TabNavigation from '../components/layout/TabNavigation';
import ConfirmDialog from '../components/evidence/governance/ConfirmDialog';
import ProofList from '../components/verification/ProofList';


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

async function render(element) {
  await act(async () => { root.render(element); });
  await act(async () => {});
}


function sourceFiles(directory) {
  const entries = fs.readdirSync(directory, { withFileTypes: true });
  const files = [];

  for (const entry of entries) {
    const full = path.join(directory, entry.name);

    if (entry.isDirectory()) {
      files.push(...sourceFiles(full));
    } else if (entry.name.endsWith('.js') && !entry.name.endsWith('.test.js')) {
      files.push(full);
    }
  }

  return files;
}


/**
 * Finds JSX opening tags while ignoring `>` characters inside quoted strings
 * and `{ ... }` expressions (for example arrow functions inside handlers).
 */
function openingTags(source) {
  const tags = [];
  const tagStart = /<([A-Za-z][A-Za-z0-9.]*)\b/g;
  let match;

  while ((match = tagStart.exec(source))) {
    const start = match.index;
    let index = tagStart.lastIndex;
    let braceDepth = 0;
    let quote = null;
    let closed = false;

    for (; index < source.length; index += 1) {
      const char = source[index];

      if (quote) {
        if (char === quote && source[index - 1] !== '\\') quote = null;
        continue;
      }

      if (char === '"' || char === "'" || char === '`') {
        quote = char;
        continue;
      }

      if (char === '{') {
        braceDepth += 1;
        continue;
      }

      if (char === '}') {
        braceDepth = Math.max(0, braceDepth - 1);
        continue;
      }

      if (char === '>' && braceDepth === 0) {
        closed = true;
        break;
      }
    }

    if (!closed) continue;

    tags.push({
      name: match[1],
      text: source.slice(start, index + 1),
      index: start
    });

    tagStart.lastIndex = index + 1;
  }

  return tags;
}


function insideLabel(source, index) {
  const open = source.lastIndexOf('<label', index);
  const close = source.lastIndexOf('</label>', index);
  return open !== -1 && open > close;
}


function hasFormControlName(source, tag) {
  if (/\baria-label(?:ledby)?=/.test(tag.text)) return true;
  if (insideLabel(source, tag.index)) return true;

  const staticId = tag.text.match(/\bid=(?:"([^"]+)"|'([^']+)')/);
  if (staticId) {
    const value = staticId[1] || staticId[2];
    if (source.includes(`htmlFor="${value}"`) || source.includes(`htmlFor='${value}'`)) {
      return true;
    }
  }

  return false;
}


test('Source accessibility baseline: buttons, images, form labels and click targets', () => {
  const sourceRoot = path.resolve(__dirname, '..');
  const files = sourceFiles(sourceRoot);
  const violations = [];

  expect(files.length).toBeGreaterThan(20);

  for (const file of files) {
    const source = fs.readFileSync(file, 'utf8');
    const relative = path.relative(sourceRoot, file);
    const tags = openingTags(source);

    for (const tag of tags) {
      const line = source.slice(0, tag.index).split(/\r?\n/).length;

      if (tag.name === 'button' && !/\btype=/.test(tag.text)) {
        violations.push(`${relative}:${line} <button> is missing type="..."`);
      }

      if (tag.name === 'img' && !/\balt=/.test(tag.text)) {
        violations.push(`${relative}:${line} <img> is missing alt text`);
      }

      if (
        ['input', 'select', 'textarea'].includes(tag.name) &&
        !hasFormControlName(source, tag)
      ) {
        violations.push(`${relative}:${line} <${tag.name}> has no accessible name`);
      }

      // Lowercase native elements that are not inherently interactive need a
      // keyboard-accessible native alternative instead of a bare onClick.
      if (
        /\bonClick=/.test(tag.text) &&
        /^[a-z]/.test(tag.name) &&
        !['button', 'a', 'input', 'select', 'textarea'].includes(tag.name) &&
        !/\brole=/.test(tag.text)
      ) {
        violations.push(`${relative}:${line} <${tag.name}> has onClick without an interactive role`);
      }

      if (
        /\bonClick=/.test(tag.text) &&
        /^[a-z]/.test(tag.name) &&
        !['button', 'a', 'input', 'select', 'textarea'].includes(tag.name) &&
        /\brole=/.test(tag.text) &&
        (!/\btabIndex=/.test(tag.text) || !/\bonKeyDown=/.test(tag.text))
      ) {
        violations.push(`${relative}:${line} custom clickable <${tag.name}> needs tabIndex and onKeyDown`);
      }
    }
  }

  expect(violations).toEqual([]);
});


test('Tab navigation exposes tab semantics and moves with arrow keys', async () => {
  const onTabChange = jest.fn();

  await render(
    <TabNavigation activeTab="overview" onTabChange={onTabChange} />
  );

  const tablist = container.querySelector('[role="tablist"]');
  expect(tablist).not.toBeNull();
  expect(tablist.getAttribute('aria-label')).toBe('ChangeLens navigation');

  const tabs = [...container.querySelectorAll('[role="tab"]')];
  expect(tabs.map(tab => tab.textContent)).toEqual(['Overview', 'Graph', 'Assistant', 'Evidence']);

  expect(tabs[0].getAttribute('aria-selected')).toBe('true');
  expect(tabs[1].getAttribute('aria-selected')).toBe('false');
  expect(tabs[0].getAttribute('aria-controls')).toBe('cl-panel-overview');
  expect(tabs[0].getAttribute('tabindex')).toBe('0');
  expect(tabs[1].getAttribute('tabindex')).toBe('-1');

  await act(async () => {
    tabs[0].dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }));
  });

  expect(onTabChange).toHaveBeenCalledWith('graph');
  expect(document.activeElement).toBe(tabs[1]);
});


test('Confirmation dialog is labelled, receives focus and cancels with Escape', async () => {
  const onConfirm = jest.fn();
  const onCancel = jest.fn();

  await render(
    <ConfirmDialog
      title="Waive this obligation"
      description="The waiver is recorded with your name."
      confirmLabel="Waive"
      onConfirm={onConfirm}
      onCancel={onCancel}
    />
  );

  const dialog = container.querySelector('[role="alertdialog"]');
  expect(dialog).not.toBeNull();
  expect(dialog.getAttribute('aria-label')).toBe('Waive this obligation');
  expect(document.activeElement).toBe(dialog);

  const buttons = [...container.querySelectorAll('button')];
  expect(buttons.map(button => button.textContent)).toEqual(['Waive', 'Cancel']);
  expect(buttons.every(button => button.getAttribute('type') === 'button')).toBe(true);

  await act(async () => {
    dialog.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
  });

  expect(onCancel).toHaveBeenCalledTimes(1);
  expect(onConfirm).not.toHaveBeenCalled();
});


test('Proof list hides unopenable proof and clearly marks external links', async () => {
  const onOpen = jest.fn();

  await render(
    <ProofList
      onOpen={onOpen}
      proofs={[
        {
          kind: 'jira',
          kindLabel: 'Jira issue',
          hidden: true,
          ref: null,
          title: null,
          detail: 'You cannot open this proof'
        },
        {
          kind: 'attachment',
          kindLabel: 'Attachment',
          ref: '9001',
          issueKey: 'PAY-700',
          title: 'retry-test-report.html',
          accessible: true
        },
        {
          kind: 'link',
          kindLabel: 'Link',
          ref: 'https://ci.example.com/run/42',
          title: 'CI run 42',
          external: true,
          accessible: null
        }
      ]}
    />
  );

  expect(container.textContent).toContain('A proof you cannot open');
  expect(container.textContent).toContain('not checked by ChangeLens');
  expect(container.textContent).not.toContain('SEC-1');

  const proofButtons = [...container.querySelectorAll('button')];
  expect(proofButtons.map(button => button.textContent)).toEqual([
    'retry-test-report.html',
    'CI run 42'
  ]);

  await act(async () => { proofButtons[0].click(); });
  expect(onOpen).toHaveBeenCalledWith(expect.objectContaining({ ref: '9001' }));
});
