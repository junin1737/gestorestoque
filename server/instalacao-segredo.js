'use strict';
/**
 * Segredo desta instalação. O servidor de licenças grava o hash do primeiro segredo
 * apresentado para o CNPJ. Se o arquivo mudar a cada abertura, a loja parece outro
 * computador e a liberação não fica salva.
 *
 * O valor já confirmado na pasta do Gestor normal tem prioridade, para uma máquina
 * já liberada continuar sendo a mesma. Em seguida vale a cópia da máquina
 * (ProgramData), igual para todos os usuários do Windows, e a cópia da edição online.
 */
const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { gravarTexto } = require('./gravar-arquivo');

const SEGREDO_RE = /^[a-f0-9]{64}$/;

function lerSegredo(arq) {
  try {
    const lido = fs.readFileSync(arq, 'utf8').trim();
    return SEGREDO_RE.test(lido) ? lido : '';
  } catch {
    return '';
  }
}

function caminhosSegredo() {
  const programData = process.env.PROGRAMDATA || path.join(process.env.SystemDrive || 'C:', 'ProgramData');
  const appdata = process.env.APPDATA || path.join(os.homedir(), '.config');
  return [
    path.join(appdata, 'GestorEstoque', 'instalacao.key'),
    path.join(programData, 'GestorEstoqueOnline', 'instalacao.key'),
    path.join(appdata, 'GestorEstoqueOnline', 'instalacao.key'),
  ];
}

/**
 * Lê o primeiro segredo válido e grava a mesma cópia nos lugares que ainda não têm.
 * Devolve o segredo. Lança se não conseguir deixar nenhuma cópia no disco.
 */
function resolverSegredo(caminhos, gerar) {
  let escolhido = '';
  for (const arq of caminhos) {
    const lido = lerSegredo(arq);
    if (lido) {
      escolhido = lido;
      break;
    }
  }
  if (!escolhido) escolhido = gerar();
  if (!SEGREDO_RE.test(escolhido)) throw new Error('Não foi possível gravar o segredo desta instalação.');
  let gravou = false;
  for (const arq of caminhos) {
    try {
      if (lerSegredo(arq) !== escolhido) gravarTexto(arq, escolhido);
      if (lerSegredo(arq) === escolhido) gravou = true;
    } catch { /* tenta o próximo lugar */ }
  }
  if (!gravou) throw new Error('Não foi possível gravar o segredo desta instalação.');
  return escolhido;
}

let segredo = null;
function segredoInstalacao() {
  if (segredo) return segredo;
  segredo = resolverSegredo(caminhosSegredo(), () => crypto.randomBytes(32).toString('hex'));
  return segredo;
}

module.exports = { segredoInstalacao, resolverSegredo, lerSegredo, caminhosSegredo };
