'use strict';

/**
 * Campos da ficha do produto que a tela antiga não mostrava: observação, estoque mínimo,
 * atacado, comissão, peso, fornecedores, datas e o vendido em 90 dias.
 * Lê e grava só nas tabelas do Clipp e só as colunas que existem nesta versão.
 */
const { query, hasTable } = require('./db');

const OBS_MAX = 4000;
/** Observação que o próprio Gestor/Clipp grava ao cadastrar pelo XML: não vai para o destaque. */
const OBS_AUTOMATICA = /^cadastro inclu[ií]do automaticamente/i;

const TIPOS_ITEM = {
  0: 'Mercadoria para revenda', 1: 'Matéria-prima', 2: 'Embalagem', 3: 'Produto em processo',
  4: 'Produto acabado', 5: 'Subproduto', 6: 'Produto intermediário', 7: 'Material de uso e consumo',
  8: 'Ativo imobilizado', 9: 'Serviço', 10: 'Outros insumos', 99: 'Outras',
};

async function colunasDe(db, tabela) {
  const rows = await query(db, `
    SELECT TRIM(RDB$FIELD_NAME) AS C FROM RDB$RELATION_FIELDS WHERE RDB$RELATION_NAME = ?`, [tabela]);
  return new Set(rows.map((r) => String(r.C || '').trim()));
}

function txt(v) {
  return v == null ? '' : String(v).trim();
}

function num(v) {
  const n = Number(v);
  return Number.isFinite(n) ? n : 0;
}

function data(v) {
  if (!v) return '';
  if (v instanceof Date && !Number.isNaN(v.getTime())) {
    return `${v.getFullYear()}-${String(v.getMonth() + 1).padStart(2, '0')}-${String(v.getDate()).padStart(2, '0')}`;
  }
  const m = String(v).match(/^(\d{4}-\d{2}-\d{2})/);
  return m ? m[1] : '';
}

function valorBr(v) {
  if (v == null || v === '') return 0;
  if (typeof v === 'number') return v;
  let s = String(v).replace(/[^\d,.-]/g, '');
  if (s.includes(',')) s = s.replace(/\./g, '').replace(',', '.');
  const n = Number(s);
  if (!Number.isFinite(n) || n < 0) throw new Error('Valor inválido.');
  return n;
}

