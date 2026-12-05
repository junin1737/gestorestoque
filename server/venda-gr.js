'use strict';

/**
 * Grava uma venda gerencial (TB_NFVENDA modelo GR) como o Clipp grava, para ela aparecer na lista de vendas dele
 * e poder ser convertida em NFC-e/NF-e por lá. Tudo numa transação: ou grava inteira, ou nada.
 *
 * O que entra (estudo da base, rodada 1):
 * - TB_NFVENDA (natureza 2 à vista / 1 a prazo), TB_NFV_ITEM e impostos por item (ICMS/ST/FCP do produto, PIS/COFINS
 *   conforme o cadastro, ISS do serviço), aproximação de tributos pela IBPT; TB_NFVENDA_TOT vem da trigger do Clipp.
 * - TB_NFE (chave da GR), TB_NFVENDA_NOME (cliente identificado), TB_NFVENDA_FMAPAGTO_NFCE (pagamentos).
 * - Estoque: baixa no TB_EST_PRODUTO (as triggers gravam histórico e empresa) e TB_EST_BX_GR por item de produto.
 * - Financeiro: dinheiro com caixa do PDV aberto entra no fechamento dele (TB_PDV_VENDA); sem caixa aberto entra direto
 *   no Caixa Geral. Prazo/cartão/PIX: título no contas a receber (TB_NFV_CTAREC) e o par C mercadorias / D receber;
 *   com conta bancária no parcelamento, o título já cai recebido nessa conta.
 */

const { query, withTransaction, hasTable } = require('./db');
const fb = require('./fin-base');
const pagamentos = require('./pagamentos');

const { num, r2, txt } = fb;

function pad(n, t) {
  return String(Math.trunc(num(n))).padStart(t, '0');
}

function dv11(digitos) {
  let soma = 0;
  let peso = 2;
  for (let i = digitos.length - 1; i >= 0; i -= 1) {
    soma += Number(digitos[i]) * peso;
    peso = peso === 9 ? 2 : peso + 1;
  }
  const resto = soma % 11;
  return resto < 2 ? 0 : 11 - resto;
}

/** Chave da GR no mesmo formato que o Clipp grava em TB_NFE.ID_NFE (UF AAMM CNPJ GR série número tpEmis código DV). */
function chaveGr(uf, data, cnpj, idVenda) {
  const codigo = pad(Math.floor(Math.random() * 1e8), 8);
  const corpo = `${pad(uf, 2)}${data.slice(2, 4)}${data.slice(5, 7)}${String(cnpj).replace(/\D/g, '').padStart(14, '0')}GR001${pad(idVenda, 9)}1${codigo}`;
  return `${corpo}${dv11(corpo.replace(/\D/g, ''))}`;
}

async function lerEmitente(tx) {
  const rows = await query(tx, 'SELECT FIRST 1 TRIM(CNPJ) AS CNPJ, TRIM(SIMPLES) AS SIMPLES, ID_CIDADE FROM TB_EMITENTE');
  const r = rows[0] || {};
  return { cnpj: String(r.CNPJ || ''), simples: String(r.SIMPLES || 'N') === 'S', uf: String(r.ID_CIDADE || '').slice(0, 2) || '00' };
}

