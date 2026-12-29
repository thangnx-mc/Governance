'use strict';

const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('governance', {
  getAppState: () => ipcRenderer.invoke('gov:get-app-state'),
  pingCore: (req) => ipcRenderer.invoke('gov:ping-core', req),
  setProjectsRoot: (req) => ipcRenderer.invoke('gov:set-projects-root', req),
});
