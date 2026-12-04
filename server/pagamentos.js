'use strict';

/**
 * Formas de pagamento e parcelamentos do Clipp (TB_FORMA_PAGTO_SIS, TB_PARCELAMENTO).
 * A configuração é a mesma do Clipp: o que muda aqui vale também no PDV dele.
 * A conta bancária do parcelamento (ID_CONTA) faz a venda em PIX/cartão já cair recebida nela.
 */

const { withDb, withTransaction, query, hasTable } = require('./db');
const { sqlTimestamp } = require('./datetime');

function num(v) {
  const n = Number(v);
  return Number.isFinite(n) ? n : 0;
}

function txt(v, max) {
  const s = String(v ?? '').replace(/\s+/g, ' ').trim();
  return max ? s.slice(0, max) : s;
}

/** Formas que o Gestor usa ao finalizar a O.S como venda. As demais (cheque, ticket, múltiplas...) ficam no Clipp. */
const FORMAS_VENDA = new Set([2, 3, 4, 9, 10, 11]);

/** Código da forma na NFC-e (TB_FORMA_PAGTO_NFCE.ID_NFCE) para cada forma do Clipp. */
function codigoNfce(idFmapgto, descricaoParcela) {
  const d = String(descricaoParcela || '').toUpperCase();
  switch (num(idFmapgto)) {
    case 2: return d.includes('CART') ? '03' : '01';
    case 3: return '05';
    case 4: return d.includes('DÉBITO') || d.includes('DEBITO') ? '04' : '03';
    case 9: return '16';
    case 10: return '17';
    case 11: return '18';
    default: return '99';
  }
}

/** Tipo de pagamento para as regras do financeiro e da comissão. */
function tipoPagamento(idFmapgto, descricaoParcela) {
  const cod = codigoNfce(idFmapgto, descricaoParcela);
  if (cod === '01') return 'dinheiro';
  if (cod === '17') return 'pix';
  if (cod === '03' || cod === '04') return 'cartao';
  if (cod === '05') return 'prazo';
  return 'deposito';
}

function intervalos(texto, n, intervalo, entrada) {
  const lista = String(texto || '').trim().split(/\s+/).map((x) => num(x)).filter((x, i, arr) => arr.length && Number.isFinite(x));
  if (lista.length && lista.length === n) return lista;
  const out = [];
  for (let i = 0; i < n; i += 1) out.push(entrada && i === 0 ? 0 : num(intervalo) || 30);
  return out;
}

function mapParcela(r) {
  const n = num(r.N_PARCELAS);
  const entrada = String(r.ENTRADA || '').trim() === 'S';
  return {
    id: num(r.ID_PARCELA),
    descricao: txt(r.DESCRICAO),
    id_forma: num(r.ID_FMAPGTO),
    parcelas: n,
    intervalo: num(r.INTERVALO),
    dias: intervalos(r.INTERVALO_VAR, n, r.INTERVALO, entrada),
    entrada,
    juros: num(r.PERCENT_JUROS),
    ativo: String(r.STATUS || 'A').trim() !== 'I',
    id_conta: num(r.ID_CONTA) || null,
    id_portador: num(r.ID_PORTADOR) || null,
    tipo: tipoPagamento(r.ID_FMAPGTO, r.DESCRICAO),
    codigo_nfce: codigoNfce(r.ID_FMAPGTO, r.DESCRICAO),
  };
}

async function lerParcelas(db, { soAtivas = false } = {}) {
  const rows = await query(db, `
    SELECT ID_PARCELA, DESCRICAO, N_PARCELAS, INTERVALO, ENTRADA, STATUS, ID_FMAPGTO, INTERVALO_VAR,
           PERCENT_JUROS, ID_CONTA, ID_PORTADOR
    FROM TB_PARCELAMENTO ORDER BY ID_FMAPGTO, N_PARCELAS, ID_PARCELA`);
  return rows.map(mapParcela).filter((p) => !soAtivas || p.ativo);
}

