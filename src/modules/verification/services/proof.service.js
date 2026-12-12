/**
 * Proof for S2 — Verification Engine.
 *
 * A verification must point to proof a reviewer can open: a file attached
 * to the Jira work, another Jira issue (a test execution, a QA ticket), a
 * Confluence page, or another https link (CI run, pull request).
 *
 * Proof is checked as the current user when it is recorded (it must
 * exist and be visible) and re-checked whenever the verification is
 * shown. Only references are stored (IDs, keys, links); content is always
 * read from its source, so nobody sees proof they cannot open there.
 */

import { LIMITS, PROOF_KINDS } from '../config/verification.config.js';

import { proofKey } from './verification-model.service.js';

import { parseConfluencePageId } from './confluence-proof.client.js';


const ISSUE_KEY_PATTERN = /^[A-Z][A-Z0-9_]{0,49}-[1-9][0-9]{0,14}$/;


function clip(value, max) {

  const text = String(value || '').replace(/\s+/g, ' ').trim();

  return text.length > max ? `${text.slice(0, max - 1)}…` : text;

}


/**
 * https links only, without credentials, of reasonable length.
 */
export function normalizeLink(value) {

  const input = String(value || '').trim();

  if (!input || input.length > LIMITS.maxLinkLength) return null;

  let url;

  try {
    url = new URL(input);
  } catch {
    return null;
  }

  if (url.protocol !== 'https:' || url.username || url.password || !url.hostname.includes('.')) return null;

  return url.toString();

}


/**
 * Validates and normalizes the proof a person submitted.
 *
 * @returns {Promise<{ proofs: object[], errors: string[] }>}
 */
export async function normalizeProofs(input, {
  changeKey,
  workKey,
  live,
  jiraClient,
  confluenceClient
}) {

  const errors = [];

  const raw = Array.isArray(input) ? input : [];

  if (raw.length > LIMITS.maxProofs) {
    return { proofs: [], errors: [`Add at most ${LIMITS.maxProofs} proofs.`] };
  }

  const pending = [];

  const seen = new Set();

  const add = (proof, position) => {
    const key = proofKey(proof);
    if (seen.has(key)) return;
    seen.add(key);
    pending.push({ ...proof, position });
  };


  raw.forEach((proof, index) => {

    const position = index + 1;

    const label = proof?.title ? clip(proof.title, LIMITS.maxTitleLength) : null;

    switch (proof?.kind) {

      case PROOF_KINDS.ATTACHMENT: {
        const id = String(proof.ref || '');
        const file = (live?.attachments || []).find(item => item.id === id);
        if (!file) {
          errors.push(`Proof ${position}: that file is not attached to ${workKey}.`);
          return;
        }
        add({
          kind: PROOF_KINDS.ATTACHMENT,
          ref: id,
          issueKey: workKey,
          title: clip(file.filename, LIMITS.maxTitleLength),
          detail: [file.mimeType, file.author ? `added by ${file.author}` : null].filter(Boolean).join(', ') || null
        }, position);
        return;
      }

      case PROOF_KINDS.JIRA: {
        const key = String(proof.ref || '').trim().toUpperCase();
        if (!ISSUE_KEY_PATTERN.test(key)) {
          errors.push(`Proof ${position}: "${clip(proof.ref, 40)}" is not a Jira issue key.`);
          return;
        }
        if (key === changeKey) {
          errors.push(`Proof ${position}: the change itself is not proof. Link the test run, review or other evidence.`);
          return;
        }
        if (key === workKey) {
          errors.push(`Proof ${position}: the mitigation work itself is not proof. Attach the result to ${workKey} or link the issue that holds it.`);
          return;
        }
        add({ kind: PROOF_KINDS.JIRA, ref: key, title: label }, position);
        return;
      }

      case PROOF_KINDS.CONFLUENCE: {
        const id = parseConfluencePageId(proof.ref);
        if (!id) {
          errors.push(`Proof ${position}: paste the link of a Confluence page on this site.`);
          return;
        }
        add({ kind: PROOF_KINDS.CONFLUENCE, ref: id, title: label }, position);
        return;
      }

      case PROOF_KINDS.LINK: {
        const url = normalizeLink(proof.ref);
        if (!url) {
          errors.push(`Proof ${position}: links must be complete https addresses.`);
          return;
        }
        // A Jira or Confluence link on this site is checked like the
        // native kinds, so it is never "unchecked" by accident.
        const browse = new URL(url).pathname.match(/\/browse\/([A-Z][A-Z0-9_]{0,49}-[1-9][0-9]{0,14})$/);
        if (browse) {
          add({ kind: PROOF_KINDS.JIRA, ref: browse[1], title: label }, position);
          return;
        }
        const pageId = new URL(url).pathname.startsWith('/wiki/') ? parseConfluencePageId(url) : null;
        if (pageId) {
          add({ kind: PROOF_KINDS.CONFLUENCE, ref: pageId, title: label }, position);
          return;
        }
        add({
          kind: PROOF_KINDS.LINK,
          ref: url,
          title: label || clip(new URL(url).hostname, LIMITS.maxTitleLength)
        }, position);
        return;
      }

      default:
        errors.push(`Proof ${position}: choose an attachment, a Jira issue, a Confluence page or a link.`);

    }

  });


  // Re-check the Jira keys that came from links too (change or work).
  for (const proof of pending.filter(item => item.kind === PROOF_KINDS.JIRA)) {
    if (proof.ref === changeKey || proof.ref === workKey) {
      errors.push(`Proof ${proof.position}: ${proof.ref} is ${proof.ref === changeKey ? 'the change itself' : 'the mitigation work itself'}, not proof.`);
    }
  }

  if (errors.length > 0) return { proofs: [], errors };


  const jiraKeys = pending.filter(item => item.kind === PROOF_KINDS.JIRA).map(item => item.ref);

  const pageIds = pending.filter(item => item.kind === PROOF_KINDS.CONFLUENCE).map(item => item.ref);

  const [issues, pages] = await Promise.all([
    jiraKeys.length > 0
      ? jiraClient.fetchWork(jiraKeys).then(result => result.issues).catch(() => null)
      : new Map(),
    pageIds.length > 0
      ? confluenceClient.getPages(pageIds).catch(error => ({ error }))
      : new Map()
  ]);

  if (issues === null) {
    return { proofs: [], errors: ['The linked Jira issues could not be checked. Try again.'] };
  }

  if (pages?.error) {
    return { proofs: [], errors: [`Confluence pages could not be checked: ${pages.error.message || 'unavailable'}`] };
  }


  const proofs = [];

  for (const proof of pending) {

    const { position, ...value } = proof;

    if (value.kind === PROOF_KINDS.JIRA) {
      const issue = issues.get(value.ref);
      if (!issue) {
        errors.push(`Proof ${position}: ${value.ref} does not exist or you cannot see it.`);
        continue;
      }
      proofs.push({
        ...value,
        title: value.title || clip(issue.summary || value.ref, LIMITS.maxTitleLength),
        detail: issue.status ? `Status at verification: ${issue.status}` : null
      });
      continue;
    }

    if (value.kind === PROOF_KINDS.CONFLUENCE) {
      const page = pages.get(value.ref);
      if (!page) {
        errors.push(`Proof ${position}: that Confluence page does not exist or you cannot see it.`);
        continue;
      }
      proofs.push({
        ...value,
        title: value.title || clip(page.title, LIMITS.maxTitleLength),
        detail: page.version !== null ? `Version ${page.version} at verification` : null,
        version: page.version
      });
      continue;
    }

    proofs.push(value);

  }

  return errors.length > 0 ? { proofs: [], errors } : { proofs, errors: [] };

}


