'use strict';

const crypto = require('crypto');
const {
  withDb, query, hasTable, columnExists, activeTargets, writeTargets, withTransaction, nextGenIdSincronizado, refreshTables,
} = require('./db');
const { loadAppConfig, saveAppConfig } = require('./config');
const { sqlTimestamp, sqlDate, sqlTime } = require('./datetime');

/** O Clipp numera pelo primeiro; o trigger XX_TR_INC_PED_I da integração ManagePro, pelo segundo. */
const GENERATORS_ITEM_PEDIDO = ['GEN_TB_PED_VENDA_ITEM_ID', 'XX_GEN_TB_PEDI_I'];
/** O Clipp abre o próximo pedido com GEN_TB_DAV_ID. A integração ManagePro pode ter XX_GEN_ID_PEDIDO. */
const GENERATORS_PEDIDO = ['GEN_TB_DAV_ID', 'XX_GEN_ID_PEDIDO'];

/** Espera curta: o Clipp/ManagePro com o pedido ou a peça aberta em edição segura a linha. */
const ESPERA_BLOQUEIO_S = 8;

function erroDeBloqueio(err) {
  const texto = String(err?.message || err || '');
  if (!/deadlock|lock conflict|lock time-?out|concurrent update|update conflicts/i.test(texto)) return err;
  return new Error('O condicional ou o estoque de uma peça está aberto em outro programa (Clipp ou ManagePro). Feche a tela do pedido lá e tente de novo.');
}

async function geradoresPedido(db) {
  const gens = await query(db, `
    SELECT TRIM(RDB$GENERATOR_NAME) AS G FROM RDB$GENERATORS
    WHERE RDB$GENERATOR_NAME IN (${GENERATORS_PEDIDO.map(() => '?').join(',')})`, GENERATORS_PEDIDO);
  return gens
    .map((r) => String(r.G || '').trim())
    .filter((g) => /^[A-Z0-9_]+$/.test(g));
}

async function valorGerador(db, nome) {
  return num((await query(db, `SELECT GEN_ID(${nome}, 0) AS V FROM RDB$DATABASE`))[0]?.V);
}

async function proximoIdPedido(tx) {
  const seq = await query(tx, 'SELECT COALESCE(MAX(ID_PEDIDO), 0) + 1 AS ID FROM TB_PEDIDO_VENDA');
  let id = num(seq[0]?.ID);
  const atuais = [];
  for (const g of await geradoresPedido(tx)) {
    const v = await valorGerador(tx, g);
    atuais.push({ g, v });
    if (v + 1 > id) id = v + 1;
  }
  for (const { g, v } of atuais) {
    if (v < id) await query(tx, `SELECT GEN_ID(${g}, ${id - v}) AS V FROM RDB$DATABASE`);
  }
  return id;
}

/** O Clipp mostra o próximo número como GEN_ID(GEN_TB_DAV_ID, 0) + 1 e carrega as peças desse pedido. */
async function alinharGeradorPedido(db) {
  if (!hasTable('TB_PEDIDO_VENDA')) return 0;
  const max = num((await query(db, 'SELECT COALESCE(MAX(ID_PEDIDO), 0) AS ID FROM TB_PEDIDO_VENDA'))[0]?.ID);
  let movidos = 0;
  for (const g of await geradoresPedido(db)) {
    let v = await valorGerador(db, g);
    if (v >= max) continue;
    await query(db, `SELECT GEN_ID(${g}, ${max - v}) AS V FROM RDB$DATABASE`);
    v = await valorGerador(db, g);
    if (v < max) await query(db, `SELECT GEN_ID(${g}, ${max - v}) AS V FROM RDB$DATABASE`);
    movidos += 1;
  }
  return movidos;
}

function num(v) {
  const n = Number(v);
  return Number.isFinite(n) ? n : 0;
}

function dataBr(v) {
  if (!v) return '';
  const d = v instanceof Date ? v : new Date(v);
  if (Number.isNaN(d.getTime())) return String(v).slice(0, 10);
  return d.toLocaleDateString('pt-BR');
}

function horaBr(v) {
  if (!v) return '';
  if (v instanceof Date) {
    // O node-firebird monta o TIME no fuso do computador (1970-01-01 local): lê com os getters locais.
    const h = String(v.getHours()).padStart(2, '0');
    const m = String(v.getMinutes()).padStart(2, '0');
    return `${h}:${m}`;
  }
  const s = String(v);
  const m = s.match(/(\d{2}:\d{2})/);
  return m ? m[1] : s.slice(0, 5);
}

function reservaSim(v) {
  return String(v || '').trim().toUpperCase() === 'S';
}

function nomeGrade(descricao, grade, cor, tamanho) {
  const base = String(descricao || '').trim();
  if (String(grade || '').trim().toUpperCase() !== 'G') return base;
  return [base, String(cor || '').trim(), String(tamanho || '').trim()].filter(Boolean).join(' - ');
}

function foneCliente(row) {
  return String(row?.FONE_CELUL || row?.FONE_RESID || row?.FONE_COMER || '').trim();
}

