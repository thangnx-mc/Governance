import { useCallback, useEffect, useState } from 'react';
import type {
  AppStateResponse,
  PingCoreResponse,
  ProjectRecord,
  SessionRecord,
} from '../shared/ipc-schema.ts';

export function App() {
  const [appState, setAppState] = useState<AppStateResponse | null>(null);
  const [pingResult, setPingResult] = useState<PingCoreResponse | null>(null);
  const [projects, setProjects] = useState<readonly ProjectRecord[]>([]);
  const [sessions, setSessions] = useState<readonly SessionRecord[]>([]);
  const [selectedSessionId, setSelectedSessionId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const refreshTree = useCallback(async () => {
    const tree = await window.governance.getWorkspaceTree();
    if (tree.ok) {
      setProjects(tree.projects);
      setSessions(tree.sessions);
    } else {
      setError(`${tree.code}: ${tree.message}`);
    }
  }, []);

  useEffect(() => {
    let active = true;
    async function boot() {
      try {
        const state = await window.governance.getAppState();
        const ping = await window.governance.pingCore({ nonce: 'boot' });
        const tree = await window.governance.getWorkspaceTree();
        if (!active) return;
        setAppState(state);
        if (ping.ok) {
          setPingResult(ping);
        } else {
          setError(`${ping.code}: ${ping.message}`);
        }
        if (tree.ok) {
          setProjects(tree.projects);
          setSessions(tree.sessions);
        }
      } catch (err) {
        if (active) {
          setError(err instanceof Error ? err.message : String(err));
        }
      }
    }
    void boot();
    return () => {
      active = false;
    };
  }, []);

  return (
    <div
      data-testid="workspace-shell"
      style={{
        display: 'grid',
        gridTemplateColumns: '300px 1fr',
        height: '100vh',
        fontFamily: 'system-ui, sans-serif',
        backgroundColor: '#0f172a',
        color: '#e2e8f0',
      }}
    >
      <aside
        style={{
          borderRight: '1px solid #1e293b',
          padding: '16px',
          display: 'flex',
          flexDirection: 'column',
          gap: '12px',
          overflowY: 'auto',
        }}
      >
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
          <span style={{ fontWeight: 700, fontSize: '18px' }}>Governance</span>
          <button
            type="button"
            data-testid="refresh-projects-btn"
            onClick={() => void refreshTree()}
            style={{
              fontSize: '11px',
              background: '#1e293b',
              color: '#cbd5e1',
              border: '1px solid #334155',
              borderRadius: '4px',
              padding: '4px 8px',
              cursor: 'pointer',
            }}
          >
            Refresh
          </button>
        </div>

        <div data-testid="projects-root-status" style={{ fontSize: '12px', color: '#94a3b8' }}>
          Projects Root: {appState?.projectsRootDir ?? 'Not selected'}
        </div>
        <div data-testid="data-dir-status" style={{ fontSize: '12px', color: '#94a3b8' }}>
          App DataDir: {appState?.dataDir ?? 'Loading...'}
        </div>

        <div style={{ borderTop: '1px solid #1e293b', paddingTop: '10px', display: 'flex', flexDirection: 'column', gap: '10px' }}>
          {projects.map((proj) => {
            const projSessions = sessions.filter((s) => s.projectId === proj.projectId);
            return (
              <div
                key={proj.projectId}
                data-testid={`project-branch-${proj.name}`}
                style={{
                  background: '#111827',
                  border: '1px solid #1e293b',
                  borderRadius: '6px',
                  padding: '8px',
                }}
              >
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', fontSize: '13px', fontWeight: 600 }}>
                  <span>{proj.name}</span>
                  <span style={{ fontSize: '10px', color: proj.mcpApproved ? '#4ade80' : '#fbbf24' }}>
                    {proj.mcpApproved ? 'MCP: Approved' : 'MCP: Unapproved'}
                  </span>
                </div>
                <div style={{ marginTop: '6px', display: 'flex', flexDirection: 'column', gap: '4px' }}>
                  {projSessions.map((sess) => (
                    <button
                      key={sess.sessionId}
                      type="button"
                      data-testid={`session-item-${sess.sessionId}`}
                      onClick={() => setSelectedSessionId(sess.sessionId)}
                      style={{
                        textAlign: 'left',
                        fontSize: '12px',
                        padding: '4px 6px',
                        marginLeft: sess.parentSessionId ? '12px' : '0px',
                        background: selectedSessionId === sess.sessionId ? '#1e293b' : 'transparent',
                        color: sess.archived ? '#64748b' : '#e2e8f0',
                        border: 'none',
                        borderRadius: '4px',
                        cursor: 'pointer',
                      }}
                    >
                      {sess.forkedFromSessionId ? '[Fork] ' : ''}
                      {sess.title}
                      {sess.archived ? ' (Archived)' : ''}
                    </button>
                  ))}
                </div>
              </div>
            );
          })}
        </div>
      </aside>

      <main style={{ display: 'flex', flexDirection: 'column', justifyContent: 'space-between', padding: '20px' }}>
        <section>
          <h1 style={{ margin: '0 0 8px 0', fontSize: '20px' }}>Workspace</h1>
          <p style={{ margin: 0, color: '#94a3b8', fontSize: '14px' }}>
            Local-first Governance workspace shell. Ready without login.
          </p>
          {error ? (
            <div data-testid="boot-error" style={{ color: '#f87171', marginTop: '12px' }}>
              {error}
            </div>
          ) : null}
        </section>

        <footer
          data-testid="core-sqlite-status"
          style={{
            borderTop: '1px solid #1e293b',
            paddingTop: '12px',
            fontSize: '12px',
            color: '#94a3b8',
          }}
        >
          Core UtilityProcess: {pingResult?.inUtilityProcess ? 'ONLINE' : 'STARTING'} | SQLite v
          {pingResult?.sqliteSchemaVersion ?? appState?.sqliteSchemaVersion ?? '?'}
        </footer>
      </main>
    </div>
  );
}