/** Tributação e custo de cada item, lidos do cadastro do Clipp. */
async function lerItemFiscal(tx, idIdentificador) {
  const rows = await query(tx, `
    SELECT I.ID_IDENTIFICADOR, E.ID_ESTOQUE, TRIM(E.DESCRICAO) AS DESCRICAO, TRIM(E.CFOP) AS CFOP, TRIM(E.UNI_MEDIDA) AS UN,
           E.PRC_CUSTO, TRIM(E.CST_PIS) AS CST_PIS, TRIM(E.CST_COFINS) AS CST_COFINS, E.PIS, E.COFINS,
           TRIM(P.CSOSN) AS CSOSN, TRIM(P.CST) AS CST, TRIM(P.COD_NCM) AS NCM, P.ID_IDENTIFICADOR AS EH_PRODUTO,
           S.ID_IDENTIFICADOR AS EH_SERVICO, S.ISS_ALIQ, TRIM(S.COD_NBS) AS NBS, TRIM(S.COD_LST) AS LST
    FROM TB_EST_IDENTIFICADOR I
    JOIN TB_ESTOQUE E ON E.ID_ESTOQUE = I.ID_ESTOQUE
    LEFT JOIN TB_EST_PRODUTO P ON P.ID_IDENTIFICADOR = I.ID_IDENTIFICADOR
    LEFT JOIN TB_EST_SERVICO S ON S.ID_IDENTIFICADOR = I.ID_IDENTIFICADOR
    WHERE I.ID_IDENTIFICADOR = ?`, [num(idIdentificador)]);
  if (!rows.length) throw new Error(`Item ${idIdentificador} não encontrado no cadastro.`);
  const r = rows[0];
  const servico = !!r.EH_SERVICO && !r.EH_PRODUTO;
  let ibpt = null;
  if (hasTable('TB_ALIQUOTAS_IBPT')) {
    const codigos = servico ? [r.NBS, r.LST && String(r.LST).replace(/\D/g, '').padStart(4, '0')].filter(Boolean) : [r.NCM].filter(Boolean);
    for (const cod of codigos) {
      const a = await query(tx, `
        SELECT FIRST 1 ALIQNAC_IBPT, ALIQEST_IBPT, ALIQMUN_IBPT FROM TB_ALIQUOTAS_IBPT WHERE CODIGO = ? ORDER BY ID_ALIQUOTAS DESC`, [String(cod)]);
      if (a.length) {
        ibpt = { fed: num(a[0].ALIQNAC_IBPT), est: num(a[0].ALIQEST_IBPT), mun: num(a[0].ALIQMUN_IBPT) };
        break;
      }
    }
  }
  return {
    id: num(r.ID_IDENTIFICADOR),
    idEstoque: num(r.ID_ESTOQUE),
    descricao: String(r.DESCRICAO || ''),
    servico,
    produto: !!r.EH_PRODUTO,
    cfop: servico ? '5933' : (String(r.CFOP || '').replace(/\D/g, '').slice(0, 4) || '5102'),
    un: String(r.UN || (servico ? 'SV' : 'UN')).slice(0, 3),
    custo: r2(r.PRC_CUSTO),
    cstPis: r.CST_PIS ? String(r.CST_PIS) : null,
    cstCofins: r.CST_COFINS ? String(r.CST_COFINS) : null,
    pis: num(r.PIS),
    cofins: num(r.COFINS),
    csosn: r.CSOSN ? String(r.CSOSN) : null,
    cst: r.CST ? String(r.CST) : null,
    issAliq: num(r.ISS_ALIQ),
    ibpt,
  };
}

/**
 * Caixa do PDV em que a venda entra. Com idPdvMov, é aquele caixa (precisa estar aberto): com mais de um terminal,
 * o vendedor escolhe o caixa dele. Sem idPdvMov, o aberto mais recente. Sem caixa aberto, o dinheiro entra no Caixa Geral.
 */
async function caixaPdvAberto(tx, idPdvMov) {
  if (!hasTable('TB_PDV_MOV')) return null;
  if (num(idPdvMov)) {
    const r = await query(tx, 'SELECT ID_PDV_MOV, ID_PDV, DT_HR_FECHAMENTO FROM TB_PDV_MOV WHERE ID_PDV_MOV = ?', [num(idPdvMov)]);
    if (!r.length) throw new Error('Caixa do PDV não encontrado.');
    if (r[0].DT_HR_FECHAMENTO) throw new Error(`O caixa ${pad(num(r[0].ID_PDV), 3)} foi fechado. Escolha um caixa aberto ou abra o caixa no Clipp.`);
    return { id: num(r[0].ID_PDV_MOV), pdv: num(r[0].ID_PDV) };
  }
  const rows = await query(tx, `
    SELECT FIRST 1 ID_PDV_MOV, ID_PDV FROM TB_PDV_MOV WHERE DT_HR_FECHAMENTO IS NULL ORDER BY ID_PDV_MOV DESC`);
  return rows.length ? { id: num(rows[0].ID_PDV_MOV), pdv: num(rows[0].ID_PDV) } : null;
}

