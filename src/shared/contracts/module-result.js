import {
  getModuleDefinition
} from './module-registry.js';


export const MODULE_RESULT_SCHEMA_VERSION = '1.0.0';


export const MODULE_STATUS = Object.freeze({

  COMPLETED: 'completed',

  PARTIAL: 'partial',

  FAILED: 'failed',

  NOT_IMPLEMENTED: 'not_implemented',

  NOT_EXECUTED: 'not_executed'

});


const VALID_STATUSES =
  new Set(Object.values(MODULE_STATUS));


const VALID_SEVERITIES = new Set([

  'critical',

  'high',

  'medium',

  'low',

  'informational',

  'unknown'

]);


function isObject(value) {

  return (

    value !== null &&

    typeof value === 'object' &&

    !Array.isArray(value)

  );

}


export function createModuleResult({

  module,

  snapshotId,

  status,

  summary = {},

  findings = [],

  graphOverlay = {},

  evidence = [],

  limitations = [],

  data = {},

  metadata = {}

}) {

  if (!getModuleDefinition(module)) {

    throw new Error(
      `Unknown ChangeLens module: ${module}`
    );

  }


  if (!VALID_STATUSES.has(status)) {

    throw new Error(
      `Invalid module execution status: ${status}`
    );

  }


  const result = {

    module,

    schemaVersion:
      MODULE_RESULT_SCHEMA_VERSION,

    snapshotId,

    status,

    summary,

    findings,

    graphOverlay: {

      highlightedNodeIds: [],

      highlightedEdgeIds: [],

      annotations: [],

      ...graphOverlay

    },

    evidence,

    limitations,

    data,

    metadata: {

      generatedAt:
        new Date().toISOString(),

      ...metadata

    }

  };


  const validation =
    validateModuleResult(result);


  if (!validation.valid) {

    throw new Error(
      validation.errors.join('; ')
    );

  }


  return result;

}


export function validateModuleResult(result) {

  const errors = [];


  if (!isObject(result)) {

    return {
      valid: false,
      errors: ['Module result must be an object.']
    };

  }


  if (!getModuleDefinition(result.module)) {

    errors.push('Unknown module identifier.');

  }


  if (
    result.schemaVersion !==
    MODULE_RESULT_SCHEMA_VERSION
  ) {

    errors.push('Unsupported module result schema.');

  }


  if (!VALID_STATUSES.has(result.status)) {

    errors.push('Invalid module execution status.');

  }


  if (
    typeof result.snapshotId !== 'string' ||
    !result.snapshotId.trim()
  ) {

    errors.push('A valid context snapshot ID is required.');

  }


  for (const field of [
    'summary',
    'graphOverlay',
    'data',
    'metadata'
  ]) {

    if (!isObject(result[field])) {

      errors.push(`${field} must be an object.`);

    }

  }


  for (const field of [
    'findings',
    'evidence',
    'limitations'
  ]) {

    if (!Array.isArray(result[field])) {

      errors.push(`${field} must be an array.`);

    }

  }


  const findingIds = new Set();


  if (Array.isArray(result.findings)) {

    for (const finding of result.findings) {

      if (!isObject(finding)) {

        errors.push('Invalid finding object.');

        continue;

      }


      if (
        typeof finding.id !== 'string' ||
        !finding.id.trim()
      ) {

        errors.push('Finding ID is required.');

      } else if (findingIds.has(finding.id)) {

        errors.push(
          `Duplicate finding ID: ${finding.id}`
        );

      } else {

        findingIds.add(finding.id);

      }


      if (
        typeof finding.title !== 'string' ||
        !finding.title.trim()
      ) {

        errors.push('Finding title is required.');

      }


      if (!VALID_SEVERITIES.has(finding.severity)) {

        errors.push(
          `Invalid finding severity: ${finding.severity}`
        );

      }


      if (!Array.isArray(finding.evidenceRefs)) {

        errors.push(
          'Finding evidenceRefs must be an array.'
        );

      }

    }

  }


  if (isObject(result.graphOverlay)) {

    for (const field of [

      'highlightedNodeIds',

      'highlightedEdgeIds',

      'annotations'

    ]) {

      if (!Array.isArray(result.graphOverlay[field])) {

        errors.push(
          `graphOverlay.${field} must be an array.`
        );

      }

    }

  }


  return {

    valid: errors.length === 0,

    errors

  };

}