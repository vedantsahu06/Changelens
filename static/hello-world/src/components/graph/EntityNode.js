import React, { memo, useEffect } from 'react';

import {
  Handle,
  Position,
  useUpdateNodeInternals
} from '@xyflow/react'; 

import { formatPrimitive } from '../../utils/evidenceFormat';

const TYPE_NAMES = {
  ISSUE: 'Work item',
  PERSON: 'Person',
  PROJECT: 'Project',
  TEAM: 'Team',
  COMPONENT: 'Component',
  RELEASE: 'Release',
  DOCUMENT: 'Document',
  INCIDENT: 'Incident',
  PULL_REQUEST: 'Pull request',
  DEPLOYMENT: 'Deployment',
  HISTORICAL_ISSUE: 'Past issue',
  SERVICE: 'Service',
  GOAL: 'Goal',
  DESIGN: 'Design',
  REPOSITORY: 'Repository',
  SOURCE_FILE: 'Source file',
  CODE_SYMBOL: 'Code symbol'
};

const SIDE_POSITIONS = {
  left: Position.Left,
  right: Position.Right,
  top: Position.Top,
  bottom: Position.Bottom
};


function EntityNode({ id, data, selected }) {
  const updateNodeInternals = useUpdateNodeInternals();

  useEffect(() => {
    const frame = requestAnimationFrame(() => {
      updateNodeInternals(id);
    });

    return () => cancelAnimationFrame(frame);
  }, [id, data.handles, updateNodeInternals]);

  const details = data.data || {};

  const title =
    details.summary ||
    details.title ||
    data.label;

  const status = details.status;

  const statusClass = status
    ?.toLowerCase()
    .replace(/\s+/g, '-');

  // Optional analysis annotation supplied by a graph overlay (e.g. M1).
  // The root change keeps its own styling, so it gets no impact badge.
  const impact =
    data.impact && data.role !== 'root'
      ? data.impact
      : null;

  // An overlay may give its own tone (S1 colours by mitigation status
  // rather than by severity); its label then already says everything.
  const impactTone = impact?.tone || impact?.severity || 'path';

  // Expansion is a separate control from node selection and dragging:
  // the node body still opens the detail inspector, while this button only
  // toggles the selected node's immediate children.
  const nodeTitle = data.label || title || 'this node';
  const expansionLabel = `${data.expanded ? 'Collapse' : 'Expand'} ${nodeTitle}`;

  function stopNodeEvent(event) {
    event.stopPropagation();
  }

  function toggleExpansion(event) {
    event.stopPropagation();
    data.onToggleExpand?.(id);
  }

  return (
    <div
      className={[
        'cl-node',
        `cl-node--${data.role}`,
        impact ? `cl-node--impact cl-node--impact-${impactTone}` : '',
        data.dimmed ? 'cl-node--dimmed' : '',
        selected ? 'cl-node--selected' : ''
      ].join(' ')}
      data-level={data.level ?? undefined}
    >
      {/* One connection point per edge end, spread along the side so that
          edges never share an entry/exit point (see graphLayout.js). */}
      {(data.handles || []).map(handle => {
        const vertical = handle.side === 'left' || handle.side === 'right';

        return (
          <Handle
            key={handle.id}
            id={handle.id}
            type={handle.type}
            position={SIDE_POSITIONS[handle.side]}
            isConnectable={false}
            className="cl-port cl-port--active"
            style={
              vertical
                ? { top: `${handle.offset}%` }
                : { left: `${handle.offset}%` }
            }
          />
        );
      })}



      <div className="cl-node-header">
        <span className="cl-node-type">
          {data.role === 'root'
            ? 'Current change'
            : data.displayType || TYPE_NAMES[data.type] || data.type}
        </span>

        <div className="cl-node-header-actions">
          {data.role === 'blocker' && (
            <span className="cl-blocker-tag">
              BLOCKER
            </span>
          )}

          {typeof data.level === 'number' && data.role !== 'root' && (
            <span
              className="cl-node-level"
              title={`Level ${data.level} in the context hierarchy`}
              aria-label={`Level ${data.level}`}
            >
              L{data.level}
            </span>
          )}

          {data.hasChildren && (
            <button
              type="button"
              className="cl-node-expand nodrag nopan"
              aria-expanded={Boolean(data.expanded)}
              aria-label={expansionLabel}
              title={expansionLabel}
              disabled={Boolean(data.expanding)}
              onPointerDown={stopNodeEvent}
              onMouseDown={stopNodeEvent}
              onClick={toggleExpansion}
              onKeyDown={stopNodeEvent}
            >
              <span aria-hidden="true">
                {data.expanded ? '−' : '+'}
              </span>
            </button>
          )}
        </div>
      </div>

      {impact && (
        <div
          className={`cl-impact-badge cl-impact-badge--${impactTone}`}
          title={impact.tone ? impact.label : `Severity: ${impact.severity || 'n/a'}`}
        >
          {impact.label}
          {!impact.tone && impact.severity && impact.severity !== 'informational'
            ? ` · ${impact.severity}`
            : ''}
        </div>
      )}

      {details.key && (
        <div className="cl-node-key">
          {details.key}
        </div>
      )}

      <div className="cl-node-title" title={title}>
        {title}
      </div>

      <div className="cl-node-footer">
        {status && (
          <span className={`cl-status cl-status--${statusClass}`}>
            {status}
          </span>
        )}

        {details.priority && (
          <span className="cl-node-priority">
            {details.priority}
          </span>
        )}

        {!status && (
<span className="cl-node-source">
  {(data.sources || []).map(source =>
    formatPrimitive(source) || source
  ).join(' · ')}
</span>
        )}
      </div>
    </div>
  );
}

export default memo(EntityNode);
