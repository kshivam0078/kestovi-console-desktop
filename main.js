// Kestovi Console for Windows (Kestovi team only). Separate from the Kriyon desktop app.
//  - Opens the Kestovi Console page in its own window; only Google pages open inside.
//  - Screenshots and screen recording show a blank window (content protection).
//  - Windows Hello sign-in: the server's device key is stored encrypted for this Windows user
//    (Electron safeStorage / DPAPI) and only opened after a Windows Hello check.
//  - Locks after 3 minutes idle; unlock with Windows Hello.
//  - Updates download in the background and install when the app closes.
const { app, BrowserWindow, WebContentsView, Tray, Menu, shell, nativeImage, ipcMain, powerMonitor, Notification, dialog, safeStorage, net } = require('electron');
const path = require('path');
const fs = require('fs');
const crypto = require('crypto');
const hello = require('./hello.js');

const CONSOLE_URL = 'https://script.google.com/macros/s/AKfycbzL9cLWjqy1c_5x0qpvYX6OyHv-jHnb6BzSd85osGm24qamFb72-tC0PJwcWXURy9Wu/exec?page=console';
const IDLE_LOCK_SEC = 180;

if (process.env.KC_SELFTEST) { try { app.setPath('userData', path.join(process.env.KC_SELFTEST, 'ud')); } catch (e) {} }
if (!app.requestSingleInstanceLock()) { app.quit(); }

let win = null, lockView = null, tray = null, locked = false, quitting = false;
const START_HIDDEN = process.argv.includes('--hidden');
let helloOk = false, bioPendingKey = '', bioLoginState = '', bioSaveState = '';

function assetPath(f) { return app.isPackaged ? path.join(process.resourcesPath, 'assets', f) : path.join(__dirname, 'assets', f); }
function dataFile(f) { return path.join(app.getPath('userData'), f); }
function readJson(f) { try { return JSON.parse(fs.readFileSync(dataFile(f), 'utf8')); } catch (e) { return {}; } }
function writeJson(f, o) { try { fs.writeFileSync(dataFile(f), JSON.stringify(o)); } catch (e) {} }

function deviceId() {
  const s = readJson('device.json');
  if (s.id && /^kca_[a-z0-9]{20,40}$/.test(s.id)) return s.id;
  const id = 'kca_' + crypto.randomUUID().replace(/-/g, '');
  writeJson('device.json', { id });
  return id;
}

/* ---------- fingerprint / Windows Hello key store ---------- */
function bioHasKey() { try { return fs.existsSync(dataFile('bio.dat')); } catch (e) { return false; } }
function bioClear() { try { fs.unlinkSync(dataFile('bio.dat')); } catch (e) {} writeJson('bio.json', {}); bioPendingKey = ''; }
async function bioSave(key, label) {
  bioSaveState = 'pending';
  try {
    if (!safeStorage.isEncryptionAvailable()) throw new Error('no encryption');
    const ok = await hello.verify('Register Windows Hello for Kestovi Console');
    if (!ok) { bioSaveState = 'fail'; return; }
    fs.writeFileSync(dataFile('bio.dat'), safeStorage.encryptString(String(key)));
    writeJson('bio.json', { label: String(label || '').slice(0, 40) });
    bioSaveState = 'ok';
  } catch (e) { bioClear(); bioSaveState = 'fail'; }
}
async function bioLogin(msg) {
  bioLoginState = 'pending'; bioPendingKey = '';
  try {
    if (!bioHasKey()) { bioLoginState = 'gone'; return; }
    const ok = await hello.verify(msg || 'Sign in to Kestovi Console');
    if (!ok) { bioLoginState = 'fail'; return; }
    bioPendingKey = safeStorage.decryptString(fs.readFileSync(dataFile('bio.dat')));
    bioLoginState = bioPendingKey ? 'ok' : 'fail';
  } catch (e) { bioClear(); bioLoginState = 'gone'; }
}

