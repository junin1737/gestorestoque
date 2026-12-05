'use strict';

/**
 * Comissões, metas e rank de vendedores.
 *
 * Fonte do percentual (parâmetro comissao_fonte):
 * - 'clipp': cadastro do Clipp (TB_FUNC_COMISSAO: 1 à vista, 2 a prazo, 3 cartão; PIX conta como à vista).
 *   Se a venda gravou o percentual do item (TB_NFV_ITEM_COMISSAO), vale esse.
 * - 'gestor': tabela do Gestor, por funcionário, produto/serviço × à vista, PIX, prazo e cartão.
 *
 * Vendedor de cada item: GESTOR_VENDA_ITEM_VEND (gravado ao finalizar a O.S, um por item); sem registro,
 * o vendedor da venda (TB_NFVENDA.ID_VENDEDOR).
 * Base da comissão: valor do item menos desconto, menos o que foi devolvido (TB_NFC_ITEM_DEVOLUCAO).
 * Venda cancelada (STATUS C) não comissiona. GR convertida em fiscal é a mesma venda (mesma linha), não duplica.
 */

const { withDb, withTransaction, query, hasTable, refreshTables, blobToDataUrl } = require('./db');
const { loadAppConfig, saveAppConfig } = require('./config');
const { isoHoje, somarDias } = require('./datetime');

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

const MEIOS = ['vista', 'pix', 'prazo', 'cartao'];
const TIPOS = ['P', 'S'];

const TABELAS = {
  GESTOR_FUNC_COMISSAO: `
    CREATE TABLE GESTOR_FUNC_COMISSAO (
      ID_FUNCIONARIO INTEGER NOT NULL,
      TIPO CHAR(1) NOT NULL,
      MEIO VARCHAR(10) NOT NULL,
      PERCENTUAL NUMERIC(9,4),
      CONSTRAINT PK_GESTOR_FUNC_COMISSAO PRIMARY KEY (ID_FUNCIONARIO, TIPO, MEIO)
    )`,
  GESTOR_FUNC_META: `
    CREATE TABLE GESTOR_FUNC_META (
      ID_FUNCIONARIO INTEGER NOT NULL,
      META_PRODUTO NUMERIC(15,2),
      META_SERVICO NUMERIC(15,2),
      PARTICIPA_RANK CHAR(1),
      CONSTRAINT PK_GESTOR_FUNC_META PRIMARY KEY (ID_FUNCIONARIO)
    )`,
  GESTOR_VENDA_ITEM_VEND: `
    CREATE TABLE GESTOR_VENDA_ITEM_VEND (
      ID_NFVITEM INTEGER NOT NULL,
      ID_NFVENDA INTEGER,
      ID_FUNCIONARIO INTEGER,
      TIPO CHAR(1),
      ORIGEM VARCHAR(4),
      ID_ORIGEM INTEGER,
      PERCENTUAL NUMERIC(9,4),
      CONSTRAINT PK_GESTOR_VENDA_ITEM_VEND PRIMARY KEY (ID_NFVITEM)
    )`,
  GESTOR_META_PREMIO: `
    CREATE TABLE GESTOR_META_PREMIO (
      ID INTEGER NOT NULL,
      TIPO CHAR(1),
      ALVO CHAR(1),
      DESCRICAO VARCHAR(120),
      VALOR_META NUMERIC(15,2),
      PREMIO VARCHAR(120),
      ATIVO CHAR(1),
      ORDEM INTEGER,
      CONSTRAINT PK_GESTOR_META_PREMIO PRIMARY KEY (ID)
    )`,
};

let esquemaPronto = false;

async function garantirEsquema(db) {
  if (esquemaPronto && Object.keys(TABELAS).every((t) => hasTable(t))) return;
  const existentes = new Set((await query(db, `
    SELECT TRIM(RDB$RELATION_NAME) AS N FROM RDB$RELATIONS WHERE RDB$RELATION_NAME STARTING WITH 'GESTOR_'`)).map((r) => String(r.N).trim()));
  let criou = false;
  for (const [nome, ddl] of Object.entries(TABELAS)) {
    if (existentes.has(nome)) continue;
    await query(db, ddl);
    criou = true;
  }
  const gens = new Set((await query(db, `
    SELECT TRIM(RDB$GENERATOR_NAME) AS G FROM RDB$GENERATORS WHERE RDB$GENERATOR_NAME = 'GESTOR_GEN_META'`)).map((r) => String(r.G).trim()));
  if (!gens.has('GESTOR_GEN_META')) await query(db, 'CREATE GENERATOR GESTOR_GEN_META');
  if (criou) await refreshTables(db);
  esquemaPronto = true;
}

function comBase(fn) {
  return withDb(async (db, appCfg) => {
    await garantirEsquema(db);
    return fn(db, appCfg);
  });
}

/* ------------------------------------------------------------------ */
/* Parâmetros                                                          */
/* ------------------------------------------------------------------ */

function lerConfig() {
  const c = loadAppConfig();
  const rank = c.rank_vendedores || {};
  return {
    fonte: c.comissao_fonte === 'gestor' ? 'gestor' : 'clipp',
    os_finaliza_gr: c.os_finaliza_gr === 1 || c.os_finaliza_gr === true,
    vencimento_dias_uteis: c.vencimento_dias_uteis === 1 || c.vencimento_dias_uteis === true,
    rank: {
      mostrar_metas: rank.mostrar_metas !== false,
      mostrar_premios: rank.mostrar_premios !== false,
      mostrar_contador: rank.mostrar_contador !== false,
      atualizar_segundos: Math.max(15, Math.min(600, num(rank.atualizar_segundos) || 30)),
      titulo: txt(rank.titulo, 60) || 'Rank de Vendedores',
    },
  };
}

