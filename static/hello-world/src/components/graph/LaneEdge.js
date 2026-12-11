import React, { memo } from 'react';

import {
  BaseEdge,
  Position,
  getSmoothStepPath
} from '@xyflow/react';

/**
 * Smooth-step edge with its own routing lane.
 *
 * The built-in "smoothstep" edge always bends exactly halfway between the
 * two cards, so several edges crossing the same gap draw their middle
 * segments on top of each other. This edge shifts that middle segment by
 * `data.laneOffset` pixels (assigned per edge by graphLayout.js), so
 * parallel edges run side by side.
 *
 * The label is placed on the segment leading into the target card rather
 * than in the shared middle, because each edge's target connection point
 * is unique; labels therefore do not stack on top of each other.
 */
function LaneEdge({
  id,
  sourceX,
  sourceY,
  targetX,
  targetY,
  sourcePosition,
  targetPosition,
  style,
  markerEnd,
  label,
  labelStyle,
  labelShowBg,
  labelBgStyle,
  labelBgPadding,
  labelBgBorderRadius,
  interactionWidth,
  data
}) {
  const laneOffset = data?.laneOffset || 0;

  const horizontal =
    sourcePosition === Position.Left ||
    sourcePosition === Position.Right;

  const centerX = horizontal
    ? (sourceX + targetX) / 2 + laneOffset
    : undefined;

  const centerY = horizontal
    ? undefined
    : (sourceY + targetY) / 2 + laneOffset;

  const [path] = getSmoothStepPath({
    sourceX,
    sourceY,
    sourcePosition,
    targetX,
    targetY,
    targetPosition,
    borderRadius: 12,
    offset: 24,
    centerX,
    centerY
  });

  // Label sits 45% of the way from the bend to the target, on the
  // target's own (unique) row/column.
  const labelX = horizontal
    ? centerX + (targetX - centerX) * 0.45
    : targetX;

  const labelY = horizontal
    ? targetY
    : centerY + (targetY - centerY) * 0.45;

  return (
    <BaseEdge
      id={id}
      path={path}
      style={style}
      markerEnd={markerEnd}
      label={label}
      labelX={labelX}
      labelY={labelY}
      labelStyle={labelStyle}
      labelShowBg={labelShowBg}
      labelBgStyle={labelBgStyle}
      labelBgPadding={labelBgPadding}
      labelBgBorderRadius={labelBgBorderRadius}
      interactionWidth={interactionWidth}
    />
  );
}

export default memo(LaneEdge);
