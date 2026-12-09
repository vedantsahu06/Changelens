import React, { useState } from "react";
import { invoke } from "@forge/bridge";
import ContextGraph from './components/graph/ContextGraph';

function App() {
  const [snapshot, setSnapshot] = useState(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState(null);
  
  const development =
  snapshot?.context?.developmentContext;

  async function discoverContext() {
    setLoading(true);
    setError(null);
    setSnapshot(null);

    try {
      const result = await invoke("discoverContext");
      setSnapshot(result);
    } catch (err) {
      setError(err.message || "Context discovery failed.");
    } finally {
      setLoading(false);
    }
  }

const jira = snapshot?.context?.jira;
const graph = snapshot?.context?.teamworkGraph;
const issueGraph = snapshot?.context?.issueGraph;
const traversal = snapshot?.context?.dependencyTraversal;
const confluence = snapshot?.context?.confluence;
const operational = snapshot?.context?.jiraServiceManagement;
  const sectionStyle = {
    border: "1px solid #DFE1E6",
    borderRadius: "8px",
    padding: "16px",
    marginTop: "12px",
  };

  return (
    <main style={{ padding: "16px" }}>
      <h2>ChangeLens</h2>
      <p>Context Discovery Engine</p>

      <button
        onClick={discoverContext}
        disabled={loading}
        style={{
          background: "#0C66E4",
          color: "white",
          padding: "10px 16px",
          border: "none",
          borderRadius: "5px",
          cursor: loading ? "default" : "pointer",
        }}
      >
        {loading ? "Discovering context..." : "Discover Context"}
      </button>

      {error && <p style={{ color: "#AE2E24" }}>{error}</p>}

      {snapshot && jira && (
        <>
          <section style={sectionStyle}>
            <h3>Issue Overview</h3>

            <p>
              <strong>{jira.issue.key}</strong>
              {" - "}
              {jira.issue.summary}
            </p>

            <p>Status: {jira.issue.status || "Unknown"}</p>

            <p>Priority: {jira.issue.priority || "Unknown"}</p>

            <p>Assignee: {jira.people.assignee?.displayName || "Unassigned"}</p>

            <p>Project: {jira.project.name}</p>

            <p style={{ whiteSpace: "pre-wrap" }}>
              {jira.issue.description || "No description"}
            </p>
          </section>

          {snapshot.graph && (
            <ContextGraph graph={snapshot.graph} />
          )}

          <section style={sectionStyle}>
            <h3>Engineering Context</h3>

            <p>Labels: {jira.labels.join(", ") || "None"}</p>

            <p>
              Components:{" "}
              {jira.components.map((c) => c.name).join(", ") || "None"}
            </p>

            <p>
              Fix versions:{" "}
              {jira.releases.fixVersions.map((v) => v.name).join(", ") ||
                "None"}
            </p>
          </section>
              
          <section style={sectionStyle}>
            <h3>Issue Relationships</h3>

            <p>Parent: {jira.relationships.parent?.key || "None"}</p>

            <p>Subtasks: {jira.relationships.subtasks.length}</p>

            <p>Linked issues: {jira.relationships.linkedIssues.length}</p>

            {jira.relationships.linkedIssues.map((link) => (
              <p key={link.id}>
                {link.relationship} <strong>{link.target.key}</strong>
                {" - "}
                {link.target.summary}
              </p>
            ))}
          </section>


{traversal && (
  <section style={sectionStyle}>
    <h3>Dependency Discovery</h3>

    <p>
      Directly connected issues:
      {' '}
      {traversal.statistics.directIssues}
    </p>

    <p>
      Indirectly connected issues:
      {' '}
      {traversal.statistics.indirectIssues}
    </p>

    <p>
      Relationships discovered:
      {' '}
      {traversal.statistics.totalRelationships}
    </p>

    <p>
      Maximum depth reached:
      {' '}
      {traversal.statistics.maximumDepthReached}
    </p>

    <p>
      API requests:
      {' '}
      {traversal.statistics.requestsMade}
    </p>

    <p>
      Collection status:
      {' '}
      {traversal.status}
    </p>

    {traversal.issues
      .filter(issue => issue.depth > 0)
      .map(issue => (
        <div
          key={issue.key}
          style={{
            padding: '12px 0',
            borderBottom: '1px solid #DFE1E6'
          }}
        >
          <strong>
            {issue.key} — {issue.summary}
          </strong>

          <p>
            Status: {issue.status || 'Unknown'}
          </p>

          <p>
            Depth: {issue.depth}
          </p>

          <p>
            Discovery path:
            {' '}
            {issue.path.join(' → ')}
          </p>

          <p>
            Collection: {issue.collectionStatus}
          </p>
        </div>
      ))}
  </section>
)}


          <section style={sectionStyle}>
            <h3>Discussions</h3>

            <p>
              Comments retrieved: {jira.comments.items.length}
              {" / "}
              {jira.comments.total ?? "Unknown"}
            </p>

            <p>Status: {jira.comments.status}</p>
          </section>

          {graph?.status === "collected" && (
            <section style={sectionStyle}>
              <h3>Teamwork Graph Context</h3>

              <h4>Engineering Ownership</h4>

              <p>{graph.ownership.displayName}</p>

              <h4>Associated Teams</h4>

              {graph.ownership.teams.length === 0 && (
                <p>No accessible team memberships returned.</p>
              )}

              {graph.ownership.teams.map((team) => (
                <p key={team.id}>{team.name}</p>
              ))}

              <h4>Assigned Work</h4>

              <p>Work items discovered: {graph.assignedWork.length}</p>

              {graph.assignedWork.map((item) => (
                <div
                  key={item.id}
                  style={{
                    padding: "8px 0",
                    borderBottom: "1px solid #DFE1E6",
                  }}
                >
                  <strong>{item.title}</strong>
                  <p>{item.status || "Unknown status"}</p>
                </div>
              ))}
            </section>
          )}


{issueGraph && (
  <section style={sectionStyle}>
    <h3>Connected Engineering Resources</h3>

    {Object.entries(issueGraph.relationships).map(
      ([name, result]) => (
        <div
          key={name}
          style={{
            padding: '12px 0',
            borderBottom: '1px solid #DFE1E6'
          }}
        >
          <strong>
            {({
              goals: 'Goals',
              pullRequests: 'Pull requests',
              deployments: 'Deployments',
              designs: 'Design resources'
            })[name]}
          </strong>

          <p>
            {result.status === 'collected'
              ? `${result.items.length} resources discovered`
              : 'Collection failed'}
          </p>

          {result.error && (
            <p style={{ color: '#AE2E24' }}>
              {result.error}
            </p>
          )}

          {result.status === 'collected' &&
            !result.complete && (
              <p>Additional results available.</p>
            )}
        </div>
      )
    )}
  </section>
)}


{confluence && (
  <section style={sectionStyle}>
    <h3>Engineering Documentation</h3>

    <p>
      Documents discovered:
      {' '}
      {confluence.documents.length}
    </p>

    <p>Collection: {confluence.status}</p>

    {confluence.documents.map(document => (
      <div
        key={document.id}
        style={{
          padding: '12px 0',
          borderBottom: '1px solid #DFE1E6'
        }}
      >
        <strong>{document.title}</strong>

        <p>Version: {document.version ?? 'Unknown'}</p>

        <p>
          Updated:
          {' '}
          {document.updatedAt || 'Unknown'}
        </p>

        <p>
          Matched terms:
          {' '}
          {document.matchedTerms.join(', ')}
        </p>

        <p>
          Relationship:
          {' '}
          {document.explicitIssueMention
            ? 'Explicit issue mention'
            : 'Potentially related document'}
        </p>

        <details>
          <summary>Document content</summary>

          <p style={{ whiteSpace: 'pre-wrap' }}>
            {document.content}
          </p>
        </details>
      </div>
    ))}
  </section>
)}


{development && (
  <section>
    <h3>Software Development Context</h3>

    <p>
      Collection: {development.status}
    </p>

    <p>
      Issues queried: {
        development.statistics.issuesQueried
      }
    </p>

    <p>
      Pull requests: {
        development.statistics.pullRequests
      }
    </p>

    <p>
      Open pull requests: {
        development.statistics.openPullRequests
      }
    </p>

    <p>
      Merged pull requests: {
        development.statistics.mergedPullRequests
      }
    </p>

    <p>
      Repository identifiers: {
        development.statistics.repositories
      }
    </p>

    <h4>Pull requests</h4>

    {development.pullRequests.length === 0 && (
      <p>
        No accessible pull requests discovered.
      </p>
    )}

    {development.pullRequests.map(pr => (
      <div
        key={pr.id}
        style={{
          border: '1px solid #DFE1E6',
          borderRadius: 8,
          padding: 12,
          marginBottom: 12
        }}
      >
        <strong>
          {pr.title || 'Untitled pull request'}
        </strong>

        <p>
          PR: #{pr.displayId || 'Unknown'}
        </p>

        <p>
          Status: {pr.status || 'Unknown'}
        </p>

        <p>
          Provider: {
            pr.provider?.name || 'Unknown'
          }
        </p>

        <p>
          Linked issues: {
            pr.linkedIssues.join(', ')
          }
        </p>

        <p>
          Reviewers: {
            pr.reviewers?.length ?? 'Unavailable'
          }
        </p>

        <p>
          Approvals: {
            Array.isArray(pr.reviewers)
              ? pr.reviewers.filter(
                  reviewer =>
                    reviewer.approvalStatus ===
                    'APPROVED'
                ).length
              : 'Unavailable'
          }
        </p>

        <p>
          Updated: {
            pr.lastUpdatedAt || 'Unknown'
          }
        </p>

        {pr.description && (
          <details>
            <summary>
              Pull request description
            </summary>

            <pre
              style={{
                whiteSpace: 'pre-wrap'
              }}
            >
              {pr.description}
            </pre>
          </details>
        )}
      </div>
    ))}

    <details>
      <summary>
        Issue-level collection details
      </summary>

      {development.issueCollections.map(item => (
        <div key={item.issueKey}>
          <strong>{item.issueKey}</strong>

          <p>
            Status: {item.status}
          </p>

          <p>
            Pull requests: {
              item.pullRequestCount ??
              'Unavailable'
            }
          </p>

          {item.error && (
            <p>{item.error}</p>
          )}
        </div>
      ))}
    </details>
  </section>
)}

{operational && (
  <section>

    <h3>Operational Incident Context</h3>

    <p>
      Collection: {operational.status}
    </p>

    <p>
      Incidents discovered: {
        operational.statistics.incidents
      }
    </p>

    <p>
      Resolved incidents: {
        operational.statistics.resolved
      }
    </p>

    <p>
      Unresolved incidents: {
        operational.statistics.unresolved
      }
    </p>

    <p>
      Explicitly linked incidents: {
        operational.statistics.explicitlyLinked
      }
    </p>

    <h4>Affected Services</h4>

<p>
  Unique services discovered: {
    operational.statistics.services
  }
</p>

<p>
  Services with metadata: {
    operational.statistics.hydratedServices
  }
</p>

<p>
  Services without metadata: {
    operational.statistics.unhydratedServices
  }
</p>

<p>
  Tier 1 services: {
    operational.statistics.criticalServices
  }
</p>

<p>
  Incidents with service references: {
    operational.statistics
      .incidentsWithAffectedServices
  }
</p>

{(operational.services || []).map(service => (
  <div
    key={service.id}
    style={{
      border: '1px solid #DFE1E6',
      borderRadius: 8,
      padding: 12,
      marginBottom: 12
    }}
  >
    <strong>
      {service.name ||
        `Service ${service.id
          .split('/')
          .pop()
          .slice(0, 8)}`}
    </strong>

    <p>
      Metadata: {service.metadataStatus}
    </p>

    <p>
  Criticality: {
    service.tier != null
      ? `Tier ${service.tier}`
      : 'Unknown'
  }
</p>

<p>
  Service type: {
    service.serviceType || 'Unknown'
  }
</p>

{service.description && (
  <p>{service.description}</p>
)}

<p>
  Owner: {
    service.owner?.name ||
    service.owner?.displayName ||
    (typeof service.owner === 'string'
      ? service.owner
      : 'Unavailable')
  }
</p>

{service.metadataError && (
  <p>
    Metadata error: {service.metadataError}
  </p>
)}

    <p>
      Associated incidents: {
        service.affectedIncidentKeys.join(', ')
      }
    </p>

    <details>
      <summary>Service identifier</summary>

      <p style={{ overflowWrap: 'anywhere' }}>
        {service.id}
      </p>
    </details>
  </div>
))}

    {operational.incidents.map(incident => (
      <div
        key={incident.id}
        style={{
          border: '1px solid #DFE1E6',
          borderRadius: 8,
          padding: 12,
          marginBottom: 12
        }}
      >
        <strong>
          {incident.key} — {incident.summary}
        </strong>

        <p>
          Status: {
            incident.status || 'Unknown'
          }
        </p>

        <p>
          Priority: {
            incident.priority || 'Unknown'
          }
        </p>

        <p>
          Resolution: {
            incident.resolution || 'Unresolved'
          }
        </p>

        <p>
          Linked engineering context: {
            incident.linkedIssues.join(', ') ||
            'No explicit links'
          }
        </p>

        <p>
          Discovery: {
            incident.discovery.relationship
          }
        </p>

        <p>
          Resolved at: {
            incident.resolvedAt ||
            'Not available'
          }
        </p>

        <details>
          <summary>
            Incident description and mitigation evidence
          </summary>

          <pre
            style={{
              whiteSpace: 'pre-wrap'
            }}
          >
            {incident.description}
          </pre>
        </details>

        

        <details>
          <summary>
            Affected service references
          </summary>

          <pre
            style={{
              whiteSpace: 'pre-wrap'
            }}
          >
            {JSON.stringify(
              incident.affectedServices,
              null,
              2
            )}
          </pre>
        </details>

      </div>

      
    ))}

    {operational.serviceDependencies && (
  <section>

    <h3>Infrastructure Dependencies</h3>

    <p>
      Collection: {
        operational.serviceDependencies.status
      }
    </p>

    <p>
      Registry objects: {
        operational.serviceDependencies
          .statistics.registryObjects
      }
    </p>

    <p>
      Matched services: {
        operational.serviceDependencies
          .statistics.matchedServices
      }
    </p>

    <p>
      Service dependencies: {
        operational.serviceDependencies
          .statistics.dependencies
      }
    </p>

    {operational.serviceDependencies
      .relationships.map(dependency => (

        <div key={dependency.id}>

          <h4>
            {dependency.sourceName}
            {' → '}
            {dependency.targetName}
          </h4>

          <p>Relationship: Depends on</p>

          <p>Source: Assets Software Registry</p>

          <p>
            Assets objects: {
              dependency.evidence.sourceObjectKey
            }
            {' → '}
            {dependency.evidence.targetObjectKey}
          </p>

          <details>

            <summary>
              Dependency evidence
            </summary>

            <pre>
              {JSON.stringify(
                dependency.evidence,
                null,
                2
              )}
            </pre>

          </details>

        </div>
      ))}

    {operational.serviceDependencies
      .warnings.map((warning, index) => (
        <p key={index}>{warning}</p>
      ))}

  </section>
)}

  </section>
)}



          <section style={sectionStyle}>
            <h3>Source Availability</h3>

            {Object.entries(snapshot.sources).map(([source, info]) => (
              <p key={source}>
                <strong>{source}: </strong>
                {info.status.replaceAll("_", " ")}
              </p>
            ))}
          </section>

          {snapshot.warnings.length > 0 && (
            <section style={sectionStyle}>
              <h3>Collection Warnings</h3>

              {snapshot.warnings.map((warning, index) => (
                <p key={index}>
                  {warning.source}: {warning.message || warning.field}
                </p>
              ))}
            </section>
          )}

          {/* <details style={sectionStyle}>
            <summary>Raw Context Snapshot</summary>

            <pre style={{
              overflowX: 'auto',
              fontSize: '12px'
            }}>
              {JSON.stringify(snapshot, null, 2)}
            </pre>
          </details> */}
        </>
      )}
    </main>
  );
}

export default App;
