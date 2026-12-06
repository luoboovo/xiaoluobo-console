const { contextBridge, ipcRenderer } = require('electron');

const call = channel => (...args) => ipcRenderer.invoke(channel, ...args);
contextBridge.exposeInMainWorld('licenseTool', {
  state: call('state'),
  importKey: call('import-key'),
  clearKey: call('clear-key'),
  issue: call('issue'),
  copy: call('copy'),
  setRevoked: call('set-revoked'),
  deleteRecord: call('delete-record'),
  onlinePolicy: call('online-policy'),
  refreshFeatures: call('refresh-features'),
  saveDraft: call('save-draft'),
  saveCredentials: call('save-credentials'),
  clearCredentials: call('clear-credentials'),
  publish: call('publish'),
  exportList: call('export'),
  importList: call('import'),
  makeBatch: call('make-batch'),
  batchDisable: call('batch-disable'),
  batchReset: call('batch-reset'),
  batchExport: call('batch-export'),
  saveRedeemUrl: call('save-redeem-url'),
  checkCode: call('check-code'),
  sync: call('sync'),
});
