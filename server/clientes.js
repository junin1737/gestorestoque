'use strict';

const { withDb, withTransaction, query, nextGenId, columnExists, refreshTables, hasTable } = require('./db');
const { loadAppConfig, lerMensagemAniversario } = require('./config');
const { sqlDate } = require('./datetime');

const PAIS_BRASIL = '1058';

function txt(v, max) {
  const s = String(v ?? '').replace(/\s+/g, ' ').trim();
  if (!s) return null;
  return max ? s.slice(0, max) : s;
}

function digitos(v) {
  return String(v ?? '').replace(/\D/g, '');
}

function dataIso(v) {
  const s = String(v ?? '').trim();
  if (!s) return null;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) throw new Error('Data inválida.');
  return s;
}

function dataCampo(v) {
  if (!v) return '';
  if (v instanceof Date && !Number.isNaN(v.getTime())) {
    const mes = String(v.getMonth() + 1).padStart(2, '0');
    const dia = String(v.getDate()).padStart(2, '0');
    return `${v.getFullYear()}-${mes}-${dia}`;
  }
  const iso = String(v).match(/^(\d{4}-\d{2}-\d{2})/);
  return iso ? iso[1] : '';
}

function cpf(v) {
  const d = digitos(v);
  if (!d) return null;
  if (d.length !== 11) throw new Error('CPF incompleto.');
  return d.replace(/(\d{3})(\d{3})(\d{3})(\d{2})/, '$1.$2.$3-$4');
}

function cnpj(v) {
  const d = digitos(v);
  if (!d) return null;
  if (d.length !== 14) throw new Error('CNPJ incompleto.');
  return d.replace(/(\d{2})(\d{3})(\d{3})(\d{4})(\d{2})/, '$1.$2.$3/$4-$5');
}

function cep(v) {
  const d = digitos(v);
  if (!d) return null;
  if (d.length !== 8) throw new Error('CEP incompleto.');
  return d.replace(/(\d{5})(\d{3})/, '$1-$2');
}

/** DDD fica na coluna de 2; o restante cabe no telefone de 13. */
function fone(v) {
  const bruto = String(v ?? '').trim();
  const d = digitos(bruto);
  if (!d) return { ddd: null, numero: null };
  if (d.length >= 10) return { ddd: d.slice(0, 2), numero: d.slice(2, 15) };
  return { ddd: null, numero: bruto.slice(0, 13) };
}

function status(v) {
  return String(v || '').trim().toUpperCase() === 'I' ? 'I' : 'A';
}

function idNum(v) {
  const n = Number(v);
  return Number.isInteger(n) && n > 0 ? n : null;
}

function valorNum(v) {
  if (v == null || v === '') return 0;
  if (typeof v === 'number') return Number.isFinite(v) && v >= 0 ? Math.round(v * 100) / 100 : 0;
  let s = String(v).replace(/[^\d,.-]/g, '');
  if (s.includes(',')) s = s.replace(/\./g, '').replace(',', '.');
  if (!s) return 0;
  const n = Number(s);
  if (!Number.isFinite(n) || n < 0) throw new Error('Valor inválido.');
  return Math.round(n * 100) / 100;
}

function diaMes(v) {
  if (v == null || v === '') return 0;
  const n = Number(v);
  if (!Number.isInteger(n) || n < 0 || n > 31) throw new Error('Melhor dia de vencimento: use um dia de 1 a 31.');
  return n;
}

/*
 * Campos que nem toda versão do Clipp tem: cada um é lido e gravado só se a coluna existir.
 * [coluna, chave na API, tipo, tamanho]
 */
const EXTRA_CLI = [
  ['MENSAGEM', 'aviso_venda', 'txt', 100],
  ['INF_COMPLE', 'inf_nfe', 'txt', 200],
  ['EMAIL_ADIC', 'email_adic', 'txt', 70],
  ['LIMITE', 'limite', 'valor'],
  ['DT_MELHOR_VENCTO', 'dia_vencto', 'dia'],
  ['PRODUTOR_RURAL', 'produtor_rural', 'sn'],
  ['ID_FUNCIONARIO', 'id_vendedor', 'id'],
  ['ID_TAB_PRECO', 'id_tab_preco', 'id'],
];
const EXTRA_PF = [
  ['NATUR', 'naturalidade', 'txt', 30],
  ['LOCAL_TRAB', 'local_trab', 'txt', 40],
  ['RENDA', 'renda', 'valor'],
  ['DATA_ADM', 'admissao', 'data'],
];
const EXTRA_PJ = [
  ['SOC_GERENTE', 'responsavel', 'txt', 40],
  ['DT_ABERTURA', 'abertura', 'data'],
];
/** A observação é BLOB sem conjunto de caracteres: sem o CAST para WIN1252 os acentos chegam quebrados. */
const OBS_MAX = 4000;

async function colunasDe(db, tabela) {
  const rows = await query(db, `
    SELECT TRIM(RDB$FIELD_NAME) AS C FROM RDB$RELATION_FIELDS WHERE RDB$RELATION_NAME = ?`, [tabela]);
  return new Set(rows.map((r) => String(r.C || '').trim()));
}

async function esquema(db) {
  return {
    cli: await colunasDe(db, 'TB_CLIENTE'),
    pf: await colunasDe(db, 'TB_CLI_PF'),
    pj: await colunasDe(db, 'TB_CLI_PJ'),
  };
}

function selectExtras(alias, defs, cols) {
  return defs.filter(([c]) => cols.has(c)).map(([c]) => `, ${alias}.${c}`).join('');
}

function lerExtra(tipo, v) {
  if (tipo === 'txt') return String(v ?? '').trim();
  if (tipo === 'valor') return v == null ? 0 : Math.round(Number(v) * 100) / 100;
  if (tipo === 'dia') return Number(v) > 0 ? Number(v) : null;
  if (tipo === 'sn') return String(v || '').trim().toUpperCase() === 'S';
  if (tipo === 'id') return v == null ? null : Number(v);
  if (tipo === 'data') return dataCampo(v);
  return v;
}

function valorExtra(tipo, v, tam) {
  if (tipo === 'txt') return txt(v, tam);
  if (tipo === 'valor') return valorNum(v);
  if (tipo === 'dia') return diaMes(v);
  if (tipo === 'sn') return v === true || v === 'true' || String(v).toUpperCase() === 'S' ? 'S' : 'N';
  if (tipo === 'id') return idNum(v);
  if (tipo === 'data') return dataIso(v);
  return v ?? null;
}