/** Leitura dos extras de um produto. `t` = tabelas do Clipp (activeTargets()[0].tables). */
async function ler(db, t, idIdentificador) {
  const ce = await colunasDe(db, t.estoque);
  const cp = await colunasDe(db, t.produto);
  const e = (c, alias = c) => (ce.has(c) ? `, E.${c} AS ${alias}` : '');
  const p = (c, alias = c) => (cp.has(c) ? `, P.${c} AS ${alias}` : '');
  const obs = ce.has('OBSERVACAO')
    ? `, CAST(SUBSTRING(E.OBSERVACAO FROM 1 FOR ${OBS_MAX}) AS VARCHAR(${OBS_MAX}) CHARACTER SET WIN1252) AS OBS`
    : '';
  const temSub = ce.has('ID_SUBGRUPO') && hasTable('TB_EST_SUBGRUPO');
  const temForn = ce.has('ULT_FORNEC') && hasTable('TB_FORNECEDOR');
  const rows = await query(db, `
    SELECT E.ID_ESTOQUE${obs}${e('INFCOMPLEMENTAR')}${e('PRC_ATACADO')}${e('QTD_ATACADO')}${e('POR_COMISSAO')}
           ${e('FRACIONADO')}${e('ID_TIPOITEM')}${e('ID_SUBGRUPO')}${e('DT_CADAST')}${e('ULT_VENDA')}${e('ULT_FORNEC')}
           ${p('QTD_MINIM')}${p('PRC_MEDIO')}${p('PESO')}${p('PESO_LIQ')}${p('ULT_COMPRA')}
           ${temSub ? ', SG.DESCRICAO AS SUBGRUPO' : ''}${temForn ? ', F.NOME AS FORNECEDOR' : ''}
    FROM ${t.estoque} E
    JOIN ${t.identificador} I ON I.ID_ESTOQUE = E.ID_ESTOQUE
    JOIN ${t.produto} P ON P.ID_IDENTIFICADOR = I.ID_IDENTIFICADOR
    ${temSub ? 'LEFT JOIN TB_EST_SUBGRUPO SG ON SG.ID_SUBGRUPO = E.ID_SUBGRUPO' : ''}
    ${temForn ? 'LEFT JOIN TB_FORNECEDOR F ON F.ID_FORNEC = E.ULT_FORNEC' : ''}
    WHERE I.ID_IDENTIFICADOR = ?`, [idIdentificador]);
  const r = rows[0];
  if (!r) return null;
  const observacao = txt(r.OBS);
  const tipo = r.ID_TIPOITEM == null || txt(r.ID_TIPOITEM) === '' ? null : Number(r.ID_TIPOITEM);
  const out = {
    obs: observacao,
    obs_automatica: OBS_AUTOMATICA.test(observacao),
    inf_nfe: txt(r.INFCOMPLEMENTAR),
    qtd_minim: num(r.QTD_MINIM),
    prc_medio: r.PRC_MEDIO == null ? null : num(r.PRC_MEDIO),
    prc_atacado: num(r.PRC_ATACADO),
    qtd_atacado: num(r.QTD_ATACADO),
    por_comissao: num(r.POR_COMISSAO),
    peso: num(r.PESO),
    peso_liq: num(r.PESO_LIQ),
    fracionado: txt(r.FRACIONADO).toUpperCase() === 'S',
    tipo_item: Number.isFinite(tipo) ? (TIPOS_ITEM[tipo] || `Tipo ${tipo}`) : '',
    id_subgrupo: r.ID_SUBGRUPO == null ? null : Number(r.ID_SUBGRUPO),
    subgrupo: txt(r.SUBGRUPO),
    dt_cadastro: data(r.DT_CADAST),
    ult_venda: data(r.ULT_VENDA),
    ult_compra: data(r.ULT_COMPRA),
    ult_fornecedor: txt(r.FORNECEDOR),
    fornecedores: [],
    vendido_90: { qtd: 0, valor: 0 },
    colunas: {
      obs: ce.has('OBSERVACAO'), inf_nfe: ce.has('INFCOMPLEMENTAR'), atacado: ce.has('PRC_ATACADO'),
      comissao: ce.has('POR_COMISSAO'), peso: cp.has('PESO'), peso_liq: cp.has('PESO_LIQ'),
      minimo: cp.has('QTD_MINIM'), subgrupo: temSub, fracionado: ce.has('FRACIONADO'),
    },
  };

  if (hasTable('TB_EST_FORNECEDOR') && hasTable('TB_FORNECEDOR')) {
    try {
      const forn = await query(db, `
        SELECT F.ID_FORNEC, F.NOME, EF.PREFERENCIAL
        FROM TB_EST_FORNECEDOR EF
        JOIN TB_FORNECEDOR F ON F.ID_FORNEC = EF.ID_FORNEC
        WHERE EF.ID_ESTOQUE = ?
        ORDER BY EF.PREFERENCIAL DESC, F.NOME`, [Number(r.ID_ESTOQUE)]);
      out.fornecedores = forn.map((f) => ({
        id: Number(f.ID_FORNEC),
        nome: txt(f.NOME),
        preferencial: txt(f.PREFERENCIAL).toUpperCase() === 'S',
      }));
    } catch (err) {
      console.warn('[estoque-ficha] fornecedores:', err.message);
    }
  }
  if (out.ult_fornecedor && !out.fornecedores.some((f) => f.nome === out.ult_fornecedor)) {
    out.fornecedores.push({ id: Number(r.ULT_FORNEC) || null, nome: out.ult_fornecedor, preferencial: false, ultimo: true });
  } else {
    out.fornecedores.forEach((f) => { if (f.nome === out.ult_fornecedor) f.ultimo = true; });
  }

  if (hasTable('TB_NFVENDA') && hasTable('TB_NFV_ITEM')) {
    try {
      const semGr = hasTable('TB_GR_CONVERTIDO')
        ? `AND NOT (UPPER(TRIM(N.NF_MODELO)) = 'GR' AND EXISTS (SELECT 1 FROM TB_GR_CONVERTIDO G WHERE G.ID_NFVENDA = N.ID_NFVENDA))`
        : '';
      const v = await query(db, `
        SELECT SUM(COALESCE(I.QTD_ITEM, 0)) AS QTD,
               SUM(COALESCE(I.VLR_TOTAL, 0) - COALESCE(I.VLR_DESC, 0)) AS VALOR
        FROM TB_NFV_ITEM I
        JOIN TB_NFVENDA N ON N.ID_NFVENDA = I.ID_NFVENDA
        WHERE I.ID_IDENTIFICADOR = ? AND N.STATUS = 'E'
          AND ${hasTable('TB_GR_CONVERTIDO') ? 'COALESCE((SELECT FIRST 1 G.DT_EMISSAO FROM TB_GR_CONVERTIDO G WHERE G.ID_NFVENDA = N.ID_NFVENDA), N.DT_EMISSAO)' : 'N.DT_EMISSAO'} >= DATEADD(-90 DAY TO CURRENT_DATE)
          ${semGr}`, [idIdentificador]);
      out.vendido_90 = { qtd: num(v[0]?.QTD), valor: Math.round(num(v[0]?.VALOR) * 100) / 100 };
    } catch (err) {
      console.warn('[estoque-ficha] vendido 90 dias:', err.message);
    }
  }
  return out;
}