// Calls from the Console page (preload). Only answered for the Console window.
function fromConsole(e) { return win && !win.isDestroyed() && e.sender === win.webContents; }
ipcMain.on('kc-sync', (e, fn, a, b) => {
  if (!fromConsole(e)) { e.returnValue = null; return; }
  switch (fn) {
    case 'deviceId': e.returnValue = deviceId(); break;
    case 'takeView': { const v = pendingView; pendingView = ''; e.returnValue = v; break; }
    case 'appVersion': e.returnValue = app.getVersion(); break;
    case 'kind': e.returnValue = 'desktop'; break;
    case 'bioHasKey': e.returnValue = bioHasKey(); break;
    case 'bioCanEnroll': e.returnValue = helloOk && safeStorage.isEncryptionAvailable(); break;
    case 'bioLabel': e.returnValue = String(readJson('bio.json').label || ''); break;
    case 'bioLoginState': e.returnValue = bioLoginState; break;
    case 'bioSaveState': e.returnValue = bioSaveState; break;
    case 'bioTakeKey': { const k = bioPendingKey; bioPendingKey = ''; e.returnValue = k; break; }
    case 'bioLogin': bioLogin(); e.returnValue = true; break;
    case 'bioConfirm': bioLogin('Kestovi Console: confirm it is you. ' + String(a || '').replace(/[\r\n\t]+/g, ' ').trim().slice(0, 80)); e.returnValue = true; break;
    case 'bioSave':
      if (typeof a === 'string' && a.indexOf('|') > 0 && a.length <= 300) bioSave(a, typeof b === 'string' ? b : '');
      e.returnValue = true; break;
    case 'bioClear': bioClear(); e.returnValue = true; break;
    case 'alertHas': e.returnValue = !!alertKey(); break;
    case 'alertSave': alertSaveKey(String(a || '')); e.returnValue = true; break;
    default: e.returnValue = null;
  }
});

/* ---------- window ---------- */
function allowedInside(u) {
  try {
    const x = new URL(u);
    if (x.protocol !== 'https:') return false;
    const h = x.hostname.toLowerCase();
    return h === 'script.google.com' || h.endsWith('.googleusercontent.com') || h === 'accounts.google.com';
  } catch (e) { return false; }
}

function createWindow() {
  win = new BrowserWindow({
    width: 1280, height: 820, minWidth: 900, minHeight: 600,
    title: 'Kestovi Console', backgroundColor: '#070a1c', autoHideMenuBar: true, show: false,
    icon: assetPath('icon.ico'),
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true, sandbox: true, nodeIntegration: false,
      nodeIntegrationInSubFrames: true, spellcheck: false
    }
  });
  win.setContentProtection(true);
  win.removeMenu();
  const ua = win.webContents.getUserAgent().replace(/\s*Electron\/[^\s]+/, '');
  win.webContents.setUserAgent(ua + ' KestoviConsoleApp/' + app.getVersion() + ' (Desktop)');
  win.webContents.setWindowOpenHandler(({ url }) => { if (!allowedInside(url)) shell.openExternal(url); return { action: 'deny' }; });
  win.webContents.on('will-navigate', (ev, url) => { if (!allowedInside(url)) { ev.preventDefault(); shell.openExternal(url); } });
  // Hide Google's "created by a Google Apps Script user" banner in the outer page (same as the phone apps).
  win.webContents.on('did-finish-load', () => {
    win.webContents.executeJavaScript(`(function(){function h(){var c=document.querySelectorAll('div,section');for(var i=0;i<c.length;i++){var el=c[i];if(el.children.length>4)continue;if((el.textContent||'').indexOf('created by a Google Apps Script user')!==-1){el.style.display='none';return true;}}return false;}if(h())return;var n=0,iv=setInterval(function(){n++;if(h()||n>20)clearInterval(iv);},500);})();`).catch(() => {});
  });
  win.once('ready-to-show', () => { if (!START_HIDDEN) win.show(); });
  // Closing the window keeps the app running in the tray (and locks it). Quit from the tray menu.
  win.on('close', (ev) => {
    if (quitting) return;
    ev.preventDefault();
    win.hide();
    lockNow();
    const st = readJson('prefs.json');
    if (!st.trayTold) {
      writeJson('prefs.json', Object.assign(st, { trayTold: true }));
      try { new Notification({ title: 'Kestovi Console is still running', body: 'It stays in the tray for updates. Right-click the tray icon and choose Quit to close it.', icon: assetPath('icon.ico') }).show(); } catch (e) {}
    }
  });
  win.on('resize', layoutLock);
  win.loadURL(CONSOLE_URL);
}

/* ---------- idle lock ---------- */
function layoutLock() { if (lockView && win) { const b = win.getContentBounds(); lockView.setBounds({ x: 0, y: 0, width: b.width, height: b.height }); } }
function lockNow() {
  if (locked || !win || win.isDestroyed()) return;
  locked = true;
  lockView = new WebContentsView({ webPreferences: { preload: path.join(__dirname, 'preload.js'), contextIsolation: true, sandbox: true } });
  win.contentView.addChildView(lockView);
  layoutLock();
  lockView.webContents.loadFile(path.join(__dirname, 'lock.html'), { query: { hello: helloOk ? '1' : '0' } });
}
async function unlock() {
  if (!locked) return;
  if (helloOk) { const ok = await hello.verify('Unlock Kestovi Console'); if (!ok) return; }
  else { win.webContents.loadURL(CONSOLE_URL); }
  try { win.contentView.removeChildView(lockView); lockView.webContents.close(); } catch (e) {}
  lockView = null; locked = false;
  if (win) win.focus();
}
ipcMain.on('kc-unlock', (e) => { if (lockView && e.sender === lockView.webContents) unlock(); });

