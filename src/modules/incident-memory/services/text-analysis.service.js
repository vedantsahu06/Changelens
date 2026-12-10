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
  LIMITS
} from '../config/incident-memory.config.js';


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
 * Splits text into a set of meaningful lowercase words.
 *
 * Issue keys (for example "CL-12") are excluded so that two records are
 * not considered similar merely because they mention ticket identifiers.
 */
export function tokenize(text) {

  const words =
    toText(text)
      .toLowerCase()
      .match(/[a-z][a-z0-9-]{2,39}/g) || [];

  const tokens = new Set();

  for (const word of words) {

    if (STOP_WORDS.has(word)) {
      continue;
    }

    if (/^[a-z][a-z0-9]*-\d+$/.test(word)) {
      continue;
    }

    tokens.add(normalizeToken(word));

  }

  return tokens;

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


/**
 * Extracts an explicitly written root-cause statement, if the text
 * contains one (for example "Root cause: retries were not idempotent").
 *
 * Returns null when no statement is written. A missing statement does
 * not mean the root cause is unknown to the organisation — only that it
 * is not recorded in the collected text.
 */
export function extractRootCauseStatement(text) {

  const match = toText(text).match(ROOT_CAUSE_STATEMENT);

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

  for (const sentence of splitSentences(text)) {

    if (!LESSON_MARKERS.test(sentence)) {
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
