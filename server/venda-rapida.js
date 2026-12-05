'use strict';

/**
 * Venda rápida: venda gerencial (GR) direto, sem abrir O.S.
 * Mesmas regras do "Finalizar O.S como venda": forma de pagamento obrigatória, caixa do PDV aberto,
 * "Analisa limite" do cliente na parte a prazo, vendedor da comissão em cada item.
 * O caixa é escolhido: com mais de um terminal, a venda cai no caixa de quem vendeu (ex.: vendedor na rua).
 */

const { withDb, query } = require('./db');
const { gravarVendaGR, caixasAbertos } = require('./venda-gr');
const pagamentos = require('./pagamentos');
const comissoes = require('./comissoes');
const osVenda = require('./os-venda');

function num(v) {
  const n = Number(v);
  return Number.isFinite(n) ? n : 0;
}

function r2(v) {
  return Math.round(num(v) * 100) / 100;
}

/** Formas, funcionários, caixas abertos e o crédito do cliente (quando informado). */
async function opcoes(idCliente) {
  const base = await osVenda.opcoes(idCliente);
  return { ...base, ativo: true };
}

/**
 * Rateia o desconto geral entre os itens pelo valor de cada um. A diferença de centavos vai para o item de maior valor.
 */
function ratear(itens, descontoGeral) {
  const desc = r2(descontoGeral);
  const bases = itens.map((it) => r2(it.qtd * it.vlr_unit - it.desconto));
  const total = r2(bases.reduce((s, b) => s + b, 0));
  if (!(desc > 0) || !(total > 0)) return itens.map(() => 0);
  const partes = bases.map((b) => Math.floor((desc * b * 100) / total) / 100);
  let sobra = r2(desc - partes.reduce((s, p) => s + p, 0));
  const maior = bases.indexOf(Math.max(...bases));
  partes[maior] = r2(partes[maior] + sobra);
  sobra = 0;
  return partes;
}

/**
 * body: {
 *   id_cliente, id_vendedor, id_pdv_mov, desconto_geral, obs,
 *   itens: [{ id_identificador, qtd, vlr_unit, desconto, id_vendedor }],
 *   pagamentos: [{ id_parcela, valor }]
 * }
 */
async function finalizar(body, usuario) {
  const idVendedor = num(body?.id_vendedor);
  if (!idVendedor && idVendedor !== 0) throw new Error('Escolha o vendedor.');
  const entrada = (Array.isArray(body?.itens) ? body.itens : []).map((it) => ({
    id_identificador: num(it.id_identificador),
    qtd: num(it.qtd),
    vlr_unit: r2(it.vlr_unit),
    desconto: r2(it.desconto),
    id_vendedor: num(it.id_vendedor) || idVendedor,
  })).filter((it) => it.id_identificador && it.qtd > 0);
  if (!entrada.length) throw new Error('Inclua ao menos um produto ou serviço.');
  for (const it of entrada) {
    if (it.vlr_unit < 0 || it.desconto < 0) throw new Error('Preço e desconto não podem ser negativos.');
    if (it.desconto - it.qtd * it.vlr_unit > 0.009) throw new Error('O desconto do item passou do valor dele.');
  }
  const rateio = ratear(entrada, body?.desconto_geral);
  const itens = entrada.map((it, i) => ({ ...it, desconto: r2(it.desconto + rateio[i]) }));
  const total = r2(itens.reduce((s, it) => s + r2(it.qtd * it.vlr_unit - it.desconto), 0));
  if (total < 0) throw new Error('O desconto geral passou do total da venda.');
  const pags = (Array.isArray(body?.pagamentos) ? body.pagamentos : []).map((p) => ({ id_parcela: num(p.id_parcela), valor: r2(p.valor) }))
    .filter((p) => p.id_parcela && p.valor > 0);
  if (total > 0 && !pags.length) throw new Error('Escolha a forma de pagamento e o parcelamento.');
  const somaPags = r2(pags.reduce((s, p) => s + p.valor, 0));
  if (Math.abs(somaPags - total) > 0.009) {
    throw new Error(`A soma dos pagamentos (R$ ${somaPags.toFixed(2)}) precisa ser igual ao total da venda (R$ ${total.toFixed(2)}).`);
  }
  const idPdvMov = num(body?.id_pdv_mov);
  return withDb(async (db) => {
    await comissoes.garantirEsquema(db);
    const caixas = await caixasAbertos(db);
    if (!caixas.length) throw new Error('Caixa fechado. Abra o caixa no PDV do Clipp e tente de novo.');
    if (!idPdvMov) throw new Error('Escolha o caixa em que a venda vai entrar.');
    if (!caixas.some((c) => c.id === idPdvMov)) throw new Error('O caixa escolhido foi fechado. Escolha outro caixa aberto ou abra o caixa no Clipp.');
    const parcelas = new Map((await pagamentos.opcoesVenda(db)).map((p) => [p.id, p]));
    if (pags.some((p) => !parcelas.has(p.id_parcela))) throw new Error('Forma de pagamento inativa ou inexistente. Escolha outra.');
    const valorPrazo = r2(pags.filter((p) => parcelas.get(p.id_parcela)?.tipo === 'prazo').reduce((s, p) => s + p.valor, 0));
    if (valorPrazo > 0) osVenda.conferirLimite(await require('./clientes').creditoCliente(db, body?.id_cliente), valorPrazo);
    const meios = pags.map((p) => parcelas.get(p.id_parcela)?.tipo).filter(Boolean);
    const meioComissao = (tipo) => (tipo === 'dinheiro' || tipo === 'deposito' ? 'vista' : tipo);
    const meio = meios.length === 1 ? meioComissao(meios[0]) : 'vista';
    const obs = ['Venda rápida', String(body?.obs || '').trim()].filter(Boolean).join(' · ').slice(0, 1800);
    const venda = await gravarVendaGR(db, {
      idCliente: num(body?.id_cliente),
      idVendedor,
      frete: 0,
      obs,
      idPedido: null,
      idPdvMov,
      itens: itens.map((it) => ({
        id_identificador: it.id_identificador,
        qtd: it.qtd,
        vlr_unit: it.vlr_unit,
        desconto: it.desconto,
        acrescimo: 0,
        id_vendedor: it.id_vendedor,
      })),
      pagamentos: pags,
      depois: async (tx, v) => {
        await comissoes.registrarItens(tx, v.id, v.itens.map((it) => ({
          idNfvItem: it.idNfvItem, servico: it.servico, id_funcionario: it.entrada.id_vendedor, meio,
        })), { tipo: 'VR', id: num(usuario?.id) || null });
      },
    });
    const caixa = caixas.find((c) => c.id === idPdvMov);
    return { id_venda: venda.id, total: venda.total, caixa: caixa ? caixa.pdv : null };
  });
}