function salvarConfig(body) {
  const atual = loadAppConfig();
  const novo = { ...atual };
  if (body && Object.prototype.hasOwnProperty.call(body, 'fonte')) novo.comissao_fonte = body.fonte === 'gestor' ? 'gestor' : 'clipp';
  if (body && Object.prototype.hasOwnProperty.call(body, 'os_finaliza_gr')) novo.os_finaliza_gr = body.os_finaliza_gr ? 1 : 0;
  if (body && Object.prototype.hasOwnProperty.call(body, 'vencimento_dias_uteis')) novo.vencimento_dias_uteis = body.vencimento_dias_uteis ? 1 : 0;
  if (body?.rank && typeof body.rank === 'object') {
    const r = { ...(atual.rank_vendedores || {}) };
    for (const k of ['mostrar_metas', 'mostrar_premios', 'mostrar_contador']) {
      if (Object.prototype.hasOwnProperty.call(body.rank, k)) r[k] = !!body.rank[k];
    }
    if (body.rank.atualizar_segundos != null) r.atualizar_segundos = Math.max(15, Math.min(600, num(body.rank.atualizar_segundos)));
    if (body.rank.titulo != null) r.titulo = txt(body.rank.titulo, 60);
    novo.rank_vendedores = r;
  }
  saveAppConfig(novo);
  return lerConfig();
}

/* ------------------------------------------------------------------ */
/* Funcionários: comissão e metas                                      */
/* ------------------------------------------------------------------ */

async function lerFuncionarios(db, { comInativos = false } = {}) {
  const rows = await query(db, `
    SELECT F.ID_FUNCIONARIO, TRIM(F.NOME) AS NOME, TRIM(F.APELIDO) AS APELIDO, TRIM(F.STATUS) AS STATUS
    FROM TB_FUNCIONARIO F ORDER BY F.NOME`);
  return rows
    .filter((r) => comInativos || String(r.STATUS || 'A') !== 'I')
    .map((r) => ({
      id: num(r.ID_FUNCIONARIO),
      nome: txt(r.APELIDO) || txt(r.NOME) || `Funcionário ${num(r.ID_FUNCIONARIO)}`,
      nome_completo: txt(r.NOME),
      ativo: String(r.STATUS || 'A') !== 'I',
    }));
}

async function tabelaGestor(db) {
  const rows = await query(db, 'SELECT ID_FUNCIONARIO, TIPO, TRIM(MEIO) AS MEIO, PERCENTUAL FROM GESTOR_FUNC_COMISSAO');
  const out = new Map();
  for (const r of rows) {
    const id = num(r.ID_FUNCIONARIO);
    if (!out.has(id)) out.set(id, {});
    out.get(id)[`${String(r.TIPO).trim()}_${r.MEIO}`] = num(r.PERCENTUAL);
  }
  return out;
}

async function tabelaClipp(db) {
  const out = new Map();
  if (!hasTable('TB_FUNC_COMISSAO')) return out;
  const rows = await query(db, 'SELECT ID_FUNCIONARIO, ID_COMISSAO, POR_COMISSAO FROM TB_FUNC_COMISSAO');
  for (const r of rows) {
    const id = num(r.ID_FUNCIONARIO);
    if (!out.has(id)) out.set(id, {});
    const meio = { 1: 'vista', 2: 'prazo', 3: 'cartao' }[num(r.ID_COMISSAO)];
    if (meio) out.get(id)[meio] = num(r.POR_COMISSAO);
  }
  return out;
}

async function lerMetas(db) {
  const rows = await query(db, 'SELECT ID_FUNCIONARIO, META_PRODUTO, META_SERVICO, PARTICIPA_RANK FROM GESTOR_FUNC_META');
  return new Map(rows.map((r) => [num(r.ID_FUNCIONARIO), {
    meta_produto: r2(r.META_PRODUTO), meta_servico: r2(r.META_SERVICO), rank: String(r.PARTICIPA_RANK || 'S').trim() !== 'N',
  }]));
}

async function listarEquipe() {
  return comBase(async (db) => {
    const funcs = await lerFuncionarios(db);
    const gestor = await tabelaGestor(db);
    const clipp = await tabelaClipp(db);
    const metas = await lerMetas(db);
    return {
      config: lerConfig(),
      meios: MEIOS,
      funcionarios: funcs.map((f) => ({
        ...f,
        comissao: Object.fromEntries(TIPOS.flatMap((t) => MEIOS.map((m) => [`${t}_${m}`, gestor.get(f.id)?.[`${t}_${m}`] ?? 0]))),
        comissao_clipp: clipp.get(f.id) || {},
        meta_produto: metas.get(f.id)?.meta_produto || 0,
        meta_servico: metas.get(f.id)?.meta_servico || 0,
        rank: metas.get(f.id)?.rank ?? true,
      })),
    };
  });
}

function pct(v) {
  const n = Math.round(num(v) * 10000) / 10000;
  if (n < 0 || n > 100) throw new Error('O percentual precisa ficar entre 0 e 100.');
  return n;
}

