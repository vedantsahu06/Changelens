/**
 * Heuristic secret redaction for collected code snippets and findings.
 *
 * This is defense-in-depth only: pattern matching cannot guarantee that
 * every proprietary or sensitive value is detected. Values are replaced
 * before evidence is stored or returned to any module, Rovo serializer or UI.
 */

const SECRET_PATTERNS = [
  {
    name: 'private-key',
    pattern: /-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z ]*PRIVATE KEY-----/g
  },
  {
    name: 'aws-access-key',
    pattern: /\bAKIA[0-9A-Z]{16}\b/g
  },
  {
    name: 'github-token',
    pattern: /\bgh[pousr]_[A-Za-z0-9_]{20,}\b/g
  },
  {
    name: 'slack-token',
    pattern: /\bxox[baprs]-[A-Za-z0-9-]{10,}\b/g
  },
  {
    name: 'generic-assignment',
    pattern: /(\b(?:password|passwd|secret|client[_-]?secret|api[_-]?key|access[_-]?token|refresh[_-]?token|auth[_-]?token|private[_-]?key)\b\s*[:=]\s*)(["'`])([^"'`\r\n]{6,})\2/gi
  },
  {
    name: 'bearer-token',
    pattern: /(\bBearer\s+)[A-Za-z0-9._~+/=-]{16,}/g
  }
];


export const REDACTED_VALUE = '[REDACTED]';


/**
 * Redacts recognized credential patterns from text. Returns counts only,
 * never the matched secret values.
 */
export function redactSecrets(text) {
  if (typeof text !== 'string' || !text) {
    return { text: typeof text === 'string' ? text : '', redactedCount: 0, patternNames: [] };
  }

  let output = text;
  let redactedCount = 0;
  const patternNames = [];

  for (const { name, pattern } of SECRET_PATTERNS) {
    const regex = new RegExp(pattern.source, pattern.flags);
    let matched = false;

    if (name === 'generic-assignment') {
      output = output.replace(regex, (match, prefix, quote) => {
        matched = true;
        redactedCount += 1;
        return `${prefix}${quote}${REDACTED_VALUE}${quote}`;
      });
    } else if (name === 'bearer-token') {
      output = output.replace(regex, (match, prefix) => {
        matched = true;
        redactedCount += 1;
        return `${prefix}${REDACTED_VALUE}`;
      });
    } else {
      output = output.replace(regex, () => {
        matched = true;
        redactedCount += 1;
        return REDACTED_VALUE;
      });
    }

    if (matched) patternNames.push(name);
  }

  return { text: output, redactedCount, patternNames };
}


/**
 * Returns true when text contains a recognized credential pattern. The text
 * itself is never returned from this helper.
 */
export function containsPotentialSecret(text) {
  return redactSecrets(text).redactedCount > 0;
}
