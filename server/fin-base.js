'use strict';

/**
 * Base do financeiro: grava no caixa diário (TB_MOVDIARIO), contas a receber/pagar e banco do mesmo jeito que o Clipp.
 * O caixa diário é um razão de partidas dobradas: cada operação grava pares D/C em contas do plano (TB_PLANO_CONTAS).
 * Para caixa e banco: D = entra dinheiro, C = sai. O estudo da base (C:\Work\MT\Limpo\estudo-banco) mostra cada caso.
 */

const { query } = require('./db');
const { localNow } = require('./datetime');

/** Contas do plano padrão do Clipp, achadas pelo código (o ID pode variar de base para base). */
const COD_PLANO = {
  caixa: '1.01.01.01.01',
  mercadorias: '1.01.03.01.01',
  receber: '1.01.05.02.00',
  fornecedores: '2.01.01.01.00',
  descontos: '4.01.01.03.01',
  juros: '4.01.05.01.02',
  jurosPagos: '3.01.01.07.02',
  outrasReceitas: '4.01.01.01.20',
};
const ID_PADRAO = {
  caixa: 5, mercadorias: 22, receber: 30, fornecedores: 75, descontos: 152, juros: 167, jurosPagos: 141, outrasReceitas: 150,
};

const cachePlano = new Map();

function num(v) {
  const n = Number(v);
  return Number.isFinite(n) ? n : 0;
}

function r2(v) {
  return Math.round(num(v) * 100) / 100;
}

function txt(v, max) {
  const s = String(v ?? '').replace(/\s+/g, ' ').trim();
  return max ? s.slice(0, max) : s;
}

