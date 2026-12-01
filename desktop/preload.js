// Tells the web app it is running in the desktop shell (it can hide "install the app" hints).
const { contextBridge } = require('electron');
contextBridge.exposeInMainWorld('crewdocketDesktop', { platform: process.platform, version: '1.0.0' });
