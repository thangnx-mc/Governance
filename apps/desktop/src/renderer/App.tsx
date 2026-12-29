import { useEffect, useState } from 'react';
import type { AppStateResponse, PingCoreResponse } from '../shared/ipc-schema.ts';

export function App() {
  const [appState, setAppState] = useState<AppStateResponse | null>(null);
  const [pingResult, setPingResult] = useState<PingCoreResponse | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    async function boot() {
      try {
        const state = await window.governance.getAppState();
        const ping = await window.governance.pingCore({ nonce: 'boot' });
        if (!active) return;
        setAppState(state);
        if (ping.ok) {
          setPingResult(ping);
        } else {
          setError(`${ping.code}: ${ping.message}`);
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
        gridTemplateColumns: '260px 1fr',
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
        }}
      >
        <div style={{ fontWeight: 700, fontSize: '18px' }}>Governance</div>
        <div data-testid="projects-root-status" style={{ fontSize: '12px', color: '#94a3b8' }}>
          Projects Root: {appState?.projectsRootDir ?? 'Not selected'}
        </div>
        <div data-testid="data-dir-status" style={{ fontSize: '12px', color: '#94a3b8' }}>
          App DataDir: {appState?.dataDir ?? 'Loading...'}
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
