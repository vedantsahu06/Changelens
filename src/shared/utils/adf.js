
export function extractText(node) {
  if (!node) return '';

  if (typeof node === 'string') {
    return node;
  }

  if (Array.isArray(node)) {
    return node.map(extractText).join('');
  }

  if (node.type === 'text') {
    return node.text || '';
  }

  if (node.type === 'hardBreak') {
    return '\n';
  }

  if (node.type === 'mention') {
    return node.attrs?.text || '';
  }

  const content = (node.content || [])
    .map(extractText)
    .join('');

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