function isoData(v) {
  if (!v) return '';
  const d = v instanceof Date ? v : new Date(v);
  if (Number.isNaN(d.getTime())) return '';
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

function mapPedido(r) {
  return {
    id: num(r.ID_PEDIDO),
    id_cliente: r.ID_CLIENTE == null ? null : num(r.ID_CLIENTE),
    cliente: String(r.CLIENTE || '').trim(),
    telefone: foneCliente(r),
    data: dataBr(r.DT_PEDIDO),
    horario: horaBr(r.HR_PEDIDO),
    validade: dataBr(r.DT_VALIDA),
    validade_iso: isoData(r.DT_VALIDA),
    id_funcionario: r.ID_VENDEDOR == null ? null : num(r.ID_VENDEDOR),
    vendedor: String(r.VENDEDOR || '').trim(),
    status: String(r.ID_STATUS ?? ''),
    status_label: String(r.STATUS || '').trim() || 'Sem status',
    reserva: reservaSim(r.RESERVA),
    obs: String(r.OBS || '').trim(),
    id_parcela: r.ID_PARCELA == null ? null : num(r.ID_PARCELA),
    pagamento: nomePagamento(r.ID_PARCELA, r.PAGAMENTO),
    total: num(r.TOTAL),
    origem: 'pedido',
  };
}

/** ID_PARCELA 1 é o "Nenhum" do Clipp. */
function nomePagamento(idParcela, descricao) {
  if (!num(idParcela) || num(idParcela) === 1) return '';
  return String(descricao || '').replace(/\s+/g, ' ').trim();
}

async function sqlPedido(db) {
  const temValidade = await columnExists(db, 'TB_PEDIDO_VENDA', 'DT_VALIDA');
  return `
  SELECT P.ID_PEDIDO, P.DT_PEDIDO, P.HR_PEDIDO, ${temValidade ? 'P.DT_VALIDA,' : ''} P.ID_STATUS, P.ID_CLIENTE, P.ID_VENDEDOR,
         CAST(SUBSTRING(P.OBSERVACAO FROM 1 FOR 4000) AS VARCHAR(4000)) AS OBS,
         S.DESCRICAO AS STATUS, S.RESERVA,
         CL.NOME AS CLIENTE, CL.FONE_CELUL, CL.FONE_RESID, CL.FONE_COMER,
         F.NOME AS VENDEDOR,
         P.ID_PARCELA, PA.DESCRICAO AS PAGAMENTO
  FROM TB_PEDIDO_VENDA P
  LEFT JOIN TB_PED_VENDA_STATUS S ON S.ID_STATUS = P.ID_STATUS
  LEFT JOIN TB_CLIENTE CL ON CL.ID_CLIENTE = P.ID_CLIENTE
  LEFT JOIN TB_FUNCIONARIO F ON F.ID_FUNCIONARIO = P.ID_VENDEDOR
  LEFT JOIN TB_PARCELAMENTO PA ON PA.ID_PARCELA = P.ID_PARCELA`;
}

/** Mesma lista do Clipp no pedido: parcelamentos ativos, cada um ligado à sua forma de pagamento. */
async function listarPagamentos() {
  return withDb(async (db) => {
    if (!hasTable('TB_PARCELAMENTO')) return [];
    const rows = await query(db, `
      SELECT PA.ID_PARCELA, PA.DESCRICAO, PA.ID_FMAPGTO, F.DESCRICAO AS FORMA
      FROM TB_PARCELAMENTO PA
      LEFT JOIN TB_FORMA_PAGTO_SIS F ON F.ID_FMAPGTO = PA.ID_FMAPGTO
      WHERE COALESCE(TRIM(PA.STATUS), 'A') = 'A' AND PA.ID_PARCELA <> 1
      ORDER BY PA.DESCRICAO`);
    return rows.map((r) => ({
      id_parcela: num(r.ID_PARCELA),
      descricao: String(r.DESCRICAO || '').replace(/\s+/g, ' ').trim(),
      id_fmapgto: num(r.ID_FMAPGTO) || 1,
      forma: String(r.FORMA || '').trim(),
    }));
  });
}

async function resolverPagamento(db, idParcela) {
  const id = num(idParcela);
  if (!id) throw new Error('Informe a forma de pagamento.');
  const rows = await query(db, `
    SELECT ID_PARCELA, ID_FMAPGTO, DESCRICAO FROM TB_PARCELAMENTO
    WHERE ID_PARCELA = ? AND COALESCE(TRIM(STATUS), 'A') = 'A'`, [id]);
  if (!rows.length) throw new Error('Forma de pagamento inválida ou inativa.');
  return {
    id_parcela: num(rows[0].ID_PARCELA),
    id_fmapgto: num(rows[0].ID_FMAPGTO) || 1,
    descricao: String(rows[0].DESCRICAO || '').replace(/\s+/g, ' ').trim(),
  };
}

async function listarStatus(db) {
  const rows = await query(db, `
    SELECT ID_STATUS, DESCRICAO, RESERVA
    FROM TB_PED_VENDA_STATUS
    WHERE COALESCE(STATUS, 'A') = 'A'
    ORDER BY DESCRICAO`);
  return rows.map((r) => ({
    id: num(r.ID_STATUS),
    descricao: String(r.DESCRICAO || '').trim(),
    reserva: reservaSim(r.RESERVA),
  }));
}

/**
 * Número do condicional, nome ou apelido do cliente.
 * Com a sincronização ligada, também acha pela O.S: número, defeito, solução,
 * observação, quem trouxe, técnico e a observação do pedido (as importadas do NEO).
 */
function montarBuscaPedido(busca, temApelido, temOs, sincroniza) {
  const termo = String(busca || '').trim();
  if (!termo) return null;
  const partes = termo.split(/\s+/).map((p) => p.trim()).filter(Boolean);
  const lista = partes.length ? partes : [termo];
  const where = [];
  const params = [];
  const whereSemObs = [];
  const paramsSemObs = [];
  for (const p of lista) {
    const n = Number(p);
    const idOk = /^\d+$/.test(p) && Number.isSafeInteger(n) && n > 0 && n <= 2147483647;
    const campos = [];
    const vals = [];
    if (idOk) {
      campos.push('P.ID_PEDIDO = ?');
      vals.push(n);
      if (temOs) {
        campos.push('EXISTS (SELECT 1 FROM GESTOR_OS OX WHERE OX.ID_PEDIDO = P.ID_PEDIDO AND OX.ID_OS = ?)');
        vals.push(n);
      }
    }
    campos.push(`UPPER(COALESCE(CL.NOME, '')) CONTAINING UPPER(?)`);
    vals.push(p);
    if (temApelido) {
      campos.push(`EXISTS (SELECT 1 FROM GESTOR_CLI_APELIDO AP WHERE AP.ID_CLIENTE = CL.ID_CLIENTE AND UPPER(COALESCE(AP.APELIDO, '')) CONTAINING UPPER(?))`);
      vals.push(p);
    }
    if (sincroniza && temOs) {
      campos.push(`EXISTS (
        SELECT 1 FROM GESTOR_OS OX
        LEFT JOIN TB_FUNCIONARIO FT ON FT.ID_FUNCIONARIO = OX.ID_TECNICO
        WHERE OX.ID_PEDIDO = P.ID_PEDIDO AND (
          UPPER(COALESCE(OX.EQUIPAMENTO, '')) CONTAINING UPPER(?)
          OR UPPER(COALESCE(OX.DEFEITO, '')) CONTAINING UPPER(?)
          OR UPPER(COALESCE(OX.SOLUCAO, '')) CONTAINING UPPER(?)
          OR UPPER(COALESCE(OX.OBS, '')) CONTAINING UPPER(?)
          OR UPPER(COALESCE(OX.QUEM_TROUXE, '')) CONTAINING UPPER(?)
          OR UPPER(COALESCE(OX.AUTORIZACAO, '')) CONTAINING UPPER(?)
          OR UPPER(COALESCE(FT.NOME, '')) CONTAINING UPPER(?)
        ))`);
      vals.push(p, p, p, p, p, p, p);
    }
    whereSemObs.push(`(${campos.join(' OR ')})`);
    paramsSemObs.push(...vals);
    if (sincroniza) {
      where.push(`(${campos.join(' OR ')} OR UPPER(CAST(SUBSTRING(P.OBSERVACAO FROM 1 FOR 1000) AS VARCHAR(1000))) CONTAINING UPPER(?))`);
      params.push(...vals, p);
    } else {
      where.push(`(${campos.join(' OR ')})`);
      params.push(...vals);
    }
  }
  return { where, params, whereSemObs, paramsSemObs };
}

async function tabelaApelido(db) {
  try {
    await require('./clientes').ensureApelido(db);
    return true;
  } catch (e) {
    console.warn('Apelido:', e.message);
    return false;
  }
}

/**
 * A O.S grava nas mesmas tabelas do condicional e fica marcada em GESTOR_PEDIDO_ORIGEM.
 * O Condicional lista tudo menos esses pedidos (inclusive os abertos no Clipp).
 */
async function filtroSemOs(db) {
  // Sincronizado: o pedido da O.S também é condicional e aparece aqui, com a etiqueta da O.S.
  if (Number(loadAppConfig().sincronizar_os_condicional) === 1) return '';
  const tem = await query(db, `
    SELECT 1 AS OK FROM RDB$RELATIONS WHERE TRIM(RDB$RELATION_NAME) = 'GESTOR_PEDIDO_ORIGEM'`);
  if (!tem.length) return '';
  return `NOT EXISTS (SELECT 1 FROM GESTOR_PEDIDO_ORIGEM GPO WHERE GPO.ID_PEDIDO = P.ID_PEDIDO AND GPO.ORIGEM = 'OS')`;
}

async function listar(statusFiltro, busca) {
  return withDb(async (db) => {
    if (!hasTable('TB_PEDIDO_VENDA') || !hasTable('TB_PED_VENDA_ITEM')) {
      return { disponivel: false, itens: [], statuses: [], aviso: 'Esta base não tem pedido de venda.' };
    }
    const filtro = String(statusFiltro || 'todos').trim().toLowerCase();
    const where = [];
    const params = [];
    if (filtro === 'todos' || filtro === '') {
      /* sem filtro de status */
    } else if (filtro === 'reservado') {
      where.push(`TRIM(S.RESERVA) = 'S'`);
    } else if (/^\d+$/.test(filtro)) {
      where.push('P.ID_STATUS = ?');
      params.push(Number(filtro));
    }
    const temOs = (await query(db, `SELECT 1 AS OK FROM RDB$RELATIONS WHERE TRIM(RDB$RELATION_NAME) = 'GESTOR_OS'`)).length > 0;
    const sincroniza = Number(loadAppConfig().sincronizar_os_condicional) === 1;
    const extra = montarBuscaPedido(busca, await tabelaApelido(db), temOs, sincroniza);
    const semOs = await filtroSemOs(db);
    const corpo = (await sqlPedido(db)).replace(/^\s*SELECT\s*/i, '');
    const lerLista = async (trechos, valores) => query(db, `
      SELECT FIRST 200 ${corpo}
      ${trechos.length ? `WHERE ${trechos.join(' AND ')}` : ''}
      ORDER BY P.DT_PEDIDO DESC, P.HR_PEDIDO DESC, P.ID_PEDIDO DESC`, valores);
    const montar = (buscaWhere, buscaParams) => {
      const trechos = [...where, ...(buscaWhere || [])];
      const valores = [...params, ...(buscaParams || [])];
      if (semOs) trechos.push(semOs);
      return { trechos, valores };
    };
    let rows;
    const comObs = montar(extra?.where, extra?.params);
    try {
      rows = await lerLista(comObs.trechos, comObs.valores);
    } catch (err) {
      if (!sincroniza || !extra) throw err;
      console.warn('Busca do condicional sem a observação do pedido:', err.message);
      const sem = montar(extra.whereSemObs, extra.paramsSemObs);
      rows = await lerLista(sem.trechos, sem.valores);
    }
    const totais = await query(db, `
      SELECT I.ID_PEDIDO, SUM(COALESCE(I.VLR_TOTAL, 0)) AS TOTAL
      FROM TB_PED_VENDA_ITEM I
      WHERE I.ID_PEDIDO IN (${rows.length ? rows.map(() => '?').join(',') : '0'})
        AND COALESCE(TRIM(I.ITEM_CANCEL), 'N') <> 'S'
      GROUP BY I.ID_PEDIDO`, rows.map((r) => num(r.ID_PEDIDO)));
    const porId = new Map(totais.map((r) => [num(r.ID_PEDIDO), num(r.TOTAL)]));
    return {
      disponivel: true,
      filtro,
      aviso: '',
      statuses: await listarStatus(db),
      itens: await (async () => {
        const lista = rows.map((r) => ({ ...mapPedido(r), total: porId.get(num(r.ID_PEDIDO)) || 0 }));
        if (Number(loadAppConfig().sincronizar_os_condicional) !== 1) return lista;
        const ligadas = await require('./os').osDosPedidos(db, lista.map((d) => d.id));
        return lista.map((d) => (ligadas.has(num(d.id)) ? { ...d, os: { id: ligadas.get(num(d.id)).id, status: ligadas.get(num(d.id)).status } } : d));
      })(),
    };
  });
}

async function itensDoPedido(db, appCfg, idPedido) {
  const t = activeTargets(appCfg)[0]?.tables;
  if (!t) throw new Error('Estoque não encontrado nesta base.');
  const temTipo = await columnExists(db, t.estoque, 'ID_TIPOITEM');
  const sqlTipo = `COALESCE(NULLIF(TRIM(LEADING '0' FROM TRIM(E.ID_TIPOITEM)), ''), '0')`;
  const itens = await query(db, `
    SELECT I.ID_ITEMPED, I.ID_IDENTIFICADOR, I.QTD_ITEM, I.VLR_UNIT, I.VLR_DESC, I.VLR_TOTAL, I.ITEM_CANCEL,
           E.DESCRICAO, E.GRADE_SERIE, E.UNI_MEDIDA, ${temTipo ? `${sqlTipo} AS TIPO,` : ''} N1.DESCRICAO AS COR, N2.DESCRICAO AS TAMANHO
    FROM TB_PED_VENDA_ITEM I
    LEFT JOIN ${t.identificador} IDN ON IDN.ID_IDENTIFICADOR = I.ID_IDENTIFICADOR
    LEFT JOIN ${t.estoque} E ON E.ID_ESTOQUE = IDN.ID_ESTOQUE
    LEFT JOIN ${t.produto} P ON P.ID_IDENTIFICADOR = I.ID_IDENTIFICADOR
    LEFT JOIN ${t.nivel1} N1 ON N1.ID_NIVEL1 = P.ID_NIVEL1
    LEFT JOIN ${t.nivel2} N2 ON N2.ID_NIVEL2 = P.ID_NIVEL2
    WHERE I.ID_PEDIDO = ?
      AND COALESCE(TRIM(I.ITEM_CANCEL), 'N') <> 'S'
    ORDER BY I.ID_ITEMPED`, [idPedido]);
  return itens.map((r) => {
    const qtd = num(r.QTD_ITEM);
    const unit = num(r.VLR_UNIT);
    const bruto = Math.round(qtd * unit * 100) / 100;
    return {
      id: num(r.ID_ITEMPED),
      id_identificador: num(r.ID_IDENTIFICADOR),
      descricao: nomeGrade(r.DESCRICAO, r.GRADE_SERIE, r.COR, r.TAMANHO),
      qtd,
      prc_unit: unit,
      desconto: num(r.VLR_DESC),
      acrescimo: Math.max(0, Math.round((num(r.VLR_TOTAL) - bruto) * 100) / 100),
      total: num(r.VLR_TOTAL),
      uni_medida: String(r.UNI_MEDIDA || '').trim(),
      servico: temTipo && String(r.TIPO || '').trim() === '9',
    };
  });
}

async function detalhe(id) {
  const codigo = num(id);
  if (!codigo) throw new Error('Condicional inválido.');
  return withDb(async (db, appCfg) => {
    if (!hasTable('TB_PEDIDO_VENDA')) throw new Error('Esta base não tem pedido de venda.');
    const cab = await query(db, `${await sqlPedido(db)} WHERE P.ID_PEDIDO = ?`, [codigo]);
    if (!cab.length) throw new Error('Condicional não encontrado.');
    const doc = mapPedido(cab[0]);
    doc.itens = await itensDoPedido(db, appCfg, codigo);
    Object.assign(doc, await totaisCondicional(db, codigo));
    doc.subtotal = doc.itens.reduce((s, it) => s + Math.max(0, num(it.total) - num(it.desconto)), 0);
    doc.total = totalDocumento(doc);
    const idReprovado = await statusReprovado(db);
    doc.importado = await pedidoImportado(db, codigo);
    doc.pode_reprovar = !doc.importado && !!idReprovado && String(idReprovado) !== doc.status;
    doc.status_reprovado = idReprovado;
    if (Number(loadAppConfig().sincronizar_os_condicional) === 1) {
      const ligadas = await require('./os').osDosPedidos(db, [codigo]);
      doc.os = ligadas.get(codigo) || null;
    }
    return doc;
  });
}

async function reservasDoProduto(db, id) {
  if (!hasTable('V_RESERVAS')) return [];
  const rows = await query(db, `
    SELECT ID_PRODUTO, DESCRICAO, TIPO, NUMERO, QTD_RESERVADA, DT_DOCUMENTO, CLIENTE
    FROM V_RESERVAS
    WHERE ID_PRODUTO = ?
    ORDER BY DT_DOCUMENTO DESC`, [id]);
  return rows.map((r) => ({
    tipo: String(r.TIPO || '').trim(),
    numero: num(r.NUMERO),
    qtd: num(r.QTD_RESERVADA),
    data: dataBr(r.DT_DOCUMENTO),
    cliente: String(r.CLIENTE || '').trim(),
    descricao: String(r.DESCRICAO || '').trim(),
    origem: 'reserva',
  }));
}

async function doProduto(idIdentificador) {
  const id = num(idIdentificador);
  if (!id) throw new Error('Produto inválido.');
  return withDb(async (db, appCfg) => {
    const reservas = await reservasDoProduto(db, id);
    if (!hasTable('TB_PEDIDO_VENDA')) return { reservas, condicionais: [] };
    const semOs = await filtroSemOs(db);
    const rows = await query(db, `
      ${await sqlPedido(db)}
      WHERE EXISTS (
        SELECT 1 FROM TB_PED_VENDA_ITEM I
        WHERE I.ID_PEDIDO = P.ID_PEDIDO
          AND I.ID_IDENTIFICADOR = ?
          AND COALESCE(TRIM(I.ITEM_CANCEL), 'N') <> 'S'
      )
        AND TRIM(S.RESERVA) = 'S'
        ${semOs ? `AND ${semOs}` : ''}
      ORDER BY P.DT_PEDIDO DESC, P.ID_PEDIDO DESC`, [id]);
    const condicionais = [];
    for (const r of rows) {
      const doc = mapPedido(r);
      doc.itens = await itensDoPedido(db, appCfg, doc.id);
      const desta = doc.itens.find((it) => it.id_identificador === id);
      doc.qtd = desta ? desta.qtd : 0;
      doc.total = doc.itens.reduce((s, it) => s + num(it.total), 0);
      condicionais.push(doc);
    }
    const numeros = new Set(condicionais.map((c) => c.id));
    return {
      condicionais,
      reservas: reservas.filter((r) => !/ped/i.test(r.tipo) || !numeros.has(r.numero)),
    };
  });
}

async function buscarClientes(q) {
  const termo = String(q || '').trim();
  if (termo.length < 1) return [];
  return withDb(async (db) => {
    const temApelido = await tabelaApelido(db);
    const rows = await query(db, `
      SELECT FIRST 12 C.ID_CLIENTE, C.NOME, C.FONE_CELUL, C.FONE_RESID${temApelido ? ', AP.APELIDO' : ''}
      FROM TB_CLIENTE C
      ${temApelido ? 'LEFT JOIN GESTOR_CLI_APELIDO AP ON AP.ID_CLIENTE = C.ID_CLIENTE' : ''}
      WHERE UPPER(C.NOME) CONTAINING UPPER(?)
        ${temApelido ? `OR UPPER(COALESCE(AP.APELIDO, '')) CONTAINING UPPER(?)` : ''}
      ORDER BY C.NOME`, temApelido ? [termo, termo] : [termo]);
    return rows.map((r) => ({
      id_cliente: num(r.ID_CLIENTE),
      nome: String(r.NOME || '').trim(),
      apelido: String(r.APELIDO || '').trim(),
      telefone: foneCliente(r),
    }));
  });
}

async function buscarPecas(q) {
  const termo = String(q || '').trim();
  if (termo.length < 1) return [];
  return withDb(async (db, appCfg) => {
    const t = activeTargets(appCfg)[0]?.tables;
    if (!t) return [];
    const soNumero = /^\d+$/.test(termo);
    const temObs = await columnExists(db, t.estoque, 'OBSERVACAO');
    const obsSql = `UPPER(CAST(SUBSTRING(E.OBSERVACAO FROM 1 FOR 1000) AS VARCHAR(1000))) CONTAINING UPPER(?)`;
    let where;
    let params;
    if (soNumero) {
      const n = Number(termo);
      const cabeInteiro = Number.isSafeInteger(n) && n <= 2147483647;
      where = `(
        ${cabeInteiro ? 'I.ID_IDENTIFICADOR = ? OR E.ID_ESTOQUE = ? OR ' : ''}
        TRIM(CAST(P.COD_BARRA AS VARCHAR(60))) = ?
        OR TRIM(CAST(P.REFERENCIA AS VARCHAR(60))) = ?
        OR TRIM(CAST(COALESCE(P.COD_BARRA, '') AS VARCHAR(60))) CONTAINING ?
        OR TRIM(CAST(COALESCE(P.REFERENCIA, '') AS VARCHAR(60))) CONTAINING ?
        ${temObs ? `OR ${obsSql}` : ''}
      )`;
      params = [];
      if (cabeInteiro) params.push(n, n);
      params.push(termo, termo, termo, termo);
      if (temObs) params.push(termo);
    } else {
      const termos = termo.split(/\s+/).map((p) => p.trim()).filter((p) => p.length >= 2);
      const lista = termos.length ? termos : [termo];
      where = lista.map(() => `(
        UPPER(E.DESCRICAO) CONTAINING UPPER(?)
        OR UPPER(COALESCE(P.COD_BARRA, '')) CONTAINING UPPER(?)
        OR UPPER(COALESCE(P.REFERENCIA, '')) CONTAINING UPPER(?)
        ${temObs ? `OR ${obsSql}` : ''}
      )`).join(' AND ');
      params = lista.flatMap((p) => (temObs ? [p, p, p, p] : [p, p, p]));
    }
    const temReserv = await columnExists(db, t.produto, 'QTD_RESERV');
    const temTipo = await columnExists(db, t.estoque, 'ID_TIPOITEM');
    const aceita = Number(appCfg?.aceita_servico_condicional ?? loadAppConfig().aceita_servico_condicional) === 1;
    const sqlTipo = `COALESCE(NULLIF(TRIM(LEADING '0' FROM TRIM(E.ID_TIPOITEM)), ''), '0')`;
    const saldo = temReserv
      ? 'COALESCE(P.QTD_ATUAL, 0) - COALESCE(P.QTD_RESERV, 0)'
      : 'COALESCE(P.QTD_ATUAL, 0)';
    if (Number(appCfg?.somente_com_estoque ?? loadAppConfig().somente_com_estoque) === 1) {
      where = aceita && temTipo
        ? `(${where}) AND (${sqlTipo} = '9' OR ${saldo} > 0)`
        : `(${where}) AND ${saldo} > 0`;
    }
    if (!aceita && temTipo) where = `(${where}) AND ${sqlTipo} <> '9'`;
    const ligaProd = aceita ? 'LEFT JOIN' : 'JOIN';
    const sqlLista = `
      SELECT FIRST 20 I.ID_IDENTIFICADOR, E.ID_ESTOQUE, E.DESCRICAO, E.PRC_VENDA,
             P.COD_BARRA, P.REFERENCIA, P.QTD_ATUAL${temReserv ? ', P.QTD_RESERV' : ''},
             ${temTipo ? `${sqlTipo} AS TIPO,` : ''}
             E.GRADE_SERIE, N1.DESCRICAO AS COR, N2.DESCRICAO AS TAMANHO
      FROM ${t.estoque} E
      JOIN ${t.identificador} I ON I.ID_ESTOQUE = E.ID_ESTOQUE
      ${ligaProd} ${t.produto} P ON P.ID_IDENTIFICADOR = I.ID_IDENTIFICADOR
      LEFT JOIN ${t.nivel1} N1 ON N1.ID_NIVEL1 = P.ID_NIVEL1
      LEFT JOIN ${t.nivel2} N2 ON N2.ID_NIVEL2 = P.ID_NIVEL2
      WHERE (E.STATUS = 'A' OR E.STATUS IS NULL) AND `;
    let rows;
    try {
      rows = await query(db, `${sqlLista}(${where})
      ORDER BY I.ID_IDENTIFICADOR`, params);
    } catch (err) {
      if (!temObs) throw err;
      const semObs = where.replace(/ OR UPPER\(CAST\(SUBSTRING\(E\.OBSERVACAO FROM 1 FOR 1000\) AS VARCHAR\(1000\)\)\) CONTAINING UPPER\(\?\)/g, '');
      const paramsSem = soNumero
        ? params.slice(0, -1)
        : params.filter((_, i) => (i + 1) % 4 !== 0);
      rows = await query(db, `${sqlLista}(${semObs})
      ORDER BY I.ID_IDENTIFICADOR`, paramsSem);
      console.warn('Busca do condicional sem a observação:', err.message);
    }
    return rows.map((r) => ({
      id_identificador: num(r.ID_IDENTIFICADOR),
      id_estoque: num(r.ID_ESTOQUE),
      descricao: nomeGrade(r.DESCRICAO, r.GRADE_SERIE, r.COR, r.TAMANHO),
      cod_barras: String(r.COD_BARRA || '').trim(),
      referencia: String(r.REFERENCIA || '').trim(),
      prc_venda: num(r.PRC_VENDA),
      qtd_atual: num(r.QTD_ATUAL),
      qtd_disponivel: disponivelDe(r, temReserv),
      servico: temTipo && String(r.TIPO || '').trim() === '9',
    }));
  });
}

/** Desligada por padrão: o condicional salva sem data. Só exige quando o parâmetro está ligado. */
function validadeObrigatoria() {
  return Number(loadAppConfig().cond_validade_obrigatoria) === 1;
}

function salvarValidadeObrigatoria(valor) {
  const on = valor === true || valor === 1 || valor === '1' || valor === 'S' || valor === 'true';
  saveAppConfig({ ...loadAppConfig(), cond_validade_obrigatoria: on ? 1 : 0 });
  return validadeObrigatoria();
}

function dataInformada(iso) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(iso || '').trim());
  if (!m) return null;
  const d = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]), 12, 0, 0);
  return Number.isNaN(d.getTime()) ? null : d;
}

