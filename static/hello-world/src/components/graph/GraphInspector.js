
import React from 'react';

import { formatPrimitive } from '../../utils/evidenceFormat';

export default function GraphInspector({
  selection,
  graph,
  onClose
}) {
  if (!selection) return null;

  const isNode = selection.kind === 'node';
  const item = selection.value;
  const details = item.data || {};

  const getLabel = id =>
    graph.nodes.find(node => node.id === id)?.label || id;

  const relationships = isNode
    ? graph.edges.filter(edge =>
        edge.source === item.id ||
        edge.target === item.id
      )
    : item.data.relationships || [];

  const properties = [
    ['Issue key', details.key],
    ['Type', item.type && String(item.type).replace(/_/g, ' ').toLowerCase().replace(/^\w/, c => c.toUpperCase())],
    ['Status', details.status],
    ['Priority', details.priority],
    ['Name', details.displayName || details.name]
  ].filter(([, value]) => value);

  return (
    <aside className="cl-inspector">
      <div className="cl-inspector-header">
        <div>
          <span className="cl-eyebrow">
            {isNode ? 'Entity inspector' : 'Relationship inspector'}
          </span>

          <h3>
            {isNode
              ? details.summary || details.title || item.label
              : item.label}
          </h3>
        </div>

        <button
          type="button"
          className="cl-icon-button"
          onClick={onClose}
          aria-label="Close inspector"
        >
          ×
        </button>
      </div>

      {isNode && (
        <>
          <div className="cl-properties">
            {properties.map(([label, value]) => (
              <div className="cl-property" key={label}>
                <span>{label}</span>
                <strong>{value}</strong>
              </div>
            ))}
          </div>

          {details.description && (
            <div className="cl-inspector-section">
              <h4>Description</h4>
              <p>{details.description}</p>
            </div>
          )}

          <div className="cl-inspector-section">
            <h4>Data sources</h4>

            <div className="cl-source-list">
              {(item.sources || []).map(source => (
                <span key={source} className="cl-source-chip">
                  {formatPrimitive(source) || source}
                </span>
              ))}
            </div>
          </div>
        </>
      )}

      <div className="cl-inspector-section">
        <h4>Relationship evidence</h4>

        {relationships.length === 0 && (
          <p>No recorded relationships.</p>
        )}

        {relationships.map(edge => (
          <div className="cl-evidence" key={edge.id}>
            <strong>{edge.label || edge.type}</strong>

            <p>
              {getLabel(edge.source)}
              {' → '}
              {getLabel(edge.target)}
            </p>

            {(edge.evidence || []).map((evidence, index) => (
              <div
                className="cl-evidence-source"
                key={`${edge.id}-${index}`}
              >
                Source: {evidence.source}

                {evidence.reference && (
                  <div>
                    Reference: {evidence.reference}
                  </div>
                )}
              </div>
            ))}
          </div>
        ))}
      </div>
    </aside>
  );
}
