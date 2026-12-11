/**
 * Text analysis helpers for M2 — Incident Memory.
 *
 * These functions are deliberately small and pure (no I/O) so that they
 * can be unit tested in isolation and reused by the similarity, pattern
 * and postmortem services.
 */

import {
  FAILURE_MECHANISMS,
  TECHNOLOGIES,
  STOP_WORDS,
  LESSON_MARKERS,
  ROOT_CAUSE_STATEMENT,
  RESOLUTION_STATEMENT,
  SYNONYM_GROUPS,
  LIMITS
} from '../config/incident-memory.config.js';


// Maps every synonym to the canonical (first) word of its group.

const CANONICAL = new Map();

for (const group of SYNONYM_GROUPS) {

  for (const word of group) {
    CANONICAL.set(word, group[0]);
  }

}


/**
 * Safely converts any value into bounded plain text.
 */
export function toText(value, maxLength = LIMITS.maxTextLength) {

  if (value === null || value === undefined) {
    return '';
  }

  return String(value).slice(0, maxLength);

}


/**
 * Very light singularisation so that "retries" / "retry" or
 * "payments" / "payment" are compared as the same word.
 */
function normalizeToken(token) {

  if (token.length > 4 && token.endsWith('ies')) {
    return `${token.slice(0, -3)}y`;
  }

  if (
    token.length > 4 &&
    token.endsWith('s') &&
    !token.endsWith('ss')
  ) {
    return token.slice(0, -1);
  }

  return token;

}


/**
 * Splits text into an ordered list of meaningful, canonical words.
 *
 * - Issue keys (for example "CL-12") are excluded so that two records
 *   are not considered similar merely because they mention tickets.
 * - Synonyms are mapped to one canonical word ("double" -> "duplicate").
 */
export function tokenList(text) {

  const words =
    toText(text)
      .toLowerCase()
      .match(/[a-z][a-z0-9-]{1,39}/g) || [];

  const tokens = [];

  for (const word of words) {

    if (STOP_WORDS.has(word)) {
      continue;
    }

    if (/^[a-z][a-z0-9]*-\d+$/.test(word)) {
      continue;
    }

    const normalized = normalizeToken(word);

    const canonical =
      CANONICAL.get(word) ||
      CANONICAL.get(normalized) ||
      normalized;

    // Keep two-letter words only when they are known synonyms ("db").

    if (canonical.length < 3) {
      continue;
    }

    tokens.push(canonical);

  }

  return tokens;

}


/**
 * Returns the set of meaningful canonical words in a text.
 */
export function tokenize(text) {

  return new Set(tokenList(text));

}


/**
 * Returns the weighted terms of a text: canonical words plus adjacent
 * word pairs ("payment timeout"). Pairs capture short phrases, which
 * makes matches on the same problem description stronger than matches
 * on scattered shared words.
 */
export function termList(text) {

  const tokens = tokenList(text);

  const terms = [...tokens];

  for (let index = 0; index < tokens.length - 1; index++) {

    if (tokens[index] !== tokens[index + 1]) {
      terms.push(`${tokens[index]} ${tokens[index + 1]}`);
    }

  }

  return terms;

}


/**
 * Counts how often each term occurs.
 */
export function termFrequencies(terms) {

  const counts = new Map();

  for (const term of terms) {
    counts.set(term, (counts.get(term) || 0) + 1);
  }

  return counts;

}


/**
 * Cosine similarity of two TF-IDF weighted term vectors.
 *
 * @param left   Map of term -> count
 * @param right  Map of term -> count
 * @param idf    Function returning the inverse document frequency of a term
 */
export function tfidfCosine(left, right, idf) {

  if (left.size === 0 && right.size === 0) {
    return null;
  }

  if (left.size === 0 || right.size === 0) {
    return 0;
  }

  let dot = 0;

  let leftNorm = 0;

  let rightNorm = 0;

  for (const [term, count] of left) {

    const weight = (1 + Math.log(count)) * idf(term);

    leftNorm += weight * weight;

    const other = right.get(term);

    if (other) {
      dot += weight * (1 + Math.log(other)) * idf(term);
    }

  }

  for (const [term, count] of right) {

    const weight = (1 + Math.log(count)) * idf(term);

    rightNorm += weight * weight;

  }

  if (leftNorm === 0 || rightNorm === 0) {
    return 0;
  }

  return dot / Math.sqrt(leftNorm * rightNorm);

}