/** Caixas do PDV abertos agora, com o terminal e quem abriu. */
async function caixasAbertos(db) {
  if (!hasTable('TB_PDV_MOV')) return [];
  const rows = await query(db, `
    SELECT M.ID_PDV_MOV, M.ID_PDV, M.DT_HR_ABERTURA, TRIM(F.NOME) AS OPERADOR
    FROM TB_PDV_MOV M LEFT JOIN TB_FUNCIONARIO F ON F.ID_FUNCIONARIO = M.ID_FUNC_ABERTURA
    WHERE M.DT_HR_FECHAMENTO IS NULL ORDER BY M.ID_PDV, M.ID_PDV_MOV DESC`);
  return rows.map((r) => ({
    id: num(r.ID_PDV_MOV),
    pdv: num(r.ID_PDV),
    operador: String(r.OPERADOR || '').trim(),
    abertura: r.DT_HR_ABERTURA instanceof Date ? r.DT_HR_ABERTURA.toISOString() : null,
  }));
}

async function formaNfce(tx, codigo) {
  const rows = await query(tx, `
    SELECT FIRST 1 ID_FMANFCE FROM TB_FORMA_PAGTO_NFCE WHERE TRIM(ID_NFCE) = ? ORDER BY IIF(STATUS = 'A', 0, 1), ID_FMANFCE`, [codigo]);
  return rows.length ? num(rows[0].ID_FMANFCE) : 1;
}

async function documentoCliente(tx, idCliente) {
  if (!idCliente) return null;
  const rows = await query(tx, `
    SELECT TRIM(C.NOME) AS NOME, TRIM(PF.CPF) AS CPF, TRIM(PJ.CNPJ) AS CNPJ,
           TRIM(C.DDD_CELUL) AS DDD, TRIM(C.FONE_CELUL) AS FONE
    FROM TB_CLIENTE C
    LEFT JOIN TB_CLI_PF PF ON PF.ID_CLIENTE = C.ID_CLIENTE
    LEFT JOIN TB_CLI_PJ PJ ON PJ.ID_CLIENTE = C.ID_CLIENTE
    WHERE C.ID_CLIENTE = ?`, [idCliente]);
  if (!rows.length) throw new Error('Cliente não encontrado no Clipp.');
  const r = rows[0];
  return {
    nome: String(r.NOME || ''),
    doc: String(r.CNPJ || r.CPF || '').trim(),
    fone: [r.DDD, r.FONE].filter(Boolean).join(' ').slice(0, 20),
  };
}

/**
 * Rateia um valor entre os itens pelo peso (total bruto). A diferença de centavos fica no maior item.
 */
function ratear(itens, valor) {
  const total = itens.reduce((s, it) => s + it.bruto, 0);
  const out = itens.map(() => 0);
  if (!(valor > 0) || !(total > 0)) return out;
  let soma = 0;
  let maior = 0;
  itens.forEach((it, i) => {
    out[i] = r2((valor * it.bruto) / total);
    soma = r2(soma + out[i]);
    if (it.bruto > itens[maior].bruto) maior = i;
  });
  out[maior] = r2(out[maior] + (valor - soma));
  return out;
}

/**
 * Grava a venda. dados:
 *   idCliente, idVendedor, frete, obs (vai em INF_COMP_EDIT), idPedido (DAV ligado, vira Finalizado),
 *   itens: [{ id_identificador, qtd, vlr_unit, desconto, acrescimo, id_item_pedido }],
 *   pagamentos: [{ id_parcela, valor }],
 *   depois(tx, venda): chamado dentro da transação com { id, itens: [{ idNfvItem, ... }] }.
 */
