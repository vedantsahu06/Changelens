/**
 * M3 policy normalisation and validation.
 *
 * A project may store its own governance policy. Whatever is stored, the
 * engine always works from a complete, valid policy:
 *
 *   - Missing settings fall back to the safe defaults.
 *   - A rule is disabled only by an explicit `false` in the stored policy;
 *     a missing or malformed value keeps it enabled.
 *   - Invalid values are replaced by defaults and reported, never silently
 *     accepted.
 *
 * updates (validatePolicyUpdate) are stricter: an invalid value rejects
 * the whole update so an administrator never saves something other than
 * what they intended.
 */

import {
  DEFAULT_POLICY,
  RULE_KEYS,
  SEVERITIES,
  EVIDENCE_TYPES,
  VALIDATION_CONDITIONS
} from '../config/governance.config.js';


const THRESHOLD_SEVERITIES = new Set(['critical', 'high', 'medium', 'low', 'informational']);

const WAIVABLE = new Set(SEVERITIES);

const CLASSIFICATIONS = new Set(['inferred', 'potential']);

const EVIDENCE_TYPE_VALUES = new Set(Object.values(EVIDENCE_TYPES));

const VALIDATION_ID = /^[a-z0-9][a-z0-9-]{0,49}$/;


function isObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function clone(value) {
  return JSON.parse(JSON.stringify(value));
}


/**
 * Checks one requiredValidations entry. Returns an error message or null.
 */
function validationError(entry, index) {
  if (!isObject(entry)) return `requiredValidations[${index}] must be an object.`;

  if (typeof entry.id !== 'string' || !VALIDATION_ID.test(entry.id)) {
    return `requiredValidations[${index}].id must be lowercase letters, digits and dashes.`;
  }

  if (!VALIDATION_CONDITIONS.has(entry.appliesWhen)) {
    return `requiredValidations[${index}].appliesWhen must be one of: ${[...VALIDATION_CONDITIONS].join(', ')}.`;
  }

  if (typeof entry.title !== 'string' || !entry.title.trim() || entry.title.length > 200) {
    return `requiredValidations[${index}].title must be 1-200 characters.`;
  }

  if (!THRESHOLD_SEVERITIES.has(entry.severity)) {
    return `requiredValidations[${index}].severity is invalid.`;
  }

  if (
    !Array.isArray(entry.acceptedEvidenceTypes) ||
    entry.acceptedEvidenceTypes.length === 0 ||
    !entry.acceptedEvidenceTypes.every(type => EVIDENCE_TYPE_VALUES.has(type))
  ) {
    return `requiredValidations[${index}].acceptedEvidenceTypes must list valid evidence types.`;
  }

  return null;
}


/**
 * Validates each policy field. Calls `onValid(field, value)` for values
 * that are acceptable and `onInvalid(field, message)` otherwise. Fields
 * that are absent are skipped.
 */
