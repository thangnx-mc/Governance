'use strict';

const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('governance', {
  getAppState: () => ipcRenderer.invoke('gov:get-app-state'),
  pingCore: (req) => ipcRenderer.invoke('gov:ping-core', req),
  setProjectsRoot: (req) => ipcRenderer.invoke('gov:set-projects-root', req),
  getWorkspaceTree: () => ipcRenderer.invoke('gov:get-workspace-tree'),
  createRootSession: (req) => ipcRenderer.invoke('gov:create-root-session', req),
  createNestedSession: (req) => ipcRenderer.invoke('gov:create-nested-session', req),
  forkSession: (req) => ipcRenderer.invoke('gov:fork-session', req),
  archiveSession: (req) => ipcRenderer.invoke('gov:archive-session', req),
  renameSession: (req) => ipcRenderer.invoke('gov:rename-session', req),
  pinSession: (req) => ipcRenderer.invoke('gov:pin-session', req),
  deleteSession: (req) => ipcRenderer.invoke('gov:delete-session', req),
  getSettings: () => ipcRenderer.invoke('gov:get-settings'),
  updateGlobalSettings: (req) => ipcRenderer.invoke('gov:update-global-settings', req),
  saveProviderSecret: (req) => ipcRenderer.invoke('gov:save-provider-secret', req),
  getProjectPolicy: (req) => ipcRenderer.invoke('gov:get-project-policy', req),
  updateProjectPolicy: (req) => ipcRenderer.invoke('gov:update-project-policy', req),
  setSessionPermissionMode: (req) => ipcRenderer.invoke('gov:set-session-permission-mode', req),
  resetSessionPermissionMode: (req) => ipcRenderer.invoke('gov:reset-session-permission-mode', req),
  getSessionMessages: (req) => ipcRenderer.invoke('gov:get-session-messages', req),
  sendChatMessage: (req) => ipcRenderer.invoke('gov:send-chat-message', req),
  stopChatTurn: (req) => ipcRenderer.invoke('gov:stop-chat-turn', req),
  listRegisteredProviders: () => ipcRenderer.invoke('gov:list-registered-providers'),
  onChatStreamEvent: (cb) => {
    const listener = (_event, payload) => cb(payload);
    ipcRenderer.on('gov:chat-stream-event', listener);
    return () => ipcRenderer.removeListener('gov:chat-stream-event', listener);
  },
  listProjectFiles: (req) => ipcRenderer.invoke('gov:list-project-files', req),
  readProjectFile: (req) => ipcRenderer.invoke('gov:read-project-file', req),
  getProjectDiff: (req) => ipcRenderer.invoke('gov:get-project-diff', req),
  gatewayRequestAction: (req) => ipcRenderer.invoke('gov:gateway-request-action', req),
  gatewayListPendingApprovals: () => ipcRenderer.invoke('gov:gateway-list-pending-approvals'),
  gatewayDecideApproval: (req) => ipcRenderer.invoke('gov:gateway-decide-approval', req),
  gatewayActivateKillSwitch: (req) => ipcRenderer.invoke('gov:gateway-activate-kill-switch', req),
  gatewayResetKillSwitch: () => ipcRenderer.invoke('gov:gateway-reset-kill-switch'),
  gatewayGetStatus: () => ipcRenderer.invoke('gov:gateway-get-status'),
  terminalCreate: (req) => ipcRenderer.invoke('gov:terminal-create', req),
  terminalWrite: (req) => ipcRenderer.invoke('gov:terminal-write', req),
  terminalResize: (req) => ipcRenderer.invoke('gov:terminal-resize', req),
  terminalClose: (req) => ipcRenderer.invoke('gov:terminal-close', req),
  terminalList: () => ipcRenderer.invoke('gov:terminal-list'),
  onTerminalEvent: (cb) => {
    const listener = (_event, payload) => cb(payload);
    ipcRenderer.on('gov:terminal-event', listener);
    return () => ipcRenderer.removeListener('gov:terminal-event', listener);
  },
  orchestratorRunTask: (req) => ipcRenderer.invoke('gov:orchestrator-run-task', req),
  orchestratorListRuns: () => ipcRenderer.invoke('gov:orchestrator-list-runs'),
  orchestratorStop: (req) => ipcRenderer.invoke('gov:orchestrator-stop', req),
  worktreeApproveMerge: (req) => ipcRenderer.invoke('gov:worktree-approve-merge', req),
  onOrchestratorEvent: (cb) => {
    const listener = (_event, payload) => cb(payload);
    ipcRenderer.on('gov:orchestrator-event', listener);
    return () => ipcRenderer.removeListener('gov:orchestrator-event', listener);
  },
  eventBusQuery: (req) => ipcRenderer.invoke('gov:event-bus-query', req),
  onEventBusBatch: (cb) => {
    const listener = (_event, payload) => cb(payload);
    ipcRenderer.on('gov:event-bus-batch', listener);
    return () => ipcRenderer.removeListener('gov:event-bus-batch', listener);
  },
  pickProjectsRoot: () => ipcRenderer.invoke('gov:pick-projects-root'),
  projectSetMcpApproval: (req) => ipcRenderer.invoke('gov:project-set-mcp-approval', req),
  connectionGetStatus: () => ipcRenderer.invoke('gov:connection-get-status'),
  connectionStartMcp: (req) => ipcRenderer.invoke('gov:connection-start-mcp', req),
  connectionStopMcp: () => ipcRenderer.invoke('gov:connection-stop-mcp'),
  connectionStartTunnel: () => ipcRenderer.invoke('gov:connection-start-tunnel'),
  connectionStopTunnel: () => ipcRenderer.invoke('gov:connection-stop-tunnel'),
  connectionSetPublicUrl: (req) => ipcRenderer.invoke('gov:connection-set-public-url', req),
  connectionCreatePairingCode: () => ipcRenderer.invoke('gov:connection-create-pairing-code'),
  connectionRevokeClient: (req) => ipcRenderer.invoke('gov:connection-revoke-client', req),
  providerCheckHealth: (req) => ipcRenderer.invoke('gov:provider-check-health', req),
  providerListModels: (req) => ipcRenderer.invoke('gov:provider-list-models', req),
  usageGetSummary: () => ipcRenderer.invoke('gov:usage-get-summary'),
  sessionGetContextStatus: (req) => ipcRenderer.invoke('gov:session-get-context-status', req),
  sessionCompactHistory: (req) => ipcRenderer.invoke('gov:session-compact-history', req),
  extensionsPickSkillDir: () => ipcRenderer.invoke('gov:extensions-pick-skill-dir'),
  extensionsPreviewSkill: (req) => ipcRenderer.invoke('gov:extensions-preview-skill', req),
  extensionsInstallSkill: (req) => ipcRenderer.invoke('gov:extensions-install-skill', req),
  extensionsListSkills: () => ipcRenderer.invoke('gov:extensions-list-skills'),
  extensionsToggleSkill: (req) => ipcRenderer.invoke('gov:extensions-toggle-skill', req),
  extensionsRemoveSkill: (req) => ipcRenderer.invoke('gov:extensions-remove-skill', req),
  extensionsListMcpServers: () => ipcRenderer.invoke('gov:extensions-list-mcp-servers'),
  extensionsAddMcpServer: (req) => ipcRenderer.invoke('gov:extensions-add-mcp-server', req),
  extensionsRemoveMcpServer: (req) => ipcRenderer.invoke('gov:extensions-remove-mcp-server', req),
  extensionsDiscoverMcpTools: (req) => ipcRenderer.invoke('gov:extensions-discover-mcp-tools', req),
  extensionsSetToolPermission: (req) => ipcRenderer.invoke('gov:extensions-set-tool-permission', req),
  extensionsCallMcpTool: (req) => ipcRenderer.invoke('gov:extensions-call-mcp-tool', req),
  evidenceList: (req) => ipcRenderer.invoke('gov:evidence-list', req),
  openExternalUrl: (req) => ipcRenderer.invoke('gov:open-external-url', req),
});