/** UPDATE só com as colunas extras que existem nesta base e que vieram no corpo. */
async function gravarExtras(tx, tabela, defs, cols, id, body) {
  const usadas = defs.filter(([c, k]) => cols.has(c) && Object.prototype.hasOwnProperty.call(body, k));
  if (!usadas.length) return;
  if (tabela !== 'TB_CLIENTE') {
    const tem = await query(tx, `SELECT 1 AS OK FROM ${tabela} WHERE ID_CLIENTE = ?`, [id]);
    if (!tem.length) return;
  }
  await query(tx, `UPDATE ${tabela} SET ${usadas.map(([c]) => `${c} = ?`).join(', ')} WHERE ID_CLIENTE = ?`, [
    ...usadas.map(([, k, tipo, tam]) => valorExtra(tipo, body[k], tam)),
    id,
  ]);
}

function montarFiltro(q, situacao, pessoa) {
  const where = [];
  const params = [];
  if (situacao === 'A' || situacao === 'I') {
    where.push(`TRIM(C.STATUS) = ?`);
    params.push(situacao);
  }
  if (pessoa === 'pf') where.push(`TRIM(COALESCE(PF.CPF, '')) <> ''`);
  else if (pessoa === 'pj') where.push(`TRIM(COALESCE(PJ.CNPJ, '')) <> ''`);
  const termo = String(q || '').trim();
  if (termo) {
    const nums = digitos(termo);
    const soNumero = nums.length >= 1 && nums.length === termo.replace(/[\s.\-/]/g, '').length;
    if (soNumero) {
      const idOk = /^\d+$/.test(termo) && Number(termo) > 0 && Number(termo) <= 2147483647;
      where.push(`(
        ${idOk ? 'C.ID_CLIENTE = ? OR ' : ''}
        REPLACE(REPLACE(REPLACE(TRIM(COALESCE(PF.CPF, '')), '.', ''), '-', ''), '/', '') CONTAINING ?
        OR REPLACE(REPLACE(REPLACE(REPLACE(TRIM(COALESCE(PJ.CNPJ, '')), '.', ''), '-', ''), '/', ''), ' ', '') CONTAINING ?
        OR REPLACE(COALESCE(C.FONE_CELUL, ''), ' ', '') CONTAINING ?
        OR REPLACE(COALESCE(C.FONE_RESID, ''), ' ', '') CONTAINING ?
        OR REPLACE(COALESCE(C.FONE_COMER, ''), ' ', '') CONTAINING ?
        OR UPPER(C.NOME) CONTAINING UPPER(?)
        OR UPPER(COALESCE(PJ.NOME_FANTA, '')) CONTAINING UPPER(?)
        OR UPPER(COALESCE(AP.APELIDO, '')) CONTAINING UPPER(?)
      )`);
      if (idOk) params.push(Number(termo));
      params.push(nums, nums, nums, nums, nums, termo, termo, termo);
    } else {
      const partes = termo.split(/\s+/).map((p) => p.trim()).filter(Boolean);
      for (const p of partes) {
        where.push(`(
          UPPER(C.NOME) CONTAINING UPPER(?)
          OR UPPER(COALESCE(PJ.NOME_FANTA, '')) CONTAINING UPPER(?)
          OR UPPER(COALESCE(C.CONTATO, '')) CONTAINING UPPER(?)
          OR UPPER(COALESCE(AP.APELIDO, '')) CONTAINING UPPER(?)
        )`);
        params.push(p, p, p, p);
      }
    }
  }
  return { where, params };
}

function mapLista(r) {
  return {
    id: Number(r.ID_CLIENTE),
    nome: String(r.NOME || '').trim(),
    fantasia: String(r.NOME_FANTA || '').trim(),
    apelido: String(r.APELIDO || '').trim(),
    status: String(r.STATUS || '').trim(),
    cpf: String(r.CPF || '').trim(),
    cnpj: String(r.CNPJ || '').trim(),
    cidade: String(r.CIDADE || '').trim(),
    uf: String(r.UF || '').trim(),
    fone: [String(r.DDD_CELUL || '').trim(), String(r.FONE_CELUL || '').trim()].filter(Boolean).join(' '),
  };
}

async function listar({ q, status: situacao, pessoa } = {}) {
  return withDb(async (db) => {
    await ensureApelido(db);
    const sit = String(situacao || 'A').trim().toUpperCase();
    const pes = String(pessoa || '').trim().toLowerCase();
    const filtro = montarFiltro(q, sit === 'TODOS' || sit === '' ? '' : sit, pes);
    const rows = await query(db, `
      SELECT FIRST 80 C.ID_CLIENTE, C.NOME, C.STATUS, C.DDD_CELUL, C.FONE_CELUL,
             PF.CPF, PJ.CNPJ, PJ.NOME_FANTA, AP.APELIDO, CID.NOME AS CIDADE, CID.SIGLA_UF AS UF
      FROM TB_CLIENTE C
      LEFT JOIN TB_CLI_PF PF ON PF.ID_CLIENTE = C.ID_CLIENTE
      LEFT JOIN TB_CLI_PJ PJ ON PJ.ID_CLIENTE = C.ID_CLIENTE
      LEFT JOIN GESTOR_CLI_APELIDO AP ON AP.ID_CLIENTE = C.ID_CLIENTE
      LEFT JOIN TB_CIDADE_SIS CID ON CID.ID_CIDADE = C.ID_CIDADE
      ${filtro.where.length ? `WHERE ${filtro.where.join(' AND ')}` : ''}
      ORDER BY C.ID_CLIENTE DESC`, filtro.params);
    let total = rows.length;
    if (rows.length >= 80) {
      const cont = await query(db, `
        SELECT COUNT(*) AS N
        FROM TB_CLIENTE C
        LEFT JOIN TB_CLI_PF PF ON PF.ID_CLIENTE = C.ID_CLIENTE
        LEFT JOIN TB_CLI_PJ PJ ON PJ.ID_CLIENTE = C.ID_CLIENTE
        LEFT JOIN GESTOR_CLI_APELIDO AP ON AP.ID_CLIENTE = C.ID_CLIENTE
        ${filtro.where.length ? `WHERE ${filtro.where.join(' AND ')}` : ''}`, filtro.params);
      total = Number(cont[0]?.N) || rows.length;
    }
    return { itens: rows.map(mapLista), limite: 80, total };
  });
}