/**
 * Returns the identifiers of every vocabulary entry whose pattern
 * matches the text.
 */
function detectFromVocabulary(text, vocabulary, getPattern) {

  const content = toText(text);

  const detected = [];

  for (const [id, entry] of Object.entries(vocabulary)) {

    if (getPattern(entry).test(content)) {
      detected.push(id);
    }

  }

  return detected;

}


/**
 * Detects failure mechanisms (timeouts, retries, locking...) in text.
 */
export function detectMechanisms(text) {

  return detectFromVocabulary(
    text,
    FAILURE_MECHANISMS,
    entry => entry.pattern
  );

}


/**
 * Detects technologies (database, cache, queue...) in text.
 */
export function detectTechnologies(text) {

  return detectFromVocabulary(
    text,
    TECHNOLOGIES,
    pattern => pattern
  );

}


/**
 * Returns the human readable label of a failure mechanism.
 */
export function getMechanismLabel(mechanismId) {

  return FAILURE_MECHANISMS[mechanismId]?.label || mechanismId;

}


/**
 * Splits text into sentences (or lines) and trims each one.
 */
export function splitSentences(text) {

  return toText(text)
    .split(/(?<=[.!?])\s+|\n+/)
    .map(sentence => sentence.trim())
    .filter(sentence => sentence.length >= 12);

}


function truncateSentence(sentence) {

  return sentence.length > LIMITS.maxSentenceLength
    ? `${sentence.slice(0, LIMITS.maxSentenceLength - 1)}…`
    : sentence;

}


// Section labels used in bug and incident write-ups. A label either sits
// alone on its own line (a heading) or is followed by ":" or a dash.
const SECTION_LABELS = [
  ['rootCause', 'root[\\s-]?causes?'],
  ['fix', 'fix(?:ed)?|resolution|solution|mitigation|workaround|remediation|how (?:it was|we) fixed(?: it)?'],
  ['lessons', 'lessons?(?:[\\s-](?:learned|learnt))?|action items?|follow[\\s-]?ups?|prevention|next steps']
];

const SECTION_PATTERN = new RegExp(
  '(^|\\n|[.;!?]\\s+|\\s)(' +
  SECTION_LABELS.map(([, pattern]) => `(?:${pattern})`).join('|') +
  ')[ \\t]*(?:[:\\-–—][ \\t]*|(?=\\r?\\n)|$)',
  'gi'
);


function sectionKind(label) {

  for (const [kind, pattern] of SECTION_LABELS) {
    if (new RegExp(`^(?:${pattern})$`, 'i').test(label.trim())) {
      return kind;
    }
  }

  return null;

}


/**
 * Splits a write-up into labelled sections such as
 *
 *   Root cause: ...      or      Root cause
 *   Fix: ...                     ...
 *   Lessons learned: ...         Lessons learned
 *                                ...
 *
 * A label is only accepted at the start of a line with a colon or dash,
 * mid-line with a colon or dash, or alone on its line (a heading). Text
 * runs until the next label. Returns { rootCause, fix, lessons } with the
 * raw section text, or nulls when the text has no labelled sections.
 */
export function extractLabelledSections(text) {

  const source = toText(text);

  const markers = [];

  SECTION_PATTERN.lastIndex = 0;

  let match;

  while ((match = SECTION_PATTERN.exec(source)) !== null) {

    const label = match[2];

    const start = match.index + match[1].length;

    const end = match.index + match[0].length;

    // A bare label is only a heading when it is alone on its line.
    const separated = /[:\-–—][ \t]*$/.test(match[0]);

    const lineStart = start === 0 || source[start - 1] === '\n';

    const lineEnd = end >= source.length || source[end] === '\n' || /^\s*\n/.test(source.slice(end));

    if (!separated && !(lineStart && lineEnd)) continue;

    markers.push({
      kind: sectionKind(label),
      start,
      end,
      heading: !separated,
      midLine: !lineStart
    });

  }

  const sections = { rootCause: null, fix: null, lessons: null };

  markers.forEach((marker, index) => {

    if (!marker.kind || sections[marker.kind] !== null) return;

    const next = markers[index + 1];

    let body = source
      .slice(marker.end, next ? next.start : source.length)
      .trim();

    // "Label: text" runs to the end of its line; a label in the middle of
    // a paragraph covers only the sentence that follows it.
    if (!marker.heading) {
      body = body.split('\n')[0].trim();
    }

    if (marker.midLine) {
      body = (body.match(/^.*?[.!?](?=\s|$)/) || [body])[0].trim();
    }

    if (body.length > 0) {
      sections[marker.kind] = body;
    }

  });

  return sections;

}