function inspectPolicy(raw, onValid, onInvalid) {
  if (raw.enabledRules !== undefined) {
    if (!isObject(raw.enabledRules)) {
      onInvalid('enabledRules', 'enabledRules must be an object.');
    } else {
      for (const [rule, value] of Object.entries(raw.enabledRules)) {
        if (!RULE_KEYS.includes(rule)) {
          onInvalid(`enabledRules.${rule}`, `Unknown rule: ${rule}.`);
        } else if (typeof value !== 'boolean') {
          onInvalid(`enabledRules.${rule}`, `enabledRules.${rule} must be true or false.`);
        } else {
          onValid(`enabledRules.${rule}`, value);
        }
      }
    }
  }

  if (raw.severityThresholds !== undefined) {
    if (!isObject(raw.severityThresholds)) {
      onInvalid('severityThresholds', 'severityThresholds must be an object.');
    } else {
      for (const [rule, value] of Object.entries(raw.severityThresholds)) {
        if (!RULE_KEYS.includes(rule)) {
          onInvalid(`severityThresholds.${rule}`, `Unknown rule: ${rule}.`);
        } else if (!THRESHOLD_SEVERITIES.has(value)) {
          onInvalid(`severityThresholds.${rule}`, `severityThresholds.${rule} is not a valid severity.`);
        } else {
          onValid(`severityThresholds.${rule}`, value);
        }
      }
    }
  }

  if (raw.staleDocumentDays !== undefined) {
    if (!Number.isInteger(raw.staleDocumentDays) || raw.staleDocumentDays < 1 || raw.staleDocumentDays > 3650) {
      onInvalid('staleDocumentDays', 'staleDocumentDays must be a whole number between 1 and 3650.');
    } else {
      onValid('staleDocumentDays', raw.staleDocumentDays);
    }
  }

  for (const field of [
    'reviewDocumentsWithUnknownAge',
    'requireCrossTeamReview',
    'includeTransitiveDependencies',
    'requireIndependentVerification'
  ]) {
    if (raw[field] === undefined) continue;

    if (typeof raw[field] !== 'boolean') {
      onInvalid(field, `${field} must be true or false.`);
    } else {
      onValid(field, raw[field]);
    }
  }

  if (raw.crossTeamServiceClassifications !== undefined) {
    const value = raw.crossTeamServiceClassifications;

    if (!Array.isArray(value) || value.length === 0 || !value.every(item => CLASSIFICATIONS.has(item))) {
      onInvalid('crossTeamServiceClassifications', 'crossTeamServiceClassifications must list "inferred" and/or "potential".');
    } else {
      onValid('crossTeamServiceClassifications', [...new Set(value)]);
    }
  }

  if (raw.waivableSeverities !== undefined) {
    const value = raw.waivableSeverities;

    if (!Array.isArray(value) || !value.every(item => WAIVABLE.has(item))) {
      onInvalid('waivableSeverities', 'waivableSeverities must list valid severities.');
    } else {
      onValid('waivableSeverities', [...new Set(value)]);
    }
  }

  if (raw.requiredValidations !== undefined) {
    const value = raw.requiredValidations;

    if (!Array.isArray(value) || value.length > 20) {
      onInvalid('requiredValidations', 'requiredValidations must be a list of at most 20 entries.');
    } else {
      const errors = value.map(validationError).filter(Boolean);
      const ids = value.map(entry => entry?.id);

      if (errors.length > 0) {
        onInvalid('requiredValidations', errors[0]);
      } else if (new Set(ids).size !== ids.length) {
        onInvalid('requiredValidations', 'requiredValidations ids must be unique.');
      } else {
        onValid('requiredValidations', value.map(entry => ({
          id: entry.id,
          appliesWhen: entry.appliesWhen,
          title: entry.title.trim(),
          severity: entry.severity,
          acceptedEvidenceTypes: [...new Set(entry.acceptedEvidenceTypes)]
        })));
      }
    }
  }
}


function assign(policy, field, value) {
  const [head, tail] = field.split('.');

  if (tail) {
    policy[head] = { ...policy[head], [tail]: value };
  } else {
    policy[head] = value;
  }
}


/**
 * Returns a complete policy built from the defaults and a stored policy.
 *
 * @returns {{ policy: object, source: 'default'|'project', issues: string[] }}
 */
export function normalizePolicy(stored) {
  const policy = clone(DEFAULT_POLICY);
  const issues = [];

  if (stored === null || stored === undefined) {
    return { policy, source: 'default', issues };
  }

  if (!isObject(stored)) {
    return {
      policy,
      source: 'default',
      issues: ['The stored governance policy is malformed; safe defaults are used.']
    };
  }

  inspectPolicy(
    stored,
    (field, value) => assign(policy, field, value),
    (field, message) => issues.push(`${message} The default is used.`)
  );

  return { policy, source: 'project', issues };
}


/**
 * Validates an administrator's policy update. Rejects the update when any
 * supplied value is invalid. Returns the stored representation.
 *
 * @returns {{ valid: boolean, errors: string[], value: object|null }}
 */
export function validatePolicyUpdate(input) {
  if (!isObject(input)) {
    return { valid: false, errors: ['The policy must be an object.'], value: null };
  }

  const value = {};
  const errors = [];

  inspectPolicy(
    input,
    (field, accepted) => assign(value, field, accepted),
    (field, message) => errors.push(message)
  );

  const known = new Set([
    'enabledRules',
    'severityThresholds',
    'staleDocumentDays',
    'reviewDocumentsWithUnknownAge',
    'requireCrossTeamReview',
    'crossTeamServiceClassifications',
    'includeTransitiveDependencies',
    'requiredValidations',
    'requireIndependentVerification',
    'waivableSeverities'
  ]);

  for (const field of Object.keys(input)) {
    if (!known.has(field)) errors.push(`Unknown policy setting: ${field}.`);
  }

  return errors.length > 0
    ? { valid: false, errors, value: null }
    : { valid: true, errors: [], value };
}


/**
 * Stable fingerprint of the effective policy, recorded with each
 * evaluation so results can be traced to the policy that produced them.
 */
export function policyFingerprint(policy) {
  const keys = (value) => {
    if (Array.isArray(value)) return value.map(keys);
    if (!isObject(value)) return value;

    return Object.fromEntries(
      Object.keys(value).sort().map(key => [key, keys(value[key])])
    );
  };

  return JSON.stringify(keys(policy));
}