async function salvarFuncionario(id, body) {
  const idFunc = num(id);
  return comBase(async (db) => {
    const existe = await query(db, 'SELECT ID_FUNCIONARIO FROM TB_FUNCIONARIO WHERE ID_FUNCIONARIO = ?', [idFunc]);
    if (!existe.length) throw new Error('Funcionário não encontrado.');
    await withTransaction(db, async (tx) => {
      if (body?.comissao && typeof body.comissao === 'object') {
        for (const t of TIPOS) {
          for (const m of MEIOS) {
            const k = `${t}_${m}`;
            if (!Object.prototype.hasOwnProperty.call(body.comissao, k)) continue;
            await query(tx, `
              UPDATE OR INSERT INTO GESTOR_FUNC_COMISSAO (ID_FUNCIONARIO, TIPO, MEIO, PERCENTUAL)
              VALUES (?, ?, ?, ?) MATCHING (ID_FUNCIONARIO, TIPO, MEIO)`, [idFunc, t, m, pct(body.comissao[k])]);
          }
        }
      }
      if (body && (body.meta_produto != null || body.meta_servico != null || body.rank != null)) {
        const atual = (await query(tx, 'SELECT META_PRODUTO, META_SERVICO, PARTICIPA_RANK FROM GESTOR_FUNC_META WHERE ID_FUNCIONARIO = ?', [idFunc]))[0] || {};
        const metaP = body.meta_produto != null ? Math.max(0, r2(body.meta_produto)) : r2(atual.META_PRODUTO);
        const metaS = body.meta_servico != null ? Math.max(0, r2(body.meta_servico)) : r2(atual.META_SERVICO);
        const rank = body.rank != null ? (body.rank ? 'S' : 'N') : (String(atual.PARTICIPA_RANK || 'S').trim() || 'S');
        await query(tx, `
          UPDATE OR INSERT INTO GESTOR_FUNC_META (ID_FUNCIONARIO, META_PRODUTO, META_SERVICO, PARTICIPA_RANK)
          VALUES (?, ?, ?, ?) MATCHING (ID_FUNCIONARIO)`, [idFunc, metaP, metaS, rank]);
      }
    });
    return { id: idFunc };
  });
}

/* ------------------------------------------------------------------ */
/* Metas coletivas e prêmios                                           */
/* ------------------------------------------------------------------ */

async function lerPremios(db) {
  const rows = await query(db, 'SELECT * FROM GESTOR_META_PREMIO ORDER BY ORDEM, ID');
  return rows.map((r) => ({
    id: num(r.ID),
    tipo: String(r.TIPO || 'I').trim() === 'C' ? 'coletiva' : 'individual',
    alvo: { P: 'produto', S: 'servico' }[String(r.ALVO || 'T').trim()] || 'total',
    descricao: txt(r.DESCRICAO),
    valor_meta: r2(r.VALOR_META),
    premio: txt(r.PREMIO),
    ativo: String(r.ATIVO || 'S').trim() !== 'N',
  }));
}

async function listarPremios() {
  return comBase(async (db) => ({ premios: await lerPremios(db) }));
}

async function salvarPremio(body) {
  const descricao = txt(body?.descricao, 120);
  const premio = txt(body?.premio, 120);
  if (!premio) throw new Error('Informe o prêmio (ex.: 1 folga, PIX de R$ 200).');
  const tipo = body?.tipo === 'coletiva' ? 'C' : 'I';
  const alvo = body?.alvo === 'produto' ? 'P' : body?.alvo === 'servico' ? 'S' : 'T';
  const valor = Math.max(0, r2(body?.valor_meta));
  if (tipo === 'C' && !(valor > 0)) throw new Error('Informe o valor da meta coletiva.');
  return comBase(async (db) => {
    let id = num(body?.id);
    if (!id) {
      id = num((await query(db, 'SELECT GEN_ID(GESTOR_GEN_META, 1) AS ID FROM RDB$DATABASE'))[0]?.ID);
      await query(db, `
        INSERT INTO GESTOR_META_PREMIO (ID, TIPO, ALVO, DESCRICAO, VALOR_META, PREMIO, ATIVO, ORDEM)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?)`, [id, tipo, alvo, descricao, valor, premio, body?.ativo === false ? 'N' : 'S', id]);
    } else {
      await query(db, `
        UPDATE GESTOR_META_PREMIO SET TIPO = ?, ALVO = ?, DESCRICAO = ?, VALOR_META = ?, PREMIO = ?, ATIVO = ? WHERE ID = ?`, [
        tipo, alvo, descricao, valor, premio, body?.ativo === false ? 'N' : 'S', id]);
    }
    return { id };
  });
}

async function excluirPremio(id) {
  return comBase(async (db) => {
    await query(db, 'DELETE FROM GESTOR_META_PREMIO WHERE ID = ?', [num(id)]);
    return { id: num(id) };
  });
}

/* ------------------------------------------------------------------ */
/* Vendedor por item (gravado ao finalizar a O.S como venda)           */
/* ------------------------------------------------------------------ */

/**
 * Grava o vendedor de cada item da venda e, na fonte Clipp, o percentual do item (TB_NFV_ITEM_COMISSAO),
 * para o relatório do próprio Clipp também enxergar.
 * itens: [{ idNfvItem, servico, id_funcionario, meio }]
 */
