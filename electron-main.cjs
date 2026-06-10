const { app, BrowserWindow } = require('electron');
const path = require('path');
const { fork } = require('child_process');

let mainWindow;
let serverProcess;

function startServer() {
  // We fork the production bundled server file 'dist/server.cjs'
  // When running inside Electron, we must enforce NODE_ENV=production so that
  // server serves pre-built static files out of 'dist/' directory instead of calling dev Vite.
  serverProcess = fork(path.join(__dirname, 'dist', 'server.cjs'), [], {
    env: { 
      ...process.env, 
      NODE_ENV: 'production' 
    }
  });

  serverProcess.on('message', (msg) => {
    console.log('[Express Backend Server msg]:', msg);
  });

  serverProcess.on('error', (err) => {
    console.error('[Express Backend Server err]:', err);
  });
}

function createWindow() {
  mainWindow = new BrowserWindow({
    width: 1400,
    height: 900,
    title: "ZOFA ERP",
    autoHideMenuBar: true, // Hides the top system menu for a clean client-only app aesthetic
    webPreferences: {
      nodeIntegration: false,
      contextIsolation: true
    }
  });

  // Give the behind-the-scenes Express server a tiny head start (1.5s) to launch, then load.
  setTimeout(() => {
    mainWindow.loadURL('http://localhost:3000');
  }, 1500);

  mainWindow.on('closed', function () {
    mainWindow = null;
  });
}

// Ensure first single-instance lock to prevent double execution cycles
const isSingleInstance = app.requestSingleInstanceLock();
if (!isSingleInstance) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (mainWindow) {
      if (mainWindow.isMinimized()) mainWindow.restore();
      mainWindow.focus();
    }
  });

  app.on('ready', () => {
    startServer();
    createWindow();
  });
}

app.on('window-all-closed', function () {
  // Clean up backend process on quit to ensure port 3000 is released
  if (serverProcess) {
    serverProcess.kill();
  }
  if (process.platform !== 'darwin') {
    app.quit();
  }
});

app.on('activate', function () {
  if (mainWindow === null) {
    createWindow();
  }
});