async function listar() {
  return withDb(async (db) => {
    const formas = (await query(db, `
      SELECT ID_FMAPGTO, TRIM(DESCRICAO) AS DESCRICAO, TRIM(STATUS) AS STATUS, TRIM(UTILIZACAO) AS UTIL
      FROM TB_FORMA_PAGTO_SIS ORDER BY ID_FMAPGTO`)).map((r) => ({
      id: num(r.ID_FMAPGTO),
      descricao: String(r.DESCRICAO || ''),
      ativo: String(r.STATUS || 'A') !== 'I',
      venda: FORMAS_VENDA.has(num(r.ID_FMAPGTO)),
    }));
    const parcelas = await lerParcelas(db);
    const contas = hasTable('TB_BANCO_CTA')
      ? (await query(db, `SELECT ID_CONTA, TRIM(DESCRICAO) AS D FROM TB_BANCO_CTA WHERE COALESCE(STATUS, 'A') <> 'I' ORDER BY DESCRICAO`))
        .map((r) => ({ id: num(r.ID_CONTA), descricao: String(r.D || '') }))
      : [];
    const portadores = hasTable('TB_CONTA_PORTADOR')
      ? (await query(db, `SELECT ID_PORTADOR, TRIM(DESCRICAO) AS D FROM TB_CONTA_PORTADOR WHERE COALESCE(STATUS, 'A') = 'A' ORDER BY ID_PORTADOR`))
        .map((r) => ({ id: num(r.ID_PORTADOR), descricao: String(r.D || '') }))
      : [];
    return { formas, parcelas, contas, portadores };
  });
}

/** Parcelamentos que podem ser usados para finalizar uma venda pelo Gestor. */
async function opcoesVenda(db) {
  const formas = await query(db, `SELECT ID_FMAPGTO, TRIM(DESCRICAO) AS D, TRIM(STATUS) AS S FROM TB_FORMA_PAGTO_SIS`);
  const formaAtiva = new Map(formas.map((f) => [num(f.ID_FMAPGTO), { ativo: String(f.S || 'A') !== 'I', descricao: String(f.D || '') }]));
  return (await lerParcelas(db, { soAtivas: true }))
    .filter((p) => FORMAS_VENDA.has(p.id_forma) && formaAtiva.get(p.id_forma)?.ativo !== false)
    .map((p) => ({ ...p, forma: formaAtiva.get(p.id_forma)?.descricao || '' }));
}

function validarParcela(body) {
  const descricao = txt(body?.descricao, 40);
  if (!descricao) throw new Error('Informe a descrição do parcelamento.');
  const idForma = num(body?.id_forma);
  if (!idForma) throw new Error('Escolha a forma de pagamento.');
  const parcelas = Math.max(0, Math.min(99, Math.trunc(num(body?.parcelas))));
  const entrada = !!body?.entrada;
  let dias = Array.isArray(body?.dias) ? body.dias.map((d) => Math.max(0, Math.min(999, Math.trunc(num(d))))) : [];
  if (parcelas && dias.length !== parcelas) {
    const intervalo = Math.max(1, Math.trunc(num(body?.intervalo) || 30));
    dias = Array.from({ length: parcelas }, (_, i) => (entrada && i === 0 ? 0 : intervalo));
  }
  if (!parcelas) dias = [0];
  const intervalo = dias.find((d) => d > 0) || 0;
  const juros = Math.max(0, Math.min(99.99, Math.round(num(body?.juros) * 100) / 100));
  return {
    descricao,
    idForma,
    parcelas,
    entrada,
    intervalo,
    dias: dias.map((d) => String(d).padStart(3, '0')).join(' '),
    juros,
    ativo: body?.ativo !== false,
    idConta: num(body?.id_conta) || null,
    idPortador: num(body?.id_portador) || null,
  };
}

