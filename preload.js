// Gives the Console page the same "KestoviApp" bridge the Android Console app has.
// Runs in every frame, but only exposes the bridge on Google Apps Script pages.
const { contextBridge, ipcRenderer } = require('electron');

const h = String(location.hostname || '').toLowerCase();
const isConsole = location.protocol === 'https:' && (h === 'script.google.com' || h.endsWith('.googleusercontent.com'));
const call = (fn, a, b) => ipcRenderer.sendSync('kc-sync', fn, a, b);

if (isConsole) {
  contextBridge.exposeInMainWorld('KestoviApp', {
    deviceId: () => call('deviceId'),
    appVersion: () => call('appVersion'),
    kind: () => call('kind'),
    isApp: () => true,
    bioHasKey: () => !!call('bioHasKey'),
    bioCanEnroll: () => !!call('bioCanEnroll'),
    bioLabel: () => String(call('bioLabel') || ''),
    bioLogin: () => { call('bioLogin'); },
    bioConfirm: (what) => { call('bioConfirm', String(what || '')); },
    bioLoginState: () => String(call('bioLoginState') || ''),
    bioTakeKey: () => String(call('bioTakeKey') || ''),
    bioSave: (key, label) => { call('bioSave', String(key || ''), String(label || '')); },
    bioSaveState: () => String(call('bioSaveState') || ''),
    bioClear: () => { call('bioClear'); },
    alertHas: () => !!call('alertHas'),
    alertSave: (key) => { call('alertSave', String(key || '')); },
    takeView: () => String(call('takeView') || '')
  });
} else if (location.protocol === 'file:') {
  contextBridge.exposeInMainWorld('KestoviLock', { unlock: () => ipcRenderer.send('kc-unlock') });
}
