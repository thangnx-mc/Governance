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
  getSettings: () => ipcRenderer.invoke('gov:get-settings'),
  updateGlobalSettings: (req) => ipcRenderer.invoke('gov:update-global-settings', req),
  saveProviderSecret: (req) => ipcRenderer.invoke('gov:save-provider-secret', req),
  getProjectPolicy: (req) => ipcRenderer.invoke('gov:get-project-policy', req),
  updateProjectPolicy: (req) => ipcRenderer.invoke('gov:update-project-policy', req),
  setSessionPermissionMode: (req) => ipcRenderer.invoke('gov:set-session-permission-mode', req),
  resetSessionPermissionMode: (req) => ipcRenderer.invoke('gov:reset-session-permission-mode', req),
});
