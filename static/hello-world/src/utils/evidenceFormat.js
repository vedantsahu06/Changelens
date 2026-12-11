/**
 * Formatting helpers for the Evidence tab.
 *
 * Evidence objects come straight from the context snapshot. Instead of
 * printing them as JSON, the Evidence tab renders them as labelled fields
 * and compact item rows. These helpers decide labels, values and which
 * internal fields to hide. Pure functions only, so they can be tested
 * without React.
 */


// Field names that only matter to the implementation (graph IDs, raw
// document formats, cursors). They are hidden from readable views.
const HIDDEN_KEYS = new Set([
  'id',
  'nodeId',
  'ari',
  'descriptionAdf',
  'bodyAdf',
  'adf',
  'raw',
  '_links',
  'self',
  'avatarUrls',
  'accountId',
  'cursor',
  'pageInfo',
  'searchableText'
]);


// Labels that read better than the automatic conversion.
const LABEL_OVERRIDES = {
  key: 'Key',
  url: 'Link',
  webUrl: 'Link',
  cql: 'Confluence query',
  jql: 'Jira query',
  sla: 'SLA',
  slaBreached: 'SLA breached',
  issueType: 'Type',
  statusCategory: 'Status category',
  createdAt: 'Created',
  updatedAt: 'Updated',
  resolvedAt: 'Resolved',
  retrievedAt: 'Retrieved',
  linkId: 'Jira link',
  sourceKey: 'From',
  targetKey: 'To',
  explicitlyLinked: 'Linked in Jira',
  explicitIssueMention: 'Mentions the issue',
  httpStatus: 'HTTP status'
};


// Upper-case words that should stay upper-case in labels.
const ACRONYMS = new Set(['id', 'url', 'sla', 'jsm', 'pr', 'cql', 'jql', 'api', 'http', 'ari']);


const ISO_DATE = /^\d{4}-\d{2}-\d{2}(T\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:?\d{2})?)?$/;


/**
 * "linkedIssueKeys" -> "Linked issue keys", "slaBreached" -> "SLA breached".
 */
export function humanizeKey(key) {

  if (LABEL_OVERRIDES[key]) return LABEL_OVERRIDES[key];

  const words = String(key)
    .replace(/[_-]+/g, ' ')
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .replace(/([A-Z]+)([A-Z][a-z])/g, '$1 $2')
    .trim()
    .split(/\s+/)
    .map(word => word.toLowerCase());

  return words
    .map((word, index) => {
      if (ACRONYMS.has(word)) return word.toUpperCase();
      return index === 0 ? word.charAt(0).toUpperCase() + word.slice(1) : word;
    })
    .join(' ');

}


/**
 * True for strings that look like ISO dates or timestamps.
 */
export function isIsoDate(value) {

  return typeof value === 'string' && ISO_DATE.test(value) && Number.isFinite(Date.parse(value));

}


/**
 * "2026-12-11T10:00:00Z" -> "11 Dec 2026, 10:00" in the viewer's locale.
 * Date-only strings are shown without a time.
 */
export function formatDate(value) {

  if (!isIsoDate(value)) return String(value);

  const date = new Date(value);

  const dateOnly = value.length <= 10;

  try {
    return date.toLocaleString(undefined, dateOnly
      ? { day: 'numeric', month: 'short', year: 'numeric' }
      : { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' });
  } catch {
    return value;
  }

}


/**
 * Turns a primitive into display text. Objects and arrays return null so
 * the caller can render them structurally.
 */
export function formatPrimitive(value) {

  if (value === null || value === undefined || value === '') return null;

  if (typeof value === 'boolean') return value ? 'Yes' : 'No';

  if (typeof value === 'number') {
    return Number.isInteger(value) ? String(value) : String(Math.round(value * 100) / 100);
  }

  if (typeof value === 'string') {
    if (isIsoDate(value)) return formatDate(value);
    // Upper-case enum values ("EXPLICIT_LINK") read better as words.
    if (/^[A-Z][A-Z0-9]*(_[A-Z0-9]+)+$/.test(value)) {
      return humanizeKey(value.toLowerCase());
    }
    return value;
  }

  return null;

}


/**
 * Best short title for an evidence item (issue, page, PR, user, ...).
 */
export function itemTitle(item) {

  if (!item || typeof item !== 'object') return formatPrimitive(item) || '—';

  const key = item.key || item.issueKey;

  const name =
    item.summary || item.title || item.name || item.displayName ||
    item.label || item.message || item.text;

  if (key && name) return `${key} — ${name}`;

  if (key) return String(key);

  if (name) return String(name);

  if (item.relationship && (item.target?.key || item.targetKey)) {
    return `${item.relationship} ${item.target?.key || item.targetKey}`;
  }

  if (item.source && item.code) return `${humanizeKey(item.source)}: ${humanizeKey(item.code.toLowerCase())}`;

  return null;

}


/**
 * Status-like value of an item, shown as a lozenge next to its title.
 */
export function itemStatus(item) {

  if (!item || typeof item !== 'object') return null;

  const status = item.status || item.state || item.target?.status;

  return typeof status === 'string' ? status : null;

}


/**
 * Entries of an object that are worth showing, in a stable order:
 * primitives first, then nested values. Hidden and empty fields are
 * dropped. `exclude` removes fields the caller already shows.
 */
export function visibleEntries(object, exclude = []) {

  if (!object || typeof object !== 'object' || Array.isArray(object)) return [];

  const skip = new Set([...HIDDEN_KEYS, ...exclude]);

  const entries = Object.entries(object).filter(([key, value]) => {
    if (skip.has(key)) return false;
    if (value === null || value === undefined || value === '') return false;
    if (Array.isArray(value) && value.length === 0) return false;
    if (typeof value === 'object' && !Array.isArray(value) && Object.keys(value).length === 0) return false;
    return true;
  });

  const isPrimitive = ([, value]) => value === null || typeof value !== 'object';

  return [
    ...entries.filter(isPrimitive),
    ...entries.filter(entry => !isPrimitive(entry))
  ];

}


/**
 * True when every element is a primitive (rendered as a comma list).
 */
export function isPrimitiveList(value) {

  return Array.isArray(value) && value.every(item => item === null || typeof item !== 'object');

}


/**
 * Plain-language explanation of a Jira link, read from the change's side.
 * Example: ("blocks", "PLAT-30", "PLAT-33511") ->
 *   "PLAT-30 blocks PLAT-33511, so PLAT-33511 waits on this change."
 */
export function describeIssueLink(relationship, changeKey, targetKey) {

  const text = String(relationship || 'relates to').trim();

  const lower = text.toLowerCase();

  const base = `${changeKey} ${text} ${targetKey}`;

  if (/^blocks\b|^is depended on by\b|^is required by\b/.test(lower)) {
    return `${base}. ${targetKey} waits on this change.`;
  }

  if (/^is blocked by\b|^depends on\b|^requires\b/.test(lower)) {
    return `${base}. This change cannot finish until ${targetKey} is done.`;
  }

  if (/^causes\b/.test(lower)) {
    return `${base}. Jira records this change as the cause.`;
  }

  if (/^is caused by\b/.test(lower)) {
    return `${base}. This change responds to ${targetKey}.`;
  }

  return `${base}.`;

}
