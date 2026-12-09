function normalizeTimestamp(timestamp) {

  if (!timestamp) return null;

  return {
    iso8601: timestamp.iso8601 ?? null,
    epochMillis: timestamp.epochMillis ?? null
  };
}


function normalizeDuration(duration) {

  if (!duration) return null;

  return {
    millis: duration.millis ?? null,
    display: duration.friendly ?? null
  };
}


function normalizeCycle(cycle, state) {

  if (!cycle) return null;

  return {
    state,

    startTime: normalizeTimestamp(
      cycle.startTime
    ),

    stopTime: normalizeTimestamp(
      cycle.stopTime
    ),

    breachTime: normalizeTimestamp(
      cycle.breachTime
    ),

    breached: cycle.breached ?? null,

    paused: cycle.paused ?? null,

    withinCalendarHours:
      cycle.withinCalendarHours ?? null,

    goalDuration: normalizeDuration(
      cycle.goalDuration
    ),

    elapsedTime: normalizeDuration(
      cycle.elapsedTime
    ),

    remainingTime: normalizeDuration(
      cycle.remainingTime
    )
  };
}


function normalizeSla(sla) {

  const completedCycles = (
    sla.completedCycles || []
  ).map(cycle =>
    normalizeCycle(cycle, 'completed')
  );

  const ongoingCycle = normalizeCycle(
    sla.ongoingCycle,
    'ongoing'
  );

  const cycles = [
    ...completedCycles,
    ...(ongoingCycle ? [ongoingCycle] : [])
  ];

  const breachedCycles = cycles.filter(
    cycle => cycle.breached === true
  );

  const breachStatus =
    breachedCycles.length > 0
      ? 'breached'
      : cycles.length > 0 &&
        cycles.every(
          cycle => cycle.breached === false
        )
        ? 'not-breached'
        : 'unknown';

  return {
    id: sla.id,

    name: sla.name,

    completedCycles,

    ongoingCycle,

    breachStatus,

    statistics: {
      completedCycles: completedCycles.length,

      ongoingCycles: ongoingCycle ? 1 : 0,

      breachedCycles: breachedCycles.length
    }
  };
}


export class IncidentEnrichmentService {

  constructor({ requestAdapter }) {

    this.requestAdapter = requestAdapter;

  }


  async enrich(incident) {

    const context =
      await this.requestAdapter.collect(
        incident.key
      );

    const warnings = [
      ...(context.warnings || [])
    ];

    const slaMetrics = (
      context.sla?.values || []
    ).map(normalizeSla);

    const statusHistory =
      context.statusHistory?.values || [];

    const slaComplete =
      context.sla?.isLastPage === true;

    const historyComplete =
      context.statusHistory?.isLastPage === true;

    if (context.sla && !slaComplete) {
      warnings.push({
        operation: 'sla',
        message: 'SLA pagination incomplete'
      });
    }

    if (
      context.statusHistory &&
      !historyComplete
    ) {
      warnings.push({
        operation: 'statusHistory',
        message: 'Status history pagination incomplete'
      });
    }

    // Actual wall-clock resolution duration.
    // This is independent of the SLA calendar.

    const createdAt = Date.parse(
      incident.createdAt
    );

    const resolvedAt = Date.parse(
      incident.resolvedAt
    );

    const resolutionDurationMillis =
      Number.isFinite(createdAt) &&
      Number.isFinite(resolvedAt) &&
      resolvedAt >= createdAt
        ? resolvedAt - createdAt
        : null;

    const breachedMetrics = slaMetrics.filter(
      metric => metric.breachStatus === 'breached'
    );

    return {
      source: 'jiraServiceManagement',

      status:
        context.status === 'failed'
          ? 'failed'
          : warnings.length > 0
            ? 'partial'
            : context.status,

      request: context.request
        ? {
            requestTypeId:
              context.request.requestTypeId ?? null,

            serviceDeskId:
              context.request.serviceDeskId ?? null,

            currentStatus:
              context.request.currentStatus ?? null
          }
        : null,

      lifecycle: {
        statusHistory,
        historyComplete,

        resolutionDurationMillis,

        resolutionDurationMinutes:
          resolutionDurationMillis !== null
            ? Math.round(
                resolutionDurationMillis / 60000
              )
            : null
      },

      sla: {
        metrics: slaMetrics,

        complete: slaComplete,

        statistics: {
          totalMetrics: slaMetrics.length,

          breachedMetrics:
            breachedMetrics.length,

          activeMetrics: slaMetrics.filter(
            metric => metric.ongoingCycle
          ).length,

          unknownMetrics: slaMetrics.filter(
            metric =>
              metric.breachStatus === 'unknown'
          ).length
        }
      },

      warnings,

      collectedAt: new Date().toISOString()
    };
  }
}