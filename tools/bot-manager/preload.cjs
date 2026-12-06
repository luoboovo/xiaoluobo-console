const { contextBridge, ipcRenderer } = require('electron');

const call = channel => (...args) => ipcRenderer.invoke(channel, ...args);
contextBridge.exposeInMainWorld('manager', {
  state: call('state'), add: call('add'), rename: call('rename'), start: call('start'), stop: call('stop'), restart: call('restart'),
  open: call('open'), startAll: call('start-all'), stopAll: call('stop-all'), logs: call('logs'), remove: call('remove'), autostart: call('autostart'),
  onState: fn => ipcRenderer.on('state', (_event, state) => fn(state)),
});
