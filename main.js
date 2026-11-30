'use strict';
const { app, BrowserWindow, Menu, Tray, dialog, ipcMain, shell } = require('electron');
const { spawn, execFileSync } = require('child_process');
const fs = require('fs');
const path = require('path');

const NOME_APP = (() => {
  try {
    return require('./server/edicao').NOME;
  } catch {
    return 'Gestor Estoque';
  }
})();
/** Aberto pelo Windows ao ligar o computador: começa direto na bandeja, sem janela. */
const ARG_OCULTO = '--oculto';
const iniciouOculto = process.argv.includes(ARG_OCULTO);

process.env.GESTOR_PACKAGED = app.isPackaged ? '1' : '0';
process.env.GESTOR_RESOURCES = process.resourcesPath || path.join(__dirname);

const { ensureFirebirdClientPath } = require('./server/nativePath');
ensureFirebirdClientPath();

const { promptAndUpdate, checkForGitUpdate, getLocalVersion } = require('./server/updater');

const { PORT } = require('./server/config');
const edicao = require('./server/edicao');
let mainWindow;
let tray = null;
let encerrando = false;
let avisouBandeja = false;
let updateCheckStarted = false;

function mostrarJanela() {
  if (!mainWindow) return;
  if (mainWindow.isMinimized()) mainWindow.restore();
  mainWindow.show();
  mainWindow.focus();
}

function encerrarApp() {
  encerrando = true;
  app.quit();
}

const { chaveRotinaDesligamento } = require('./server/rotinas-horario');
let rotinaDisparada = '';

function caminhoMarcaDesligamento() {
  return path.join(require('./server/config').getAppDataDir(), 'desligamento-pendente.json');
}

/** Cancela só o desligamento que este app pediu. Não mexe num desligamento marcado pelo próprio Windows. */
function cancelarDesligamentoPendente() {
  const marca = caminhoMarcaDesligamento();
  if (!fs.existsSync(marca)) return;
  const exe = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'shutdown.exe');
  try {
    const child = spawn(exe, ['/a'], { windowsHide: true, stdio: 'ignore' });
    child.unref();
  } catch { /* sem shutdown.exe */ }
  try { fs.unlinkSync(marca); } catch { /* ignore */ }
}

function checarRotinaDesligamento() {
  if (encerrando) return;
  let cfg;
  try { cfg = require('./server/config').loadAppConfig(); } catch { return; }
  const rotinas = cfg && cfg.rotinas;
  if (!rotinas || rotinas.ativo !== true) {
    cancelarDesligamentoPendente();
    return;
  }
  const chave = chaveRotinaDesligamento(rotinas, new Date());
  if (!chave) {
    cancelarDesligamentoPendente();
    return;
  }
  if (rotinaDisparada === chave) return;
  rotinaDisparada = chave;
  try {
    fs.writeFileSync(caminhoMarcaDesligamento(), JSON.stringify({ chave, em: new Date().toISOString() }));
  } catch { /* sem a marca, o próximo ciclo não cancela um desligamento de outra origem */ }
  const exe = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'shutdown.exe');
  const child = spawn(exe, ['/s', '/f', '/t', '20', '/c', 'Gestor Estoque: desligamento programado.'], {
    windowsHide: true,
    detached: true,
    stdio: 'ignore',
  });
  let pedido = true;
  child.on('error', (err) => {
    pedido = false;
    rotinaDisparada = '';
    cancelarDesligamentoPendente();
    console.warn('Rotina de desligamento:', err.message);
  });
  child.unref();
  setTimeout(() => {
    if (!pedido) return;
    try { encerrarApp(); } catch { /* ignore */ }
  }, 1000);
}

function esconderNaBandeja() {
  if (!mainWindow) return;
  mainWindow.hide();
  if (!avisouBandeja && tray) {
    avisouBandeja = true;
    try {
      tray.displayBalloon({
        iconType: 'info',
        title: NOME_APP,
        content: 'O servidor continua funcionando aqui, perto do relógio. Clique com o botão direito para abrir ou encerrar.',
      });
    } catch { /* balão é opcional */ }
  }
}

function criarBandeja() {
  tray = new Tray(path.join(__dirname, 'Painel', 'icons', 'favicon.ico'));
  tray.setToolTip(`${NOME_APP} — servidor em execução`);
  tray.setContextMenu(Menu.buildFromTemplate([
    { label: 'Restaurar janela', click: mostrarJanela },
    { type: 'separator' },
    { label: 'Encerrar', click: encerrarApp },
  ]));
  tray.on('click', mostrarJanela);
  tray.on('double-click', mostrarJanela);
}

const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
} else {
  app.on('second-instance', mostrarJanela);
}

require('./server/index.js');

ipcMain.handle('dialog:openFile', async (_e, options) => {
  const result = await dialog.showOpenDialog(mainWindow, options || {
    properties: ['openFile'],
    filters: [{ name: 'Firebird', extensions: ['fdb', 'FDB'] }],
  });
  if (result.canceled || !result.filePaths.length) return null;
  return result.filePaths[0];
});

