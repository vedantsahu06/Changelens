import React from 'react';

import {
  humanizeKey,
  formatPrimitive,
  itemTitle,
  itemStatus,
  visibleEntries,
  isPrimitiveList
} from '../../utils/evidenceFormat';


// Nested objects deeper than this are summarised instead of expanded.
const MAX_DEPTH = 2;

// Long lists are cut to keep the panel responsive.
const MAX_ITEMS = 25;

// Fields already shown in an item's title row.
const TITLE_FIELDS = [
  'key',
  'issueKey',
  'summary',
  'title',
  'name',
  'displayName',
  'status',
  'state'
];


function StatusLozenge({ status }) {

  if (!status) return null;

  const lower = status.toLowerCase();

  const tone =
    /done|resolved|closed|merged|collected|passed|complete/.test(lower)
      ? 'success'
      : /fail|error|denied|declined|blocked/.test(lower)
        ? 'danger'
        : /progress|review|partial|open|pending/.test(lower)
          ? 'info'
          : 'neutral';

  return (
    <span className={`cl-lozenge cl-lozenge-${tone}`}>
      {status}
    </span>
  );

}


function ItemList({ items, depth }) {

  const shown = items.slice(0, MAX_ITEMS);

  return (

    <div className="cl-sd-list">

      {shown.map((item, index) => {

        const title = itemTitle(item) || `Item ${index + 1}`;

        const status = itemStatus(item);

        const rest = visibleEntries(item, TITLE_FIELDS);

        if (rest.length === 0) {

          return (
            <div key={index} className="cl-sd-item cl-sd-item-flat">
              <span className="cl-sd-item-title">{title}</span>
              <StatusLozenge status={status} />
            </div>
          );

        }

        return (

          <details key={index} className="cl-sd-item">

            <summary>
              <span className="cl-sd-item-title">{title}</span>
              <StatusLozenge status={status} />
            </summary>

            <div className="cl-sd-item-body">
              <Fields entries={rest} depth={depth + 1} />
            </div>

          </details>

        );

      })}

      {items.length > shown.length && (
        <span className="cl-sd-more">
          and {items.length - shown.length} more
        </span>
      )}

    </div>

  );

}


function Value({ value, depth }) {

  const text = formatPrimitive(value);

  if (text !== null) {
    return <span className="cl-sd-text">{text}</span>;
  }

  if (value === null || value === undefined || value === '') {
    return <span className="cl-sd-muted">Not recorded</span>;
  }

  if (Array.isArray(value)) {

    if (value.length === 0) {
      return <span className="cl-sd-muted">None</span>;
    }

    if (isPrimitiveList(value)) {
      return (
        <span className="cl-sd-text">
          {value.map(item => formatPrimitive(item) ?? '—').join(', ')}
        </span>
      );
    }

    if (depth >= MAX_DEPTH) {
      return <span className="cl-sd-muted">{value.length} items</span>;
    }

    return <ItemList items={value} depth={depth} />;

  }

  // Plain object.

  const entries = visibleEntries(value);

  if (entries.length === 0) {
    return <span className="cl-sd-muted">No details</span>;
  }

  // A single readable field (for example { value: "Sev 1" }) reads best
  // inline.
  if (entries.length === 1 && formatPrimitive(entries[0][1]) !== null) {
    return <span className="cl-sd-text">{formatPrimitive(entries[0][1])}</span>;
  }

  if (depth >= MAX_DEPTH) {
    const title = itemTitle(value);
    return (
      <span className="cl-sd-muted">
        {title || `${entries.length} fields`}
      </span>
    );
  }

  return (
    <div className="cl-sd-nested">
      <Fields entries={entries} depth={depth + 1} />
    </div>
  );

}


function Fields({ entries, depth }) {

  return (

    <dl className="cl-sd-fields">

      {entries.map(([key, value]) => (

        // Nested objects and lists take the full width under their label,
        // so deep data never squeezes into a narrow column.
        <div
          key={key}
          className={
            value !== null && typeof value === 'object' && !isPrimitiveList(value)
              ? 'cl-sd-field cl-sd-field-block'
              : 'cl-sd-field'
          }
        >

          <dt>{humanizeKey(key)}</dt>

          <dd>
            <Value value={value} depth={depth} />
          </dd>

        </div>

      ))}

    </dl>

  );

}


/**
 * Readable view of an evidence object or list: labelled fields, item rows
 * with status lozenges and nested sections, instead of raw JSON.
 */
export default function StructuredData({ data, exclude = [] }) {

  if (Array.isArray(data)) {

    if (data.length === 0) {
      return <p className="cl-sd-muted">Nothing recorded.</p>;
    }

    return isPrimitiveList(data)
      ? <Value value={data} depth={0} />
      : <ItemList items={data} depth={0} />;

  }

  if (data && typeof data === 'object') {

    const entries = visibleEntries(data, exclude);

    if (entries.length === 0) {
      return <p className="cl-sd-muted">No details recorded.</p>;
    }

    return <Fields entries={entries} depth={0} />;

  }

  return <Value value={data} depth={0} />;

}

export { StatusLozenge };
