// CommonJS on purpose: an ESM preload would require sandbox:false, which is not a
// trade worth making for this app.
const { contextBridge, ipcRenderer } = require('electron');

const CH = {
  STATE: 'pomo:state',
  ALERT: 'pomo:alert',
  CMD: 'pomo:cmd',
};

contextBridge.exposeInMainWorld('pomo', {
  onState: (fn) => {
    const handler = (_e, state) => fn(state);
    ipcRenderer.on(CH.STATE, handler);
    return () => ipcRenderer.off(CH.STATE, handler);
  },
  onAlert: (fn) => {
    const handler = (_e, payload) => fn(payload);
    ipcRenderer.on(CH.ALERT, handler);
    return () => ipcRenderer.off(CH.ALERT, handler);
  },
  send: (type, payload) => ipcRenderer.send(CH.CMD, { type, payload }),
});
