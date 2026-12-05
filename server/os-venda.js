'use strict';

/**
 * Finalizar a O.S como venda gerencial (parâmetro "Finalizar O.S como venda gerencial").
 * Grava a GR direto (venda-gr.js): baixa o estoque, gera o financeiro e a venda fica na lista do Clipp,
 * pronta para virar NFC-e/NF-e por lá. Sem o parâmetro, a O.S continua indo para o DAV (enviarParaVenda).
 *
 * Forma de pagamento e parcelamento são obrigatórios. Cada item leva o vendedor da comissão (padrão: o técnico).
 */

const { withDb, query, columnExists, refreshTables } = require('./db');
const { sqlTimestamp } = require('./datetime');
const { gravarVendaGR } = require('./venda-gr');
const pagamentos = require('./pagamentos');
const comissoes = require('./comissoes');

function num(v) {
  const n = Number(v);
  return Number.isFinite(n) ? n : 0;
}

function r2(v) {
  return Math.round(num(v) * 100) / 100;
}

let colunaPronta = false;

async function garantirColunas(db) {
  if (colunaPronta) return;
  let mudou = false;
  if (!(await columnExists(db, 'GESTOR_OS', 'ID_NFVENDA'))) {
    await query(db, 'ALTER TABLE GESTOR_OS ADD ID_NFVENDA INTEGER');
    mudou = true;
  }
  if (!(await columnExists(db, 'GESTOR_OS_ITEM', 'ID_VENDEDOR'))) {
    await query(db, 'ALTER TABLE GESTOR_OS_ITEM ADD ID_VENDEDOR INTEGER');
    mudou = true;
  }
  if (mudou) await refreshTables(db);
  colunaPronta = true;
}

/**
 * Cliente com "Analisa limite": a parte a prazo da venda precisa caber no que sobra do limite
 * (limite do cadastro − o que ele já deve). Dinheiro, PIX e cartão não passam por aqui.
 */
function conferirLimite(credito, valorPrazo) {
  if (!credito?.analisa || !(valorPrazo > 0.009)) return;
  if (valorPrazo - credito.disponivel > 0.009) {
    const brl = (v) => `R$ ${r2(v).toFixed(2).replace('.', ',')}`;
    throw new Error(`Limite do cliente não permite vender ${brl(valorPrazo)} a prazo. Limite ${brl(credito.limite)}, em aberto ${brl(credito.aberto)}, disponível ${brl(Math.max(0, credito.disponivel))}. Receba à vista, PIX ou cartão, ou ajuste o limite no cadastro do cliente.`);
  }
}

/** Opções para a tela de finalização: formas/parcelamentos, funcionários, o parâmetro e o crédito do cliente. */
async function opcoes(idCliente) {
  return withDb(async (db) => {
    await comissoes.garantirEsquema(db);
    const cfg = comissoes.lerConfig();
    const parcelas = await pagamentos.opcoesVenda(db);
    const funcs = await query(db, `
      SELECT ID_FUNCIONARIO, TRIM(COALESCE(NULLIF(TRIM(APELIDO), ''), NOME)) AS NOME FROM TB_FUNCIONARIO
      WHERE COALESCE(STATUS, 'A') <> 'I' ORDER BY 2`);
    const pdv = await query(db, 'SELECT FIRST 1 ID_PDV_MOV, ID_PDV FROM TB_PDV_MOV WHERE DT_HR_FECHAMENTO IS NULL ORDER BY ID_PDV_MOV DESC');
    const caixas = await require('./venda-gr').caixasAbertos(db);
    return {
      ativo: cfg.os_finaliza_gr,
      parcelas,
      funcionarios: funcs.map((f) => ({ id: num(f.ID_FUNCIONARIO), nome: String(f.NOME || '').trim() })),
      caixa_aberto: pdv.length ? { id: num(pdv[0].ID_PDV_MOV), pdv: num(pdv[0].ID_PDV) } : null,
      caixas,
      credito: num(idCliente) ? await require('./clientes').creditoCliente(db, idCliente) : null,
    };
  });
}

/**
 * body: { pagamentos: [{ id_parcela, valor }], vendedores: { [idItem]: idFuncionario } }
 * idItem é o id do item na O.S (negativo quando o item vem do condicional ligado).
 */