ipcMain.handle('app:quit', () => {
  encerrarApp();
});

ipcMain.handle('app:getVersion', () => getLocalVersion());

/** O Windows guarda a entrada com os argumentos: a leitura precisa usar os mesmos. */
const itemLogin = { path: process.execPath, args: [ARG_OCULTO] };
const itemLoginAntigo = { path: process.execPath, args: [] };

function iniciaComWindows() {
  return !!app.getLoginItemSettings(itemLogin).openAtLogin;
}

function definirIniciarComWindows(ativo) {
  app.setLoginItemSettings({ ...itemLoginAntigo, openAtLogin: false });
  app.setLoginItemSettings({ ...itemLogin, openAtLogin: !!ativo });
  return iniciaComWindows();
}

ipcMain.handle('app:getOpenAtLogin', () => ({ openAtLogin: iniciaComWindows() }));

ipcMain.handle('app:setOpenAtLogin', (_e, enabled) => ({ ok: true, openAtLogin: definirIniciarComWindows(enabled) }));

ipcMain.handle('app:checkUpdate', async (_e, { silent } = {}) => {
  if (silent) {
    try {
      return { ok: true, ...(await checkForGitUpdate()) };
    } catch (err) {
      return { ok: false, error: err.message };
    }
  }
  return promptAndUpdate(mainWindow);
});

/** O instalador assistido se chama gestorestoque-online-<versão>.exe. Fechar a janela nesse momento encerra de verdade. */
function instaladorPediuFechar() {
  try {
    const saida = execFileSync('tasklist', ['/FO', 'CSV', '/NH'], {
      encoding: 'utf8',
      windowsHide: true,
      timeout: 4000,
    });
    return /gestorestoque-online-\d/i.test(saida);
  } catch {
    return false;
  }
}

function createWindow() {
  mainWindow = new BrowserWindow({
    width: 1100,
    height: 760,
    minWidth: 900,
    minHeight: 640,
    autoHideMenuBar: true,
    title: `${edicao.NOME} — Serviço`,
    icon: path.join(__dirname, 'Painel', 'icons', 'icon-512.png'),
    show: false,
    webPreferences: {
      nodeIntegration: false,
      contextIsolation: true,
      preload: path.join(__dirname, 'preload.js'),
    },
  });

  mainWindow.on('close', (e) => {
    if (encerrando) return;
    // O instalador manda fechar a janela. Sem isto o Gestor só vai para a bandeja e a instalação trava.
    if (instaladorPediuFechar()) {
      encerrando = true;
      return;
    }
    e.preventDefault();
    esconderNaBandeja();
  });
  mainWindow.on('minimize', (e) => {
    e.preventDefault();
    esconderNaBandeja();
  });

  function pedirAtualizacao() {
    if (updateCheckStarted) return;
    updateCheckStarted = true;
    setTimeout(() => {
      const alvo = mainWindow && !mainWindow.isDestroyed() && mainWindow.isVisible() ? mainWindow : null;
      promptAndUpdate(alvo).catch((err) => {
        console.warn('Falha na verificação de atualização:', err?.message || err);
      });
    }, 800);
  }

  mainWindow.once('ready-to-show', () => {
    if (!iniciouOculto) {
      mainWindow.show();
      pedirAtualizacao();
    }
  });
  mainWindow.on('show', () => {
    if (iniciouOculto) pedirAtualizacao();
  });

  const serviceUrl = `http://127.0.0.1:${PORT}/servico.html`;
  const tryLoad = (attempts) => {
    const http = require('http');
    const req = http.get(`http://127.0.0.1:${PORT}/api/health`, () => {
      mainWindow.loadURL(serviceUrl);
    });
    req.on('error', () => {
      if (attempts > 0) setTimeout(() => tryLoad(attempts - 1), 400);
      else mainWindow.loadURL(serviceUrl);
    });
    req.end();
  };
  tryLoad(30);

  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    shell.openExternal(url);
    return { action: 'deny' };
  });
}

if (gotLock) {
  // Evita fechar o app por erro não tratado no spawn do instalador
  process.on('uncaughtException', (err) => {
    console.error('uncaughtException:', err);
    try {
      dialog.showErrorBox(
        edicao.NOME,
        `Ocorreu um erro inesperado, mas o serviço continua.\n\n${err && err.message ? err.message : err}`
      );
    } catch { /* ignore */ }
  });

  app.on('before-quit', () => { encerrando = true; });
  app.whenReady().then(() => {
    // Quem já tinha ativado antes: passa a abrir direto na bandeja.
    if (app.getLoginItemSettings(itemLoginAntigo).openAtLogin) definirIniciarComWindows(true);
    criarBandeja();
    createWindow();
    checarRotinaDesligamento();
    setInterval(checarRotinaDesligamento, 15000);
  });
  app.on('window-all-closed', () => app.quit());
  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
}