async function opcoes() {
  return withDb(async (db) => {
    const tipos = await query(db, `SELECT ID_TIPO, DESCRICAO FROM TB_CLI_TIPO_SIS ORDER BY DESCRICAO`);
    const enderecos = await query(db, `SELECT ID_TIPOEND, DESCRICAO FROM TB_CLI_END_TIPO_SIS ORDER BY ID_TIPOEND`);
    let vendedores = [];
    if (hasTable('TB_FUNCIONARIO')) {
      const temStatus = await columnExists(db, 'TB_FUNCIONARIO', 'STATUS');
      vendedores = await query(db, `
        SELECT ID_FUNCIONARIO, NOME FROM TB_FUNCIONARIO
        ${temStatus ? "WHERE COALESCE(TRIM(STATUS), 'A') <> 'I'" : ''}
        ORDER BY NOME`);
    }
    let tabelas = [];
    if (hasTable('TB_EST_TAB_PRECO')) {
      tabelas = await query(db, `
        SELECT ID_TAB_PRECO, DESCRICAO FROM TB_EST_TAB_PRECO
        WHERE COALESCE(TRIM(STATUS), 'A') <> 'I' ORDER BY DESCRICAO`);
    }
    return {
      vendedores: vendedores.map((r) => ({ id: Number(r.ID_FUNCIONARIO), nome: String(r.NOME || '').trim() })),
      tabelas: tabelas.map((r) => ({ id: Number(r.ID_TAB_PRECO), descricao: String(r.DESCRICAO || '').trim() })),
      tipos: tipos.map((r) => ({ id: Number(r.ID_TIPO), descricao: String(r.DESCRICAO || '').trim() })),
      enderecos: enderecos.map((r) => ({ id: Number(r.ID_TIPOEND), descricao: String(r.DESCRICAO || '').trim() })),
    };
  });
}

async function cidades(q, uf) {
  const termo = String(q || '').trim();
  const estado = String(uf || '').trim().toUpperCase();
  if (termo.length < 2) return [];
  const porUf = /^[A-Z]{2}$/.test(estado);
  return withDb(async (db) => {
    const rows = await query(db, `
      SELECT FIRST 15 ID_CIDADE, NOME, SIGLA_UF
      FROM TB_CIDADE_SIS
      WHERE UPPER(NOME) CONTAINING UPPER(?)
        ${porUf ? 'AND UPPER(TRIM(SIGLA_UF)) = ?' : ''}
      ORDER BY NOME`, porUf ? [termo, estado] : [termo]);
    return rows.map((r) => ({
      id: Number(r.ID_CIDADE),
      nome: String(r.NOME || '').trim(),
      uf: String(r.SIGLA_UF || '').trim(),
    }));
  });
}

function mapDetalhe(r, enderecos, contatos, referencias) {
  const cpfVal = String(r.CPF || '').trim();
  const cnpjVal = String(r.CNPJ || '').trim();
  return {
    id: Number(r.ID_CLIENTE),
    nome: String(r.NOME || '').trim(),
    apelido: String(r.APELIDO || '').trim(),
    analisa_limite: String(r.ANALISA_LIMITE || '').trim() === 'S',
    status: String(r.STATUS || 'A').trim() || 'A',
    id_tipo: r.ID_TIPO == null ? null : Number(r.ID_TIPO),
    pessoa: cnpjVal ? 'pj' : 'pf',
    contato: String(r.CONTATO || '').trim(),
    email: String(r.EMAIL_CONT || '').trim(),
    email_nfe: String(r.EMAIL_NFE || '').trim(),
    celular: [String(r.DDD_CELUL || '').trim(), String(r.FONE_CELUL || '').trim()].filter(Boolean).join(' '),
    residencial: [String(r.DDD_RESID || '').trim(), String(r.FONE_RESID || '').trim()].filter(Boolean).join(' '),
    comercial: [String(r.DDD_COMER || '').trim(), String(r.FONE_COMER || '').trim()].filter(Boolean).join(' '),
    cep: String(r.END_CEP || '').trim(),
    end_tipo: String(r.END_TIPO || '').trim(),
    logradouro: String(r.END_LOGRAD || '').trim(),
    numero: String(r.END_NUMERO || '').trim(),
    bairro: String(r.END_BAIRRO || '').trim(),
    complemento: String(r.END_COMPLE || '').trim(),
    id_cidade: r.ID_CIDADE == null ? null : Number(r.ID_CIDADE),
    cidade: String(r.CIDADE || '').trim(),
    uf: String(r.UF || '').trim(),
    cpf: cpfVal,
    identidade: String(r.IDENTIDADE || '').trim(),
    nascimento: dataCampo(r.DT_NASCTO),
    profissao: String(r.PROFISSAO || '').trim(),
    nome_pai: String(r.NOME_PAI || '').trim(),
    nome_mae: String(r.NOME_MAE || '').trim(),
    cnpj: cnpjVal,
    fantasia: String(r.NOME_FANTA || '').trim(),
    insc_estadual: String(r.INSC_ESTAD || '').trim(),
    insc_municipal: String(r.INSC_MUNIC || '').trim(),
    suframa: String(r.INSC_SUFRAMA || '').trim(),
    ind_ie: String(r.IND_IE_DEST || '').trim(),
    obs: String(r.OBS || '').trim(),
    fax: [String(r.DDD_FAX || '').trim(), String(r.FONE_FAX || '').trim()].filter(Boolean).join(' '),
    cadastro: dataCampo(r.DT_CADASTRO),
    primeira_compra: dataCampo(r.DT_PRICOMP),
    ultima_compra: dataCampo(r.DT_ULTCOMP),
    ...Object.fromEntries([...EXTRA_CLI, ...EXTRA_PF, ...EXTRA_PJ].map(([c, k, tipo]) => [k, lerExtra(tipo, r[c])])),
    enderecos,
    contatos,
    referencias,
  };
}