/**
 * Re-checks stored proof as the current user.
 *
 * @param {object[]} proofs  every proof of the verifications being shown
 * @param {object}   context { workByKey: Map(issueKey -> live work) }
 * @returns {Promise<{ status: Map, warnings: object[] }>}
 *          status: proof key -> { accessible, deleted, title, url, detail }
 */
export async function checkStoredProofs(proofs, { workByKey = new Map(), jiraClient, confluenceClient }) {

  const status = new Map();

  const warnings = [];

  const unique = new Map();

  for (const proof of proofs || []) unique.set(proofKey(proof), proof);

  const list = [...unique.values()].slice(0, LIMITS.maxProofChecks);

  const jiraKeys = list.filter(proof => proof.kind === PROOF_KINDS.JIRA).map(proof => proof.ref);

  const pageIds = list.filter(proof => proof.kind === PROOF_KINDS.CONFLUENCE).map(proof => proof.ref);

  const [issues, pages] = await Promise.all([
    jiraKeys.length > 0
      ? jiraClient.fetchWork(jiraKeys).then(result => result.issues).catch(() => null)
      : new Map(),
    pageIds.length > 0
      ? confluenceClient.getPages(pageIds).catch(() => null)
      : new Map()
  ]);

  if (issues === null) {
    warnings.push({ code: 'PROOF_CHECK_UNAVAILABLE', message: 'Linked Jira proof could not be re-checked.' });
  }

  if (pages === null) {
    warnings.push({ code: 'CONFLUENCE_UNAVAILABLE', message: 'Confluence proof could not be re-checked.' });
  }

  for (const proof of list) {

    const key = proofKey(proof);

    switch (proof.kind) {

      case PROOF_KINDS.ATTACHMENT: {
        const work = workByKey.get(proof.issueKey);
        if (!work || work.visible === false) {
          status.set(key, { accessible: false, deleted: false });
          break;
        }
        const file = (work.attachments || []).find(item => item.id === proof.ref);
        status.set(key, file
          ? { accessible: true, deleted: false, title: file.filename }
          : { accessible: false, deleted: true });
        break;
      }

      case PROOF_KINDS.JIRA: {
        if (issues === null) {
          status.set(key, { accessible: null, deleted: false });
          break;
        }
        const issue = issues.get(proof.ref);
        status.set(key, issue
          ? { accessible: true, deleted: false, title: issue.summary || proof.title, detail: issue.status ? `Now: ${issue.status}` : null }
          : { accessible: false, deleted: false });
        break;
      }

      case PROOF_KINDS.CONFLUENCE: {
        if (pages === null) {
          status.set(key, { accessible: null, deleted: false });
          break;
        }
        const page = pages.get(proof.ref);
        status.set(key, page
          ? {
              accessible: true,
              deleted: false,
              title: page.title,
              url: page.url,
              detail: proof.version !== null && proof.version !== undefined && page.version !== null && page.version !== proof.version
                ? `Edited since verification (version ${proof.version} → ${page.version})`
                : null
            }
          : { accessible: false, deleted: false });
        break;
      }

      default:
        status.set(key, { accessible: null, deleted: false, external: true });

    }

  }

  return { status, warnings };

}