/** Dados para o comprovante (não fiscal) da venda rápida. */
async function comprovante(idVenda) {
  return withDb(async (db) => {
    const v = (await query(db, `
      SELECT N.ID_NFVENDA, N.DT_EMISSAO, N.HR_SAIDA, TRIM(C.NOME) AS CLIENTE, TRIM(F.NOME) AS VENDEDOR, T.TOT_NF
      FROM TB_NFVENDA N
      LEFT JOIN TB_CLIENTE C ON C.ID_CLIENTE = N.ID_CLIENTE
      LEFT JOIN TB_FUNCIONARIO F ON F.ID_FUNCIONARIO = N.ID_VENDEDOR
      LEFT JOIN TB_NFVENDA_TOT T ON T.ID_NFVENDA = N.ID_NFVENDA
      WHERE N.ID_NFVENDA = ?`, [num(idVenda)]))[0];
    if (!v) throw new Error('Venda não encontrada.');
    const itens = await query(db, `
      SELECT TRIM(E.DESCRICAO) AS DESCRICAO, I.QTD_ITEM, I.VLR_TOTAL, I.VLR_DESC
      FROM TB_NFV_ITEM I JOIN TB_EST_IDENTIFICADOR D ON D.ID_IDENTIFICADOR = I.ID_IDENTIFICADOR
      JOIN TB_ESTOQUE E ON E.ID_ESTOQUE = D.ID_ESTOQUE
      WHERE I.ID_NFVENDA = ? ORDER BY I.NUM_ITEM`, [num(idVenda)]);
    const pags = await query(db, `
      SELECT F.VLR_PAGTO, TRIM(FN.DESCRICAO) AS FORMA
      FROM TB_NFVENDA_FMAPAGTO_NFCE F LEFT JOIN TB_FORMA_PAGTO_NFCE FN ON FN.ID_FMANFCE = F.ID_FMANFCE
      WHERE F.ID_NFVENDA = ?`, [num(idVenda)]);
    const dia = v.DT_EMISSAO instanceof Date
      ? `${String(v.DT_EMISSAO.getDate()).padStart(2, '0')}/${String(v.DT_EMISSAO.getMonth() + 1).padStart(2, '0')}/${v.DT_EMISSAO.getFullYear()}` : '';
    const hora = v.HR_SAIDA instanceof Date ? `${String(v.HR_SAIDA.getHours()).padStart(2, '0')}:${String(v.HR_SAIDA.getMinutes()).padStart(2, '0')}` : '';
    return {
      id: num(v.ID_NFVENDA),
      data: `${dia} ${hora}`.trim(),
      cliente: v.CLIENTE || 'Consumidor',
      vendedor: v.VENDEDOR || '',
      total: r2(v.TOT_NF),
      itens: itens.map((i) => ({ descricao: i.DESCRICAO, qtd: num(i.QTD_ITEM), total: r2(num(i.VLR_TOTAL) - num(i.VLR_DESC)) })),
      pagamentos: pags.map((p) => ({ forma: p.FORMA || 'Pagamento', valor: r2(p.VLR_PAGTO) })),
    };
  });
}

module.exports = { opcoes, finalizar, comprovante, _ratear: ratear };