async function listarVendedores() {
  return withDb(async (db) => {
    const temStatus = await columnExists(db, 'TB_FUNCIONARIO', 'STATUS');
    const where = temStatus ? `WHERE COALESCE(STATUS, 'A') <> 'I'` : '';
    const rows = await query(db, `
      SELECT ID_FUNCIONARIO, NOME FROM TB_FUNCIONARIO ${where} ORDER BY NOME`);
    return rows.map((r) => ({ id_funcionario: num(r.ID_FUNCIONARIO), nome: String(r.NOME || '').trim() }));
  });
}

/** Serviço (ID_TIPOITEM 9) pela base: não tem saldo, não reserva e não passa pela conferência de estoque. */
async function ehServicoNaBase(tx, t, idIdentificador) {
  try {
    if (!(await columnExists(tx, t.estoque, 'ID_TIPOITEM'))) return false;
    const rows = await query(tx, `
      SELECT FIRST 1 COALESCE(NULLIF(TRIM(LEADING '0' FROM TRIM(E.ID_TIPOITEM)), ''), '0') AS TIPO
      FROM ${t.identificador} I
      JOIN ${t.estoque} E ON E.ID_ESTOQUE = I.ID_ESTOQUE
      WHERE I.ID_IDENTIFICADOR = ?`, [idIdentificador]);
    return String(rows[0]?.TIPO || '').trim() === '9';
  } catch {
    return false;
  }
}

function disponivelDe(row, temReserv) {
  const atual = num(row?.QTD_ATUAL);
  const reserv = temReserv ? num(row?.QTD_RESERV) : 0;
  return Math.round((atual - reserv) * 1000) / 1000;
}

function textoQtd(n) {
  return num(n).toLocaleString('pt-BR', { maximumFractionDigits: 3 });
}

async function resolverStatus(db, idStatus) {
  if (num(idStatus)) {
    const row = await query(db, `
      SELECT ID_STATUS FROM TB_PED_VENDA_STATUS
      WHERE ID_STATUS = ? AND COALESCE(STATUS, 'A') = 'A'`, [num(idStatus)]);
    if (!row.length) throw new Error('Situação do condicional inválida.');
    return num(row[0].ID_STATUS);
  }
  const st = await query(db, `
    SELECT FIRST 1 ID_STATUS FROM TB_PED_VENDA_STATUS
    WHERE TRIM(RESERVA) = 'S' AND COALESCE(STATUS, 'A') = 'A'
    ORDER BY CASE WHEN UPPER(DESCRICAO) CONTAINING 'RESERV' THEN 0 ELSE 1 END, ID_STATUS`);
  if (!st.length) throw new Error('Não há status de pedido configurado para reservar estoque.');
  return num(st[0].ID_STATUS);
}

/** 32 hex, no mesmo formato da CHAVE que o Clipp grava ao fechar o DAV. */
function chaveClipp() {
  return crypto.randomBytes(16).toString('hex').toUpperCase();
}

function textoVazio(v) {
  return v == null || String(v).trim() === '';
}