/** "R$ 1.000,00", como o Clipp escreve na auditoria. */
function brl(v) {
  return `R$ ${r2(v).toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

function agora() {
  const n = localNow();
  return { data: n.dataSql, hora: n.horaSql, horaMin: `${n.horaSql.slice(0, 5)}:00`, dataBr: n.dataBr };
}

function limparCache() {
  cachePlano.clear();
}

async function contasPlano(db) {
  const chave = 'plano';
  if (cachePlano.has(chave)) return cachePlano.get(chave);
  const cods = Object.values(COD_PLANO);
  const rows = await query(db, `
    SELECT ID_CTAPLA, TRIM(COD_CONTA) AS COD FROM TB_PLANO_CONTAS
    WHERE TRIM(COD_CONTA) IN (${cods.map(() => '?').join(',')})`, cods);
  const porCod = new Map(rows.map((r) => [String(r.COD).trim(), num(r.ID_CTAPLA)]));
  const out = {};
  for (const [nome, cod] of Object.entries(COD_PLANO)) out[nome] = porCod.get(cod) || ID_PADRAO[nome];
  cachePlano.set(chave, out);
  return out;
}

async function gen(db, nome) {
  const rows = await query(db, `SELECT GEN_ID(${nome}, 1) AS ID FROM RDB$DATABASE`);
  const id = num(rows[0]?.ID);
  if (!(id > 0)) throw new Error(`Não foi possível gerar o número (${nome}).`);
  return id;
}

/** Um lançamento no caixa diário. tipo 'D' ou 'C'. Devolve o ID_MOVTO. */
async function lancar(tx, { data, hora, historico, tipo, valor, ctapla, vinc = null }) {
  const v = r2(valor);
  if (!(v > 0)) return null;
  if (!num(ctapla)) throw new Error('Conta do plano não informada para o lançamento.');
  const t = agora();
  const id = await gen(tx, 'GEN_TB_MOVDIARIO_ID');
  await query(tx, `
    INSERT INTO TB_MOVDIARIO (ID_MOVTO, DT_MOVTO, HR_MOVTO, HISTORICO, TIP_MOVTO, VLR_MOVTO, ID_CTAPLA, ID_MOVTO_VINC, DT_MOVTO_REAL)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`, [
    id, data || t.data, hora || t.hora, txt(historico, 60), tipo === 'C' ? 'C' : 'D', v, num(ctapla), vinc, t.data,
  ]);
  return id;
}

/** Par D/C com o mesmo histórico. Devolve { d, c }. vincular liga um ao outro (ID_MOVTO_VINC), como no lançamento de caixa. */
async function par(tx, { historico, historicoC, debito, credito, valor, data, hora, horaC, vincular = false }) {
  const d = await lancar(tx, { data, hora, historico, tipo: 'D', valor, ctapla: debito });
  const c = await lancar(tx, {
    data, hora: horaC || hora, historico: historicoC || historico, tipo: 'C', valor, ctapla: credito, vinc: vincular ? d : null,
  });
  return { d, c };
}

/** Auditoria do Clipp (TB_FUNC_AUDITORIA_SIS). Tipo 11 = financeiro; 12 = cancelamento de venda. */
async function auditar(tx, idFuncionario, descricao, tipo = 11) {
  try {
    const t = agora();
    await query(tx, `
      INSERT INTO TB_FUNC_AUDITORIA_SIS (ID_AUDIT, ID_FUNCIONARIO, DATA, HORA, DESCRICAO, ID_AUDTIPO, BUILD)
      VALUES (0, ?, ?, ?, ?, ?, ?)`, [Math.max(0, num(idFuncionario)), t.data, t.hora, txt(descricao, 300), tipo, 'Gestor']);
  } catch (err) {
    // A auditoria não pode derrubar a operação.
    console.warn('Auditoria do financeiro:', err.message);
  }
}

/** Conta bancária (TB_BANCO_CTA) com a conta do plano dela. */
async function contaBanco(db, idConta) {
  const rows = await query(db, `
    SELECT ID_CONTA, TRIM(DESCRICAO) AS DESCRICAO, ID_CTAPLA, STATUS FROM TB_BANCO_CTA WHERE ID_CONTA = ?`, [num(idConta)]);
  if (!rows.length) throw new Error('Conta bancária não encontrada.');
  return { id: num(rows[0].ID_CONTA), descricao: String(rows[0].DESCRICAO || ''), ctapla: num(rows[0].ID_CTAPLA) };
}

async function contaBancoPorPlano(db, idCtapla) {
  const rows = await query(db, 'SELECT FIRST 1 ID_CONTA FROM TB_BANCO_CTA WHERE ID_CTAPLA = ?', [num(idCtapla)]);
  return rows.length ? contaBanco(db, rows[0].ID_CONTA) : null;
}

/**
 * Movimento na conta bancária. O saldo (SD_TALAO/SD_REAL) é acertado pelas triggers do Clipp.
 * valor positivo = entra, negativo = sai. tipoLacto: R recebimento, P pagamento, T transferência, D depósito, S saque.
 */
async function movimentoBanco(tx, {
  idConta, historico, valor, ctaDest, ctaOrig = null, tipoLacto, idReceber = null, idPagar = null, data,
}) {
  const t = agora();
  const dia = data || t.data;
  const id = await gen(tx, 'GEN_TB_BANCO_CTA_MOVTO_ID');
  const v = r2(valor);
  await query(tx, `
    INSERT INTO TB_BANCO_CTA_MOVTO (ID_MOVBCO, DT_MOVTO, DT_PREDATA, HISTORICO, VALOR, ID_CONTA, TIP_MOVTO, DT_SALDO,
      ID_CTA_DEST, TIPO_LACTO, DT_REC_PAGTO, ID_CTA_ORIG, ID_CONTAS_RECEBER, ID_CONTAS_PAGAR)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`, [
    id, dia, dia, txt(historico, 100), v, num(idConta), v < 0 ? 'D' : 'C', dia,
    ctaDest ? num(ctaDest) : null, tipoLacto, dia, ctaOrig ? num(ctaOrig) : null, idReceber, idPagar,
  ]);
  return id;
}

async function ligarBancoDiario(tx, idMovBco, idMovto) {
  if (!idMovBco || !idMovto) return;
  await query(tx, 'INSERT INTO TB_BANCO_MOVDIARIO (ID_MOVTO, ID_MOVBCO) VALUES (?, ?)', [idMovto, idMovBco]);
}

/**
 * Destino do dinheiro: { tipo: 'caixa' } ou { tipo: 'banco', id_conta }.
 * Devolve a conta do plano e, no banco, os dados da conta.
 */
async function resolverDestino(db, destino) {
  const plano = await contasPlano(db);
  if (destino?.tipo === 'banco' || num(destino?.id_conta) > 0) {
    const conta = await contaBanco(db, destino.id_conta);
    if (!conta.ctapla) throw new Error(`A conta ${conta.descricao} não tem conta no plano de contas.`);
    return { tipo: 'banco', ctapla: conta.ctapla, conta };
  }
  return { tipo: 'caixa', ctapla: plano.caixa, conta: null };
}

module.exports = {
  COD_PLANO,
  num,
  r2,
  txt,
  brl,
  agora,
  gen,
  lancar,
  par,
  auditar,
  contasPlano,
  contaBanco,
  contaBancoPorPlano,
  movimentoBanco,
  ligarBancoDiario,
  resolverDestino,
  limparCache,
};