async function registrarItens(tx, idVenda, itens, origem = {}) {
  await garantirEsquemaTx(tx);
  const cfg = lerConfig();
  const gestor = cfg.fonte === 'gestor' ? await tabelaGestor(tx) : null;
  const clipp = cfg.fonte === 'clipp' ? await tabelaClipp(tx) : null;
  for (const it of itens) {
    const idFunc = num(it.id_funcionario);
    const tipo = it.servico ? 'S' : 'P';
    const percentual = percentualDe(cfg.fonte, gestor, clipp, idFunc, tipo, it.meio);
    await query(tx, `
      UPDATE OR INSERT INTO GESTOR_VENDA_ITEM_VEND (ID_NFVITEM, ID_NFVENDA, ID_FUNCIONARIO, TIPO, ORIGEM, ID_ORIGEM, PERCENTUAL)
      VALUES (?, ?, ?, ?, ?, ?, ?) MATCHING (ID_NFVITEM)`, [
      it.idNfvItem, idVenda, idFunc, tipo, txt(origem.tipo, 4) || 'OS', num(origem.id) || null, percentual,
    ]);
    if (cfg.fonte === 'clipp' && hasTable('TB_NFV_ITEM_COMISSAO') && percentual > 0) {
      await query(tx, 'UPDATE OR INSERT INTO TB_NFV_ITEM_COMISSAO (ID_NFVITEM, POR_COMISSAO) VALUES (?, ?) MATCHING (ID_NFVITEM)', [
        it.idNfvItem, percentual]);
    }
  }
}

async function garantirEsquemaTx(tx) {
  if (esquemaPronto) return;
  const falta = Object.keys(TABELAS).filter((t) => !hasTable(t));
  if (falta.length) throw new Error('As tabelas de comissão ainda não foram criadas. Abra a aba Comissões em Configurações uma vez.');
}

function percentualDe(fonte, gestor, clipp, idFunc, tipo, meio) {
  if (fonte === 'gestor') return num(gestor?.get(idFunc)?.[`${tipo}_${meio}`]);
  const t = clipp?.get(idFunc) || {};
  if (meio === 'pix') return num(t.vista);
  return num(t[meio]);
}

/* ------------------------------------------------------------------ */
/* Leitura das vendas por vendedor (base do relatório e do rank)       */
/* ------------------------------------------------------------------ */

function meioDaForma(f) {
  const meio = String(f.MEIO || '').trim();
  if (meio === '17') return 'pix';
  if (meio === '05') return 'prazo';
  if (String(f.TRANSACAO || '').trim() === 'S' || ['03', '04'].includes(String(f.NFCE || '').trim())) return 'cartao';
  const nfce = String(f.NFCE || '').trim();
  if (nfce === '05') return 'prazo';
  if (nfce === '17') return 'pix';
  return 'vista';
}

/**
 * O Firebird 2.5 não aceita BETWEEN nem parâmetro comparado com a subconsulta da data ("Feature is not supported"):
 * a data vai no SQL com >= e <=, conferida aqui.
 */
function dataSegura(v) {
  const s = String(v || '').slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s) || Number.isNaN(Date.parse(`${s}T12:00:00Z`))) throw new Error('Data inválida.');
  return s;
}

/** Data da venda: GR convertida em fiscal fica na data original (TB_GR_CONVERTIDO), como no dashboard. */
function sqlDataVenda() {
  return hasTable('TB_GR_CONVERTIDO')
    ? 'COALESCE((SELECT FIRST 1 G.DT_EMISSAO FROM TB_GR_CONVERTIDO G WHERE G.ID_NFVENDA = N.ID_NFVENDA), N.DT_EMISSAO)'
    : 'N.DT_EMISSAO';
}

/**
 * Itens vendidos no período, com vendedor, tipo (P/S), valor líquido, devolução e o meio de pagamento da venda.
 * Inclui as canceladas (marcadas) para o relatório mostrar.
 */