async function colunasFechamento(db) {
  const item = ['ID_SEQUENCIA_DAV', 'CHAVE', 'DT_LACTO', 'CASAS_QTD', 'CASAS_VLR', 'ST', 'ALIQUOTA', 'VLR_IPI', 'ID_AGRUPAMENTO', 'USOU_VALOR_PROMOCIONAL'];
  const tem = {};
  for (const nome of item) tem[nome] = await columnExists(db, 'TB_PED_VENDA_ITEM', nome);
  tem.CHAVE_PEDIDO = await columnExists(db, 'TB_PEDIDO_VENDA', 'CHAVE');
  return tem;
}

async function casasClipp(db) {
  let qtd = '2';
  let vlr = '2';
  if (hasTable('TB_PARAMETRO')) {
    const rows = await query(db, `
      SELECT TRIM(INFORMACAO) AS I, TRIM(CONTEUDO) AS C
      FROM TB_PARAMETRO
      WHERE INFORMACAO IN ('CASAS_DEC_QTDE', 'CASAS_DEC_PRECO')`);
    const map = new Map(rows.map((r) => [String(r.I || '').trim(), String(r.C || '').trim()]));
    qtd = (map.get('CASAS_DEC_QTDE') || qtd).replace(/\D/g, '').slice(0, 1) || '2';
    vlr = (map.get('CASAS_DEC_PRECO') || vlr).replace(/\D/g, '').slice(0, 1) || '2';
  }
  return { qtd, vlr };
}

async function tributoPadrao(tx, cache) {
  if (cache.has(0)) return cache.get(0);
  const rows = await query(tx, `
    SELECT FIRST 1 TRIM(ST) AS ST, ALIQUOTA
    FROM TB_PED_VENDA_ITEM
    WHERE ST IS NOT NULL AND DT_LACTO IS NOT NULL
    ORDER BY ID_ITEMPED DESC`);
  const padrao = {
    st: String(rows[0]?.ST || 'T').trim().slice(0, 1) || 'T',
    aliquota: rows.length ? num(rows[0].ALIQUOTA) : 0,
  };
  cache.set(0, padrao);
  return padrao;
}

async function tributoProduto(tx, idIdentificador, cache) {
  const id = num(idIdentificador);
  if (cache.has(id)) return cache.get(id);
  const rows = await query(tx, `
    SELECT FIRST 1 TRIM(ST) AS ST, ALIQUOTA
    FROM TB_PED_VENDA_ITEM
    WHERE ID_IDENTIFICADOR = ? AND ST IS NOT NULL AND DT_LACTO IS NOT NULL
    ORDER BY ID_ITEMPED DESC`, [id]);
  const padrao = await tributoPadrao(tx, cache);
  const achou = String(rows[0]?.ST || '').trim();
  const out = achou
    ? { st: achou.slice(0, 1), aliquota: num(rows[0].ALIQUOTA) }
    : padrao;
  cache.set(id, out);
  return out;
}

/**
 * O Clipp só considera o item preso a este condicional quando a linha tem chave,
 * sequência e data de lançamento. Sem isso, o próximo condicional aberto no sistema
 * reaproveita estas peças.
 */
async function fecharItensNoPedido(tx, cols, casas, idPedido) {
  const id = num(idPedido);
  const itens = await query(tx, `
    SELECT ID_ITEMPED, ID_IDENTIFICADOR
    FROM TB_PED_VENDA_ITEM
    WHERE ID_PEDIDO = ?
    ORDER BY ID_ITEMPED`, [id]);
  if (!itens.length) return;
  const cache = new Map();
  let sequencia = 0;
  if (cols.ID_SEQUENCIA_DAV) {
    const max = await query(tx, `
      SELECT COALESCE(MAX(ID_SEQUENCIA_DAV), 0) AS M
      FROM TB_PED_VENDA_ITEM WHERE ID_PEDIDO = ?`, [id]);
    sequencia = num(max[0]?.M);
  }
  for (const it of itens) {
    const campos = ['CHAVE', 'DT_LACTO', 'CASAS_QTD', 'CASAS_VLR', 'ST', 'ALIQUOTA', 'VLR_IPI', 'ID_AGRUPAMENTO', 'USOU_VALOR_PROMOCIONAL', 'ID_SEQUENCIA_DAV']
      .filter((nome) => cols[nome]);
    if (!campos.length) continue;
    const row = (await query(tx, `
      SELECT ${campos.join(', ')}
      FROM TB_PED_VENDA_ITEM
      WHERE ID_ITEMPED = ? AND ID_PEDIDO = ?`, [num(it.ID_ITEMPED), id]))[0];
    if (!row) continue;
    const sets = [];
    const params = [];
    if (cols.CHAVE && textoVazio(row.CHAVE)) {
      sets.push('CHAVE = ?');
      params.push(chaveClipp());
    }
    if (cols.DT_LACTO && !row.DT_LACTO) sets.push(`DT_LACTO = ${sqlDate()}`);
    if (cols.CASAS_QTD && textoVazio(row.CASAS_QTD)) {
      sets.push('CASAS_QTD = ?');
      params.push(casas.qtd);
    }
    if (cols.CASAS_VLR && textoVazio(row.CASAS_VLR)) {
      sets.push('CASAS_VLR = ?');
      params.push(casas.vlr);
    }
    if (cols.ST && textoVazio(row.ST)) {
      const trib = await tributoProduto(tx, it.ID_IDENTIFICADOR, cache);
      sets.push('ST = ?');
      params.push(trib.st);
      if (cols.ALIQUOTA && row.ALIQUOTA == null) {
        sets.push('ALIQUOTA = ?');
        params.push(trib.aliquota);
      }
    } else if (cols.ALIQUOTA && row.ALIQUOTA == null) {
      sets.push('ALIQUOTA = 0');
    }
    if (cols.VLR_IPI && row.VLR_IPI == null) sets.push('VLR_IPI = 0');
    if (cols.ID_AGRUPAMENTO && row.ID_AGRUPAMENTO == null) sets.push('ID_AGRUPAMENTO = 0');
    if (cols.USOU_VALOR_PROMOCIONAL && row.USOU_VALOR_PROMOCIONAL == null) sets.push('USOU_VALOR_PROMOCIONAL = 0');
    if (cols.ID_SEQUENCIA_DAV && !num(row.ID_SEQUENCIA_DAV)) {
      sequencia += 1;
      sets.push('ID_SEQUENCIA_DAV = ?');
      params.push(sequencia);
    }
    if (!sets.length) continue;
    params.push(num(it.ID_ITEMPED), id);
    await query(tx, `
      UPDATE TB_PED_VENDA_ITEM
      SET ${sets.join(', ')}
      WHERE ID_ITEMPED = ? AND ID_PEDIDO = ?`, params);
  }
  if (!cols.CHAVE_PEDIDO) return;
  const cab = await query(tx, 'SELECT CHAVE FROM TB_PEDIDO_VENDA WHERE ID_PEDIDO = ?', [id]);
  if (!cab.length || !textoVazio(cab[0].CHAVE)) return;
  await query(tx, `
    UPDATE TB_PEDIDO_VENDA
    SET CHAVE = ?
    WHERE ID_PEDIDO = ? AND (CHAVE IS NULL OR TRIM(CHAVE) = '')`, [chaveClipp(), id]);
}

let selagemFeita = false;

/** Condicionais já gravados sem chave continuariam vazando no próximo lançamento do Clipp. */
async function selarCondicionaisAntigos(db) {
  if (selagemFeita) return 0;
  if (!hasTable('GESTOR_COND_TOTAL') || !hasTable('TB_PEDIDO_VENDA') || !hasTable('TB_PED_VENDA_ITEM')) {
    selagemFeita = true;
    return 0;
  }
  const cols = await colunasFechamento(db);
  const partes = [];
  if (cols.CHAVE_PEDIDO) partes.push("(P.CHAVE IS NULL OR TRIM(P.CHAVE) = '')");
  const solto = [];
  if (cols.CHAVE) solto.push("(I.CHAVE IS NULL OR TRIM(I.CHAVE) = '')");
  if (cols.ID_SEQUENCIA_DAV) solto.push('I.ID_SEQUENCIA_DAV IS NULL');
  if (cols.DT_LACTO) solto.push('I.DT_LACTO IS NULL');
  if (solto.length) {
    partes.push(`EXISTS (
      SELECT 1 FROM TB_PED_VENDA_ITEM I
      WHERE I.ID_PEDIDO = T.ID_PEDIDO AND (${solto.join(' OR ')})
    )`);
  }
  if (!partes.length) {
    selagemFeita = true;
    return 0;
  }
  const casas = await casasClipp(db);
  const pedidos = await query(db, `
    SELECT T.ID_PEDIDO
    FROM GESTOR_COND_TOTAL T
    JOIN TB_PEDIDO_VENDA P ON P.ID_PEDIDO = T.ID_PEDIDO
    WHERE ${partes.join(' OR ')}`);
  let fechados = 0;
  let pulados = 0;
  for (const pedido of pedidos) {
    try {
      await withTransaction(db, async (tx) => {
        await fecharItensNoPedido(tx, cols, casas, pedido.ID_PEDIDO);
      }, { waitTimeout: 3 });
      fechados += 1;
    } catch (err) {
      pulados += 1;
      if (!/deadlock|lock conflict|lock time-?out|concurrent update/i.test(String(err?.message || err))) throw err;
    }
  }
  if (!pulados) selagemFeita = true;
  return fechados;
}

async function ensureCondTotal(db) {
  const tem = await query(db, `
    SELECT 1 AS OK FROM RDB$RELATIONS WHERE TRIM(RDB$RELATION_NAME) = 'GESTOR_COND_TOTAL'`);
  if (tem.length) return;
  await query(db, `
    CREATE TABLE GESTOR_COND_TOTAL (
      ID_PEDIDO INTEGER NOT NULL,
      VLR_FRETE NUMERIC(15,2),
      VLR_DESC NUMERIC(15,2),
      VLR_ACRESC NUMERIC(15,2),
      CONSTRAINT PK_GESTOR_COND_TOTAL PRIMARY KEY (ID_PEDIDO)
    )`);
  await refreshTables(db);
}

async function totaisCondicional(db, idPedido) {
  const tem = await query(db, `
    SELECT 1 AS OK FROM RDB$RELATIONS WHERE TRIM(RDB$RELATION_NAME) = 'GESTOR_COND_TOTAL'`);
  if (!tem.length) return { frete: 0, desconto_geral: 0, acrescimo_geral: 0 };
  const rows = await query(db, `
    SELECT VLR_FRETE, VLR_DESC, VLR_ACRESC FROM GESTOR_COND_TOTAL WHERE ID_PEDIDO = ?`, [idPedido]);
  return {
    frete: num(rows[0]?.VLR_FRETE),
    desconto_geral: num(rows[0]?.VLR_DESC),
    acrescimo_geral: num(rows[0]?.VLR_ACRESC),
  };
}

function totalDocumento(doc) {
  const subtotal = (doc.itens || []).reduce((s, it) => s + Math.max(0, num(it.total) - num(it.desconto)), 0);
  return Math.max(0, subtotal + num(doc.frete) - num(doc.desconto_geral) + num(doc.acrescimo_geral));
}

function descontoExibido(doc) {
  const itens = (doc.itens || []).reduce((s, it) => s + num(it.desconto), 0);
  return itens + num(doc.desconto_geral);
}

function acrescimoExibido(doc) {
  const itens = (doc.itens || []).reduce((s, it) => s + num(it.acrescimo), 0);
  return itens + num(doc.acrescimo_geral);
}