async function subgrupos(db) {
  if (!hasTable('TB_EST_SUBGRUPO')) return [];
  const rows = await query(db, 'SELECT ID_SUBGRUPO, DESCRICAO, ID_GRUPO FROM TB_EST_SUBGRUPO ORDER BY DESCRICAO');
  return rows.map((r) => ({ id: Number(r.ID_SUBGRUPO), descricao: txt(r.DESCRICAO), id_grupo: r.ID_GRUPO == null ? null : Number(r.ID_GRUPO) }));
}

/**
 * Grava os extras. `niveis` = { ficha, precos, quantidades } do usuário.
 * Campo sem permissão é recusado com mensagem, para a tela não mostrar "gravado" sem ter gravado.
 */
async function gravar(db, targets, idIdentificador, body, niveis) {
  const pode = (n) => n === 'editar' || n === 'total';
  const tem = (k) => Object.prototype.hasOwnProperty.call(body, k);
  const exigir = (k, nivelAtual, rotulo) => {
    if (tem(k) && !pode(nivelAtual)) throw new Error(`Sem permissão para alterar ${rotulo}.`);
  };
  exigir('obs', niveis.ficha, 'a observação');
  exigir('inf_nfe', niveis.ficha, 'a informação complementar');
  exigir('peso', niveis.ficha, 'o peso');
  exigir('peso_liq', niveis.ficha, 'o peso');
  exigir('fracionado', niveis.ficha, 'a venda fracionada');
  exigir('id_subgrupo', niveis.ficha, 'o subgrupo');
  exigir('prc_atacado', niveis.precos, 'o preço de atacado');
  exigir('qtd_atacado', niveis.precos, 'o preço de atacado');
  exigir('por_comissao', niveis.precos, 'a comissão');
  exigir('qtd_minim', niveis.quantidades, 'o estoque mínimo');

  let gravou = false;
  for (const target of targets) {
    const t = target.tables;
    const ce = await colunasDe(db, t.estoque);
    const cp = await colunasDe(db, t.produto);
    const ids = await query(db, `SELECT ID_ESTOQUE FROM ${t.identificador} WHERE ID_IDENTIFICADOR = ?`, [idIdentificador]);
    if (!ids.length) continue;
    const idEstoque = Number(ids[0].ID_ESTOQUE);

    const est = [];
    const estP = [];
    const pe = (col, chave, conv) => {
      if (!tem(chave) || !ce.has(col)) return;
      est.push(`${col} = ?`);
      estP.push(conv(body[chave]));
    };
    pe('INFCOMPLEMENTAR', 'inf_nfe', (v) => txt(v).slice(0, 200) || null);
    pe('PRC_ATACADO', 'prc_atacado', valorBr);
    pe('QTD_ATACADO', 'qtd_atacado', valorBr);
    pe('POR_COMISSAO', 'por_comissao', (v) => {
      const n = valorBr(v);
      if (n > 100) throw new Error('A comissão passa de 100%.');
      return n;
    });
    pe('FRACIONADO', 'fracionado', (v) => (v === true || v === 'S' || v === 'true' ? 'S' : 'N'));
    pe('ID_SUBGRUPO', 'id_subgrupo', (v) => (Number(v) > 0 ? Number(v) : null));
    if (est.length) {
      await query(db, `UPDATE ${t.estoque} SET ${est.join(', ')} WHERE ID_ESTOQUE = ?`, [...estP, idEstoque]);
      gravou = true;
    }
    if (tem('obs') && ce.has('OBSERVACAO')) {
      const texto = String(body.obs ?? '').replace(/\r\n/g, '\n').trim().slice(0, OBS_MAX) || null;
      await query(db, `UPDATE ${t.estoque} SET OBSERVACAO = CAST(? AS VARCHAR(${OBS_MAX})) WHERE ID_ESTOQUE = ?`, [texto, idEstoque]);
      gravou = true;
    }

    const prod = [];
    const prodP = [];
    const pp = (col, chave, conv) => {
      if (!tem(chave) || !cp.has(col)) return;
      prod.push(`${col} = ?`);
      prodP.push(conv(body[chave]));
    };
    pp('QTD_MINIM', 'qtd_minim', valorBr);
    pp('PESO', 'peso', valorBr);
    pp('PESO_LIQ', 'peso_liq', valorBr);
    if (prod.length) {
      await query(db, `UPDATE ${t.produto} SET ${prod.join(', ')} WHERE ID_IDENTIFICADOR = ?`, [...prodP, idIdentificador]);
      gravou = true;
    }
  }
  return { gravou };
}

module.exports = { ler, gravar, subgrupos, OBS_AUTOMATICA };
