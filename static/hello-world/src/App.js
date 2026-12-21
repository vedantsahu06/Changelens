import React, {
  useState,
  useEffect,
  useCallback,
  useMemo
} from 'react';

import { view } from '@forge/bridge';

// Layout components
import AppHeader from './components/layout/AppHeader';
import TabNavigation from './components/layout/TabNavigation';

// Application tabs
import OverviewTab from './components/overview/OverviewTab';
import GraphTab from './components/graph/GraphTab';
import AssistantTab from './components/assistant/AssistantTab';
import EvidenceTab, {
  createCategories
} from './components/evidence/EvidenceTab';

// Badge counts for the tab bar (presentational only)
import { selectOverview } from './utils/contextSelectors';
import { buildOverviewModel } from './utils/overviewModel';

// Common components
import LoadingState from './components/common/LoadingState';
import ErrorState from './components/common/ErrorState';

// Hooks
import {
  useContextDiscovery
} from './hooks/useContextDiscovery';

import {
  useRovoAssistant
} from './hooks/useRovoAssistant';

import {
  useIncidentMemory
} from './hooks/useIncidentMemory';

import {
  useReleaseAnalysis
} from './hooks/useReleaseAnalysis';

// Global styles
import './styles/app.css';


const VALID_TABS = new Set([
  'overview',
  'graph',
  'assistant',
  'evidence'
]);