async function detalhe(id) {
  const codigo = idNum(id);
  if (!codigo) throw new Error('Cliente inválido.');
  return withDb(async (db) => {
    await ensureApelido(db);
    const cols = await esquema(db);
    const obs = cols.cli.has('OBSERVACAO')
      ? `, CAST(SUBSTRING(C.OBSERVACAO FROM 1 FOR ${OBS_MAX}) AS VARCHAR(${OBS_MAX}) CHARACTER SET WIN1252) AS OBS`
      : '';
    const fax = cols.cli.has('FONE_FAX') ? ', C.DDD_FAX, C.FONE_FAX' : '';
    const datas = ['DT_CADASTRO', 'DT_PRICOMP', 'DT_ULTCOMP'].filter((c) => cols.cli.has(c)).map((c) => `, C.${c}`).join('');
    const rows = await query(db, `
      SELECT C.ID_CLIENTE, C.NOME, C.STATUS, C.ID_TIPO, C.CONTATO, C.EMAIL_CONT, C.EMAIL_NFE${obs}${fax}${datas}
             ${selectExtras('C', EXTRA_CLI, cols.cli)}${selectExtras('PF', EXTRA_PF, cols.pf)}${selectExtras('PJ', EXTRA_PJ, cols.pj)},
             C.DDD_CELUL, C.FONE_CELUL, C.DDD_RESID, C.FONE_RESID, C.DDD_COMER, C.FONE_COMER,
             C.END_CEP, C.END_TIPO, C.END_LOGRAD, C.END_NUMERO, C.END_BAIRRO, C.END_COMPLE, C.ID_CIDADE,
             CID.NOME AS CIDADE, CID.SIGLA_UF AS UF, AP.APELIDO, AP.ANALISA_LIMITE,
             PF.CPF, PF.IDENTIDADE, PF.DT_NASCTO, PF.PROFISSAO, PF.NOME_PAI, PF.NOME_MAE,
             PJ.CNPJ, PJ.NOME_FANTA, PJ.INSC_ESTAD, PJ.INSC_MUNIC, PJ.INSC_SUFRAMA, PJ.IND_IE_DEST
      FROM TB_CLIENTE C
      LEFT JOIN TB_CLI_PF PF ON PF.ID_CLIENTE = C.ID_CLIENTE
      LEFT JOIN TB_CLI_PJ PJ ON PJ.ID_CLIENTE = C.ID_CLIENTE
      LEFT JOIN GESTOR_CLI_APELIDO AP ON AP.ID_CLIENTE = C.ID_CLIENTE
      LEFT JOIN TB_CIDADE_SIS CID ON CID.ID_CIDADE = C.ID_CIDADE
      WHERE C.ID_CLIENTE = ?`, [codigo]);
    if (!rows.length) throw new Error('Cliente não encontrado.');
    const enderecos = await query(db, `
      SELECT E.ID_CLI_END_CMPL, E.ID_TIPOEND, E.END_CEP, E.END_TIPO, E.END_LOGRAD, E.END_NUMERO,
             E.END_BAIRRO, E.END_COMPLE, E.ID_CIDADE, CID.NOME AS CIDADE, CID.SIGLA_UF AS UF
      FROM TB_CLI_END_CMPL E
      LEFT JOIN TB_CIDADE_SIS CID ON CID.ID_CIDADE = E.ID_CIDADE
      WHERE E.ID_CLIENTE = ?
      ORDER BY E.ID_CLI_END_CMPL`, [codigo]);
    const contatos = await query(db, `
      SELECT ID_OUTROS_CONTATOS, NOME, FONE, EMAIL
      FROM TB_OUTROS_CONTATOS
      WHERE ID_CLIENTE = ?
      ORDER BY ID_OUTROS_CONTATOS`, [codigo]);
    const referencias = await query(db, `
      SELECT REFERENCIA, DDD_REFER, FONE
      FROM TB_CLI_REFERENCIA
      WHERE ID_CLIENTE = ?
      ORDER BY REFERENCIA`, [codigo]);
    return mapDetalhe(rows[0], enderecos.map((e) => ({
      id: Number(e.ID_CLI_END_CMPL),
      tipoend: Number(e.ID_TIPOEND) || 2,
      cep: String(e.END_CEP || '').trim(),
      end_tipo: String(e.END_TIPO || '').trim(),
      logradouro: String(e.END_LOGRAD || '').trim(),
      numero: String(e.END_NUMERO || '').trim(),
      bairro: String(e.END_BAIRRO || '').trim(),
      complemento: String(e.END_COMPLE || '').trim(),
      id_cidade: e.ID_CIDADE == null ? null : Number(e.ID_CIDADE),
      cidade: String(e.CIDADE || '').trim(),
      uf: String(e.UF || '').trim(),
    })), contatos.map((c) => ({
      id: Number(c.ID_OUTROS_CONTATOS),
      nome: String(c.NOME || '').trim(),
      fone: String(c.FONE || '').trim(),
      email: String(c.EMAIL || '').trim(),
    })), referencias.map((c) => ({
      nome: String(c.REFERENCIA || '').trim(),
      fone: [String(c.DDD_REFER || '').trim(), String(c.FONE || '').trim()].filter(Boolean).join(' '),
    })));
  });
}

async function documentoLivre(db, tabela, coluna, valor, idAtual) {
  if (!valor) return;
  const rows = await query(db, `
    SELECT FIRST 1 C.ID_CLIENTE, C.NOME
    FROM ${tabela} D
    JOIN TB_CLIENTE C ON C.ID_CLIENTE = D.ID_CLIENTE
    WHERE TRIM(D.${coluna}) = ? AND C.ID_CLIENTE <> ?`, [valor, idAtual || 0]);
  if (rows.length) {
    throw new Error(`${coluna === 'CPF' ? 'CPF' : 'CNPJ'} já cadastrado em ${String(rows[0].NOME || '').trim() || 'outro cliente'}.`);
  }
}

