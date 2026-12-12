/**
 * Postmortem discovery for M2 — Incident Memory.
 *
 * Confluence documents collected by M0 are inspected to find postmortems
 * and post-incident reviews (PIRs) that are relevant to the change. A
 * document is relevant when it:
 *
 *   - mentions a relevant historical record (for example an incident key),
 *   - mentions the change itself, or
 *   - is titled as a postmortem and shares a failure mechanism with the
 *     change, or
 *   - is a postmortem by its content and shares at least two failure
 *     mechanisms with the change.
 *
 * Documented lessons and root-cause statements are extracted verbatim
 * (bounded) so that engineers can see exactly what the source says.
 */

import {
  POSTMORTEM_MARKERS,
  LIMITS
} from '../config/incident-memory.config.js';

import {
  detectMechanisms,
  extractLessons,
  extractRootCauseStatement,
  intersect,
  toText
} from './text-analysis.service.js';


function escapeRegExp(value) {

  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

}


/**
 * Determines whether (and where) a document is marked as a postmortem.
 */
export function detectPostmortemMarker(document) {

  if (POSTMORTEM_MARKERS.test(toText(document?.title))) {
    return 'title';
  }

  if (POSTMORTEM_MARKERS.test(toText(document?.content, 3000))) {
    return 'content';
  }

  return null;

}


/**
 * Identifies relevant postmortems.
 *
 * @param snapshot       The M0 context snapshot.
 * @param change         The change profile.
 * @param relevantKeys   Keys of relevant historical records.
 * @param supplementalDocuments  Postmortem pages found by M2's own
 *        targeted search (see adapters/postmortem-search.adapter.js).
 */
export function identifyPostmortems(
  snapshot,
  change,
  relevantKeys,
  supplementalDocuments = []
) {

  const documents = [];

  const seenIds = new Set();

  for (const document of snapshot?.context?.confluence?.documents || []) {

    if (!document?.id || seenIds.has(String(document.id))) continue;

    seenIds.add(String(document.id));

    documents.push({ document, source: 'context-snapshot' });

  }

  for (const document of supplementalDocuments || []) {

    if (!document?.id || seenIds.has(String(document.id))) continue;

    seenIds.add(String(document.id));

    documents.push({ document, source: 'incident-memory-search' });

  }

  const postmortems = [];


  for (const { document, source } of documents) {

    if (!document?.id) continue;

    const markerLocation = detectPostmortemMarker(document);

    if (!markerLocation) continue;


    const content = toText(document.content);

    const searchable = `${toText(document.title)}\n${content}`;


    const mentionedRecordKeys = relevantKeys.filter(key =>
      new RegExp(`\\b${escapeRegExp(key)}\\b`, 'i').test(searchable)
    );

    const mentionsChange =
      document.explicitIssueMention === true ||
      (
        change.key &&
        new RegExp(`\\b${escapeRegExp(change.key)}\\b`, 'i').test(searchable)
      );

    const sharedMechanisms = intersect(
      detectMechanisms(searchable),
      change.mechanisms
    );


    let relevance = null;

    if (mentionedRecordKeys.length > 0) {
      relevance = 'mentions-historical-record';
    } else if (mentionsChange) {
      relevance = 'mentions-change';
    } else if (
      (markerLocation === 'title' && sharedMechanisms.length > 0) ||
      // A page that only calls itself a postmortem in its body (for
      // example "Orders are getting duplicated", whose text is a
      // post-incident review) is relevant when it shares at least two
      // failure mechanisms with the change. Requiring two keeps
      // incidental mentions out.
      (markerLocation === 'content' && sharedMechanisms.length >= 2)
    ) {
      relevance = 'shared-failure-mechanism';
    }

    if (!relevance) continue;


    postmortems.push({

      id: String(document.id),

      nodeId: `document:confluence:${document.id}`,

      // Pages found by M2's own search are not part of the M0 graph.
      source,

      inContextGraph: source === 'context-snapshot',

      title: document.title || 'Untitled document',

      webUrl: document.webUrl || null,

      updatedAt: document.updatedAt || null,

      markerLocation,

      relevance,

      mentionedRecordKeys,

      mentionsChange: Boolean(mentionsChange),

      sharedMechanisms,

      rootCauseStatement: extractRootCauseStatement(content),

      lessons: extractLessons(content),

      contentTruncated: document.contentTruncated === true

    });

  }


  const order = {
    'mentions-historical-record': 0,
    'mentions-change': 1,
    'shared-failure-mechanism': 2
  };

  return postmortems
    .sort((a, b) =>
      order[a.relevance] - order[b.relevance] ||
      b.mentionedRecordKeys.length - a.mentionedRecordKeys.length ||
      a.id.localeCompare(b.id)
    )
    .slice(0, LIMITS.maxPostmortems);

}