/* ---------- live alerts ---------- */
// The Console gives this PC its own alert key once signed in. Every minute the app asks
// for new alerts and shows them as Windows notifications, even when the window is closed.
let alertUnread = 0, alertBusy = false;
function alertKey() {
  try { if (!fs.existsSync(dataFile('alert.dat')) || !safeStorage.isEncryptionAvailable()) return ''; return safeStorage.decryptString(fs.readFileSync(dataFile('alert.dat'))); } catch (e) { return ''; }
}
function alertSaveKey(k) {
  if (!/^[a-f0-9]{96}$/.test(k) || !safeStorage.isEncryptionAvailable()) return;
  try { fs.writeFileSync(dataFile('alert.dat'), safeStorage.encryptString(k)); const st = readJson('alerts.json'); st.last = 0; writeJson('alerts.json', st); } catch (e) {}
  pollAlerts();
}
function alertTray() {
  if (!tray) return;
  try {
    const icon = nativeImage.createFromPath(assetPath(alertUnread ? 'tray-alert.png' : 'icon.ico'));
    if (!icon.isEmpty()) tray.setImage(alertUnread ? icon.resize({ width: 16, height: 16 }) : icon);
    tray.setToolTip(alertUnread ? 'Kestovi Console · ' + alertUnread + ' new alert' + (alertUnread > 1 ? 's' : '') : 'Kestovi Console');
  } catch (e) {}
}
function alertSeen() { if (alertUnread) { alertUnread = 0; alertTray(); } }
let pendingView = '';
const KC_VIEWS = ['health', 'erreport', 'overview', 'tenants', 'subreq', 'security', 'settings', 'releases'];
function alertView(a) {
  const sid = String(a.sid || '');
  if (a.kind === 'dev' && /^[A-Za-z0-9_-]{6,80}$/.test(sid)) return 'security|so|' + sid;
  return KC_VIEWS.indexOf(String(a.view || '')) >= 0 ? String(a.view) : '';
}
async function pollAlerts() {
  const k = alertKey(); if (!k || alertBusy) return; alertBusy = true;
  try {
    const st = readJson('alerts.json'), since = Number(st.last) || 0;
    const base = CONSOLE_URL.split('?')[0];
    const r = await net.fetch(base + '?api=consoleAlerts&k=' + encodeURIComponent(k) + '&since=' + since);
    const j = JSON.parse(await r.text());
    if (!j.ok) { if (j.revoked) { try { fs.unlinkSync(dataFile('alert.dat')); } catch (e) {} } return; }
    if (!since) { st.last = Number(j.last) || 0; writeJson('alerts.json', st); return; }
    const muted = Date.now() < (Number(st.muteUntil) || 0);
    let max = since;
    (j.alerts || []).slice().reverse().forEach((a) => {
      if (a.id > max) max = a.id;
      if (muted && a.level !== 'critical') return;
      const silent = a.level === 'info' || (j.quiet && a.level !== 'critical');
      try {
        const n = new Notification({ title: a.title, body: a.body, icon: assetPath('icon.ico'), silent, urgency: a.level === 'critical' ? 'critical' : 'normal', timeoutType: a.level === 'critical' ? 'never' : 'default' });
        n.on('click', () => { pendingView = alertView(a); if (win) { win.show(); win.focus(); } alertSeen(); });
        n.show();
      } catch (e) {}
      if (!win || !win.isVisible() || !win.isFocused()) alertUnread++;
    });
    st.last = (j.alerts && j.alerts.length) ? max : (Number(j.last) || since); writeJson('alerts.json', st);
    alertTray();
  } catch (e) {} finally { alertBusy = false; }
}
function muteAlerts() { const st = readJson('alerts.json'); st.muteUntil = Date.now() + 3600000; writeJson('alerts.json', st); }

/* ---------- tray ---------- */
function createTray() {
  const icon = nativeImage.createFromPath(assetPath('icon.ico'));
  tray = new Tray(icon.isEmpty() ? nativeImage.createEmpty() : icon);
  tray.setToolTip('Kestovi Console');
  tray.setContextMenu(Menu.buildFromTemplate([
    { label: 'Kestovi Console ' + app.getVersion(), enabled: false },
    { label: 'Open Kestovi Console', click: () => { if (win) { win.show(); win.focus(); } } },
    { label: 'Check for updates', click: () => checkUpdates(true) },
    { label: 'Lock now', click: () => lockNow() },
    { label: 'Mute alerts for 1 hour', click: () => muteAlerts() },
    { label: 'Start with Windows', type: 'checkbox', checked: autoStartOn(), click: (mi) => setAutoStart(mi.checked) },
    { type: 'separator' },
    { label: 'Quit', click: () => { quitting = true; app.quit(); } }
  ]));
  tray.on('click', () => { if (win) { win.show(); win.focus(); } alertSeen(); });
}

