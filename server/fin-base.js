'use strict';

/**
 * Base do financeiro: grava no caixa diário (TB_MOVDIARIO), contas a receber/pagar e banco do mesmo jeito que o Clipp.
 * O caixa diário é um razão de partidas dobradas: cada operação grava pares D/C em contas do plano (TB_PLANO_CONTAS).
 * Para caixa e banco: D = entra dinheiro, C = sai. O estudo da base (C:\Work\MT\Limpo\estudo-banco) mostra cada caso.
 */

const { query, columnExists } = require('./db');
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
    SELECT ID_CONTA, TRIM(DESCRICAO) AS DESCRICAO, ID_CTAPLA, TRIM(STATUS) AS STATUS, DT_ULTCONC, SD_BANCO
    FROM TB_BANCO_CTA WHERE ID_CONTA = ?`, [num(idConta)]);
  if (!rows.length) throw new Error('Conta bancária não encontrada.');
  const r = rows[0];
  return {
    id: num(r.ID_CONTA),
    descricao: String(r.DESCRICAO || ''),
    ctapla: num(r.ID_CTAPLA),
    ativa: String(r.STATUS || 'A') !== 'I',
    ultima_conciliacao: dataSql(r.DT_ULTCONC),
    saldo_banco: r2(r.SD_BANCO),
  };
}

function dataSql(v) {
  if (!v) return null;
  if (v instanceof Date) return `${v.getFullYear()}-${String(v.getMonth() + 1).padStart(2, '0')}-${String(v.getDate()).padStart(2, '0')}`;
  const m = String(v).match(/^(d{4})-(d{2})-(d{2})/);
  return m ? m[0] : null;
}

/**
 * Regras de toda gravação no banco: conta ativa e data a partir da última conciliação.
 * Depois de conciliado, o período fica fechado: nada entra com data anterior a ele.
 */
async function conferirMovimentoBanco(db, idConta, dia) {
  const conta = await contaBanco(db, idConta);
  if (!conta.ativa) throw new Error(`A conta ${conta.descricao} está inativa.`);
  if (conta.ultima_conciliacao && dia && dia < conta.ultima_conciliacao) {
    const [y, m, d] = conta.ultima_conciliacao.split('-');
    throw new Error(`A conta ${conta.descricao} foi conciliada até ${d}/${m}/${y}. Não dá para lançar com data anterior.`);
  }
  return conta;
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
  await conferirMovimentoBanco(tx, idConta, dia);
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
    if (!conta.ativa) throw new Error(`A conta ${conta.descricao} está inativa.`);
    if (!conta.ctapla) throw new Error(`A conta ${conta.descricao} não tem conta no plano de contas.`);
    return { tipo: 'banco', ctapla: conta.ctapla, conta };
  }
  return { tipo: 'caixa', ctapla: plano.caixa, conta: null };
}


/* ------------------------------------------------------------------ */
/* Origem dos títulos: Clipp ou Manage                                 */
/* ------------------------------------------------------------------ */

/**
 * Base com Manage: o título do Manage tem ID_NF (ou ID_OS) e o recebimento fica em VLR_PAGO/DT_RECEB, sem a baixa do Clipp.
 * - Gestor só com Clipp (usa_manage = 0): receber e pagar ignoram os títulos do Manage.
 * - Gestor com Manage (usa_manage = 1): entram, e o que o Manage marcou como recebido conta como baixado.
 * Estudo na base CLIPPCOMMANAGE.FDB: 1.179 títulos recebidos no Manage sem baixa no Clipp apareciam em aberto.
 */
const cacheOrigem = new Map();

function bxRec(a) {
  return `(SELECT COALESCE(SUM(COALESCE(B.VLR_RECEB, 0) - COALESCE(B.VLR_JURO, 0) - COALESCE(B.VLR_ACRESC, 0)
    + COALESCE(B.VLR_DESC, 0) + COALESCE(B.VLR_RENEG, 0)), 0) FROM TB_CTAREC_BAIXA B WHERE B.ID_CTAREC = ${a}.ID_CTAREC)`;
}

function bxPag(a) {
  return `(SELECT COALESCE(SUM(COALESCE(B.VLR_PAGO, 0) - COALESCE(B.VLR_ACRESC, 0) + COALESCE(B.VLR_DESC, 0)), 0)
    FROM TB_CTAPAG_BAIXA B WHERE B.ID_CTAPAG = ${a}.ID_CTAPAG)`;
}

async function origemTitulos(db) {
  const { loadAppConfig, lerUsaManage } = require('./config');
  const cfg = loadAppConfig();
  const chave = `${cfg.host || ''}|${cfg.database || ''}`;
  let c = cacheOrigem.get(chave);
  if (!c) {
    c = {
      recNf: await columnExists(db, 'TB_CONTA_RECEBER', 'ID_NF'),
      recOs: await columnExists(db, 'TB_CONTA_RECEBER', 'ID_OS'),
      recPago: (await columnExists(db, 'TB_CONTA_RECEBER', 'VLR_PAGO')) && (await columnExists(db, 'TB_CONTA_RECEBER', 'DT_RECEB')),
      pagNf: await columnExists(db, 'TB_CONTA_PAGAR', 'ID_NF'),
    };
    cacheOrigem.set(chave, c);
  }
  const manage = lerUsaManage(cfg) === 1;
  return {
    manage,
    /** Condição para o WHERE (vazia quando não precisa filtrar). */
    filtroRec: (a = 'R') => (c.recNf && !manage ? `${a}.ID_NF IS NULL${c.recOs ? ` AND ${a}.ID_OS IS NULL` : ''}` : ''),
    filtroPag: (a = 'P') => (c.pagNf && !manage ? `${a}.ID_NF IS NULL` : ''),
    /** Quanto do título já foi baixado. */
    bxRec: (a = 'R') => (c.recPago && manage
      ? `IIF(${a}.DT_RECEB IS NOT NULL AND COALESCE(${a}.VLR_PAGO, 0) <= 0, ${a}.VLR_CTAREC, MAXVALUE(${bxRec(a)}, COALESCE(${a}.VLR_PAGO, 0)))`
      : bxRec(a)),
    bxPag: (a = 'P') => bxPag(a),
  };
}

module.exports = {
  origemTitulos,
  conferirMovimentoBanco,
  dataSql,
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