async function salvarParcela(body) {
  const p = validarParcela(body);
  const id = num(body?.id);
  return withDb(async (db) => withTransaction(db, async (tx) => {
    if (id) {
      const existe = await query(tx, 'SELECT ID_PARCELA FROM TB_PARCELAMENTO WHERE ID_PARCELA = ?', [id]);
      if (!existe.length) throw new Error('Parcelamento não encontrado.');
      await query(tx, `
        UPDATE TB_PARCELAMENTO SET DESCRICAO = ?, ID_FMAPGTO = ?, N_PARCELAS = ?, INTERVALO = ?, INTERVALO_VAR = ?, ENTRADA = ?,
          PERCENT_JUROS = ?, STATUS = ?, ID_CONTA = ?, ID_PORTADOR = ?, UPDATED_INTEGRADORA = ${sqlTimestamp()}
        WHERE ID_PARCELA = ?`, [
        p.descricao, p.idForma, p.parcelas, p.intervalo, p.dias, p.entrada ? 'S' : 'N', p.juros, p.ativo ? 'A' : 'I',
        p.idConta, p.idPortador, id,
      ]);
      return { id };
    }
    const novo = num((await query(tx, 'SELECT GEN_ID(GEN_TB_PARCELAMENTO_ID, 1) AS ID FROM RDB$DATABASE'))[0]?.ID);
    const max = num((await query(tx, 'SELECT COALESCE(MAX(ID_PARCELA), 0) AS M FROM TB_PARCELAMENTO'))[0]?.M);
    const idNovo = novo > max ? novo : max + 1;
    if (idNovo > 32000) throw new Error('Limite de parcelamentos atingido.');
    await query(tx, `
      INSERT INTO TB_PARCELAMENTO (ID_PARCELA, DESCRICAO, N_PARCELAS, INTERVALO, ENTRADA, STATUS, ID_FMAPGTO, INTERVALO_VAR,
        PERCENT_JUROS, ID_CONTA, ID_PORTADOR, CRD_PARCELADO_COM, UPDATED_INTEGRADORA)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ${sqlTimestamp()})`, [
      idNovo, p.descricao, p.parcelas, p.intervalo, p.entrada ? 'S' : 'N', p.ativo ? 'A' : 'I', p.idForma, p.dias,
      p.juros, p.idConta, p.idPortador,
    ]);
    return { id: idNovo };
  }));
}

async function salvarForma(id, body) {
  const idForma = num(id);
  if (!idForma) throw new Error('Forma inválida.');
  return withDb(async (db) => {
    await query(db, 'UPDATE TB_FORMA_PAGTO_SIS SET STATUS = ? WHERE ID_FMAPGTO = ?', [body?.ativo === false ? 'I' : 'A', idForma]);
    return { id: idForma };
  });
}

/** Sábado e domingo passam para a segunda-feira. Só com o parâmetro "Vencimento em dias úteis" (vem desmarcado). */
function diaUtil(iso) {
  const { somarDias } = require('./datetime');
  const dia = new Date(`${iso}T12:00:00Z`).getUTCDay();
  if (dia === 6) return somarDias(iso, 2);
  if (dia === 0) return somarDias(iso, 1);
  return iso;
}

/**
 * Vencimentos das parcelas a partir da data da venda. O Clipp soma os intervalos em sequência sobre a data sem ajuste
 * (venda 03/12/2026 em 5x: 02/01, 01/02, 03/03, 02/04, 02/05). Por padrão o vencimento cai no dia que der, mesmo
 * sábado ou domingo. Com o parâmetro "Vencimento em dias úteis", só a data gravada pula para a segunda-feira.
 */
function vencimentos(parcela, dataIso, total) {
  const { somarDias } = require('./datetime');
  const cfg = require('./config').loadAppConfig();
  const ajustar = cfg.vencimento_dias_uteis === 1 || cfg.vencimento_dias_uteis === true ? diaUtil : (d) => d;
  const n = Math.max(1, parcela.parcelas || 1);
  const valor = Math.round(num(total) * 100);
  const base = Math.floor(valor / n);
  const sobra = valor - base * n;
  let dia = dataIso;
  const out = [];
  for (let i = 0; i < n; i += 1) {
    dia = somarDias(dia, num(parcela.dias[i] ?? parcela.intervalo));
    out.push({ numero: i + 1, vencimento: ajustar(dia), valor: (base + (i < sobra ? 1 : 0)) / 100 });
  }
  return out;
}

module.exports = {
  listar,
  opcoesVenda,
  salvarParcela,
  salvarForma,
  vencimentos,
  tipoPagamento,
  codigoNfce,
  lerParcelas,
};