async function itensVendidos(db, de, ate, { incluirCanceladas = false } = {}) {
  await garantirEsquema(db);
  const dataVenda = sqlDataVenda();
  const temVend = hasTable('GESTOR_VENDA_ITEM_VEND');
  const temDev = hasTable('TB_NFC_ITEM_DEVOLUCAO');
  const temCom = hasTable('TB_NFV_ITEM_COMISSAO');
  const rows = await query(db, `
    SELECT N.ID_NFVENDA, ${dataVenda} AS DATA, TRIM(N.NF_MODELO) AS MODELO, N.NF_NUMERO, TRIM(N.STATUS) AS STATUS,
           N.ID_VENDEDOR, N.ID_CLIENTE, TRIM(C.NOME) AS CLIENTE,
           I.ID_NFVITEM, I.ID_IDENTIFICADOR, I.QTD_ITEM, I.VLR_TOTAL, I.VLR_DESC, COALESCE(I.VLR_DESPESA, 0) AS VLR_DESPESA, TRIM(E.DESCRICAO) AS DESCRICAO,
           IIF(S.ID_IDENTIFICADOR IS NOT NULL AND P.ID_IDENTIFICADOR IS NULL, 'S', 'P') AS TIPO,
           ${temVend ? 'V.ID_FUNCIONARIO AS VEND_ITEM, V.PERCENTUAL AS PCT_GESTOR,' : 'CAST(NULL AS INTEGER) AS VEND_ITEM, CAST(NULL AS NUMERIC(9,4)) AS PCT_GESTOR,'}
           ${temCom ? 'IC.POR_COMISSAO AS PCT_CLIPP,' : 'CAST(NULL AS NUMERIC(9,4)) AS PCT_CLIPP,'}
           ${temDev ? '(SELECT COALESCE(SUM(D.QTD_ITEM), 0) FROM TB_NFC_ITEM_DEVOLUCAO D WHERE D.ID_ITEM_NFC = I.ID_NFVITEM)' : '0'} AS QTD_DEV
    FROM TB_NFVENDA N
    JOIN TB_NFV_ITEM I ON I.ID_NFVENDA = N.ID_NFVENDA
    JOIN TB_EST_IDENTIFICADOR IDN ON IDN.ID_IDENTIFICADOR = I.ID_IDENTIFICADOR
    JOIN TB_ESTOQUE E ON E.ID_ESTOQUE = IDN.ID_ESTOQUE
    LEFT JOIN TB_EST_SERVICO S ON S.ID_IDENTIFICADOR = I.ID_IDENTIFICADOR
    LEFT JOIN TB_EST_PRODUTO P ON P.ID_IDENTIFICADOR = I.ID_IDENTIFICADOR
    LEFT JOIN TB_CLIENTE C ON C.ID_CLIENTE = N.ID_CLIENTE
    ${temVend ? 'LEFT JOIN GESTOR_VENDA_ITEM_VEND V ON V.ID_NFVITEM = I.ID_NFVITEM' : ''}
    ${temCom ? 'LEFT JOIN TB_NFV_ITEM_COMISSAO IC ON IC.ID_NFVITEM = I.ID_NFVITEM' : ''}
    WHERE N.ENT_SAI = '1' AND TRIM(N.NF_MODELO) IN ('GR', '65', '55', '59')
      ${incluirCanceladas ? '' : "AND TRIM(N.STATUS) NOT IN ('C', 'X', 'I')"}
      AND ${dataVenda} >= '${dataSegura(de)}' AND ${dataVenda} <= '${dataSegura(ate)}'`);
  // Meio de pagamento de cada venda, proporcional ao valor de cada forma.
  const ids = [...new Set(rows.map((r) => num(r.ID_NFVENDA)))];
  const formas = new Map();
  for (let i = 0; i < ids.length; i += 500) {
    const lote = ids.slice(i, i + 500);
    if (!lote.length) continue;
    const f = await query(db, `
      SELECT F.ID_NFVENDA, F.VLR_PAGTO, TRIM(F.MEIO_PAGTO) AS MEIO, TRIM(F.TRANSACAO_CONFIRMADA) AS TRANSACAO, TRIM(FN.ID_NFCE) AS NFCE
      FROM TB_NFVENDA_FMAPAGTO_NFCE F LEFT JOIN TB_FORMA_PAGTO_NFCE FN ON FN.ID_FMANFCE = F.ID_FMANFCE
      WHERE F.ID_NFVENDA IN (${lote.join(',')})`);
    for (const x of f) {
      const id = num(x.ID_NFVENDA);
      if (!formas.has(id)) formas.set(id, []);
      formas.get(id).push({ meio: meioDaForma(x), valor: num(x.VLR_PAGTO) });
    }
  }
  return rows.map((r) => {
    const qtd = num(r.QTD_ITEM);
    // Valor do item: total (qtd × unitário) − desconto + acréscimo. O frete rateado não comissiona.
    const liquido = r2(num(r.VLR_TOTAL) - num(r.VLR_DESC) + num(r.VLR_DESPESA));
    const dev = Math.min(qtd, num(r.QTD_DEV));
    const devolvido = qtd > 0 ? r2((liquido * dev) / qtd) : 0;
    const pags = formas.get(num(r.ID_NFVENDA)) || [{ meio: 'vista', valor: 1 }];
    const somaPags = pags.reduce((s, p) => s + p.valor, 0) || 1;
    return {
      id_venda: num(r.ID_NFVENDA),
      data: r.DATA instanceof Date ? r.DATA.toISOString().slice(0, 10) : String(r.DATA || '').slice(0, 10),
      modelo: String(r.MODELO || ''),
      numero: num(r.NF_NUMERO),
      cancelada: ['C', 'X', 'I'].includes(String(r.STATUS || '')),
      id_vendedor: r.VEND_ITEM != null ? num(r.VEND_ITEM) : num(r.ID_VENDEDOR),
      id_cliente: num(r.ID_CLIENTE),
      cliente: txt(r.CLIENTE),
      id_item: num(r.ID_NFVITEM),
      descricao: txt(r.DESCRICAO),
      tipo: String(r.TIPO || '').trim() === 'S' ? 'S' : 'P',
      qtd,
      valor: liquido,
      devolvido,
      base: r2(liquido - devolvido),
      pct_gestor: r.PCT_GESTOR != null ? num(r.PCT_GESTOR) : null,
      pct_clipp: r.PCT_CLIPP != null ? num(r.PCT_CLIPP) : null,
      meios: pags.map((p) => ({ meio: p.meio, fracao: p.valor / somaPags })),
    };
  });
}

/* ------------------------------------------------------------------ */
/* Relatório de comissões                                              */
/* ------------------------------------------------------------------ */

