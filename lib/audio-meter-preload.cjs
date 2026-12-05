const { contextBridge, ipcRenderer } = require('electron');
contextBridge.exposeInMainWorld('songMeter', {
  frame:data => ipcRenderer.send('song-meter-frame', data),
  ended:() => ipcRenderer.send('song-meter-ended'),
  devices:list => ipcRenderer.send('song-meter-devices', list),
  status:info => ipcRenderer.send('song-meter-status', info)
});