/**
 * First sentence of a section, without its trailing full stop.
 */
function firstSentence(body) {

  if (!body) return null;

  const sentence = body
    .split(/(?<=[.!?])\s+|\n+/)
    .map(part => part.trim())
    .find(part => part.length > 0);

  const cleaned = sentence ? sentence.replace(/^[-*•]\s*/, '').replace(/[.]+$/, '').trim() : '';

  return cleaned.length >= 10 ? truncateSentence(cleaned) : null;

}


/**
 * Extracts an explicitly written root-cause statement, if the text
 * contains one (for example "Root cause: retries were not idempotent").
 *
 * Returns null when no statement is written. A missing statement does
 * not mean the root cause is unknown to the organisation — only that it
 * is not recorded in the collected text.
 */
export function extractRootCauseStatement(text) {

  const section = firstSentence(extractLabelledSections(text).rootCause);

  if (section) {
    return section;
  }

  const match = toText(text).match(ROOT_CAUSE_STATEMENT);

  if (!match) {
    return null;
  }

  return truncateSentence(match[1].trim());

}


/**
 * Extracts an explicitly written fix or resolution statement, if any
 * (for example "Fix: added idempotency keys to retries").
 */
export function extractResolutionStatement(text) {

  const section = firstSentence(extractLabelledSections(text).fix);

  if (section) {
    return section;
  }

  const match = toText(text).match(RESOLUTION_STATEMENT);

  if (!match) {
    return null;
  }

  return truncateSentence(match[1].trim());

}


/**
 * Extracts documented lessons / prevention actions from text.
 */
export function extractLessons(
  text,
  maxLessons = LIMITS.maxLessonsPerDocument
) {

  const lessons = [];

  const seen = new Set();

  // Lines under a "Lessons learned" / "Action items" section come first.

  const section = extractLabelledSections(text).lessons;

  if (section) {

    for (const line of splitSentences(section)) {

      const cleaned = line.replace(/^[-*•\d.)\s]+/, '').trim();

      const normalized = cleaned.toLowerCase();

      if (cleaned.length < 12 || seen.has(normalized)) continue;

      seen.add(normalized);

      lessons.push(truncateSentence(cleaned));

      if (lessons.length >= maxLessons) {
        return lessons;
      }

    }

  }

  for (const sentence of splitSentences(text)) {

    if (!LESSON_MARKERS.test(sentence)) {
      continue;
    }

    // A heading on its own ("Lessons learned") is not a lesson.
    if (/^[\w\s-]{0,24}:?$/.test(sentence) && !/\s\w+\s\w+\s\w+/.test(sentence)) {
      continue;
    }

    // Skip sentences already captured from the lessons section.
    if ([...seen].some(lesson => sentence.toLowerCase().includes(lesson))) {
      continue;
    }

    const normalized = sentence.toLowerCase();

    if (seen.has(normalized)) {
      continue;
    }

    seen.add(normalized);

    lessons.push(truncateSentence(sentence));

    if (lessons.length >= maxLessons) {
      break;
    }

  }

  return lessons;

}


/**
 * Dice coefficient between two sets: 2|A∩B| / (|A|+|B|).
 * Returns null when both sets are empty (nothing to compare).
 */
export function setSimilarity(left, right) {

  const a = left instanceof Set ? left : new Set(left || []);

  const b = right instanceof Set ? right : new Set(right || []);

  if (a.size === 0 && b.size === 0) {
    return null;
  }

  if (a.size === 0 || b.size === 0) {
    return 0;
  }

  let shared = 0;

  for (const value of a) {

    if (b.has(value)) {
      shared++;
    }

  }

  return (2 * shared) / (a.size + b.size);

}


/**
 * Returns the values present in both collections.
 */
export function intersect(left, right) {

  const b = right instanceof Set ? right : new Set(right || []);

  return [
    ...new Set(
      [...(left || [])].filter(value => b.has(value))
    )
  ];

}
