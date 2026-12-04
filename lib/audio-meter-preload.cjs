const { contextBridge, ipcRenderer } = require('electron');
contextBridge.exposeInMainWorld('songMeter', {
  frame:data => ipcRenderer.send('song-meter-frame', data),
  ended:() => ipcRenderer.send('song-meter-ended')
});