async function criar({ idCliente, idFuncionario, obs, itens, validade, idStatus, idParcela, frete, desconto, acrescimo }) {
  const itensOk = (itens || []).map((it) => ({
    id: num(it.id_identificador || it.id),
    qtd: num(it.qtd),
    prc: num(it.prc_venda != null ? it.prc_venda : it.prc_unit),
    desconto: Math.max(0, num(it.desconto)),
    acrescimo: Math.max(0, num(it.acrescimo)),
  })).filter((it) => it.id > 0 && it.qtd > 0);
  if (!num(idCliente)) throw new Error('Selecione o cliente na lista.');
  if (!num(idFuncionario)) throw new Error('Informe o vendedor.');
  if (!itensOk.length) throw new Error('Inclua ao menos uma peça.');
  const dtValidade = dataInformada(validade);
  if (!dtValidade && validadeObrigatoria()) throw new Error('Informe a validade.');
  if (!num(idParcela)) throw new Error('Informe a forma de pagamento.');
  return withDb(async (db, appCfg) => {
    if (!hasTable('TB_PEDIDO_VENDA')) throw new Error('Esta base não tem pedido de venda.');
    const temValidade = await columnExists(db, 'TB_PEDIDO_VENDA', 'DT_VALIDA');
    if (dtValidade && !temValidade) throw new Error('Esta base não tem o campo de validade no pedido.');
    const t = writeTargets(appCfg)[0]?.tables;
    if (!t) throw new Error('Estoque não encontrado nesta base.');
    const idStatusPedido = await resolverStatus(db, idStatus);
    const pagamento = await resolverPagamento(db, idParcela);
    const temReserv = await columnExists(db, t.produto, 'QTD_RESERV');
    const mod = await query(db, `
      SELECT FIRST 1 P.ID_MODULO
      FROM TB_PEDIDO_VENDA P
      JOIN TB_PED_VENDA_STATUS S ON S.ID_STATUS = P.ID_STATUS
      WHERE TRIM(S.RESERVA) = 'S' AND P.ID_MODULO IS NOT NULL`);
    const idModulo = num(mod[0]?.ID_MODULO) || 4;
    const fretePed = Math.max(0, num(frete));
    const descPed = Math.max(0, num(desconto));
    const acresPed = Math.max(0, num(acrescimo));
    await ensureCondTotal(db);
    try { await selarCondicionaisAntigos(db); } catch (err) { console.warn('Proteção dos condicionais:', err.message); }
    const colsFechamento = await colunasFechamento(db);
    const casas = await casasClipp(db);
    let ultimoErro = null;
    for (let tentativa = 0; tentativa < 3; tentativa += 1) {
      try {
        return await withTransaction(db, async (tx) => {
          const id = await proximoIdPedido(tx);
          const gravaValidade = temValidade && !!dtValidade;
          const colsValidade = gravaValidade ? ', DT_VALIDA' : '';
          const valValidade = gravaValidade ? ', ?' : '';
          const paramsPedido = [
            num(idCliente), num(idFuncionario), id, pagamento.id_parcela, pagamento.id_fmapgto,
            idStatusPedido, idModulo, String(obs || '').slice(0, 4000) || null,
          ];
          if (gravaValidade) paramsPedido.push(dtValidade);
          await query(tx, `
            INSERT INTO TB_PEDIDO_VENDA (
              ID_CLIENTE, ID_VENDEDOR, ID_PEDIDO, DT_PEDIDO, HR_PEDIDO,
              ID_PARCELA, ID_FMAPGTO, ID_STATUS, ID_MODULO, ORIGEM,
              UPDATED_INTEGRADORA, ENVIAR_INTEGRADORA, OBSERVACAO${colsValidade}
            ) VALUES (?, ?, ?, ${sqlDate()}, ${sqlTime()}, ?, ?, ?, ?, 0, ${sqlTimestamp()}, 'N', ?${valValidade})`, paramsPedido);
          const pedidoPorId = new Map();
          for (const it of itensOk) pedidoPorId.set(it.id, (pedidoPorId.get(it.id) || 0) + it.qtd);
          const estoqueVisto = new Set();
          const temFlagDesc = await columnExists(tx, 'TB_PED_VENDA_ITEM', 'EFETUOU_DESCONTO');
          for (const it of itensOk) {
            const servico = await ehServicoNaBase(tx, t, it.id);
            let prod = await query(tx, `
              SELECT FIRST 1 E.DESCRICAO, E.PRC_VENDA, E.PRC_CUSTO, P.COD_BARRA, P.QTD_ATUAL
                     ${temReserv ? ', P.QTD_RESERV' : ''}
              FROM ${t.produto} P
              JOIN ${t.identificador} I ON I.ID_IDENTIFICADOR = P.ID_IDENTIFICADOR
              JOIN ${t.estoque} E ON E.ID_ESTOQUE = I.ID_ESTOQUE
              WHERE P.ID_IDENTIFICADOR = ?`, [it.id]);
            if (!prod.length && servico) {
              prod = await query(tx, `
                SELECT FIRST 1 E.DESCRICAO, E.PRC_VENDA, E.PRC_CUSTO, CAST(NULL AS VARCHAR(20)) AS COD_BARRA
                FROM ${t.identificador} I
                JOIN ${t.estoque} E ON E.ID_ESTOQUE = I.ID_ESTOQUE
                WHERE I.ID_IDENTIFICADOR = ?`, [it.id]);
            }
            if (!prod.length) throw new Error(`${servico ? 'Serviço' : 'Produto'} ${it.id} não encontrado.`);
            const nome = String(prod[0].DESCRICAO || it.id).trim();
            const exigeEstoque = Number(appCfg?.somente_com_estoque ?? loadAppConfig().somente_com_estoque) === 1;
            if (exigeEstoque && !servico && !estoqueVisto.has(it.id)) {
              estoqueVisto.add(it.id);
              const disponivel = disponivelDe(prod[0], temReserv);
              const pedido = pedidoPorId.get(it.id) || it.qtd;
              if (!(disponivel > 0)) throw new Error(`${nome} está sem estoque. Não é possível lançar.`);
              if (pedido > disponivel + 0.0001) {
                throw new Error(`${nome} tem ${textoQtd(disponivel)} em estoque. Não é possível lançar ${textoQtd(pedido)}.`);
              }
            }
            const prc = it.prc > 0 ? it.prc : num(prod[0].PRC_VENDA);
            if (!(prc > 0)) throw new Error(`Informe o preço de ${nome}.`);
            const bruto = Math.round(it.qtd * prc * 100) / 100;
            const desc = Math.round(Math.min(it.desconto, bruto) * 100) / 100;
            const acres = Math.round(Math.max(0, it.acrescimo) * 100) / 100;
            const idItem = await nextGenIdSincronizado(tx, GENERATORS_ITEM_PEDIDO, 'TB_PED_VENDA_ITEM', 'ID_ITEMPED');
            await query(tx, `
              INSERT INTO TB_PED_VENDA_ITEM (
                ID_ITEMPED, QTD_ITEM, VLR_TOTAL, PRC_CUSTO, PRC_LISTA, VLR_DESC,
                ID_IDENTIFICADOR, ID_PEDIDO, ITEM_CANCEL, VLR_UNIT, COD_BARRA, UPDATED_INTEGRADORA
                ${temFlagDesc ? ', EFETUOU_DESCONTO' : ''}
              ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'N', ?, ?, ${sqlTimestamp()}${temFlagDesc ? ', ?' : ''})`, [
              idItem, it.qtd, bruto + acres, num(prod[0].PRC_CUSTO), prc, desc,
              it.id, id, prc, String(prod[0].COD_BARRA || '').slice(0, 20) || null,
              ...(temFlagDesc ? [desc > 0 ? 1 : 0] : []),
            ]);
          }
          await query(tx, `
            UPDATE OR INSERT INTO GESTOR_COND_TOTAL (ID_PEDIDO, VLR_FRETE, VLR_DESC, VLR_ACRESC)
            VALUES (?, ?, ?, ?)
            MATCHING (ID_PEDIDO)`, [id, fretePed, descPed, acresPed]);
          /* O Clipp preenche TB_PED_VENDA_NOME e o total no AFTER UPDATE.
             Sem esse toque o nome não aparece e a venda não importa o pedido. */
          await query(tx, `
            UPDATE TB_PEDIDO_VENDA
            SET UPDATED_INTEGRADORA = ${sqlTimestamp()}
            WHERE ID_PEDIDO = ?`, [id]);
          await fecharItensNoPedido(tx, colsFechamento, casas, id);
          return { id };
        });
      } catch (err) {
        ultimoErro = err;
        if (!/UNIQUE|PRIMARY|violation/i.test(String(err.message || '')) || tentativa === 2) throw erroDeBloqueio(err);
      }
    }
    throw ultimoErro || new Error('Não foi possível lançar o condicional.');
  });
}

/**
 * Grava a O.S como pedido de venda, do mesmo jeito do condicional, para a Venda Gerencial importar.
 * - Mercadoria confere o saldo (atual − reservado). Serviço (tipo 9) não confere quantidade.
 * - A reserva é feita pelo trigger do Clipp (TRG_ATUALIZA_RESERVA_ITENSPED) por estar numa situação que reserva.
 * - O desconto e o acréscimo geral já chegam rateados nos itens; frete + deslocamento vão no total do pedido.
 * - `depois(tx, idPedido)` roda na mesma transação (marca a origem e grava o número na O.S).
 */
