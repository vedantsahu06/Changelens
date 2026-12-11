
/**
 * Converts an Atlassian Document Format (ADF) node, or a plain string, into
 * readable plain text. Block nodes end with a newline so words from adjacent
 * blocks never run together.
 *
 * Inline nodes that carry their text in attributes rather than child text
 * nodes (mentions, status lozenges, emoji, dates, smart links, expand
 * titles) are rendered too, so keyword and similarity matching downstream
 * sees the same words a reader sees.
 */
export function extractText(node) {
  if (!node) return '';

  if (typeof node === 'string') {
    return node;
  }

  if (Array.isArray(node)) {
    return node.map(extractText).join('');
  }

  const attrs = node.attrs || {};

  switch (node.type) {
    case 'text':
      return node.text || '';

    case 'hardBreak':
      return '\n';

    case 'mention':
      return attrs.text || '';

    // A status lozenge such as "BLOCKED" or "DONE".
    case 'status':
      return attrs.text || '';

    case 'emoji':
      return attrs.text || attrs.shortName || '';

    // Dates are stored as epoch milliseconds in a string.
    case 'date': {
      const timestamp = Number(attrs.timestamp);

      return Number.isFinite(timestamp)
        ? new Date(timestamp).toISOString().slice(0, 10)
        : '';
    }

    // Smart links keep their target in attributes; the URL often holds an
    // issue key or page title that matters for matching.
    case 'inlineCard':
      return attrs.url || '';

    case 'blockCard':
    case 'embedCard':
      return attrs.url ? `${attrs.url}\n` : '';

    case 'rule':
      return '\n';

    default:
      break;
  }

  const content = (node.content || [])
    .map(extractText)
    .join('');

  // Expand sections hide their title in attributes.
  if (
    (node.type === 'expand' || node.type === 'nestedExpand') &&
    attrs.title
  ) {
    return `${attrs.title}\n${content}`;
  }

  const blockTypes = [
    'paragraph',
    'heading',
    'listItem',
    'codeBlock',
    'blockquote',
    'tableRow'
  ];

  return blockTypes.includes(node.type)
    ? `${content}\n`
    : content;
}