/* ---------- updates ---------- */
let autoUpdater = null;
function setupUpdates() {
  if (!app.isPackaged) return;
  try { autoUpdater = require('electron-updater').autoUpdater; } catch (e) { return; }
  autoUpdater.autoDownload = true;
  autoUpdater.autoInstallOnAppQuit = true;
  autoUpdater.on('update-downloaded', (info) => {
    try {
      const n = new Notification({ title: 'Update ready: v' + info.version, body: 'It installs when you close the app. Click to restart now.', icon: assetPath('icon.ico') });
      n.on('click', async () => {
        const r = await dialog.showMessageBox(win, { type: 'info', buttons: ['Restart now', 'Later'], defaultId: 0, cancelId: 1, title: 'Kestovi Console', message: 'Update ready: v' + info.version, detail: 'Restart now to finish the update, or it installs when you close the app.' });
        if (r.response === 0) { quitting = true; autoUpdater.quitAndInstall(false, true); }
      });
      n.show();
    } catch (e) {}
  });
  checkUpdates(false);
  setInterval(() => checkUpdates(false), 30 * 60 * 1000);
}
function checkUpdates(manual) {
  if (!autoUpdater) { if (manual) dialog.showMessageBox(win, { message: 'Updates are checked automatically in the installed app.' }); return; }
  autoUpdater.checkForUpdates().then((r) => {
    if (manual && (!r || !r.updateInfo || r.updateInfo.version === app.getVersion())) dialog.showMessageBox(win, { message: 'Kestovi Console is up to date.' });
  }).catch(() => { if (manual) dialog.showMessageBox(win, { message: 'Could not check for updates. Please try again later.' }); });
}

/* ---------- start with Windows ---------- */
function autoStartOn() { const p = readJson('prefs.json'); return p.autoStart !== false; }
function setAutoStart(on) {
  writeJson('prefs.json', Object.assign(readJson('prefs.json'), { autoStart: !!on }));
  if (!app.isPackaged) return;
  try { app.setLoginItemSettings({ openAtLogin: !!on, args: ['--hidden'] }); } catch (e) {}
}

/* ---------- start ---------- */
app.on('second-instance', () => { if (win) { if (win.isMinimized()) win.restore(); win.show(); win.focus(); } });
app.on('before-quit', () => { quitting = true; });
app.whenReady().then(async () => {
  app.setAppUserModelId('com.kestovi.console.desktop');
  createWindow();
  setAutoStart(autoStartOn());
  createTray();
  hello.available().then((ok) => { helloOk = ok; });
  setInterval(() => { try { if (!locked && powerMonitor.getSystemIdleTime() >= IDLE_LOCK_SEC) lockNow(); } catch (e) {} }, 15000);
  powerMonitor.on('lock-screen', () => lockNow());
  setupUpdates();
  try { win.on('focus', alertSeen); } catch (e) {}
  setTimeout(pollAlerts, 8000);
  setInterval(pollAlerts, 60 * 1000);
});
app.on('window-all-closed', () => { /* keep running in the tray */ });

// Self-test (developer only): KC_SELFTEST=<folder> saves a screenshot and checks the bridge in every frame, then quits.
if (process.env.KC_SELFTEST) {
  app.whenReady().then(() => setTimeout(async () => {
    const out = [];
    try {
      for (const f of win.webContents.mainFrame.framesInSubtree) {
        let t = '?'; try { t = await f.executeJavaScript('typeof window.KestoviApp + "|" + (window.KestoviApp ? window.KestoviApp.kind() + "," + window.KestoviApp.deviceId().slice(0,8) + "," + window.KestoviApp.bioCanEnroll() : "") + "|" + !!document.getElementById("kcBioBox")'); } catch (e) { t = 'err ' + e.message; }
        out.push(f.url.slice(0, 70) + ' => ' + t);
      }
      const img = await win.webContents.capturePage();
      fs.writeFileSync(path.join(process.env.KC_SELFTEST, 'shot.png'), img.toPNG());
    } catch (e) { out.push('ERR ' + e.message); }
    fs.writeFileSync(path.join(process.env.KC_SELFTEST, 'frames.txt'), out.join('\n'));
    app.quit();
  }, 20000));
}