async function gravarPedidoOS({ idCliente, idVendedor, obs, validade, itens, frete, depois }) {
  const itensOk = (itens || []).map((it) => ({
    id: num(it.id_identificador),
    qtd: num(it.qtd),
    prc: num(it.prc),
    desconto: Math.max(0, num(it.desconto)),
    acrescimo: Math.max(0, num(it.acrescimo)),
    servico: !!it.servico,
    descricao: String(it.descricao || ''),
  })).filter((it) => it.id > 0 && it.qtd > 0);
  if (!num(idCliente)) throw new Error('A O.S precisa de cliente para ir para a venda.');
  if (!itensOk.length) throw new Error('Inclua ao menos um produto ou serviço antes de enviar para a venda.');
  const dtValidade = validade instanceof Date && !Number.isNaN(validade.getTime()) ? validade : new Date();
  return withDb(async (db, appCfg) => {
    if (!hasTable('TB_PEDIDO_VENDA')) throw new Error('Esta base não tem pedido de venda.');
    const temValidade = await columnExists(db, 'TB_PEDIDO_VENDA', 'DT_VALIDA');
    const t = writeTargets(appCfg)[0]?.tables;
    if (!t) throw new Error('Estoque não encontrado nesta base.');
    const idStatusPedido = await resolverStatus(db, 0);
    const temReserv = await columnExists(db, t.produto, 'QTD_RESERV');
    const temFlagDesc = await columnExists(db, 'TB_PED_VENDA_ITEM', 'EFETUOU_DESCONTO');
    const nenhum = await query(db, 'SELECT FIRST 1 ID_PARCELA, ID_FMAPGTO FROM TB_PARCELAMENTO WHERE ID_PARCELA = 1');
    const idParcela = nenhum.length ? 1 : null;
    const idFmapgto = num(nenhum[0]?.ID_FMAPGTO) || 1;
    const mod = await query(db, `
      SELECT FIRST 1 P.ID_MODULO
      FROM TB_PEDIDO_VENDA P
      JOIN TB_PED_VENDA_STATUS S ON S.ID_STATUS = P.ID_STATUS
      WHERE TRIM(S.RESERVA) = 'S' AND P.ID_MODULO IS NOT NULL`);
    const idModulo = num(mod[0]?.ID_MODULO) || 4;
    await ensureCondTotal(db);
    const colsFechamento = await colunasFechamento(db);
    const casas = await casasClipp(db);
    let ultimoErro = null;
    for (let tentativa = 0; tentativa < 3; tentativa += 1) {
      try {
        return await withTransaction(db, async (tx) => {
          const id = await proximoIdPedido(tx);
          const colsValidade = temValidade ? ', DT_VALIDA' : '';
          const valValidade = temValidade ? ', ?' : '';
          const paramsPedido = [
            num(idCliente), num(idVendedor) || null, id, idParcela, idFmapgto,
            idStatusPedido, idModulo, String(obs || '').slice(0, 4000) || null,
          ];
          if (temValidade) paramsPedido.push(dtValidade);
          await query(tx, `
            INSERT INTO TB_PEDIDO_VENDA (
              ID_CLIENTE, ID_VENDEDOR, ID_PEDIDO, DT_PEDIDO, HR_PEDIDO,
              ID_PARCELA, ID_FMAPGTO, ID_STATUS, ID_MODULO, ORIGEM,
              UPDATED_INTEGRADORA, ENVIAR_INTEGRADORA, OBSERVACAO${colsValidade}
            ) VALUES (?, ?, ?, ${sqlDate()}, ${sqlTime()}, ?, ?, ?, ?, 0, ${sqlTimestamp()}, 'N', ?${valValidade})`, paramsPedido);
          const porId = new Map();
          for (const it of itensOk) if (!it.servico) porId.set(it.id, (porId.get(it.id) || 0) + it.qtd);
          const conferido = new Set();
          for (const it of itensOk) {
            let prod = await query(tx, `
              SELECT FIRST 1 E.DESCRICAO, E.PRC_CUSTO, P.COD_BARRA, P.QTD_ATUAL
                     ${temReserv ? ', P.QTD_RESERV' : ''}
              FROM ${t.produto} P
              JOIN ${t.identificador} I ON I.ID_IDENTIFICADOR = P.ID_IDENTIFICADOR
              JOIN ${t.estoque} E ON E.ID_ESTOQUE = I.ID_ESTOQUE
              WHERE P.ID_IDENTIFICADOR = ?`, [it.id]);
            if (!prod.length && it.servico) {
              prod = await query(tx, `
                SELECT FIRST 1 E.DESCRICAO, E.PRC_CUSTO, CAST(NULL AS VARCHAR(20)) AS COD_BARRA,
                       CAST(0 AS NUMERIC(15,3)) AS QTD_ATUAL ${temReserv ? ', CAST(0 AS NUMERIC(15,3)) AS QTD_RESERV' : ''}
                FROM ${t.identificador} I
                JOIN ${t.estoque} E ON E.ID_ESTOQUE = I.ID_ESTOQUE
                WHERE I.ID_IDENTIFICADOR = ?`, [it.id]);
            }
            if (!prod.length) throw new Error(`${it.servico ? 'Serviço' : 'Produto'} ${it.id} não encontrado.`);
            const nome = String(prod[0].DESCRICAO || it.descricao || it.id).trim();
            if (!it.servico && !conferido.has(it.id)) {
              conferido.add(it.id);
              const disponivel = disponivelDe(prod[0], temReserv);
              const pedido = porId.get(it.id) || it.qtd;
              if (!(disponivel > 0)) throw new Error(`${nome} está sem estoque. Não é possível enviar para a venda.`);
              if (pedido > disponivel + 0.0001) {
                throw new Error(`${nome} tem ${textoQtd(disponivel)} em estoque. A O.S usa ${textoQtd(pedido)}.`);
              }
            }
            if (!(it.prc > 0)) throw new Error(`Informe o valor de ${nome}.`);
            const bruto = Math.round(it.qtd * it.prc * 100) / 100;
            const desc = Math.round(Math.min(it.desconto, bruto) * 100) / 100;
            const acres = Math.round(it.acrescimo * 100) / 100;
            const idItem = await nextGenIdSincronizado(tx, GENERATORS_ITEM_PEDIDO, 'TB_PED_VENDA_ITEM', 'ID_ITEMPED');
            await query(tx, `
              INSERT INTO TB_PED_VENDA_ITEM (
                ID_ITEMPED, QTD_ITEM, VLR_TOTAL, PRC_CUSTO, PRC_LISTA, VLR_DESC,
                ID_IDENTIFICADOR, ID_PEDIDO, ITEM_CANCEL, VLR_UNIT, COD_BARRA, UPDATED_INTEGRADORA
                ${temFlagDesc ? ', EFETUOU_DESCONTO' : ''}
              ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'N', ?, ?, ${sqlTimestamp()}${temFlagDesc ? ', ?' : ''})`, [
              idItem, it.qtd, bruto + acres, num(prod[0].PRC_CUSTO), it.prc, desc,
              it.id, id, it.prc, String(prod[0].COD_BARRA || '').slice(0, 20) || null,
              ...(temFlagDesc ? [desc > 0 ? 1 : 0] : []),
            ]);
          }
          await query(tx, `
            UPDATE OR INSERT INTO GESTOR_COND_TOTAL (ID_PEDIDO, VLR_FRETE, VLR_DESC, VLR_ACRESC)
            VALUES (?, ?, 0, 0)
            MATCHING (ID_PEDIDO)`, [id, Math.max(0, num(frete))]);
          await query(tx, `
            UPDATE TB_PEDIDO_VENDA
            SET UPDATED_INTEGRADORA = ${sqlTimestamp()}
            WHERE ID_PEDIDO = ?`, [id]);
          await fecharItensNoPedido(tx, colsFechamento, casas, id);
          if (typeof depois === 'function') await depois(tx, id);
          return { id };
        });
      } catch (err) {
        ultimoErro = err;
        if (!/UNIQUE|PRIMARY|violation/i.test(String(err.message || '')) || tentativa === 2) throw erroDeBloqueio(err);
      }
    }
    throw ultimoErro || new Error('Não foi possível enviar a O.S para a venda.');
  });
}

/** Importado na venda: o Clipp deixa o pedido como Finalizado, ou já existe nota ligada ao item. */
async function pedidoImportado(db, idPedido) {
  const codigo = num(idPedido);
  if (!codigo || !hasTable('TB_PEDIDO_VENDA')) return false;
  if (await condicionalFinalizado(db, codigo)) return true;
  if (!hasTable('TB_PED_VENDA_NFVENDA') || !hasTable('TB_PED_VENDA_ITEM')) return false;
  const nota = await query(db, `
    SELECT FIRST 1 1 AS X
    FROM TB_PED_VENDA_ITEM I
    JOIN TB_PED_VENDA_NFVENDA N ON N.ID_ITEMPED = I.ID_ITEMPED
    WHERE I.ID_PEDIDO = ?`, [codigo]);
  return nota.length > 0;
}

async function condicionalFinalizado(db, idPedido) {
  const rows = await query(db, `
    SELECT FIRST 1 1 AS X
    FROM TB_PEDIDO_VENDA P
    JOIN TB_PED_VENDA_STATUS S ON S.ID_STATUS = P.ID_STATUS
    WHERE P.ID_PEDIDO = ?
      AND UPPER(COALESCE(S.DESCRICAO, '')) CONTAINING 'FINAL'`, [num(idPedido)]);
  return rows.length > 0;
}