export default function App() {

  const [activeTab, setActiveTab] =
    useState('overview');

  const [evidenceFocus, setEvidenceFocus] =
    useState(null);


  // Shared engineering context

  const {
    snapshot,
    loading,
    error,
    discoverContext,
    hasContext,
    refreshing,
    stale
  } = useContextDiscovery();


  // M2 — Incident Memory analysis of the persisted snapshot.
  // Cached per snapshot, so switching tabs does not re-run it.

  const incidentMemory = useIncidentMemory(
    snapshot?.persistence?.status === 'persisted'
      ? snapshot.persistence.snapshotId
      : null
  );


  // M4 — Remediation Intelligence and M5 — Release Confidence, from one
  // backend request for the same persisted snapshot (M1, M2, M4 and M5
  // computed once in one orchestrator run). Cached per snapshot as well.

  // The same response carries S1 — Mitigation Management (the approved
  // plan's tracker); reloadAnalysis refreshes all three after a plan
  // change.

  const {
    governance,
    remediation,
    releaseConfidence,
    mitigation,
    verification,
    knowledge,
    reloading: analysisReloading,
    reload: reloadAnalysis
  } = useReleaseAnalysis(
    snapshot?.persistence?.status === 'persisted'
      ? snapshot.persistence.snapshotId
      : null
  );


  // Native Rovo integration

  const {
    assistantAvailable,
    assistantChecking,
    assistantMessage,
    askAssistant
  } = useRovoAssistant();


  // Enable Atlassian theme synchronization

  useEffect(() => {

    async function initializeTheme() {

      try {
        await view.theme.enable();
      } catch {
        console.warn(
          '[ChangeLens] Unable to enable Atlassian theming.'
        );
      }

    }

    initializeTheme();

  }, []);


  // Initial context discovery

  useEffect(() => {

    discoverContext({ preferCache: true });

  }, [discoverContext]);


  // Tab navigation

  const handleTabChange = useCallback(tab => {

    if (!VALID_TABS.has(tab)) {
      return;
    }

    setEvidenceFocus(null);
    setActiveTab(tab);

  }, []);


  // Navigation from findings to evidence

  const handleExploreEvidence = useCallback(request => {

    setEvidenceFocus({
      categoryId:
        request?.categoryId || 'engineering',

      evidenceIds:
        request?.evidenceIds || [],

      requestedAt:
        Date.now()
    });

    setActiveTab('evidence');

  }, []);


  // Context refresh

  const handleRefresh = useCallback(async () => {

    await discoverContext();

  }, [discoverContext]);


  // Quiet badge counts for the tab bar. Decorative only: computed in a
  // try/catch so a selector edge case can never break the panel.

  const tabCounts = useMemo(() => {

    if (!hasContext) return {};

    try {
      const counts = {};

      const findings = buildOverviewModel(
        selectOverview(snapshot),
        incidentMemory,
        releaseConfidence
      ).findings;

      if (findings.length > 0) {
        counts.overview = findings.length;
      }

      const sections = createCategories(
        snapshot,
        incidentMemory,
        remediation,
        releaseConfidence,
        mitigation,
        verification,
        knowledge
      ).length;

      if (sections > 0) {
        counts.evidence = sections;
      }

      return counts;
    } catch {
      return {};
    }

  }, [
    hasContext,
    snapshot,
    incidentMemory,
    releaseConfidence,
    remediation,
    mitigation,
    verification,
    knowledge
  ]);


  // Render selected tab

  function renderActiveTab() {

    switch (activeTab) {

      case 'overview':
        return (
          <OverviewTab
            snapshot={snapshot}
            incidentMemory={incidentMemory}
            remediation={remediation}
            releaseConfidence={releaseConfidence}
            mitigation={{ ...mitigation, reloading: analysisReloading }}
            verification={verification}
            knowledge={knowledge}
            onAnalysisChanged={reloadAnalysis}
            onContextChanged={handleRefresh}
            onTabChange={handleTabChange}
            onExploreEvidence={handleExploreEvidence}
          />
        );

      case 'graph':
        return (
          <GraphTab
            snapshot={snapshot}
            incidentMemory={incidentMemory}
            governance={governance}
            remediation={remediation}
            releaseConfidence={releaseConfidence}
            mitigation={mitigation}
            verification={verification}
            knowledge={knowledge}
          />
        );

      case 'assistant':
        return (
          <AssistantTab
            snapshot={snapshot}
            onAsk={askAssistant}
            assistantAvailable={assistantAvailable}
            assistantChecking={assistantChecking}
            assistantMessage={assistantMessage}
            refreshing={refreshing}
            stale={stale}
          />
        );

      case 'evidence':
        return (
          <EvidenceTab
            snapshot={snapshot}
            incidentMemory={incidentMemory}
            remediation={remediation}
            releaseConfidence={releaseConfidence}
            mitigation={mitigation}
            verification={verification}
            knowledge={knowledge}
            focusRequest={evidenceFocus}
            onAnalysisChanged={reloadAnalysis}
          />
        );

      default:
        return null;

    }

  }


  // Application interface

  return (

    <main className="cl-app">

      <AppHeader
        snapshot={snapshot}
        loading={loading}
        onRefresh={handleRefresh}
      />


      {loading && !hasContext && (
        <LoadingState />
      )}


      {!hasContext && !loading && error && (
        <ErrorState
          error={error}
          onRetry={handleRefresh}
          loading={loading}
        />
      )}


      {!hasContext && !loading && !error && (

        <div className="cl-initial-state">

          <h3>Engineering context unavailable</h3>

          <p>
            Discover the engineering context
            associated with this Jira issue.
          </p>

          <button
            type="button"
            className="cl-primary-button"
            onClick={handleRefresh}
          >
            Discover context
          </button>

        </div>

      )}


      {hasContext && (

        <>

          {refreshing && (

            <div
              className="cl-refresh-notice"
              role="status"
              aria-live="polite"
            >

              <span
                className="cl-refresh-mini-spinner"
                aria-hidden="true"
              />

              Refreshing engineering context.
              Displaying the previous snapshot.

            </div>

          )}


          {error && (

            <ErrorState
              error={error}
              stale={stale}
              onRetry={handleRefresh}
              loading={loading}
            />

          )}


          <TabNavigation
            activeTab={activeTab}
            onTabChange={handleTabChange}
            counts={tabCounts}
          />


          <section
            id={`cl-panel-${activeTab}`}
            role="tabpanel"
            aria-labelledby={`cl-tab-${activeTab}`}
            className="cl-tab-content"
            tabIndex={0}
            aria-busy={refreshing}
          >

            {renderActiveTab()}

          </section>

        </>

      )}

    </main>

  );

}
