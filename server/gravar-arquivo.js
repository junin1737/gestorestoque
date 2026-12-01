'use strict';
const fs = require('fs');
const path = require('path');

/** Troca o arquivo definitivo. No Windows o rename falha se o destino existe e está em uso. */
function substituir(tmp, destino) {
  try {
    fs.renameSync(tmp, destino);
    return;
  } catch (err) {
    if (err.code !== 'EPERM' && err.code !== 'EEXIST' && err.code !== 'EBUSY') throw err;
  }
  fs.copyFileSync(tmp, destino);
  try { fs.unlinkSync(tmp); } catch { /* o temporário não impede o arquivo definitivo */ }
}

function gravarTexto(destino, texto) {
  fs.mkdirSync(path.dirname(destino), { recursive: true });
  const tmp = path.join(path.dirname(destino), `.${path.basename(destino)}.${process.pid}.tmp`);
  fs.writeFileSync(tmp, texto, { encoding: 'utf8', mode: 0o600 });
  try {
    substituir(tmp, destino);
  } catch (err) {
    try { fs.unlinkSync(tmp); } catch { /* */ }
    throw err;
  }
}

module.exports = { gravarTexto, substituir };
