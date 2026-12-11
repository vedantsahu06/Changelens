import React, { memo, useEffect } from 'react';

import {
  Handle,
  Position,
  useUpdateNodeInternals
} from '@xyflow/react'; 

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
  DEPLOYMENT: 'Deployment'
};

const SIDES = [
  ['left', Position.Left],
  ['right', Position.Right],
  ['top', Position.Top],
  ['bottom', Position.Bottom]
];


function EntityNode({ id, data, selected }) {
  const updateNodeInternals = useUpdateNodeInternals();

  useEffect(() => {
    const frame = requestAnimationFrame(() => {
      updateNodeInternals(id);
    });

    return () => cancelAnimationFrame(frame);
  }, [id, data.activeHandles, updateNodeInternals]);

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

  const impactTone = impact?.severity || 'path';

  return (
    <div
      className={[
        'cl-node',
        `cl-node--${data.role}`,
        impact ? `cl-node--impact cl-node--impact-${impactTone}` : '',
        selected ? 'cl-node--selected' : ''
      ].join(' ')}
    >
      {SIDES.map(([name, position]) => {
        const sourceId = `${name}-out`;
        const targetId = `${name}-in`;

        const activeHandles = data.activeHandles || [];

        return (
          <React.Fragment key={name}>
            <Handle
              type="source"
              position={position}
              id={sourceId}
              isConnectable={false}
              className={
                activeHandles.includes(sourceId)
                  ? 'cl-port cl-port--active'
                  : 'cl-port'
              }
            />

            <Handle
              type="target"
              position={position}
              id={targetId}
              isConnectable={false}
              className={
                activeHandles.includes(targetId)
                  ? 'cl-port cl-port--active'
                  : 'cl-port'
              }
            />
          </React.Fragment>
        );
      })}



      <div className="cl-node-header">
        <span className="cl-node-type">
          {data.role === 'root'
            ? 'Current change'
            : TYPE_NAMES[data.type] || data.type}
        </span>

        {data.role === 'blocker' && (
          <span className="cl-blocker-tag">
            BLOCKER
          </span>
        )}
      </div>

      {impact && (
        <div
          className={`cl-impact-badge cl-impact-badge--${impactTone}`}
          title={`Severity: ${impact.severity || 'n/a'}`}
        >
          {impact.label}
          {impact.severity && impact.severity !== 'informational'
            ? ` · ${impact.severity}`
            : ''}
        </div>
      )}

      {details.key && (
        <div className="cl-node-key">
          {details.key}
        </div>
      )}

      <div className="cl-node-title">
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
    ({
      jira: 'Jira',
      teamworkGraph: 'Teamwork Graph',
      confluence: 'Confluence'
    })[source] || source
  ).join(' · ')}
</span>
        )}
      </div>
    </div>
  );
}

export default memo(EntityNode);