async function gravarVendaGR(db, dados) {
  const itensEntrada = (dados.itens || []).filter((it) => num(it.id_identificador) && num(it.qtd) > 0);
  if (!itensEntrada.length) throw new Error('A venda precisa de pelo menos um produto ou serviço.');
  const opcoes = await pagamentos.opcoesVenda(db);
  const porParcela = new Map(opcoes.map((p) => [p.id, p]));
  const pags = (dados.pagamentos || []).map((p) => ({ parcela: porParcela.get(num(p.id_parcela)), valor: r2(p.valor) }))
    .filter((p) => p.valor > 0);
  if (!pags.length) throw new Error('Informe a forma de pagamento.');
  const semParcela = pags.find((p) => !p.parcela);
  if (semParcela) throw new Error('Forma de pagamento inválida ou inativa.');

  return withTransaction(db, async (tx) => {
    const t = fb.agora();
    const plano = await fb.contasPlano(tx);
    const emitente = await lerEmitente(tx);
    const cliente = await documentoCliente(tx, num(dados.idCliente));
    const pdv = await caixaPdvAberto(tx, dados.idPdvMov);

    // Itens com valores e tributação
    const itens = [];
    for (const e of itensEntrada) {
      const fis = await lerItemFiscal(tx, e.id_identificador);
      const qtd = Math.round(num(e.qtd) * 10000) / 10000;
      const unit = Math.round(num(e.vlr_unit) * 10000) / 10000;
      const bruto = r2(qtd * unit);
      itens.push({ ...fis, entrada: e, qtd, unit, bruto, desc: r2(e.desconto), desp: r2(e.acrescimo) });
    }
    const fretes = ratear(itens, r2(dados.frete));
    itens.forEach((it, i) => { it.frete = fretes[i]; });
    const total = r2(itens.reduce((s, it) => s + it.bruto - it.desc + it.desp + it.frete, 0));
    const pago = r2(pags.reduce((s, p) => s + p.valor, 0));
    if (Math.abs(pago - total) > 0.009) {
      throw new Error(`O pagamento (${fb.brl(pago)}) é diferente do total da venda (${fb.brl(total)}).`);
    }
    if (!(total >= 0)) throw new Error('Total da venda inválido.');

    const prazo = pags.some((p) => p.parcela.tipo === 'prazo' || p.parcela.tipo === 'cartao');
    const principal = pags.length === 1 ? pags[0].parcela : (opcoes.find((p) => p.id_forma === 8) || pags[0].parcela);
    const idForma = pags.length === 1 ? principal.id_forma : 8;
    const idParcela = pags.length === 1 ? principal.id : (opcoes.find((p) => p.id_forma === 8)?.id || 48);

    const idVenda = await fb.gen(tx, 'GEN_TB_NFVENDA_ID');
    const obs = txt([dados.idPedido ? `;DAV${pad(dados.idPedido, 10)}` : '', dados.obs].filter(Boolean).join(' '), 2000);
    await query(tx, `
      INSERT INTO TB_NFVENDA (ID_NFVENDA, ID_NATOPE, ID_VENDEDOR, ID_CLIENTE, NF_NUMERO, NF_SERIE, NF_MODELO, DT_EMISSAO, DT_SAIDA,
        HR_SAIDA, TIPO_FRETE, PES_LIQUID, PES_BRUTO, STATUS, ENT_SAI, ID_FMAPGTO, ID_PARCELA, QTD_VOLUM, PROD_REV, SOMA_FRETE,
        VLR_TROCO, IND_PRES, DESCONTO_CONDICIONAL, ENDERECO_ENTREGA, VLR_JUROS_PARCELAMENTO, IND_INTERMED, IMP_COMP_TROCA,
        EMITIDO_CFE, FONE_CLIENTE, INF_COMP_EDIT)
      VALUES (?, ?, ?, ?, 0, '1', 'GR', ?, ?, ?, '9', 0, 0, 'E', '1', ?, ?, 0, 'N', 'N', 0, '1', 'S', 'N', 0, '0', 'N', 'N', ?, ?)`, [
      idVenda, prazo ? 1 : 2, Math.min(32767, Math.max(0, num(dados.idVendedor))), num(dados.idCliente), t.data, t.data, t.hora,
      idForma, idParcela, cliente?.fone || null, obs || null,
    ]);

    // Itens e impostos
    let numItem = 0;
    for (const it of itens) {
      numItem += 1;
      const base = r2(it.bruto - it.desc);
      const tribFed = it.ibpt ? Math.round(base * it.ibpt.fed * 10) / 1000 : 0;
      const tribEst = it.ibpt ? Math.round(base * it.ibpt.est * 10) / 1000 : 0;
      const tribMun = it.ibpt ? Math.round(base * it.ibpt.mun * 10) / 1000 : 0;
      it.idNfvItem = await fb.gen(tx, 'GEN_TB_NFV_ITEM_ID');
      await query(tx, `
        INSERT INTO TB_NFV_ITEM (ID_NFVITEM, ID_NFVENDA, ID_IDENTIFICADOR, CFOP, NUM_ITEM, QTD_ITEM, UNI_MEDIDA, VLR_TOTAL, VLR_DESC,
          VLR_CUSTO, PRC_LISTA, VLR_FRETE, VLR_SEGURO, VLR_DESPESA, RET_PIS_COF_CSLL, RET_IRRF, CSOSN, ITEM_COMPRA, VLR_TOTTRIB,
          EST_BX, VLR_TRIB_FED, VLR_TRIB_EST, VLR_TRIB_MUN, INCLUIR_FATURA, VLR_UNIT, VLR_RETENCAO, CODPROMOSCANNTECH, VLR_MEDIO,
          VLR_DESC_SCANN, VALOR_PIS_COFINS_MANUAL, IMP_COMP_TROCA, TIPO_PRODUTO_TELEVENDAS, USOU_VALOR_PROMOCIONAL)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, 0, ?, 0, 0, ?, 0, ?, 'S', ?, ?, ?, 'S', ?, 0, 0, 0, 0, 'N', 'N', 0, 0)`, [
        it.idNfvItem, idVenda, it.id, it.cfop, numItem, it.qtd, it.un, it.bruto, it.desc,
        it.servico ? 0 : it.custo, it.frete, it.desp, it.servico || !emitente.simples ? null : it.csosn,
        r2(tribFed + tribEst + tribMun) || 0, tribFed, tribEst, tribMun, it.unit,
      ]);
      if (!it.servico) {
        await query(tx, `
          INSERT INTO TB_NFV_ITEM_ICMS (ID_NFVITEM, VLR_BC_ICMS, POR_BC_ICMS, CST_ICMS, ALIQ_ICMS, VLR_ICMS)
          VALUES (?, 0, 0, ?, 0, 0)`, [it.idNfvItem, it.cst || (emitente.simples ? '090' : '090')]);
        await query(tx, `
          INSERT INTO TB_NFV_ITEM_ST (ID_NFVITEM, POR_BC_ICMS_ST, VLR_BC_ICMS_ST, VLR_ST, MVA, ALIQ_ST_ORIG, ALIQ_ST_DEST, INFORMA_ST, ICMS_EFETIVO)
          VALUES (?, 100, 0, 0, 0, 0, 0, 'N', 'N')`, [it.idNfvItem]);
        if (hasTable('TB_NFV_ITEM_FCP')) {
          await query(tx, 'INSERT INTO TB_NFV_ITEM_FCP (ID_NFVITEM, POR_FCP, VLR_FCP, VLR_BC_FCP) VALUES (?, 0, 0, 0)', [it.idNfvItem]);
        }
      } else {
        await query(tx, `
          INSERT INTO TB_NFV_ITEM_ISS (ID_NFVITEM, ALIQ_ISS, VLR_ISS, RET_INSS, RET_IRRF, VLR_BC_ISS, RET_CSLL, ALIQ_INSS, ALIQ_IRRF, ALIQ_CSLL)
          VALUES (?, ?, 0, 0, 0, 0, 0, 0, 0, 0)`, [it.idNfvItem, it.issAliq]);
      }
      if (it.cstPis) {
        await query(tx, `
          INSERT INTO TB_NFV_ITEM_PIS (ID_NFVITEM, CST_PIS, POR_BC_PIS, ALIQ_PIS, VLR_PIS, VLR_BC_PIS)
          VALUES (?, ?, 100, ?, ?, ?)`, [it.idNfvItem, it.cstPis, it.pis, r2((base * it.pis) / 100), base]);
      }
      if (it.cstCofins) {
        await query(tx, `
          INSERT INTO TB_NFV_ITEM_COFINS (ID_NFVITEM, POR_BC_COFINS, CST_COFINS, ALIQ_COFINS, VLR_COFINS, VLR_BC_COFINS)
          VALUES (?, 100, ?, ?, ?, ?)`, [it.idNfvItem, it.cstCofins, it.cofins, r2((base * it.cofins) / 100), base]);
      }
      // Estoque: baixa uma vez, na venda gerencial (a conversão para fiscal não baixa de novo).
      if (it.produto) {
        await query(tx, 'UPDATE TB_EST_PRODUTO SET QTD_ATUAL = COALESCE(QTD_ATUAL, 0) - ? WHERE ID_IDENTIFICADOR = ?', [it.qtd, it.id]);
        if (hasTable('TB_EST_BX_GR')) {
          const idBx = await fb.gen(tx, 'GEN_TB_EST_BX_GR_ID');
          await query(tx, `INSERT INTO TB_EST_BX_GR (ID, ID_NFVITEM, ID_IDENTIFICADOR, QTD, MODELO, DATA) VALUES (?, ?, ?, ?, 'GR', ?)`, [
            idBx, it.idNfvItem, it.id, it.qtd, `${t.data} ${t.hora}`]);
        }
      }
      await query(tx, 'UPDATE TB_ESTOQUE SET ULT_VENDA = ? WHERE ID_ESTOQUE = ?', [t.data, it.idEstoque]);
    }
    // A trigger do Clipp (TG_NFVENDA_TOT) refaz TB_NFVENDA_TOT quando a venda é alterada.
    await query(tx, "UPDATE TB_NFVENDA SET STATUS = 'E' WHERE ID_NFVENDA = ?", [idVenda]);
    const tot = await query(tx, 'SELECT TOT_NF FROM TB_NFVENDA_TOT WHERE ID_NFVENDA = ?', [idVenda]);
    if (tot.length && Math.abs(r2(tot[0].TOT_NF) - total) > 0.011) {
      throw new Error(`O total calculado pelo Clipp (${fb.brl(tot[0].TOT_NF)}) não bate com o da O.S (${fb.brl(total)}). Nada foi gravado.`);
    }

    // Controle fiscal da GR e nome do cliente
    let ambiente = 1;
    try {
      const amb = await query(tx, 'SELECT FIRST 1 AMBIENTE FROM TB_NFE WHERE AMBIENTE IS NOT NULL ORDER BY ID_REGISTRO DESC');
      if (amb.length) ambiente = num(amb[0].AMBIENTE) || 1;
    } catch { /* sem TB_NFE.AMBIENTE */ }
    const idReg = await fb.gen(tx, 'GEN_TB_NFE_ID');
    await query(tx, `
      INSERT INTO TB_NFE (ID_REGISTRO, ID_NFE, ID_NFVENDA, EMISSAO, TIPO, AMBIENTE, HR_EMISSAO)
      VALUES (?, ?, ?, ?, '1', ?, ?)`, [idReg, chaveGr(emitente.uf, t.data, emitente.cnpj, idVenda), idVenda, t.data, ambiente, t.hora]);
    if (cliente && hasTable('TB_NFVENDA_NOME')) {
      await query(tx, 'INSERT INTO TB_NFVENDA_NOME (ID_NFVENDA, NOME, CPF_CNPJ) VALUES (?, ?, ?)', [
        idVenda, cliente.nome.slice(0, 60), cliente.doc.slice(0, 18) || null]);
    }
    if (pdv && hasTable('TB_PDV_VENDA')) {
      await query(tx, 'INSERT INTO TB_PDV_VENDA (ID_PDV_VENDA, ID_NFVENDA, ID_PDV_MOV) VALUES (0, ?, ?)', [idVenda, pdv.id]);
    }

    // Pagamentos e financeiro
    const numVenda = pad(idVenda, 9);
    const caixaTxt = pdv ? `caixa ${pad(pdv.pdv, 3)}` : 'Gestor';
    const histVenda = txt(`Venda CFe ${numVenda}/001/GR, ${caixaTxt}`, 60);
    let bandeira = null;
    let parcelaTitulo = 0;
    for (const p of pags) {
      const par = p.parcela;
      const idNumPag = await fb.gen(tx, 'GEN_TB_NFVENDA_FMAPAGTO_NFCE_ID');
      const ehCartao = par.tipo === 'cartao';
      await query(tx, `
        INSERT INTO TB_NFVENDA_FMAPAGTO_NFCE (ID_NUMPAG, VLR_PAGTO, ID_NFVENDA, ID_FMANFCE, ID_PARCELA, MEIO_PAGTO, TRANSACAO_CONFIRMADA)
        VALUES (?, ?, ?, ?, ?, ?, ?)`, [
        idNumPag, p.valor, idVenda, await formaNfce(tx, par.codigo_nfce), par.id, ehCartao ? null : par.codigo_nfce, ehCartao ? 'S' : null,
      ]);
      if (ehCartao && hasTable('TB_NFCE_BANDEIRA') && hasTable('TB_CARTAO_BANDEIRA')) {
        if (!bandeira) {
          const b = await query(tx, 'SELECT FIRST 1 ID_BANDEIRA FROM TB_CARTAO_BANDEIRA ORDER BY ID_BANDEIRA');
          const a = hasTable('TB_CARTAO_ADMINISTRADORA') ? await query(tx, 'SELECT FIRST 1 ID_ADMINISTRADORA FROM TB_CARTAO_ADMINISTRADORA ORDER BY ID_ADMINISTRADORA') : [];
          bandeira = { b: b.length ? num(b[0].ID_BANDEIRA) : null, a: a.length ? num(a[0].ID_ADMINISTRADORA) : null };
        }
        if (bandeira.b) {
          await query(tx, 'INSERT INTO TB_NFCE_BANDEIRA (ID_NUMPAG, ID_BANDEIRA, ID_ADMINISTRADORA, FORMA_ENVIO) VALUES (?, ?, ?, 0)', [
            idNumPag, bandeira.b, bandeira.a]);
        }
      }

      if (par.tipo === 'dinheiro') {
        // Com caixa aberto, o fechamento do PDV lança. Sem caixa, lança agora no Caixa Geral.
        if (!pdv) {
          await fb.par(tx, { historico: histVenda, debito: plano.caixa, credito: plano.mercadorias, valor: p.valor, hora: t.horaMin });
        }
        continue;
      }

      // Prazo, cartão, PIX, depósito: títulos no contas a receber
      const venc = ['prazo', 'cartao'].includes(par.tipo) && par.parcelas > 0
        ? pagamentos.vencimentos(par, t.data, p.valor)
        : [{ numero: 1, vencimento: t.data, valor: p.valor }];
      const movs = await fb.par(tx, { historico: histVenda, debito: plano.receber, credito: plano.mercadorias, valor: p.valor, hora: t.horaMin });
      const rotulo = par.tipo === 'pix' ? 'Venda Rápida PIX' : par.tipo === 'cartao' ? `Venda ${par.descricao}` : `Venda Rápida ${par.tipo === 'prazo' ? 'prazo' : par.forma}`;
      const conta = par.id_conta ? await fb.contaBanco(tx, par.id_conta) : null;
      for (const v of venc) {
        parcelaTitulo += 1;
        const idCtarec = await fb.gen(tx, 'GEN_TB_CTAREC_ID');
        const doc = `${pad(idVenda, 7)}-${pad(parcelaTitulo, 2)}`;
        const hist = txt(`${rotulo} ${numVenda}/${pad(parcelaTitulo, 2)}/GR, ${caixaTxt}`, 100);
        await query(tx, `
          INSERT INTO TB_CONTA_RECEBER (ID_CTAREC, DOCUMENTO, HISTORICO, DT_EMISSAO, DT_VENCTO, VLR_CTAREC, TIP_CTAREC, ID_PORTADOR,
            ID_CLIENTE, INV_REFERENCIA, ID_VENDEDOR, ID_CONTA, ID_CTAPLA_ORIGEM, IGNORA_CONCIL_CARTAO)
          VALUES (?, ?, ?, ?, ?, ?, 'N', ?, ?, ?, ?, ?, ?, 'N')`, [
          idCtarec, doc, hist, t.data, v.vencimento, v.valor, par.id_portador || 1, num(dados.idCliente),
          `${ehCartao ? 'C' : 'N'}GR001${numVenda}${pad(parcelaTitulo, 2)}`.slice(0, 18), num(dados.idVendedor), conta?.id || null, plano.mercadorias,
        ]);
        await query(tx, 'INSERT INTO TB_NFV_CTAREC (ID_NFVENDA, ID_CTAREC, ID_NUMPAG) VALUES (?, ?, ?)', [idVenda, idCtarec, idNumPag]);
        await query(tx, 'INSERT INTO TB_CTAREC_MOVTO (ID_MOVTO, ID_CTAREC) VALUES (?, ?)', [movs.c, idCtarec]);
        await query(tx, 'INSERT INTO TB_CTAREC_MOVTO (ID_MOVTO, ID_CTAREC) VALUES (?, ?)', [movs.d, idCtarec]);
        if (conta) {
          // Recebido na hora, na conta ligada ao parcelamento (PIX, cartão com conta).
          if (!conta.ctapla) throw new Error(`A conta ${conta.descricao} não tem conta no plano de contas.`);
          const idBaixa = await fb.gen(tx, 'GEN_TB_CTAREC_BAIXA_ID');
          await query(tx, `
            INSERT INTO TB_CTAREC_BAIXA (ID_BAIXA, ID_CTAREC, DT_BAIXA, HR_BAIXA, VLR_RECEB, VLR_DESC, VLR_JURO, VLR_ACRESC, TIP_RECBTO,
              VLR_RENEG, ID_CTAPLA, ID_CONTA)
            VALUES (?, ?, ?, ?, ?, 0, 0, 0, 'T', 0, ?, ?)`, [idBaixa, idCtarec, t.data, t.horaMin, v.valor, conta.ctapla, conta.id]);
          const movRec = await fb.lancar(tx, { hora: t.horaMin, historico: txt(`Receb doc.${doc}-${hist}`, 60), tipo: 'C', valor: v.valor, ctapla: plano.receber });
          const movBco = await fb.lancar(tx, { hora: t.hora, historico: hist, tipo: 'D', valor: v.valor, ctapla: conta.ctapla });
          await query(tx, 'INSERT INTO TB_CTAREC_BAIXA_MOVTO (ID_MOVTO, ID_BAIXA) VALUES (?, ?)', [movRec, idBaixa]);
          const idMov = await fb.movimentoBanco(tx, {
            idConta: conta.id, historico: hist, valor: v.valor, ctaDest: plano.receber, ctaOrig: plano.mercadorias, tipoLacto: 'R', idReceber: idCtarec,
          });
          await fb.ligarBancoDiario(tx, idMov, movBco);
        }
      }
    }

    // DAV ligado: itens ligados aos da venda e pedido Finalizado (a trigger do Clipp devolve a reserva).
    if (num(dados.idPedido)) {
      for (const it of itens) {
        if (num(it.entrada.id_item_pedido)) {
          await query(tx, 'INSERT INTO TB_PED_VENDA_NFVENDA (ID_NFVITEM, ID_ITEMPED) VALUES (?, ?)', [it.idNfvItem, num(it.entrada.id_item_pedido)]);
        }
      }
      await query(tx, 'UPDATE TB_PEDIDO_VENDA SET ID_STATUS = 9 WHERE ID_PEDIDO = ?', [num(dados.idPedido)]);
    }

    const venda = {
      id: idVenda,
      total,
      pdv: pdv?.id || null,
      itens: itens.map((it) => ({
        idNfvItem: it.idNfvItem, id: it.id, servico: it.servico, total: r2(it.bruto - it.desc + it.desp), entrada: it.entrada,
      })),
      pagamentos: pags.map((p) => ({ tipo: p.parcela.tipo, valor: p.valor, id_parcela: p.parcela.id })),
    };
    if (typeof dados.depois === 'function') await dados.depois(tx, venda);
    return venda;
  }, { waitTimeout: 10 });
}

module.exports = { gravarVendaGR, chaveGr, caixasAbertos };