async function atualizar(idPedido, { idCliente, idFuncionario, obs, itens, validade, idStatus, idParcela, frete, desconto, acrescimo, daOs = false }) {
  const codigo = num(idPedido);
  if (!codigo) throw new Error('Condicional inválido.');
  const itensOk = (itens || []).map((it) => ({
    itemId: num(it.id_item || it.id_itemped),
    id: num(it.id_identificador || it.id),
    qtd: num(it.qtd),
    prc: num(it.prc_venda != null ? it.prc_venda : it.prc_unit),
    desconto: Math.max(0, num(it.desconto)),
    acrescimo: Math.max(0, num(it.acrescimo)),
    servico: it.servico === true || it.servico === 1 || it.servico === 'S' || it.tipo === 'S',
  })).filter((it) => it.id > 0 && it.qtd > 0);
  if (!num(idCliente)) throw new Error('Selecione o cliente na lista.');
  if (!num(idFuncionario)) throw new Error('Informe o vendedor.');
  if (!itensOk.length) throw new Error('Inclua ao menos uma peça.');
  const dtValidade = dataInformada(validade);
  if (!dtValidade && !daOs && validadeObrigatoria()) throw new Error('Informe a validade.');
  if (!num(idParcela)) throw new Error('Informe a forma de pagamento.');
  return withDb(async (db, appCfg) => {
    if (!hasTable('TB_PEDIDO_VENDA')) throw new Error('Esta base não tem pedido de venda.');
    if (await pedidoImportado(db, codigo)) throw new Error('Condicional importado não pode ser editado.');
    const temValidade = await columnExists(db, 'TB_PEDIDO_VENDA', 'DT_VALIDA');
    const t = writeTargets(appCfg)[0]?.tables;
    if (!t) throw new Error('Estoque não encontrado nesta base.');
    const temReserv = await columnExists(db, t.produto, 'QTD_RESERV');
    const temFlagDesc = await columnExists(db, 'TB_PED_VENDA_ITEM', 'EFETUOU_DESCONTO');
    await ensureCondTotal(db);
    try { await selarCondicionaisAntigos(db); } catch (err) { console.warn('Proteção dos condicionais:', err.message); }
    const colsFechamento = await colunasFechamento(db);
    const casas = await casasClipp(db);
    try {
      return await withTransaction(db, async (tx) => {
        const cab = await query(tx, 'SELECT ID_PEDIDO, ID_STATUS FROM TB_PEDIDO_VENDA WHERE ID_PEDIDO = ?', [codigo]);
        if (!cab.length) throw new Error('Condicional não encontrado.');
        const reservaDe = async (idSt) => {
          const rows = await query(tx, 'SELECT TRIM(RESERVA) AS RESERVA FROM TB_PED_VENDA_STATUS WHERE ID_STATUS = ?', [idSt]);
          return String(rows[0]?.RESERVA || '').toUpperCase() === 'S';
        };
        const reservava = await reservaDe(cab[0].ID_STATUS);
        const idStatusPedido = await resolverStatus(tx, idStatus);
        const pagamento = await resolverPagamento(tx, idParcela);
        const atuais = await query(tx, `
          SELECT ID_ITEMPED, ID_IDENTIFICADOR, QTD_ITEM
          FROM TB_PED_VENDA_ITEM
          WHERE ID_PEDIDO = ? AND COALESCE(TRIM(ITEM_CANCEL), 'N') <> 'S'`, [codigo]);
        const reservadoAntes = new Map();
        if (reservava) {
          for (const row of atuais) {
            const idProd = num(row.ID_IDENTIFICADOR);
            reservadoAntes.set(idProd, (reservadoAntes.get(idProd) || 0) + num(row.QTD_ITEM));
          }
        }
        const pedidoPorId = new Map();
        for (const it of itensOk) pedidoPorId.set(it.id, (pedidoPorId.get(it.id) || 0) + it.qtd);
        const exigeEstoque = Number(appCfg?.somente_com_estoque ?? loadAppConfig().somente_com_estoque) === 1;
        for (const [idProd, qtdPed] of (exigeEstoque ? pedidoPorId : [])) {
          if (await ehServicoNaBase(tx, t, idProd)) continue;
          const marcadoServico = itensOk.some((it) => it.id === idProd && it.servico);
          if (marcadoServico) continue;
          const prod = await query(tx, `
            SELECT FIRST 1 E.DESCRICAO, P.QTD_ATUAL ${temReserv ? ', P.QTD_RESERV' : ''}
            FROM ${t.produto} P
            JOIN ${t.identificador} I ON I.ID_IDENTIFICADOR = P.ID_IDENTIFICADOR
            JOIN ${t.estoque} E ON E.ID_ESTOQUE = I.ID_ESTOQUE
            WHERE P.ID_IDENTIFICADOR = ?`, [idProd]);
          if (!prod.length) throw new Error(`Produto ${idProd} não encontrado.`);
          const nome = String(prod[0].DESCRICAO || idProd).trim();
          const folga = reservadoAntes.get(idProd) || 0;
          const disponivel = disponivelDe(prod[0], temReserv) + folga;
          if (!(disponivel > 0)) throw new Error(`${nome} está sem estoque. Não é possível lançar.`);
          if (qtdPed > disponivel + 0.0001) {
            throw new Error(`${nome} tem ${textoQtd(disponivel)} em estoque. Não é possível lançar ${textoQtd(qtdPed)}.`);
          }
        }
        const mantidos = new Set();
        const gravarNovo = async (it) => {
          let prod = await query(tx, `
            SELECT FIRST 1 E.PRC_CUSTO, P.COD_BARRA
            FROM ${t.produto} P
            JOIN ${t.identificador} I ON I.ID_IDENTIFICADOR = P.ID_IDENTIFICADOR
            JOIN ${t.estoque} E ON E.ID_ESTOQUE = I.ID_ESTOQUE
            WHERE P.ID_IDENTIFICADOR = ?`, [it.id]);
          if (!prod.length && (it.servico || await ehServicoNaBase(tx, t, it.id))) {
            prod = await query(tx, `
              SELECT FIRST 1 CAST(0 AS NUMERIC(15,2)) AS PRC_CUSTO, CAST(NULL AS VARCHAR(20)) AS COD_BARRA
              FROM ${t.identificador} I
              JOIN ${t.estoque} E ON E.ID_ESTOQUE = I.ID_ESTOQUE
              WHERE I.ID_IDENTIFICADOR = ?`, [it.id]);
          }
          if (!prod.length) throw new Error(`${it.servico ? 'Serviço' : 'Produto'} ${it.id} não encontrado.`);
          const prc = it.prc;
          const bruto = Math.round(it.qtd * prc * 100) / 100;
          const desc = Math.round(Math.min(it.desconto, bruto) * 100) / 100;
          const acres = Math.round(Math.max(0, it.acrescimo) * 100) / 100;
          const idItem = await nextGenIdSincronizado(tx, GENERATORS_ITEM_PEDIDO, 'TB_PED_VENDA_ITEM', 'ID_ITEMPED');
          await query(tx, `
            INSERT INTO TB_PED_VENDA_ITEM (
              ID_ITEMPED, QTD_ITEM, VLR_TOTAL, PRC_CUSTO, PRC_LISTA, VLR_DESC,
              ID_IDENTIFICADOR, ID_PEDIDO, ITEM_CANCEL, VLR_UNIT, COD_BARRA, UPDATED_INTEGRADORA
              ${temFlagDesc ? ', EFETUOU_DESCONTO' : ''}
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'N', ?, ?, ${sqlTimestamp()}${temFlagDesc ? ', ?' : ''})`, [
            idItem, it.qtd, bruto + acres, num(prod[0]?.PRC_CUSTO), prc, desc,
            it.id, codigo, prc, String(prod[0]?.COD_BARRA || '').slice(0, 20) || null,
            ...(temFlagDesc ? [desc > 0 ? 1 : 0] : []),
          ]);
        };
        for (const it of itensOk) {
          const linha = it.itemId ? atuais.find((a) => num(a.ID_ITEMPED) === it.itemId) : null;
          if (linha && num(linha.ID_IDENTIFICADOR) === it.id) {
            const prod = await query(tx, `
              SELECT FIRST 1 P.COD_BARRA, E.PRC_CUSTO
              FROM ${t.produto} P
              JOIN ${t.identificador} I ON I.ID_IDENTIFICADOR = P.ID_IDENTIFICADOR
              JOIN ${t.estoque} E ON E.ID_ESTOQUE = I.ID_ESTOQUE
              WHERE P.ID_IDENTIFICADOR = ?`, [it.id]);
            const bruto = Math.round(it.qtd * it.prc * 100) / 100;
            const desc = Math.round(Math.min(it.desconto, bruto) * 100) / 100;
            const acres = Math.round(Math.max(0, it.acrescimo) * 100) / 100;
            await query(tx, `
              UPDATE TB_PED_VENDA_ITEM
              SET QTD_ITEM = ?, VLR_TOTAL = ?, PRC_CUSTO = ?, PRC_LISTA = ?, VLR_DESC = ?,
                  VLR_UNIT = ?, COD_BARRA = ?, UPDATED_INTEGRADORA = ${sqlTimestamp()}
                  ${temFlagDesc ? ', EFETUOU_DESCONTO = ?' : ''}
              WHERE ID_ITEMPED = ? AND ID_PEDIDO = ?`, [
              it.qtd, bruto + acres, num(prod[0]?.PRC_CUSTO), it.prc, desc,
              it.prc, String(prod[0]?.COD_BARRA || '').slice(0, 20) || null,
              ...(temFlagDesc ? [desc > 0 ? 1 : 0] : []),
              it.itemId, codigo,
            ]);
            mantidos.add(it.itemId);
          } else {
            if (linha) {
              await query(tx, `
                UPDATE TB_PED_VENDA_ITEM SET ITEM_CANCEL = 'S', UPDATED_INTEGRADORA = ${sqlTimestamp()}
                WHERE ID_ITEMPED = ? AND ID_PEDIDO = ?`, [it.itemId, codigo]);
              mantidos.add(it.itemId);
            }
            await gravarNovo(it);
          }
        }
        for (const row of atuais) {
          const idItem = num(row.ID_ITEMPED);
          if (mantidos.has(idItem)) continue;
          await query(tx, `
            UPDATE TB_PED_VENDA_ITEM SET ITEM_CANCEL = 'S', UPDATED_INTEGRADORA = ${sqlTimestamp()}
            WHERE ID_ITEMPED = ? AND ID_PEDIDO = ?`, [idItem, codigo]);
        }
        const sets = [
          'ID_CLIENTE = ?', 'ID_VENDEDOR = ?', 'ID_PARCELA = ?', 'ID_FMAPGTO = ?',
          'ID_STATUS = ?', 'OBSERVACAO = ?', `UPDATED_INTEGRADORA = ${sqlTimestamp()}`,
        ];
        const paramsCab = [
          num(idCliente), num(idFuncionario), pagamento.id_parcela, pagamento.id_fmapgto,
          idStatusPedido, String(obs || '').slice(0, 4000) || null,
        ];
        if (temValidade && dtValidade) {
          sets.push('DT_VALIDA = ?');
          paramsCab.push(dtValidade);
        } else if (temValidade && !dtValidade && !daOs) {
          sets.push('DT_VALIDA = NULL');
        }
        paramsCab.push(codigo);
        await query(tx, `UPDATE TB_PEDIDO_VENDA SET ${sets.join(', ')} WHERE ID_PEDIDO = ?`, paramsCab);
        await query(tx, `
          UPDATE OR INSERT INTO GESTOR_COND_TOTAL (ID_PEDIDO, VLR_FRETE, VLR_DESC, VLR_ACRESC)
          VALUES (?, ?, ?, ?)
          MATCHING (ID_PEDIDO)`, [codigo, Math.max(0, num(frete)), Math.max(0, num(desconto)), Math.max(0, num(acrescimo))]);
        await fecharItensNoPedido(tx, colsFechamento, casas, codigo);
        return { id: codigo };
      });
    } catch (err) {
      throw erroDeBloqueio(err);
    }
  });
}

function textoValidade(valor, doc) {
  const bruto = String(valor || '').trim();
  if (/^\d{4}-\d{2}-\d{2}$/.test(bruto)) {
    const [y, m, d] = bruto.split('-');
    return `${d}/${m}/${y}`;
  }
  return bruto || doc.validade || '____/____/________';
}

function limpo(v) {
  return String(v || '').replace(/\s+/g, ' ').trim();
}

function foneLoja(ddd, numero) {
  const d = limpo(ddd);
  const n = limpo(numero);
  if (!n) return '';
  return d ? `(${d}) ${n}` : n;
}

function montarLoja(row) {
  if (!row) return { nome: '', endereco: '', telefone: '' };
  const rua = [limpo(row.END_TIPO), limpo(row.END_LOGRAD)].filter(Boolean).join(' ');
  const numero = [limpo(row.END_NUMERO), limpo(row.END_COMPLE)].filter(Boolean).join(' ');
  const linha1 = [rua, numero].filter(Boolean).join(', ');
  const comBairro = [linha1, limpo(row.END_BAIRRO)].filter(Boolean).join(' - ');
  const cidade = [limpo(row.CIDADE), limpo(row.SIGLA_UF)].filter(Boolean).join('/');
  const cep = limpo(row.END_CEP);
  const linha2 = [cidade, cep ? `CEP ${cep}` : ''].filter(Boolean).join(' · ');
  const telefone = foneLoja(row.DDD_COMER, row.FONE_COMER) || foneLoja(row.DDD_CELUL, row.FONE_CELUL);
  return {
    nome: limpo(row.NOME_FANTA) || limpo(row.NOME),
    endereco: [comBairro, linha2].filter(Boolean).join('\n'),
    telefone: telefone ? `Tel. ${telefone}` : '',
  };
}

async function lojaEmitente() {
  return withDb(async (db) => {
    const cidade = hasTable('TB_CIDADE_SIS')
      ? 'C.NOME AS CIDADE, C.SIGLA_UF'
      : 'CAST(NULL AS VARCHAR(80)) AS CIDADE, CAST(NULL AS VARCHAR(8)) AS SIGLA_UF';
    const join = hasTable('TB_CIDADE_SIS')
      ? 'LEFT JOIN TB_CIDADE_SIS C ON C.ID_CIDADE = E.ID_CIDADE'
      : '';
    const rows = await query(db, `
      SELECT FIRST 1 E.NOME_FANTA, E.NOME, E.END_TIPO, E.END_LOGRAD, E.END_NUMERO, E.END_COMPLE,
             E.END_BAIRRO, E.END_CEP, E.DDD_COMER, E.FONE_COMER, E.DDD_CELUL, E.FONE_CELUL,
             ${cidade}
      FROM TB_EMITENTE E
      ${join}`);
    return montarLoja(rows[0]);
  });
}

function lojaDe(empresa) {
  if (empresa && typeof empresa === 'object') {
    return {
      nome: limpo(empresa.nome),
      endereco: String(empresa.endereco || ''),
      telefone: limpo(empresa.telefone),
    };
  }
  return { nome: limpo(empresa), endereco: '', telefone: '' };
}

function htmlComoOs(doc, loja, opcoes = {}) {
  const itens = (doc.itens || []).map((it) => ({
    tipo: it.servico ? 'S' : 'P',
    descricao: it.descricao,
    qtd: it.qtd,
    vlr_unit: it.prc_unit,
    total: num(it.total),
  }));
  const bruto = (tipo) => itens.filter((it) => it.tipo === tipo).reduce((s, it) => s + num(it.total), 0);
  const validade = textoValidade(opcoes.validade, doc);
  const osDoc = {
    id: doc.id,
    emissao_br: [doc.data, doc.horario].filter(Boolean).join(' '),
    tipo: 'I',
    modalidade: 'P',
    cliente: { nome: doc.cliente, telefone: doc.telefone, documento: '', endereco: '' },
    tecnico: doc.vendedor ? { nome: doc.vendedor } : null,
    equipamento: '',
    defeito: '',
    itens,
    obs: [doc.obs, doc.pagamento ? `Pagamento: ${doc.pagamento}` : '', validade && validade !== '____/____/________' ? `Validade: ${validade}` : ''].filter(Boolean).join('\n'),
    totais: {
      bruto_produtos: bruto('P'),
      bruto_servicos: bruto('S'),
      desconto_total: descontoExibido(doc),
      acrescimo_total: acrescimoExibido(doc),
      frete: num(doc.frete),
      deslocamento: 0,
      total: num(doc.total),
    },
  };
  return require('./os').htmlImpressao(osDoc, loja, {
    formato: opcoes.formato,
    modelo: 'fechamento',
    rotulo: 'Venda',
    documento: 'Venda',
  });
}