/** Quanto de cada venda foi recebido (fração 0..1) até a data, e a situação. Dinheiro/PIX/cartão contam como recebido. */
async function recebimentoDasVendas(db, ids, ate) {
  const out = new Map();
  for (let i = 0; i < ids.length; i += 500) {
    const lote = ids.slice(i, i + 500);
    if (!lote.length) continue;
    const pags = await query(db, `
      SELECT F.ID_NFVENDA, F.ID_NUMPAG, F.VLR_PAGTO,
             (SELECT COUNT(*) FROM TB_NFV_CTAREC NC WHERE NC.ID_NUMPAG = F.ID_NUMPAG) AS TITULOS,
             (SELECT COALESCE(SUM(R.VLR_CTAREC), 0) FROM TB_NFV_CTAREC NC JOIN TB_CONTA_RECEBER R ON R.ID_CTAREC = NC.ID_CTAREC
               WHERE NC.ID_NUMPAG = F.ID_NUMPAG) AS VALOR_TITULOS,
             (SELECT COALESCE(SUM(COALESCE(B.VLR_RECEB, 0) - COALESCE(B.VLR_JURO, 0) - COALESCE(B.VLR_ACRESC, 0) + COALESCE(B.VLR_DESC, 0)), 0)
                FROM TB_NFV_CTAREC NC JOIN TB_CTAREC_BAIXA B ON B.ID_CTAREC = NC.ID_CTAREC
               WHERE NC.ID_NUMPAG = F.ID_NUMPAG AND B.DT_BAIXA <= ?) AS BAIXADO
      FROM TB_NFVENDA_FMAPAGTO_NFCE F WHERE F.ID_NFVENDA IN (${lote.join(',')})`, [ate]);
    const porVenda = new Map();
    for (const p of pags) {
      const id = num(p.ID_NFVENDA);
      if (!porVenda.has(id)) porVenda.set(id, { total: 0, recebido: 0 });
      const v = porVenda.get(id);
      const valor = num(p.VLR_PAGTO);
      v.total += valor;
      if (!num(p.TITULOS)) v.recebido += valor; // à vista: recebeu na venda
      else {
        const vt = num(p.VALOR_TITULOS) || valor;
        v.recebido += valor * Math.min(1, num(p.BAIXADO) / vt);
      }
    }
    for (const [id, v] of porVenda) {
      const fracao = v.total > 0 ? Math.min(1, v.recebido / v.total) : 1;
      out.set(id, { fracao, situacao: fracao >= 0.9999 ? 'recebida' : fracao > 0.0001 ? 'parcial' : 'pendente' });
    }
  }
  return out;
}

/**
 * Relatório de comissões por vendedor.
 * modo 'finalizadas': vendas do período (data da venda).
 * modo 'recebidas': as mesmas vendas, com a situação do contas a receber (recebida, parcial ou pendente).
 * A comissão é sempre valor do item × percentual (nunca proporcional ao recebido). No modo 'recebidas' o total
 * fica separado em "de vendas já recebidas" e "aguardando o cliente pagar".
 */
