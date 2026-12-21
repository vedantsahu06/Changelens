export const MODULE_REGISTRY = Object.freeze({

  M0: {
    name: 'Context Discovery',
    dependencies: [],
    type: 'foundation'
  },

  M1: {
    name: 'Blast Radius Analysis',
    dependencies: ['M0'],
    type: 'analytical'
  },

  M2: {
    name: 'Incident Memory',
    dependencies: ['M0'],
    type: 'analytical'
  },

  M3: {
    name: 'Change Governance',
    dependencies: ['M0', 'M1', 'M2'],
    type: 'analytical'
  },

  M4: {
    name: 'Remediation Intelligence',
    dependencies: ['M0', 'M1', 'M2'],
    // M3 runs first when it is implemented and its result is used when
    // usable, but M4 does not wait for it: without governance results M4
    // still plans remediation and reports the gap as a limitation.
    optionalDependencies: ['M3'],
    type: 'analytical'
  },

  M5: {
    name: 'Release Confidence',
    dependencies: ['M0', 'M1', 'M2', 'M4'],
    // Like M4, M5 uses M3 when it is implemented and usable, and reports
    // governance as "not verified" (never as passed) until then. S1 (the
    // approved plan's progress) is reported alongside the verdict when an
    // approved plan exists; its Jira work already reaches M5 through M4.
    // S2 (verification of the plan's finished work) is reported the same
    // way; M4 already counts finished plan work only once it is verified.
    optionalDependencies: ['M3', 'S1', 'S2'],
    type: 'analytical'
  },

  S1: {
    name: 'Mitigation Management',
    dependencies: ['M4'],
    type: 'workflow',
    // Runs only when the caller supplies the approved plan (workflow.S1);
    // otherwise it is reported as not executed with this prerequisite.
    prerequisites: ['APPROVED_MITIGATION_PLAN']
  },

  S2: {
    name: 'Verification Engine',
    // S1 gives the approved actions and their work, M4 the risks.
    dependencies: ['S1', 'M4'],
    type: 'workflow',
    // Runs only when the caller supplies the verification state
    // (workflow.S2, loaded with the approved plan).
    prerequisites: ['MITIGATION_EXECUTION_RESULTS']
  },

  S3: {
    name: 'Knowledge Retention',
    dependencies: ['S2'],
    type: 'workflow',
    prerequisites: ['VERIFIED_OUTCOMES']
  }

});


export function getModuleDefinition(moduleId) {

  return Object.hasOwn(MODULE_REGISTRY, moduleId)
    ? MODULE_REGISTRY[moduleId]
    : null;

}


export function getModuleDependencies(moduleId) {

  return [
    ...(getModuleDefinition(moduleId)?.dependencies || [])
  ];

}


/**
 * Modules whose results a module uses when available but does not
 * require. They run before it when requested, but an unusable optional
 * dependency does not stop it from running.
 */
export function getOptionalModuleDependencies(moduleId) {

  return [
    ...(getModuleDefinition(moduleId)?.optionalDependencies || [])
  ];

}