// CrewDocket desktop: the live app (app.crewdocket.com) in its own window,
// with its own icon in the taskbar and Start menu. Always current — it loads
// the same app the phones use, so there is nothing to update here.
const { app, BrowserWindow, shell, Menu } = require('electron');
const path = require('path');

const APP_URL = 'https://app.crewdocket.com/';
// Sign-in popups (Google, Firebase auth) stay in-app; everything else opens in the normal browser.
const IN_APP = [/^https:\/\/app\.crewdocket\.com\//, /^https:\/\/crewdocket\.firebaseapp\.com\//, /^https:\/\/accounts\.google\.com\//, /^https:\/\/[a-z0-9.-]*\.google\.com\/(signin|o\/oauth2|ServiceLogin)/];
// Google refuses sign-in from "embedded" browsers; present as the Chrome this is.
const UA = `Mozilla/5.0 (${process.platform === 'darwin' ? 'Macintosh; Intel Mac OS X 10_15_7' : 'Windows NT 10.0; Win64; x64'}) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/${process.versions.chrome} Safari/537.36`;

if (!app.requestSingleInstanceLock()) app.quit();

let win;
function create() {
  win = new BrowserWindow({
    width: 1360, height: 900, minWidth: 380, minHeight: 600,
    title: 'CrewDocket', icon: path.join(__dirname, 'build', 'icon.png'),
    backgroundColor: '#0b0f14', autoHideMenuBar: true,
    webPreferences: { preload: path.join(__dirname, 'preload.js'), contextIsolation: true, sandbox: true, spellcheck: true }
  });
  win.webContents.setUserAgent(UA);
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (IN_APP.some((r) => r.test(url))) return { action: 'allow', overrideBrowserWindowOptions: { width: 520, height: 720, autoHideMenuBar: true, webPreferences: { sandbox: true } } };
    shell.openExternal(url);
    return { action: 'deny' };
  });
  win.webContents.on('did-create-window', (child) => child.webContents.setUserAgent(UA));
  win.webContents.on('will-navigate', (e, url) => {
    if (!IN_APP.some((r) => r.test(url))) { e.preventDefault(); shell.openExternal(url); }
  });
  // Mic for "Tell CrewDocket", notifications; nothing else.
  win.webContents.session.setPermissionRequestHandler((_wc, perm, cb) => cb(['media', 'notifications', 'clipboard-read', 'clipboard-sanitized-write'].includes(perm)));
  win.loadURL(APP_URL);
}

app.on('second-instance', () => { if (win) { if (win.isMinimized()) win.restore(); win.focus(); } });
app.whenReady().then(() => {
  Menu.setApplicationMenu(Menu.buildFromTemplate([
    ...(process.platform === 'darwin' ? [{ role: 'appMenu' }] : []),
    { role: 'editMenu' },
    { label: 'View', submenu: [{ role: 'reload' }, { role: 'forceReload' }, { type: 'separator' }, { role: 'resetZoom' }, { role: 'zoomIn' }, { role: 'zoomOut' }, { type: 'separator' }, { role: 'togglefullscreen' }] },
    { role: 'windowMenu' }
  ]));
  create();
  app.on('activate', () => { if (BrowserWindow.getAllWindows().length === 0) create(); });
});
app.on('window-all-closed', () => { if (process.platform !== 'darwin') app.quit(); });