async function relatorio(filtros = {}) {
  const hoje = isoHoje();
  const de = String(filtros.de || `${hoje.slice(0, 8)}01`).slice(0, 10);
  const ate = String(filtros.ate || hoje).slice(0, 10);
  const modo = filtros.modo === 'recebidas' ? 'recebidas' : 'finalizadas';
  const tipos = String(filtros.tipos || 'P,S').split(',').filter((t) => TIPOS.includes(t));
  const idVendedor = filtros.id_vendedor != null && filtros.id_vendedor !== '' ? num(filtros.id_vendedor) : null;
  return comBase(async (db) => {
    const cfg = lerConfig();
    const funcs = new Map((await lerFuncionarios(db, { comInativos: true })).map((f) => [f.id, f]));
    const gestor = await tabelaGestor(db);
    const clipp = await tabelaClipp(db);
    const itens = (await itensVendidos(db, de, ate, { incluirCanceladas: true }))
      .filter((i) => tipos.includes(i.tipo) && (idVendedor == null || i.id_vendedor === idVendedor));
    const receb = modo === 'recebidas'
      ? await recebimentoDasVendas(db, [...new Set(itens.filter((i) => !i.cancelada).map((i) => i.id_venda))], ate)
      : new Map();
    const porVendedor = new Map();
    for (const it of itens) {
      const id = it.id_vendedor;
      if (!porVendedor.has(id)) {
        porVendedor.set(id, {
          id, nome: funcs.get(id)?.nome || (id === 0 ? 'Supervisor' : `Vendedor ${id}`),
          vendas: new Map(), total_produtos: 0, total_servicos: 0, comissao_produtos: 0, comissao_servicos: 0,
          devolvido: 0, cancelado: 0, por_meio: new Map(),
        });
      }
      const v = porVendedor.get(id);
      if (!v.vendas.has(it.id_venda)) {
        v.vendas.set(it.id_venda, {
          id: it.id_venda, data: it.data, modelo: it.modelo, numero: it.numero, cliente: it.cliente, cancelada: it.cancelada,
          situacao: it.cancelada ? 'cancelada' : (receb.get(it.id_venda)?.situacao || (modo === 'recebidas' ? 'pendente' : 'finalizada')),
          fracao: it.cancelada ? 0 : (modo === 'recebidas' ? (receb.get(it.id_venda)?.fracao ?? 0) : 1),
          valor: 0, base: 0, comissao: 0, itens: [],
        });
      }
      const venda = v.vendas.get(it.id_venda);
      // Percentual: o gravado no item vale; senão a tabela da fonte escolhida, por meio de pagamento.
      let comissaoCheia = 0;
      const percentuais = [];
      for (const m of it.meios) {
        let p;
        // O percentual gravado na venda vale; zerado (cadastro feito depois da venda), vale a tabela atual.
        if (cfg.fonte === 'gestor') p = num(it.pct_gestor) > 0 && it.meios.length === 1 ? it.pct_gestor : percentualDe('gestor', gestor, null, id, it.tipo, m.meio);
        else p = num(it.pct_clipp) > 0 ? it.pct_clipp : percentualDe('clipp', null, clipp, id, it.tipo, m.meio);
        percentuais.push(p);
        comissaoCheia += (it.base * m.fracao * p) / 100;
        // Analítico: cada forma de pagamento com a sua parte do item, o percentual e a comissão.
        if (!it.cancelada) {
          const chave = `${m.meio}|${it.tipo}|${p}`;
          const pm = porVendedor.get(id).por_meio;
          if (!pm.has(chave)) pm.set(chave, { meio: m.meio, tipo: it.tipo, percentual: p, base: 0, comissao: 0, vendas: new Set() });
          const x = pm.get(chave);
          x.base += it.base * m.fracao;
          x.comissao += (it.base * m.fracao * p) / 100;
          x.vendas.add(it.id_venda);
        }
      }
      const comissao = it.cancelada ? 0 : r2(comissaoCheia);
      venda.valor = r2(venda.valor + it.valor);
      venda.base = r2(venda.base + (it.cancelada ? 0 : it.base));
      venda.comissao = r2(venda.comissao + comissao);
      venda.itens.push({
        id: it.id_item, descricao: it.descricao, tipo: it.tipo, qtd: it.qtd, valor: it.valor, devolvido: it.devolvido, base: it.cancelada ? 0 : it.base,
        // Mais de uma forma de pagamento com percentuais diferentes: mostra o percentual efetivo do item.
        percentual: it.base > 0 ? r2((comissaoCheia / it.base) * 100) : (percentuais[0] ?? 0), comissao,
      });
      if (it.cancelada) v.cancelado = r2(v.cancelado + it.valor);
      else {
        if (it.tipo === 'S') {
          v.total_servicos = r2(v.total_servicos + it.base);
          v.comissao_servicos = r2(v.comissao_servicos + comissao);
        } else {
          v.total_produtos = r2(v.total_produtos + it.base);
          v.comissao_produtos = r2(v.comissao_produtos + comissao);
        }
        v.devolvido = r2(v.devolvido + it.devolvido);
      }
    }
    const vendedores = [...porVendedor.values()].map((v) => {
      const vendas = [...v.vendas.values()].sort((a, b) => (a.data < b.data ? -1 : a.data > b.data ? 1 : a.id - b.id));
      const recebida = r2(vendas.filter((s) => s.situacao === 'recebida').reduce((t, s) => t + s.comissao, 0));
      const total = r2(v.comissao_produtos + v.comissao_servicos);
      const ordemMeio = { vista: 1, pix: 2, prazo: 3, cartao: 4 };
      const porMeio = [...v.por_meio.values()]
        .map((x) => ({ meio: x.meio, tipo: x.tipo, percentual: x.percentual, base: r2(x.base), comissao: r2(x.comissao), vendas: x.vendas.size }))
        .sort((a, b) => (a.tipo === b.tipo ? 0 : a.tipo === 'P' ? -1 : 1) || (ordemMeio[a.meio] || 9) - (ordemMeio[b.meio] || 9) || a.percentual - b.percentual);
      return { ...v, vendas, por_meio: porMeio, comissao_total: total, comissao_recebida: recebida, comissao_aguardando: r2(total - recebida) };
    }).sort((a, b) => b.comissao_total - a.comissao_total || a.nome.localeCompare(b.nome));
    const totais = vendedores.reduce((t, v) => ({
      produtos: r2(t.produtos + v.total_produtos),
      servicos: r2(t.servicos + v.total_servicos),
      comissao: r2(t.comissao + v.comissao_total),
      devolvido: r2(t.devolvido + v.devolvido),
      cancelado: r2(t.cancelado + v.cancelado),
      comissao_recebida: r2(t.comissao_recebida + v.comissao_recebida),
      comissao_aguardando: r2(t.comissao_aguardando + v.comissao_aguardando),
    }), { produtos: 0, servicos: 0, comissao: 0, devolvido: 0, cancelado: 0, comissao_recebida: 0, comissao_aguardando: 0 });
    return { de, ate, modo, fonte: cfg.fonte, tipos, vendedores, totais };
  });
}

/* ------------------------------------------------------------------ */
/* Rank de vendedores                                                  */
/* ------------------------------------------------------------------ */

const cacheFotos = new Map();

async function fotoFuncionario(db, id) {
  const chave = `${id}`;
  if (cacheFotos.has(chave)) return cacheFotos.get(chave);
  let url = '';
  try {
    const r = await query(db, 'SELECT FOTO FROM TB_FUNCIONARIO WHERE ID_FUNCIONARIO = ?', [id]);
    url = (await blobToDataUrl(r[0]?.FOTO)) || '';
  } catch { /* sem foto */ }
  if (cacheFotos.size > 200) cacheFotos.clear();
  cacheFotos.set(chave, url);
  return url;
}