async function gravarFilhos(tx, id, body, docPf, docPj) {
  const pessoa = body.pessoa === 'pj' ? 'pj' : 'pf';
  const nascto = dataIso(body.nascimento);
  const pfVals = [docPf, txt(body.identidade, 16), nascto, txt(body.profissao, 30), txt(body.nome_pai, 60), txt(body.nome_mae, 60)];
  const temPf = await query(tx, `SELECT 1 AS OK FROM TB_CLI_PF WHERE ID_CLIENTE = ?`, [id]);
  if (temPf.length) {
    await query(tx, `
      UPDATE TB_CLI_PF
      SET CPF = ?, IDENTIDADE = ?, DT_NASCTO = ?, PROFISSAO = ?, NOME_PAI = ?, NOME_MAE = ?
      WHERE ID_CLIENTE = ?`, [...pfVals, id]);
  } else if (pessoa === 'pf' || docPf) {
    await query(tx, `
      INSERT INTO TB_CLI_PF (ID_CLIENTE, CPF, IDENTIDADE, DT_NASCTO, PROFISSAO, NOME_PAI, NOME_MAE)
      VALUES (?, ?, ?, ?, ?, ?, ?)`, [id, ...pfVals]);
  }
  const ie = ['1', '2', '9'].includes(String(body.ind_ie || '')) ? String(body.ind_ie) : null;
  const pjParams = [
    docPj,
    txt(body.fantasia, 40),
    txt(body.insc_estadual, 16),
    txt(body.insc_municipal, 16),
    txt(body.suframa, 9),
    ie,
    id,
  ];
  const temPj = await query(tx, `SELECT 1 AS OK FROM TB_CLI_PJ WHERE ID_CLIENTE = ?`, [id]);
  if (temPj.length) {
    await query(tx, `
      UPDATE TB_CLI_PJ
      SET CNPJ = ?, NOME_FANTA = ?, INSC_ESTAD = ?, INSC_MUNIC = ?, INSC_SUFRAMA = ?, IND_IE_DEST = ?
      WHERE ID_CLIENTE = ?`, pjParams);
  } else if (pessoa === 'pj' || docPj) {
    await query(tx, `
      INSERT INTO TB_CLI_PJ (ID_CLIENTE, CNPJ, NOME_FANTA, INSC_ESTAD, INSC_MUNIC, INSC_SUFRAMA, IND_IE_DEST)
      VALUES (?, ?, ?, ?, ?, ?, ?)`, [id, docPj, pjParams[1], pjParams[2], pjParams[3], pjParams[4], ie]);
  }

  await query(tx, `DELETE FROM TB_CLI_END_CMPL WHERE ID_CLIENTE = ?`, [id]);
  for (const end of Array.isArray(body.enderecos) ? body.enderecos : []) {
    const logradouro = txt(end.logradouro, 40);
    if (!logradouro && !txt(end.cep, 9)) continue;
    const idEnd = await nextGenId(tx, 'GEN_TB_CLI_END_CMPL', 'TB_CLI_END_CMPL', 'ID_CLI_END_CMPL');
    const tipoend = Number(end.tipoend) === 1 ? 1 : 2;
    await query(tx, `
      INSERT INTO TB_CLI_END_CMPL (
        ID_CLI_END_CMPL, ID_CLIENTE, ID_TIPOEND, END_CEP, END_TIPO, END_LOGRAD, END_NUMERO, END_BAIRRO, END_COMPLE, ID_CIDADE
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`, [
      idEnd, id, tipoend, cep(end.cep), txt(end.end_tipo, 15), logradouro, txt(end.numero, 5),
      txt(end.bairro, 35), txt(end.complemento, 30), idNum(end.id_cidade),
    ]);
  }

  await query(tx, `DELETE FROM TB_OUTROS_CONTATOS WHERE ID_CLIENTE = ?`, [id]);
  for (const c of Array.isArray(body.contatos) ? body.contatos : []) {
    const nome = txt(c.nome, 60);
    if (!nome) continue;
    const idC = await nextGenId(tx, 'GEN_TB_OUTROS_CONTATOS_ID', 'TB_OUTROS_CONTATOS', 'ID_OUTROS_CONTATOS');
    await query(tx, `
      INSERT INTO TB_OUTROS_CONTATOS (ID_OUTROS_CONTATOS, ID_CLIENTE, NOME, FONE, EMAIL, ATIVO)
      VALUES (?, ?, ?, ?, ?, 'S')`, [idC, id, nome, txt(c.fone, 15), txt(c.email, 100)]);
  }

  await query(tx, `DELETE FROM TB_CLI_REFERENCIA WHERE ID_CLIENTE = ?`, [id]);
  for (const r of Array.isArray(body.referencias) ? body.referencias : []) {
    const nome = txt(r.nome, 40);
    if (!nome) continue;
    const tel = fone(r.fone);
    await query(tx, `
      INSERT INTO TB_CLI_REFERENCIA (ID_CLIENTE, REFERENCIA, DDD_REFER, FONE)
      VALUES (?, ?, ?, ?)`, [id, nome, tel.ddd, tel.numero]);
  }
}

function camposCliente(body) {
  const nome = txt(body.nome, 60);
  if (!nome) throw new Error('Informe o nome do cliente.');
  const cel = fone(body.celular);
  const res = fone(body.residencial);
  const com = fone(body.comercial);
  const fax = fone(body.fax);
  return {
    nome,
    status: status(body.status),
    idTipo: idNum(body.id_tipo),
    contato: txt(body.contato, 35),
    email: txt(body.email, 70),
    emailNfe: txt(body.email_nfe, 70),
    cel, res, com, fax,
    obs: body.obs == null ? undefined : (String(body.obs).replace(/\r\n/g, '\n').trim().slice(0, OBS_MAX) || null),
    cep: cep(body.cep),
    endTipo: txt(body.end_tipo, 15),
    logradouro: txt(body.logradouro, 40),
    numero: txt(body.numero, 5),
    bairro: txt(body.bairro, 35),
    complemento: txt(body.complemento, 30),
    idCidade: idNum(body.id_cidade),
  };
}