async function finalizar(idOs, body, usuario) {
  const os = require('./os');
  if (!comissoes.lerConfig().os_finaliza_gr) {
    throw new Error('O parâmetro "Finalizar O.S como venda gerencial" está desligado. Use Enviar para a venda.');
  }
  const pags = (Array.isArray(body?.pagamentos) ? body.pagamentos : []).map((p) => ({ id_parcela: num(p.id_parcela), valor: r2(p.valor) }))
    .filter((p) => p.id_parcela && p.valor > 0);
  if (!pags.length) throw new Error('Escolha a forma de pagamento e o parcelamento.');
  return withDb(async (db) => {
    await garantirColunas(db);
    await comissoes.garantirEsquema(db);
    const { os: doc } = await os.detalhe(idOs);
    if (doc.cancelada) throw new Error('O.S cancelada não pode virar venda.');
    if (doc.id_nfvenda) throw new Error(`Esta O.S já virou a venda ${doc.id_nfvenda}.`);
    if (doc.importada) throw new Error('O pedido desta O.S já foi importado na venda gerencial.');
    if (!(doc.itens || []).length) throw new Error('Informe ao menos um produto ou serviço para finalizar a O.S.');
    const caixa = await query(db, 'SELECT FIRST 1 ID_PDV_MOV FROM TB_PDV_MOV WHERE DT_HR_FECHAMENTO IS NULL');
    if (num(body?.id_pdv_mov)) {
      const escolhido = await query(db, 'SELECT ID_PDV_MOV FROM TB_PDV_MOV WHERE ID_PDV_MOV = ? AND DT_HR_FECHAMENTO IS NULL', [num(body.id_pdv_mov)]);
      if (!escolhido.length) throw new Error('O caixa escolhido foi fechado. Escolha outro caixa aberto ou abra o caixa no Clipp.');
    }
    if (!caixa.length) throw new Error('Caixa fechado. Abra o caixa no PDV do Clipp e clique em Finalizar como venda de novo.');
    const calc = os._calcular(doc);
    const total = r2(calc.totais.total);
    const somaPags = r2(pags.reduce((s, p) => s + p.valor, 0));
    if (Math.abs(somaPags - total) > 0.009) {
      throw new Error(`A soma dos pagamentos (R$ ${somaPags.toFixed(2)}) precisa ser igual ao total da O.S (R$ ${total.toFixed(2)}).`);
    }
    const vendedores = body?.vendedores && typeof body.vendedores === 'object' ? body.vendedores : {};
    const padrao = num(doc.id_tecnico) || (num(usuario?.id) > 0 ? num(usuario.id) : 0);
    const parcelas = new Map((await pagamentos.opcoesVenda(db)).map((p) => [p.id, p]));
    const meios = pags.map((p) => parcelas.get(p.id_parcela)?.tipo).filter(Boolean);
    if (pags.some((p) => !parcelas.has(p.id_parcela))) throw new Error('Forma de pagamento inativa ou inexistente. Escolha outra.');
    const valorPrazo = r2(pags.filter((p) => parcelas.get(p.id_parcela)?.tipo === 'prazo').reduce((s, p) => s + p.valor, 0));
    if (valorPrazo > 0) conferirLimite(await require('./clientes').creditoCliente(db, doc.id_cliente), valorPrazo);
    const meioComissao = (tipo) => (tipo === 'dinheiro' || tipo === 'deposito' ? 'vista' : tipo);
    const meio = meios.length === 1 ? meioComissao(meios[0]) : 'vista';
    const obs = [`O.S ${doc.id}`, doc.equipamento, doc.defeito ? `Defeito: ${doc.defeito}` : '', doc.solucao ? `Solução: ${doc.solucao}` : '']
      .filter(Boolean).join(' · ').slice(0, 1800);
    // O.S que já passou da etapa Finalizada (ex.: migrada como Concluída) vira venda sem voltar de status.
    const statusFinal = (await jaEncerrada(db, doc.id_status)) ? null : await statusFinalizada(db);
    const venda = await gravarVendaGR(db, {
      idCliente: num(doc.id_cliente),
      idVendedor: padrao,
      frete: r2(num(doc.frete) + num(doc.deslocamento)),
      obs,
      idPedido: doc.id_pedido || null,
      idPdvMov: num(body?.id_pdv_mov) || null,
      itens: calc.itens.map((it) => ({
        id_identificador: it.id_identificador,
        qtd: it.qtd,
        vlr_unit: it.vlr_unit,
        desconto: r2(num(it.desc_item) + num(it.rateio_desc)),
        acrescimo: r2(num(it.acres_item) + num(it.rateio_acres)),
        id_item_pedido: num(it.id) < 0 ? -num(it.id) : null,
        id_item_os: num(it.id),
        id_vendedor: num(vendedores[String(it.id)]) || num(it.id_vendedor) || padrao,
      })),
      pagamentos: pags,
      depois: async (tx, v) => {
        await comissoes.registrarItens(tx, v.id, v.itens.map((it) => ({
          idNfvItem: it.idNfvItem, servico: it.servico, id_funcionario: it.entrada.id_vendedor, meio,
        })), { tipo: 'OS', id: doc.id });
        for (const it of v.itens) {
          if (num(it.entrada.id_item_os) > 0) {
            await query(tx, 'UPDATE GESTOR_OS_ITEM SET ID_VENDEDOR = ? WHERE ID_ITEM = ?', [it.entrada.id_vendedor, it.entrada.id_item_os]);
          }
        }
        const ordem = statusFinal ? num((await query(tx, 'SELECT COALESCE(MAX(ORDEM), 0) + 1 AS O FROM GESTOR_OS WHERE ID_STATUS = ?', [statusFinal.id]))[0]?.O) : 0;
        await query(tx, `
          UPDATE GESTOR_OS SET ID_NFVENDA = ?, DT_ALTERACAO = ${sqlTimestamp()}
            ${statusFinal ? ', ID_STATUS = ?, ORDEM = ?' : ''}
          WHERE ID_OS = ?`, statusFinal ? [v.id, statusFinal.id, ordem || 1, doc.id] : [v.id, doc.id]);
        const formas = v.pagamentos.map((p) => `${parcelas.get(p.id_parcela)?.descricao || p.tipo} R$ ${p.valor.toFixed(2)}`).join(', ');
        const idHist = num((await query(tx, 'SELECT GEN_ID(GESTOR_GEN_OS_HIST, 1) AS ID FROM RDB$DATABASE'))[0]?.ID);
        await query(tx, `
          INSERT INTO GESTOR_OS_HISTORICO (ID, ID_OS, DT, ID_USUARIO, USUARIO, ID_STATUS_ANT, ID_STATUS_NOVO, EVENTO)
          VALUES (?, ?, ${sqlTimestamp()}, ?, ?, ?, ?, ?)`, [
          idHist, doc.id, num(usuario?.id) || null, String(usuario?.nome || '').slice(0, 60), doc.id_status,
          statusFinal ? statusFinal.id : doc.id_status, `Finalizada como venda gerencial ${v.id} — ${formas}`.slice(0, 300),
        ]);
      },
    });
    return { id: doc.id, id_venda: venda.id, total: venda.total, caixa_pdv: venda.pdv };
  });
}

async function jaEncerrada(db, idStatus) {
  const r = (await query(db, 'SELECT DESCRICAO, FINAL FROM GESTOR_OS_STATUS WHERE ID_STATUS = ?', [num(idStatus)]))[0];
  if (!r) return false;
  const d = String(r.DESCRICAO || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toUpperCase();
  return String(r.FINAL || '').trim() === 'S' || d.includes('FINALIZ') || d.includes('ENTREG') || d.includes('CONCLU');
}

async function statusFinalizada(db) {
  const rows = await query(db, 'SELECT ID_STATUS, DESCRICAO, FINAL, ATIVO FROM GESTOR_OS_STATUS ORDER BY ORDEM');
  const ativos = rows.filter((r) => String(r.ATIVO || 'S').trim() !== 'N');
  const semAcento = (s) => String(s || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toUpperCase();
  const fin = ativos.find((r) => semAcento(r.DESCRICAO).includes('FINALIZ'));
  if (fin) return { id: num(fin.ID_STATUS) };
  const final = ativos.find((r) => String(r.FINAL || '').trim() === 'S');
  return final ? { id: num(final.ID_STATUS) } : null;
}

module.exports = { opcoes, finalizar, garantirColunas, conferirLimite, _conferirLimite: conferirLimite };