async function rank(filtros = {}) {
  const hoje = isoHoje();
  const de = String(filtros.de || `${hoje.slice(0, 8)}01`).slice(0, 10);
  const ate = String(filtros.ate || hoje).slice(0, 10);
  return comBase(async (db) => {
    const cfg = lerConfig();
    const funcs = await lerFuncionarios(db, { comInativos: true });
    const metas = await lerMetas(db);
    const itens = await itensVendidos(db, de, ate);
    const ontem = somarDias(hoje, -1);
    const por = new Map();
    const base = (id) => {
      if (!por.has(id)) {
        const f = funcs.find((x) => x.id === id);
        por.set(id, {
          id, nome: f?.nome || (id === 0 ? 'Supervisor' : `Vendedor ${id}`), ativo: f ? f.ativo : true,
          produtos: 0, servicos: 0, qtd_produtos: 0, qtd_servicos: 0, vendas: new Set(), hoje: 0,
          meta_produto: metas.get(id)?.meta_produto || 0, meta_servico: metas.get(id)?.meta_servico || 0,
          participa: metas.get(id)?.rank ?? true,
        });
      }
      return por.get(id);
    };
    for (const it of itens) {
      const v = base(it.id_vendedor);
      if (it.tipo === 'S') {
        v.servicos = r2(v.servicos + it.base);
        v.qtd_servicos += Math.max(0, it.qtd - (it.devolvido > 0 && it.valor > 0 ? (it.qtd * it.devolvido) / it.valor : 0));
      } else {
        v.produtos = r2(v.produtos + it.base);
        v.qtd_produtos += Math.max(0, it.qtd - (it.devolvido > 0 && it.valor > 0 ? (it.qtd * it.devolvido) / it.valor : 0));
      }
      v.vendas.add(it.id_venda);
      if (it.data === hoje) v.hoje = r2(v.hoje + it.base);
    }
    // Quem tem meta aparece mesmo sem venda no período.
    for (const [id, m] of metas) {
      if (m.rank && (m.meta_produto > 0 || m.meta_servico > 0) && funcs.find((f) => f.id === id && f.ativo)) base(id);
    }
    const lista = [];
    for (const v of por.values()) {
      if (!v.participa) continue;
      const total = r2(v.produtos + v.servicos);
      lista.push({
        id: v.id,
        nome: v.nome,
        foto: await fotoFuncionario(db, v.id),
        produtos: v.produtos,
        servicos: v.servicos,
        total,
        hoje: v.hoje,
        qtd_produtos: Math.round(v.qtd_produtos * 100) / 100,
        qtd_servicos: Math.round(v.qtd_servicos * 100) / 100,
        vendas: v.vendas.size,
        meta_produto: v.meta_produto,
        meta_servico: v.meta_servico,
        pct_produto: v.meta_produto > 0 ? Math.round((v.produtos / v.meta_produto) * 1000) / 10 : null,
        pct_servico: v.meta_servico > 0 ? Math.round((v.servicos / v.meta_servico) * 1000) / 10 : null,
        falta_produto: v.meta_produto > 0 ? r2(Math.max(0, v.meta_produto - v.produtos)) : null,
        falta_servico: v.meta_servico > 0 ? r2(Math.max(0, v.meta_servico - v.servicos)) : null,
      });
    }
    lista.sort((a, b) => b.total - a.total || a.nome.localeCompare(b.nome));
    lista.forEach((v, i) => { v.posicao = i + 1; });
    const totais = lista.reduce((t, v) => ({
      produtos: r2(t.produtos + v.produtos), servicos: r2(t.servicos + v.servicos),
      qtd_produtos: t.qtd_produtos + v.qtd_produtos, qtd_servicos: t.qtd_servicos + v.qtd_servicos,
    }), { produtos: 0, servicos: 0, qtd_produtos: 0, qtd_servicos: 0 });
    totais.total = r2(totais.produtos + totais.servicos);
    const premios = (await lerPremios(db)).filter((p) => p.ativo).map((p) => {
      const valorAtual = p.alvo === 'produto' ? totais.produtos : p.alvo === 'servico' ? totais.servicos : totais.total;
      if (p.tipo === 'coletiva') {
        return {
          ...p,
          atual: valorAtual,
          pct: p.valor_meta > 0 ? Math.min(100, Math.round((valorAtual / p.valor_meta) * 1000) / 10) : 0,
          falta: r2(Math.max(0, p.valor_meta - valorAtual)),
          atingiu: valorAtual >= p.valor_meta && p.valor_meta > 0,
        };
      }
      // Individual: quem bate a própria meta (do cadastro) ou o valor do prêmio, se informado.
      const ganhadores = lista.filter((v) => {
        const atual = p.alvo === 'produto' ? v.produtos : p.alvo === 'servico' ? v.servicos : v.total;
        const alvo = p.valor_meta > 0 ? p.valor_meta
          : p.alvo === 'produto' ? v.meta_produto : p.alvo === 'servico' ? v.meta_servico : v.meta_produto + v.meta_servico;
        return alvo > 0 && atual >= alvo;
      }).map((v) => v.nome);
      return { ...p, ganhadores };
    });
    return {
      de, ate, ontem, atualizado: new Date().toISOString(), config: cfg.rank, vendedores: lista, totais, premios,
    };
  });
}

module.exports = {
  garantirEsquema,
  lerConfig,
  salvarConfig,
  listarEquipe,
  salvarFuncionario,
  listarPremios,
  salvarPremio,
  excluirPremio,
  registrarItens,
  relatorio,
  rank,
  MEIOS,
};