async function salvar(body) {
  const dados = camposCliente(body || {});
  const docPf = cpf(body?.cpf);
  const docPj = cnpj(body?.cnpj);
  const idInformado = idNum(body?.id);
  return withDb(async (db) => {
    await ensureApelido(db);
    return withTransaction(db, async (tx) => {
    await documentoLivre(tx, 'TB_CLI_PF', 'CPF', docPf, idInformado);
    await documentoLivre(tx, 'TB_CLI_PJ', 'CNPJ', docPj, idInformado);
    if (dados.idCidade) {
      const cid = await query(tx, `SELECT 1 AS OK FROM TB_CIDADE_SIS WHERE ID_CIDADE = ?`, [dados.idCidade]);
      if (!cid.length) throw new Error('Cidade não encontrada. Escolha uma da lista.');
    }
    let id = idInformado;
    const valores = [
      dados.nome, dados.status, dados.idTipo, dados.contato, dados.email, dados.emailNfe,
      dados.cel.ddd, dados.cel.numero, dados.res.ddd, dados.res.numero, dados.com.ddd, dados.com.numero,
      dados.cep, dados.endTipo, dados.logradouro, dados.numero, dados.bairro, dados.complemento, dados.idCidade,
    ];
    if (id) {
      const tem = await query(tx, `SELECT 1 AS OK FROM TB_CLIENTE WHERE ID_CLIENTE = ?`, [id]);
      if (!tem.length) throw new Error('Cliente não encontrado.');
      await query(tx, `
        UPDATE TB_CLIENTE SET
          NOME = ?, STATUS = ?, ID_TIPO = ?, CONTATO = ?, EMAIL_CONT = ?, EMAIL_NFE = ?,
          DDD_CELUL = ?, FONE_CELUL = ?, DDD_RESID = ?, FONE_RESID = ?, DDD_COMER = ?, FONE_COMER = ?,
          END_CEP = ?, END_TIPO = ?, END_LOGRAD = ?, END_NUMERO = ?, END_BAIRRO = ?, END_COMPLE = ?, ID_CIDADE = ?
        WHERE ID_CLIENTE = ?`, [...valores, id]);
    } else {
      id = await nextGenId(tx, 'GEN_TB_CLIENTE_ID', 'TB_CLIENTE', 'ID_CLIENTE');
      const marcaAtualizacao = await columnExists(tx, 'TB_CLIENTE', 'UPDATED_INTEGRADORA');
      const hoje = sqlDate();
      await query(tx, `
        INSERT INTO TB_CLIENTE (
          ID_CLIENTE, NOME, STATUS, ID_TIPO, CONTATO, EMAIL_CONT, EMAIL_NFE,
          DDD_CELUL, FONE_CELUL, DDD_RESID, FONE_RESID, DDD_COMER, FONE_COMER,
          END_CEP, END_TIPO, END_LOGRAD, END_NUMERO, END_BAIRRO, END_COMPLE, ID_CIDADE,
          ID_PAIS, DT_CADASTRO${marcaAtualizacao ? ', UPDATED_INTEGRADORA' : ''}
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ${hoje}${marcaAtualizacao ? `, ${hoje}` : ''})`, [
        id, ...valores, PAIS_BRASIL,
      ]);
    }
    const cols = await esquema(tx);
    await gravarFilhos(tx, id, body || {}, docPf, docPj);
    await gravarExtras(tx, 'TB_CLIENTE', EXTRA_CLI, cols.cli, id, body || {});
    await gravarExtras(tx, 'TB_CLI_PF', EXTRA_PF, cols.pf, id, body || {});
    await gravarExtras(tx, 'TB_CLI_PJ', EXTRA_PJ, cols.pj, id, body || {});
    if (cols.cli.has('FONE_FAX') && Object.prototype.hasOwnProperty.call(body || {}, 'fax')) {
      await query(tx, `UPDATE TB_CLIENTE SET DDD_FAX = ?, FONE_FAX = ? WHERE ID_CLIENTE = ?`, [dados.fax.ddd, dados.fax.numero, id]);
    }
    if (cols.cli.has('OBSERVACAO') && dados.obs !== undefined) {
      await query(tx, `UPDATE TB_CLIENTE SET OBSERVACAO = CAST(? AS VARCHAR(${OBS_MAX})) WHERE ID_CLIENTE = ?`, [dados.obs, id]);
    }
    await query(tx, `
      UPDATE OR INSERT INTO GESTOR_CLI_APELIDO (ID_CLIENTE, APELIDO)
      VALUES (?, ?)
      MATCHING (ID_CLIENTE)`, [id, txt(body?.apelido, 40)]);
    if (Object.prototype.hasOwnProperty.call(body || {}, 'analisa_limite')) {
      await query(tx, 'UPDATE GESTOR_CLI_APELIDO SET ANALISA_LIMITE = ? WHERE ID_CLIENTE = ?', [body.analisa_limite ? 'S' : 'N', id]);
    }
    return { id };
    });
  });
}

let analisaPronto = false;

/** GESTOR_CLI_APELIDO guarda o que é só do Gestor: apelido e "Analisa limite" (o Clipp tem o LIMITE, mas não essa marca). */
async function ensureApelido(db) {
  const tem = await query(db, `
    SELECT 1 AS OK FROM RDB$RELATIONS WHERE TRIM(RDB$RELATION_NAME) = 'GESTOR_CLI_APELIDO'`);
  if (!tem.length) {
    await query(db, `
      CREATE TABLE GESTOR_CLI_APELIDO (
        ID_CLIENTE INTEGER NOT NULL,
        APELIDO VARCHAR(40),
        ANALISA_LIMITE CHAR(1),
        CONSTRAINT PK_GESTOR_CLI_APELIDO PRIMARY KEY (ID_CLIENTE)
      )`);
    await refreshTables(db);
    analisaPronto = true;
    return;
  }
  if (analisaPronto) return;
  if (!(await columnExists(db, 'GESTOR_CLI_APELIDO', 'ANALISA_LIMITE'))) {
    await query(db, 'ALTER TABLE GESTOR_CLI_APELIDO ADD ANALISA_LIMITE CHAR(1)');
    await refreshTables(db);
  }
  analisaPronto = true;
}

/**
 * Crédito do cliente para vender a prazo: limite do cadastro do Clipp, o que está em aberto no contas a receber
 * (saldo de cada título, descontando baixas parciais) e a marca "Analisa limite" do Gestor.
 */
async function creditoCliente(db, idCliente) {
  const codigo = idNum(idCliente);
  if (!codigo) return { analisa: false, limite: 0, aberto: 0, disponivel: 0 };
  await ensureApelido(db);
  const cli = (await query(db, `
    SELECT C.LIMITE, AP.ANALISA_LIMITE FROM TB_CLIENTE C
    LEFT JOIN GESTOR_CLI_APELIDO AP ON AP.ID_CLIENTE = C.ID_CLIENTE
    WHERE C.ID_CLIENTE = ?`, [codigo]))[0];
  if (!cli) return { analisa: false, limite: 0, aberto: 0, disponivel: 0 };
  const limite = reais(cli.LIMITE);
  const aberto = await abertoCliente(db, codigo);
  return {
    analisa: String(cli.ANALISA_LIMITE || '').trim() === 'S',
    limite,
    aberto,
    disponivel: reais(limite - aberto),
  };
}

/** Soma de tudo o que o cliente ainda deve (todos os títulos, sem o limite de 30 da ficha). */
async function abertoCliente(db, codigo) {
  if (!hasTable('TB_CONTA_RECEBER')) return 0;
  const origem = (await require('./fin-base').origemTitulos(db)).filtroRec('C');
  const temBaixa = hasTable('TB_CTAREC_BAIXA');
  const pago = temBaixa
    ? `COALESCE((SELECT SUM(COALESCE(B.VLR_RECEB, 0) + COALESCE(B.VLR_DESC, 0) - COALESCE(B.VLR_JURO, 0) - COALESCE(B.VLR_ACRESC, 0))
         FROM TB_CTAREC_BAIXA B WHERE B.ID_CTAREC = C.ID_CTAREC AND TRIM(COALESCE(B.TIP_RECBTO, '')) = 'P'), 0)`
    : '0';
  const quitada = temBaixa
    ? `AND NOT EXISTS (SELECT 1 FROM TB_CTAREC_BAIXA B WHERE B.ID_CTAREC = C.ID_CTAREC AND TRIM(COALESCE(B.TIP_RECBTO, '')) = 'T')`
    : '';
  const r = await query(db, `
    SELECT COALESCE(SUM(COALESCE(C.VLR_CTAREC, 0) - ${pago}), 0) AS TOTAL
    FROM TB_CONTA_RECEBER C
    WHERE C.ID_CLIENTE = ?
      AND TRIM(COALESCE(C.TIP_CTAREC, '')) <> 'C'
      ${quitada}
      AND COALESCE(C.VLR_CTAREC, 0) - ${pago} > 0.009
      ${origem ? `AND ${origem}` : ''}`, [codigo]);
  return reais(r[0]?.TOTAL);
}