function htmlFolha(doc, empresa, opcoes = {}) {
  const aceita = Number(loadAppConfig().aceita_servico_condicional) === 1;
  const temServico = (doc.itens || []).some((it) => it.servico);
  if (aceita && temServico) return htmlComoOs(doc, lojaDe(empresa), opcoes);
  return htmlPdf(doc, empresa, opcoes);
}

function htmlPdf(doc, empresa, opcoes = {}) {
  const formato = ['a4', 'meia', '80'].includes(opcoes.formato) ? opcoes.formato : 'a4';
  const validade = textoValidade(opcoes.validade, doc);
  const termico = formato === '80';
  const loja = lojaDe(empresa);
  const page = termico
    ? '@page { size: 80mm auto; margin: 4mm 3mm; }'
    : formato === 'meia'
      ? '@page { size: 148mm 210mm portrait; margin: 10mm 9mm 12mm; }'
      : '@page { size: A4 portrait; margin: 16mm 14mm 18mm; }';
  const tela = termico
    ? 'width:72mm;margin:8px auto;padding:4mm 3mm;font-size:12px;'
    : formato === 'meia'
      ? 'max-width:148mm;margin:0 auto;padding:10mm 9mm 12mm;'
      : 'max-width:210mm;margin:0 auto;padding:16mm 14mm 18mm;';
  const endereco = String(loja.endereco || '').split('\n').filter(Boolean)
    .map((linha) => `<div>${esc(linha)}</div>`).join('');
  const itens = doc.itens || [];
  const corpo = termico
    ? itens.map((it) => `
      <div class="item">
        <strong>${it.id_identificador} · ${esc(it.descricao)}</strong>
        <div>${fmt(it.qtd)} ${esc(it.uni_medida || 'UN')} × ${money(it.prc_unit)}</div>
        <div class="num">Total ${money(Math.max(0, num(it.total) - num(it.desconto)))}</div>
      </div>`).join('')
    : `<table><thead><tr>
        <th>Identificador</th><th>Descrição</th><th>Qtd</th><th>Un</th><th>Unitário</th><th>Total</th>
      </tr></thead><tbody>${itens.map((it) => `
        <tr>
          <td>${it.id_identificador}</td>
          <td>${esc(it.descricao)}</td>
          <td class="num">${fmt(it.qtd)}</td>
          <td>${esc(it.uni_medida || 'UN')}</td>
          <td class="num">${money(it.prc_unit)}</td>
          <td class="num">${money(Math.max(0, num(it.total) - num(it.desconto)))}</td>
        </tr>`).join('')}</tbody></table>`;
  return `<!doctype html><html lang="pt-BR"><head><meta charset="utf-8"><title>Condicional ${doc.id}</title>
<style>
  ${page}
  body{font-family:Segoe UI,sans-serif;color:#152033;box-sizing:border-box;${tela}}
  .loja{text-align:center;border-bottom:2px solid #152033;padding-bottom:8px;margin:0 0 12px}
  .loja-nome{display:block;font-size:${termico ? '14px' : '18px'};letter-spacing:.02em}
  .loja div{font-size:${termico ? '10px' : '12px'};line-height:1.35}
  h1{font-size:${termico ? '15px' : '18px'};margin:10px 0 4px}
  table{width:100%;border-collapse:collapse;margin-top:10px}
  th,td{border-bottom:1px solid #d5dbe3;padding:5px 6px;text-align:left;font-size:${termico ? '10px' : '12px'}}
  .num{text-align:right} .muted{color:#5c6b7a;font-size:12px}
  .item{border-bottom:1px dashed #c5ced8;padding:6px 0}
  .total{margin-top:12px;font-size:${termico ? '13px' : '15px'}}
  .assina{margin-top:26px}
  .linha{border-bottom:1px solid #152033;height:28px;width:${termico ? '100%' : '220px'}}
  button{margin:0 0 12px;padding:8px 14px}
  @media print { html,body{height:auto;overflow:visible;margin:0;padding:0;max-width:none;width:auto;background:#fff;color:#152033} button{display:none} }
</style></head><body>
  <button type="button" onclick="if(parent!==window){parent.postMessage({tipo:'gestor-imprimir'}, location.origin)}else{window.print()}">Imprimir / Salvar PDF</button>
  <header class="loja">
    <strong class="loja-nome">${esc(loja.nome || 'Loja')}</strong>
    ${endereco}
    ${loja.telefone ? `<div>${esc(loja.telefone)}</div>` : ''}
  </header>
  <h1>Condicional ${doc.id}</h1>
  <p>Cliente: <strong>${esc(doc.cliente || '—')}</strong><br>
  Data: ${esc(doc.data)} ${esc(doc.horario)}<br>
  Validade: <strong>${esc(validade)}</strong><br>
  Vendedor: ${esc(doc.vendedor || '—')}<br>
  ${doc.pagamento ? `Pagamento: <strong>${esc(doc.pagamento)}</strong><br>` : ''}
  Situação: ${esc(doc.status_label)}</p>
  ${doc.obs ? `<p>Obs.: ${esc(doc.obs)}</p>` : ''}
  ${corpo}
  <p class="total">
    <strong>Peças: ${fmt(itens.reduce((s, it) => s + num(it.qtd), 0))}</strong><br>
    ${(num(doc.frete) || descontoExibido(doc) || acrescimoExibido(doc)) && num(doc.subtotal) ? `<span>Subtotal: ${money(itens.reduce((s, it) => s + Math.max(0, num(it.total) - num(it.acrescimo)), 0))}</span><br>` : ''}
    ${num(doc.frete) ? `<span>Frete: ${money(doc.frete)}</span><br>` : ''}
    ${descontoExibido(doc) ? `<span>Desconto: ${money(descontoExibido(doc))}</span><br>` : ''}
    ${acrescimoExibido(doc) ? `<span>Acréscimo: ${money(acrescimoExibido(doc))}</span><br>` : ''}
    <strong>Valor total: ${money(doc.total || totalDocumento(doc))}</strong>
  </p>
  <div class="assina"><div class="linha"></div><span>Assinatura do cliente</span></div>
</body></html>`;
}

function esc(s) {
  return String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}
function fmt(n) {
  return num(n).toLocaleString('pt-BR', { maximumFractionDigits: 3 });
}
function money(n) {
  return num(n).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });
}

async function alterarStatus(id, idStatus, idParcela) {
  const codigo = num(id);
  const status = num(idStatus);
  if (!codigo) throw new Error('Condicional inválido.');
  if (!status) throw new Error('Informe a situação.');
  return withDb(async (db) => {
    const st = await query(db, `
      SELECT ID_STATUS, DESCRICAO, RESERVA
      FROM TB_PED_VENDA_STATUS
      WHERE ID_STATUS = ? AND COALESCE(STATUS, 'A') = 'A'`, [status]);
    if (!st.length) throw new Error('Situação inválida.');
    const existe = await query(db, `
      SELECT P.ID_PEDIDO, P.ID_STATUS, P.ID_PARCELA, P.ID_MODULO, S.RESERVA
      FROM TB_PEDIDO_VENDA P
      LEFT JOIN TB_PED_VENDA_STATUS S ON S.ID_STATUS = P.ID_STATUS
      WHERE P.ID_PEDIDO = ?`, [codigo]);
    if (!existe.length) throw new Error('Condicional não encontrado.');
    if (await pedidoImportado(db, codigo)) throw new Error('Condicional importado não pode ser editado.');
    const pagamento = num(idParcela) ? await resolverPagamento(db, idParcela) : null;
    const trocaPagamento = pagamento && pagamento.id_parcela !== num(existe[0].ID_PARCELA);
    if (status !== num(existe[0].ID_STATUS) || trocaPagamento) {
      try {
        await withTransaction(db, async (tx) => {
          if (trocaPagamento) {
            await query(tx, 'UPDATE TB_PEDIDO_VENDA SET ID_PARCELA = ?, ID_FMAPGTO = ? WHERE ID_PEDIDO = ?', [
              pagamento.id_parcela, pagamento.id_fmapgto, codigo,
            ]);
          }
          if (status !== num(existe[0].ID_STATUS)) {
            // Os triggers do Clipp acertam QTD_RESERV ao entrar ou sair de uma situação que reserva.
            await query(tx, 'UPDATE TB_PEDIDO_VENDA SET ID_STATUS = ? WHERE ID_PEDIDO = ?', [status, codigo]);
          }
        }, { waitTimeout: ESPERA_BLOQUEIO_S });
      } catch (err) {
        throw erroDeBloqueio(err);
      }
    }
    return {
      id: codigo,
      id_status: status,
      status_label: String(st[0].DESCRICAO || '').trim(),
      reserva: reservaSim(st[0].RESERVA),
      id_parcela: pagamento ? pagamento.id_parcela : num(existe[0].ID_PARCELA),
      pagamento: pagamento ? pagamento.descricao : undefined,
      estornou_reserva: reservaSim(existe[0].RESERVA) && !reservaSim(st[0].RESERVA) && num(existe[0].ID_MODULO) === 4,
    };
  });
}

async function statusReprovado(db) {
  const rows = await query(db, `
    SELECT FIRST 1 ID_STATUS FROM TB_PED_VENDA_STATUS
    WHERE UPPER(DESCRICAO) CONTAINING 'REPROV' AND COALESCE(TRIM(RESERVA), 'N') <> 'S'
      AND COALESCE(STATUS, 'A') = 'A'
    ORDER BY ID_STATUS`);
  return rows.length ? num(rows[0].ID_STATUS) : 0;
}

/** Reprovar = situação "Reprovado" do Clipp; o trigger dele devolve a quantidade reservada. */
async function reprovar(id) {
  const codigo = num(id);
  if (!codigo) throw new Error('Condicional inválido.');
  const bloqueado = await withDb((db) => pedidoImportado(db, codigo));
  if (bloqueado) throw new Error('Condicional importado não pode ser cancelado.');
  const idStatus = await withDb((db) => statusReprovado(db));
  if (!idStatus) throw new Error('Esta base não tem a situação "Reprovado" ativa no pedido de venda.');
  return alterarStatus(codigo, idStatus);
}

function textoWhatsapp(doc) {
  const linhas = (doc.itens || []).map((it) => `${it.descricao} · qtd ${fmt(it.qtd)} · ${money(it.total)}`);
  return [
    `Condicional ${doc.id}`,
    doc.cliente ? `Cliente: ${doc.cliente}` : '',
    [doc.data, doc.horario].filter(Boolean).join(' '),
    doc.vendedor ? `Vendedor: ${doc.vendedor}` : '',
    ...linhas,
    num(doc.frete) ? `Frete: ${money(doc.frete)}` : '',
    descontoExibido(doc) ? `Desconto: ${money(descontoExibido(doc))}` : '',
    acrescimoExibido(doc) ? `Acréscimo: ${money(acrescimoExibido(doc))}` : '',
    `Total: ${money(doc.total)}`,
    doc.pagamento ? `Pagamento: ${doc.pagamento}` : '',
  ].filter(Boolean).join('\n');
}

module.exports = {
  montarBuscaPedido,
  listar,
  detalhe,
  doProduto,
  buscarClientes,
  buscarPecas,
  listarVendedores,
  listarPagamentos,
  criar,
  atualizar,
  validadeObrigatoria,
  salvarValidadeObrigatoria,
  gravarPedidoOS,
  selarCondicionaisAntigos: () => withDb((db) => selarCondicionaisAntigos(db)),
  alinharGeradorPedido: () => withDb((db) => alinharGeradorPedido(db)),
  alterarStatus,
  reprovar,
  pedidoImportado,
  htmlPdf,
  htmlFolha,
  lojaEmitente,
  textoWhatsapp,
};
