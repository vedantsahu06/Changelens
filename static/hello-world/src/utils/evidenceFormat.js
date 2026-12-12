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
  'searchableText',
  'repositoryId',
  'objectType',
  'evidence'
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


// Source identifiers shown as product names.
const SOURCE_LABELS = {
  jira: 'Jira',
  jiraServiceManagement: 'Jira Service Management',
  teamworkGraph: 'Teamwork Graph',
  issueGraph: 'Issue graph',
  confluence: 'Confluence',
  dependencyTraversal: 'Linked Jira work',
  historicalKnowledge: 'Historical Jira search',
  developmentContext: 'Development tools',
  assets: 'Assets'
};


// Lower-case status words returned by collectors, shown capitalised.
const STATUS_WORDS = {
  // How a Confluence page was found (M0 evidence.discoveryMethod).
  cql_search: 'Confluence keyword search',
  jira_remote_link: 'Linked from the Jira issue',
  collected: 'Collected',
  partial: 'Partial',
  failed: 'Failed',
  unavailable: 'Unavailable',
  skipped: 'Skipped',
  passed: 'Passed',
  valid: 'Valid',
  invalid: 'Invalid',
  'valid-with-limitations': 'Valid with limitations',
  'not-required': 'Not needed',
  persisted: 'Saved',
  done: 'Done',
  new: 'To do',
  indeterminate: 'In progress',
  unknown: 'Unknown'
};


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
    if (SOURCE_LABELS[value]) return SOURCE_LABELS[value];
    if (STATUS_WORDS[value]) return STATUS_WORDS[value];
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
    item.label || item.message || item.text ||
    (typeof item.value === 'string' ? item.value : null);

  if (key && name) return `${key} — ${name}`;

  if (key) return String(key);

  if (name) return String(name);

  if (item.relationship && (item.target?.key || item.targetKey)) {
    return `${item.relationship} ${item.target?.key || item.targetKey}`;
  }

  if (item.source && item.code) return `${SOURCE_LABELS[item.source] || humanizeKey(item.source)}: ${humanizeKey(item.code.toLowerCase())}`;

  // Fall back to the first readable field, e.g. "Status: Collected".
  const [first] = visibleEntries(item).filter(([, value]) => formatPrimitive(value) !== null);

  if (first) return `${humanizeKey(first[0])}: ${formatPrimitive(first[1])}`;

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


function isAri(value) {

  return typeof value === 'string' && value.startsWith('ari:');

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
    // Raw millisecond durations duplicate the minutes shown next to them.
    if (/Millis$/.test(key)) return false;
    // Atlassian resource identifiers (ari:...) are not meaningful to read.
    if (isAri(value) || (Array.isArray(value) && value.length > 0 && value.every(isAri))) return false;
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


/**
 * Short, readable excerpt of a Confluence page's extracted text.
 *
 * M0 stores the page body as plain text, so page-properties tables and
 * macros arrive flattened into one label or value per line ("Name",
 * "Checkout Error: Linked Value", "Status", "ACTIVE", ...). Showing that
 * raw text reads as a dump. The excerpt joins the lines into sentences,
 * collapses whitespace and stops at a word boundary.
 */
export function pageExcerpt(text, maxLength = 420) {

  if (typeof text !== 'string' || !text.trim()) return null;

  const joined = text
    .split(/\r?\n+/)
    .map(line => line.trim())
    .filter(Boolean)
    .join(' · ')
    .replace(/\s+/g, ' ');

  if (joined.length <= maxLength) return joined;

  const cut = joined.slice(0, maxLength);

  return `${cut.slice(0, Math.max(cut.lastIndexOf(' '), maxLength - 40))}…`;

}