function celularDe(r) {
  const pares = [
    [r.DDD_CELUL, r.FONE_CELUL],
    [r.DDD_RESID, r.FONE_RESID],
    [r.DDD_COMER, r.FONE_COMER],
  ];
  for (const [ddd, fone] of pares) {
    const n = digitos(`${ddd || ''}${fone || ''}`);
    if (n.length >= 10) return n;
  }
  return '';
}

function textoAniversario(modelo, apelido, nome) {
  const tratamento = String(apelido || '').trim() || String(nome || '').trim().split(/\s+/)[0] || '';
  return String(modelo || lerMensagemAniversario(null)).replace(/\{apelido\}/gi, tratamento);
}

function chaveMesDia(data) {
  return data.getMonth() * 100 + data.getDate();
}

function inicioSemana(hoje) {
  const inicio = new Date(hoje.getFullYear(), hoje.getMonth(), hoje.getDate());
  const distanciaSegunda = (inicio.getDay() + 6) % 7;
  inicio.setDate(inicio.getDate() - distanciaSegunda);
  return inicio;
}

function grupoAniversario(mes, dia, hoje = new Date()) {
  const alvo = new Date(hoje.getFullYear(), mes - 1, dia);
  if (alvo.getMonth() !== mes - 1 || alvo.getDate() !== dia) return '';
  const chave = (mes - 1) * 100 + dia;
  if (chave === chaveMesDia(hoje)) return 'dia';
  const inicio = inicioSemana(hoje);
  for (let i = 0; i < 7; i += 1) {
    const dt = new Date(inicio.getFullYear(), inicio.getMonth(), inicio.getDate() + i);
    if (chaveMesDia(dt) === chave) return 'semana';
  }
  if (mes === hoje.getMonth() + 1) return 'mes';
  return '';
}

async function aniversariantes() {
  const hoje = new Date();
  const modelo = lerMensagemAniversario(loadAppConfig());
  const inicio = inicioSemana(hoje);
  const meses = new Set([hoje.getMonth() + 1]);
  for (let i = 0; i < 7; i += 1) {
    const dt = new Date(inicio.getFullYear(), inicio.getMonth(), inicio.getDate() + i);
    meses.add(dt.getMonth() + 1);
  }
  const listaMeses = [...meses];
  return withDb(async (db) => {
    await ensureApelido(db);
    const rows = await query(db, `
      SELECT C.ID_CLIENTE, C.NOME, AP.APELIDO,
             C.DDD_CELUL, C.FONE_CELUL, C.DDD_RESID, C.FONE_RESID, C.DDD_COMER, C.FONE_COMER,
             EXTRACT(MONTH FROM PF.DT_NASCTO) AS MES, EXTRACT(DAY FROM PF.DT_NASCTO) AS DIA
      FROM TB_CLIENTE C
      JOIN TB_CLI_PF PF ON PF.ID_CLIENTE = C.ID_CLIENTE
      LEFT JOIN GESTOR_CLI_APELIDO AP ON AP.ID_CLIENTE = C.ID_CLIENTE
      WHERE UPPER(TRIM(COALESCE(C.STATUS, 'A'))) <> 'I'
        AND PF.DT_NASCTO IS NOT NULL
        AND EXTRACT(MONTH FROM PF.DT_NASCTO) IN (${listaMeses.map(() => '?').join(',')})
      ORDER BY EXTRACT(MONTH FROM PF.DT_NASCTO), EXTRACT(DAY FROM PF.DT_NASCTO), C.NOME`, listaMeses);
    const grupos = { dia: [], semana: [], mes: [] };
    for (const r of rows) {
      const grupo = grupoAniversario(Number(r.MES), Number(r.DIA), hoje);
      if (!grupo) continue;
      const nome = String(r.NOME || '').trim();
      const apelido = String(r.APELIDO || '').trim();
      const dia = String(Number(r.DIA)).padStart(2, '0');
      const mes = String(Number(r.MES)).padStart(2, '0');
      grupos[grupo].push({
        id: Number(r.ID_CLIENTE),
        nome,
        apelido,
        telefone: celularDe(r),
        quando: `${dia}/${mes}`,
        mensagem: textoAniversario(modelo, apelido, nome),
      });
    }
    return grupos;
  });
}

const MODELOS_VENDA = { '55': 'NF-e', '65': 'NFC-e', GR: 'Gerencial', 1: 'Nota modelo 1' };

/** Valor da venda como no dashboard, sem os impostos destacados (ST/IPI). */
const SQL_VALOR_ITEM = `(COALESCE(I.VLR_TOTAL, 0) - COALESCE(I.VLR_DESC, 0) + COALESCE(I.VLR_FRETE, 0)
  + COALESCE(I.VLR_SEGURO, 0) + COALESCE(I.VLR_DESPESA, 0))`;

function reais(v) {
  return Math.round((Number(v) || 0) * 100) / 100;
}

/**
 * Resumo e histórico da ficha. Só leitura; cada bloco que falhar (tabela ausente nesta
 * versão do Clipp) volta vazio sem derrubar os outros.
 */
async function resumo(id, { servicos = false } = {}) {
  const codigo = idNum(id);
  if (!codigo) throw new Error('Cliente inválido.');
  return withDb(async (db) => {
    const out = {
      compras_12m: { valor: 0, vendas: 0 },
      vendas: [],
      receber: { disponivel: false, total: 0, vencido: 0, contas: [] },
      os: [],
      pedidos: [],
    };
    const tentar = async (fn) => {
      try { await fn(); } catch (err) { console.warn('[clientes] resumo:', err.message); }
    };
    const semGrConvertida = hasTable('TB_GR_CONVERTIDO')
      ? `AND NOT (UPPER(TRIM(N.NF_MODELO)) = 'GR' AND EXISTS (SELECT 1 FROM TB_GR_CONVERTIDO G WHERE G.ID_NFVENDA = N.ID_NFVENDA))`
      : '';
    // GR convertida em fiscal noutro dia: a nota pega a data da conversão; a venda fica na data original.
    const dataVenda = hasTable('TB_GR_CONVERTIDO')
      ? 'COALESCE((SELECT FIRST 1 G.DT_EMISSAO FROM TB_GR_CONVERTIDO G WHERE G.ID_NFVENDA = N.ID_NFVENDA), N.DT_EMISSAO)'
      : 'N.DT_EMISSAO';

    if (hasTable('TB_NFVENDA') && hasTable('TB_NFV_ITEM')) {
      await tentar(async () => {
        const rows = await query(db, `
          SELECT COUNT(DISTINCT N.ID_NFVENDA) AS VENDAS, SUM(${SQL_VALOR_ITEM}) AS VALOR
          FROM TB_NFVENDA N
          JOIN TB_NFV_ITEM I ON I.ID_NFVENDA = N.ID_NFVENDA
          WHERE N.ID_CLIENTE = ? AND N.STATUS = 'E'
            AND ${dataVenda} >= DATEADD(-12 MONTH TO CURRENT_DATE)
            ${semGrConvertida}`, [codigo]);
        out.compras_12m = { valor: reais(rows[0]?.VALOR), vendas: Number(rows[0]?.VENDAS) || 0 };
      });
      await tentar(async () => {
        const rows = await query(db, `
          SELECT FIRST 8 N.ID_NFVENDA, ${dataVenda} AS DT_EMISSAO, TRIM(N.NF_MODELO) AS MODELO, N.NF_NUMERO,
                 COUNT(*) AS ITENS, SUM(${SQL_VALOR_ITEM}) AS VALOR
          FROM TB_NFVENDA N
          JOIN TB_NFV_ITEM I ON I.ID_NFVENDA = N.ID_NFVENDA
          WHERE N.ID_CLIENTE = ? AND N.STATUS = 'E'
            ${semGrConvertida}
          GROUP BY 1, 2, 3, 4
          ORDER BY 2 DESC, 1 DESC`, [codigo]);
        out.vendas = rows.map((r) => ({
          id: Number(r.ID_NFVENDA),
          data: dataCampo(r.DT_EMISSAO),
          documento: `${MODELOS_VENDA[String(r.MODELO || '').trim()] || String(r.MODELO || '').trim()} ${Number(r.NF_NUMERO) || Number(r.ID_NFVENDA)}`.trim(),
          itens: Number(r.ITENS) || 0,
          valor: reais(r.VALOR),
        }));
      });
    }

    if (hasTable('TB_CONTA_RECEBER')) {
      await tentar(async () => {
        /* Baixa T quita o título; P é parcial e abate do saldo. */
        const temBaixa = hasTable('TB_CTAREC_BAIXA');
        const pago = temBaixa
          ? `COALESCE((SELECT SUM(COALESCE(B.VLR_RECEB, 0) + COALESCE(B.VLR_DESC, 0) - COALESCE(B.VLR_JURO, 0) - COALESCE(B.VLR_ACRESC, 0))
               FROM TB_CTAREC_BAIXA B WHERE B.ID_CTAREC = C.ID_CTAREC AND TRIM(COALESCE(B.TIP_RECBTO, '')) = 'P'), 0)`
          : '0';
        const quitada = temBaixa
          ? `AND NOT EXISTS (SELECT 1 FROM TB_CTAREC_BAIXA B WHERE B.ID_CTAREC = C.ID_CTAREC AND TRIM(COALESCE(B.TIP_RECBTO, '')) = 'T')`
          : '';
        const origem = (await require('./fin-base').origemTitulos(db)).filtroRec('C');
        const rows = await query(db, `
          SELECT FIRST 30 C.ID_CTAREC, C.DOCUMENTO, C.HISTORICO, C.DT_VENCTO,
                 COALESCE(C.VLR_CTAREC, 0) - ${pago} AS SALDO
          FROM TB_CONTA_RECEBER C
          WHERE C.ID_CLIENTE = ?
            AND TRIM(COALESCE(C.TIP_CTAREC, '')) <> 'C'
            ${quitada}
            AND COALESCE(C.VLR_CTAREC, 0) - ${pago} > 0.009
            ${origem ? `AND ${origem}` : ''}
          ORDER BY C.DT_VENCTO`, [codigo]);
        const hoje = dataCampo(new Date());
        const contas = rows.map((r) => {
          const venc = dataCampo(r.DT_VENCTO);
          return {
            id: Number(r.ID_CTAREC),
            documento: String(r.DOCUMENTO || '').trim() || String(r.HISTORICO || '').trim(),
            vencimento: venc,
            valor: reais(r.SALDO),
            vencida: !!venc && venc < hoje,
          };
        });
        out.receber = {
          disponivel: true,
          contas,
          total: reais(contas.reduce((s, c) => s + c.valor, 0)),
          vencido: reais(contas.filter((c) => c.vencida).reduce((s, c) => s + c.valor, 0)),
        };
      });
    }

    if (servicos && hasTable('GESTOR_OS')) {
      await tentar(async () => {
        const temStatus = hasTable('GESTOR_OS_STATUS');
        const rows = await query(db, `
          SELECT FIRST 5 O.ID_OS, O.DT_EMISSAO, O.EQUIPAMENTO, O.CANCELADA
                 ${temStatus ? ', S.DESCRICAO AS STATUS, S.FINAL' : ''}
          FROM GESTOR_OS O
          ${temStatus ? 'LEFT JOIN GESTOR_OS_STATUS S ON S.ID_STATUS = O.ID_STATUS' : ''}
          WHERE O.ID_CLIENTE = ?
          ORDER BY O.ID_OS DESC`, [codigo]);
        out.os = rows.map((r) => ({
          id: Number(r.ID_OS),
          data: dataCampo(r.DT_EMISSAO),
          equipamento: String(r.EQUIPAMENTO || '').trim(),
          status: String(r.CANCELADA || '').trim() === 'S' ? 'Cancelada' : String(r.STATUS || '').trim(),
          final: String(r.FINAL || '').trim() === 'S',
        }));
      });
    }

    if (hasTable('TB_PEDIDO_VENDA')) {
      await tentar(async () => {
        const temStatus = hasTable('TB_PED_VENDA_STATUS');
        const rows = await query(db, `
          SELECT FIRST 5 P.ID_PEDIDO, P.DT_PEDIDO ${temStatus ? ', S.DESCRICAO AS STATUS' : ''}
          FROM TB_PEDIDO_VENDA P
          ${temStatus ? 'LEFT JOIN TB_PED_VENDA_STATUS S ON S.ID_STATUS = P.ID_STATUS' : ''}
          WHERE P.ID_CLIENTE = ?
          ORDER BY P.ID_PEDIDO DESC`, [codigo]);
        out.pedidos = rows.map((r) => ({
          id: Number(r.ID_PEDIDO),
          data: dataCampo(r.DT_PEDIDO),
          status: String(r.STATUS || '').trim(),
        }));
      });
    }
    return out;
  });
}

module.exports = {
  creditoCliente,
  resumo,
  montarFiltro,
  listar,
  opcoes,
  cidades,
  detalhe,
  salvar,
  aniversariantes,
  ensureApelido,
};
