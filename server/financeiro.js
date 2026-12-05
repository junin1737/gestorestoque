'use strict';

/**
 * Financeiro integrado ao Clipp: contas a receber, contas a pagar, caixa diário, bancos e movimento bancário.
 * Lê e grava nas tabelas do Clipp, com os mesmos lançamentos que ele faz (ver fin-base.js e o estudo da base).
 *
 * Regras que vêm do estudo:
 * - Receber: baixa em TB_CTAREC_BAIXA (VLR_RECEB já é o valor final) + par no caixa diário C receber / D destino.
 *   Desconto vai a D "(-) Vendas canceladas, devoluções e descontos"; juros a C "Recebimento de juros".
 * - Pagar: baixa em TB_CTAPAG_BAIXA + par D fornecedores / C destino.
 * - Banco: TB_BANCO_CTA_MOVTO (o saldo é acertado pelas triggers) + TB_BANCO_MOVDIARIO ligando ao caixa diário.
 * - Estorno de baixa: a baixa é apagada e entra o par invertido. O título volta a ficar em aberto.
 * - Lançamento de caixa: par entre o Caixa Geral e a conta escolhida, ligados por ID_MOVTO_VINC.
 * - Venda GR convertida em fiscal não gera nada aqui: o título continua o mesmo, com a data original.
 */

const { withDb, withTransaction, query, hasTable } = require('./db');
const { isoHoje, somarDias } = require('./datetime');
const fb = require('./fin-base');

const { num, r2, txt, brl } = fb;

function dataIso(v) {
  if (!v) return null;
  if (v instanceof Date) return v.toISOString().slice(0, 10);
  const s = String(v);
  const m = s.match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (m) return `${m[1]}-${m[2]}-${m[3]}`;
  const br = s.match(/^(\d{2})\/(\d{2})\/(\d{4})/);
  return br ? `${br[3]}-${br[2]}-${br[1]}` : null;
}

function dataInformada(v, padrao) {
  const d = dataIso(v);
  if (!d) return padrao;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(d)) throw new Error('Data inválida.');
  return d;
}

function periodo(filtros, diasAtras = 30, diasFrente = 30) {
  const hoje = isoHoje();
  const de = dataInformada(filtros?.de, somarDias(hoje, -diasAtras));
  const ate = dataInformada(filtros?.ate, somarDias(hoje, diasFrente));
  if (de > ate) throw new Error('A data inicial é maior que a final.');
  return { de, ate };
}

function situacaoTitulo(valor, baixado, vencto, hoje) {
  const falta = r2(valor - baixado);
  if (falta <= 0.004) return 'pago';
  if (baixado > 0.004) return 'parcial';
  if (vencto && vencto < hoje) return 'vencido';
  return 'aberto';
}

function exigirTabelas(...nomes) {
  const falta = nomes.filter((n) => !hasTable(n));
  if (falta.length) throw new Error(`A base não tem as tabelas do financeiro do Clipp (${falta.join(', ')}).`);
}

/* ------------------------------------------------------------------ */
/* Apoio: contas, plano, portadores                                    */
/* ------------------------------------------------------------------ */

/** Contas bancárias. Por padrão só as ativas: inativa não aparece na tela nem nas opções de pagar, receber e transferir. */
async function lerContasBanco(db, { inativas = false } = {}) {
  if (!hasTable('TB_BANCO_CTA')) return [];
  const rows = await query(db, `
    SELECT ID_CONTA, TRIM(DESCRICAO) AS DESCRICAO, ID_CTAPLA, SD_REAL, SD_TALAO, SD_BANCO, DT_ULTCONC, TRIM(STATUS) AS STATUS,
           TRIM(AGENCIA) AS AGENCIA, TRIM(CONTA) AS CONTA
    FROM TB_BANCO_CTA ${inativas ? '' : "WHERE COALESCE(TRIM(STATUS), 'A') <> 'I'"} ORDER BY DESCRICAO`);
  return rows.map((r) => ({
    ultima_conciliacao: fb.dataSql(r.DT_ULTCONC),
    saldo_banco: r2(r.SD_BANCO),
    id: num(r.ID_CONTA),
    descricao: String(r.DESCRICAO || ''),
    ctapla: num(r.ID_CTAPLA),
    saldo: r2(r.SD_TALAO),
    saldo_real: r2(r.SD_REAL),
    ativa: String(r.STATUS || 'A') !== 'I',
    agencia: r.AGENCIA || '',
    conta: r.CONTA || '',
  }));
}

async function lerPlano(db) {
  const rows = await query(db, `
    SELECT ID_CTAPLA, TRIM(COD_CONTA) AS COD, TRIM(DESCRICAO) AS DESCRICAO, TRIM(COD_PAI) AS PAI, TRIM(STATUS) AS STATUS
    FROM TB_PLANO_CONTAS ORDER BY COD_CONTA`);
  const pais = new Set(rows.map((r) => String(r.PAI || '')).filter(Boolean));
  return rows
    .filter((r) => String(r.STATUS || 'A') !== 'I')
    .map((r) => ({
      id: num(r.ID_CTAPLA),
      codigo: String(r.COD || ''),
      descricao: String(r.DESCRICAO || ''),
      analitica: !pais.has(String(r.COD || '')),
      grupo: String(r.COD || '').charAt(0),
    }));
}

async function apoio() {
  return withDb(async (db) => {
    const plano = await fb.contasPlano(db);
    const portadores = hasTable('TB_CONTA_PORTADOR')
      ? (await query(db, `SELECT ID_PORTADOR, TRIM(DESCRICAO) AS D FROM TB_CONTA_PORTADOR WHERE COALESCE(STATUS, 'A') = 'A' ORDER BY ID_PORTADOR`))
        .map((r) => ({ id: num(r.ID_PORTADOR), descricao: String(r.D || '') }))
      : [];
    return {
      contas: await lerContasBanco(db),
      plano: await lerPlano(db),
      padrao: plano,
      portadores,
    };
  });
}

async function buscarPessoas(tipo, q) {
  const termo = txt(q, 60).toUpperCase();
  if (termo.length < 2) return { pessoas: [] };
  return withDb(async (db) => {
    const ehNumero = /^\d+$/.test(termo);
    if (tipo === 'fornecedor') {
      const rows = await query(db, `
        SELECT FIRST 20 ID_FORNEC AS ID, TRIM(NOME) AS NOME, TRIM(NOME_FANTA) AS FANTASIA, TRIM(CNPJ) AS DOC
        FROM TB_FORNECEDOR
        WHERE ${ehNumero ? 'ID_FORNEC = ? OR ' : ''}UPPER(NOME) CONTAINING ? OR UPPER(COALESCE(NOME_FANTA, '')) CONTAINING ?
        ORDER BY NOME`, ehNumero ? [Number(termo), termo, termo] : [termo, termo]);
      return { pessoas: rows.map((r) => ({ id: num(r.ID), nome: r.NOME || '', detalhe: [r.FANTASIA, r.DOC].filter(Boolean).join(' · ') })) };
    }
    const rows = await query(db, `
      SELECT FIRST 20 ID_CLIENTE AS ID, TRIM(NOME) AS NOME FROM TB_CLIENTE
      WHERE ${ehNumero ? 'ID_CLIENTE = ? OR ' : ''}UPPER(NOME) CONTAINING ?
      ORDER BY NOME`, ehNumero ? [Number(termo), termo] : [termo]);
    return { pessoas: rows.map((r) => ({ id: num(r.ID), nome: r.NOME || '', detalhe: '' })) };
  });
}

/* ------------------------------------------------------------------ */
/* Contas a receber                                                    */
/* ------------------------------------------------------------------ */


function mapReceber(r, hoje) {
  const valor = r2(r.VLR_CTAREC);
  const baixado = r2(r.BAIXADO);
  const vencto = dataIso(r.DT_VENCTO);
  return {
    id: num(r.ID_CTAREC),
    documento: String(r.DOCUMENTO || '').trim(),
    historico: String(r.HISTORICO || '').trim(),
    emissao: dataIso(r.DT_EMISSAO),
    vencimento: vencto,
    valor,
    baixado,
    recebido: r2(r.RECEBIDO),
    saldo: r2(Math.max(0, valor - baixado)),
    ultima_baixa: dataIso(r.ULT_BAIXA),
    id_cliente: num(r.ID_CLIENTE),
    cliente: String(r.CLIENTE || '').trim() || (num(r.ID_CLIENTE) ? `Cliente ${num(r.ID_CLIENTE)}` : 'Consumidor'),
    portador: String(r.PORTADOR || '').trim(),
    id_venda: num(r.ID_NFVENDA) || null,
    venda: r.MODELO ? `${String(r.MODELO).trim() === 'GR' ? 'Gerencial' : String(r.MODELO).trim() === '65' ? 'NFC-e' : 'NF-e'} ${num(r.NF_NUMERO) || num(r.ID_NFVENDA)}` : '',
    situacao: situacaoTitulo(valor, baixado, vencto, hoje),
    atraso: vencto && vencto < hoje && valor - baixado > 0.004
      ? Math.round((Date.parse(`${hoje}T12:00:00Z`) - Date.parse(`${vencto}T12:00:00Z`)) / 86400000) : 0,
  };
}

async function listarReceber(filtros = {}) {
  return withDb(async (db) => {
    const o = await fb.origemTitulos(db);
    exigirTabelas('TB_CONTA_RECEBER', 'TB_CTAREC_BAIXA');
    const hoje = isoHoje();
    const situacao = String(filtros.situacao || 'abertos');
    const campo = filtros.campo === 'emissao' ? 'R.DT_EMISSAO' : 'R.DT_VENCTO';
    const { de, ate } = periodo(filtros, situacao === 'abertos' ? 3650 : 30, situacao === 'abertos' ? 3650 : 30);
    const where = [`${campo} >= ? AND ${campo} <= ?`];
    const params = [de, ate];
    if (o.filtroRec()) where.push(o.filtroRec());
    const q = txt(filtros.q, 60).toUpperCase();
    if (q) {
      where.push('(UPPER(R.DOCUMENTO) CONTAINING ? OR UPPER(COALESCE(R.HISTORICO, \'\')) CONTAINING ? OR UPPER(COALESCE(C.NOME, \'\')) CONTAINING ?)');
      params.push(q, q, q);
    }
    if (num(filtros.id_cliente)) {
      where.push('R.ID_CLIENTE = ?');
      params.push(num(filtros.id_cliente));
    }
    if (situacao === 'abertos' || situacao === 'vencidos') where.push(`R.VLR_CTAREC - ${o.bxRec()} > 0.004`);
    if (situacao === 'vencidos') {
      where.push('R.DT_VENCTO < ?');
      params.push(hoje);
    }
    if (situacao === 'pagos') where.push(`R.VLR_CTAREC - ${o.bxRec()} <= 0.004`);
    const rows = await query(db, `
      SELECT FIRST 1500 R.ID_CTAREC, R.DOCUMENTO, R.HISTORICO, R.DT_EMISSAO, R.DT_VENCTO, R.VLR_CTAREC, R.ID_CLIENTE,
             TRIM(C.NOME) AS CLIENTE, TRIM(P.DESCRICAO) AS PORTADOR,
             ${o.bxRec()} AS BAIXADO,
             (SELECT COALESCE(SUM(B.VLR_RECEB), 0) FROM TB_CTAREC_BAIXA B WHERE B.ID_CTAREC = R.ID_CTAREC) AS RECEBIDO,
             (SELECT MAX(B.DT_BAIXA) FROM TB_CTAREC_BAIXA B WHERE B.ID_CTAREC = R.ID_CTAREC) AS ULT_BAIXA,
             V.ID_NFVENDA, V.NF_MODELO AS MODELO, V.NF_NUMERO
      FROM TB_CONTA_RECEBER R
      LEFT JOIN TB_CLIENTE C ON C.ID_CLIENTE = R.ID_CLIENTE
      LEFT JOIN TB_CONTA_PORTADOR P ON P.ID_PORTADOR = R.ID_PORTADOR
      LEFT JOIN TB_NFV_CTAREC NC ON NC.ID_CTAREC = R.ID_CTAREC
      LEFT JOIN TB_NFVENDA V ON V.ID_NFVENDA = NC.ID_NFVENDA
      WHERE ${where.join(' AND ')}
      ORDER BY R.DT_VENCTO, R.ID_CTAREC`, params);
    const vistos = new Set();
    const titulos = [];
    for (const r of rows) {
      const id = num(r.ID_CTAREC);
      if (vistos.has(id)) continue;
      vistos.add(id);
      titulos.push(mapReceber(r, hoje));
    }
    const resumo = { aberto: 0, vencido: 0, recebido: 0, quantidade: titulos.length };
    for (const t of titulos) {
      if (t.situacao === 'vencido') resumo.vencido = r2(resumo.vencido + t.saldo);
      if (t.situacao !== 'pago') resumo.aberto = r2(resumo.aberto + t.saldo);
      resumo.recebido = r2(resumo.recebido + t.recebido);
    }
    return { titulos, resumo, de, ate };
  });
}

async function detalheReceber(id) {
  return withDb(async (db) => {
    const o = await fb.origemTitulos(db);
    const hoje = isoHoje();
    const rows = await query(db, `
      SELECT R.ID_CTAREC, R.DOCUMENTO, R.HISTORICO, R.DT_EMISSAO, R.DT_VENCTO, R.VLR_CTAREC, R.ID_CLIENTE,
             TRIM(C.NOME) AS CLIENTE, TRIM(P.DESCRICAO) AS PORTADOR, ${o.bxRec()} AS BAIXADO,
             (SELECT COALESCE(SUM(B.VLR_RECEB), 0) FROM TB_CTAREC_BAIXA B WHERE B.ID_CTAREC = R.ID_CTAREC) AS RECEBIDO,
             (SELECT MAX(B.DT_BAIXA) FROM TB_CTAREC_BAIXA B WHERE B.ID_CTAREC = R.ID_CTAREC) AS ULT_BAIXA,
             (SELECT FIRST 1 NC.ID_NFVENDA FROM TB_NFV_CTAREC NC WHERE NC.ID_CTAREC = R.ID_CTAREC) AS ID_NFVENDA
      FROM TB_CONTA_RECEBER R
      LEFT JOIN TB_CLIENTE C ON C.ID_CLIENTE = R.ID_CLIENTE
      LEFT JOIN TB_CONTA_PORTADOR P ON P.ID_PORTADOR = R.ID_PORTADOR
      WHERE R.ID_CTAREC = ?`, [num(id)]);
    if (!rows.length) throw new Error('Conta a receber não encontrada.');
    const titulo = mapReceber(rows[0], hoje);
    const baixas = await query(db, `
      SELECT B.ID_BAIXA, B.DT_BAIXA, B.HR_BAIXA, B.VLR_RECEB, B.VLR_DESC, B.VLR_JURO, B.VLR_ACRESC, B.TIP_RECBTO, B.ID_CTAPLA,
             TRIM(PL.DESCRICAO) AS DESTINO
      FROM TB_CTAREC_BAIXA B LEFT JOIN TB_PLANO_CONTAS PL ON PL.ID_CTAPLA = B.ID_CTAPLA
      WHERE B.ID_CTAREC = ? ORDER BY B.ID_BAIXA`, [titulo.id]);
    titulo.baixas = baixas.map((b) => ({
      id: num(b.ID_BAIXA),
      data: dataIso(b.DT_BAIXA),
      valor: r2(b.VLR_RECEB),
      desconto: r2(b.VLR_DESC),
      juros: r2(num(b.VLR_JURO) + num(b.VLR_ACRESC)),
      tipo: String(b.TIP_RECBTO || '').trim() === 'P' ? 'Parcial' : 'Total',
      destino: String(b.DESTINO || '').trim(),
    }));
    return { titulo };
  });
}

/** Novo título manual (TIP_CTAREC D), com o par C origem / D contas a receber, como o Clipp faz. */
async function novoReceber(body, usuario) {
  const valor = r2(body?.valor);
  if (!(valor > 0)) throw new Error('Informe o valor.');
  const idCliente = num(body?.id_cliente);
  if (!idCliente) throw new Error('Escolha o cliente.');
  const parcelas = Math.max(1, Math.min(60, Math.trunc(num(body?.parcelas) || 1)));
  const intervalo = Math.max(1, Math.trunc(num(body?.intervalo) || 30));
  const primeiro = dataInformada(body?.vencimento, somarDias(isoHoje(), 30));
  const documento = txt(body?.documento, 20) || '';
  const historico = txt(body?.historico, 100) || 'Lançamento pelo Gestor';
  return withDb(async (db) => {
    exigirTabelas('TB_CONTA_RECEBER', 'TB_CTAREC_MOVTO');
    const plano = await fb.contasPlano(db);
    const origem = num(body?.id_ctapla) || plano.mercadorias;
    const cli = await query(db, 'SELECT TRIM(NOME) AS NOME FROM TB_CLIENTE WHERE ID_CLIENTE = ?', [idCliente]);
    if (!cli.length) throw new Error('Cliente não encontrado.');
    const ids = await withTransaction(db, async (tx) => {
      const t = fb.agora();
      const out = [];
      let resto = valor;
      for (let i = 0; i < parcelas; i += 1) {
        const v = i === parcelas - 1 ? r2(resto) : r2(valor / parcelas);
        resto = r2(resto - v);
        const id = await fb.gen(tx, 'GEN_TB_CTAREC_ID');
        const doc = (documento || String(id)) + (parcelas > 1 ? `/${i + 1}` : '');
        await query(tx, `
          INSERT INTO TB_CONTA_RECEBER (ID_CTAREC, DOCUMENTO, HISTORICO, DT_EMISSAO, DT_VENCTO, VLR_CTAREC, TIP_CTAREC,
            ID_PORTADOR, ID_CLIENTE, ID_VENDEDOR, ID_CTAPLA_ORIGEM, IGNORA_CONCIL_CARTAO)
          VALUES (?, ?, ?, ?, ?, ?, 'D', ?, ?, 0, ?, 'N')`, [
          id, doc.slice(0, 25), historico, t.data, somarDias(primeiro, i * intervalo), v,
          num(body?.id_portador) || 1, idCliente, origem,
        ]);
        const p = await fb.par(tx, {
          historico: txt(`${historico} doc.${doc}`, 60), debito: plano.receber, credito: origem, valor: v, hora: t.horaMin,
        });
        await query(tx, 'INSERT INTO TB_CTAREC_MOVTO (ID_MOVTO, ID_CTAREC) VALUES (?, ?)', [p.c, id]);
        await query(tx, 'INSERT INTO TB_CTAREC_MOVTO (ID_MOVTO, ID_CTAREC) VALUES (?, ?)', [p.d, id]);
        out.push(id);
      }
      await fb.auditar(tx, usuario?.id, `Conta a receber incluída pelo Gestor: ${documento || out[0]} - ${brl(valor)} - Cliente ${idCliente}`);
      return out;
    });
    return { ids };
  });
}

/**
 * Recebe um título. valor = quanto entrou (já com juros e desconto, como o VLR_RECEB do Clipp).
 * destino = { tipo: 'caixa' } ou { tipo: 'banco', id_conta }.
 */
async function receber(id, body, usuario) {
  const idCtarec = num(id);
  const desconto = r2(body?.desconto);
  const juros = r2(body?.juros);
  const data = dataInformada(body?.data, isoHoje());
  if (desconto < 0 || juros < 0) throw new Error('Desconto e juros não podem ser negativos.');
  return withDb(async (db) => {
    const o = await fb.origemTitulos(db);
    exigirTabelas('TB_CTAREC_BAIXA', 'TB_CTAREC_BAIXA_MOVTO');
    const plano = await fb.contasPlano(db);
    const destino = await fb.resolverDestino(db, body?.destino);
    const out = await withTransaction(db, async (tx) => {
      const rows = await query(tx, `
        SELECT R.ID_CTAREC, R.DOCUMENTO, R.HISTORICO, R.VLR_CTAREC, R.ID_CLIENTE, TRIM(C.NOME) AS CLIENTE, ${o.bxRec()} AS BAIXADO
        FROM TB_CONTA_RECEBER R LEFT JOIN TB_CLIENTE C ON C.ID_CLIENTE = R.ID_CLIENTE
        WHERE R.ID_CTAREC = ?`, [idCtarec]);
      if (!rows.length) throw new Error('Conta a receber não encontrada.');
      const r = rows[0];
      const saldo = r2(num(r.VLR_CTAREC) - num(r.BAIXADO));
      if (saldo <= 0.004) throw new Error('Esta conta já está recebida.');
      // Valor do título que esta baixa quita (sem juros e desconto).
      const principal = r2(body?.principal != null ? body.principal : saldo);
      if (!(principal > 0)) throw new Error('Informe o valor a receber.');
      if (principal > saldo + 0.004) throw new Error(`O valor passa do saldo da conta (${brl(saldo)}).`);
      if (desconto > principal) throw new Error('O desconto passa do valor recebido.');
      const recebido = r2(principal - desconto + juros);
      const total = principal >= saldo - 0.004;
      const t = fb.agora();
      const doc = String(r.DOCUMENTO || '').trim();
      const cliente = String(r.CLIENTE || '').trim();
      const idBaixa = await fb.gen(tx, 'GEN_TB_CTAREC_BAIXA_ID');
      await query(tx, `
        INSERT INTO TB_CTAREC_BAIXA (ID_BAIXA, ID_CTAREC, DT_BAIXA, HR_BAIXA, VLR_RECEB, VLR_DESC, VLR_JURO, VLR_ACRESC,
          TIP_RECBTO, VLR_RENEG, ID_CTAPLA, ID_CONTA)
        VALUES (?, ?, ?, ?, ?, ?, ?, 0, ?, 0, ?, ?)`, [
        idBaixa, idCtarec, data, t.horaMin, recebido, desconto, juros, total ? 'T' : 'P', destino.ctapla, destino.conta?.id || null,
      ]);
      const hist = txt(`Receb doc.${doc}-${String(r.HISTORICO || '').trim()}`, 60);
      const movReceber = await fb.lancar(tx, { data, hora: t.horaMin, historico: hist, tipo: 'C', valor: principal, ctapla: plano.receber });
      if (desconto > 0) await fb.lancar(tx, { data, hora: t.horaMin, historico: hist, tipo: 'D', valor: desconto, ctapla: plano.descontos });
      if (juros > 0) await fb.lancar(tx, { data, hora: t.horaMin, historico: hist, tipo: 'C', valor: juros, ctapla: plano.juros });
      const histDestino = txt(`Rec. Contas - ${doc} - ${cliente}`, 100);
      const movDestino = await fb.lancar(tx, { data, hora: t.hora, historico: histDestino, tipo: 'D', valor: recebido, ctapla: destino.ctapla });
      await query(tx, 'INSERT INTO TB_CTAREC_BAIXA_MOVTO (ID_MOVTO, ID_BAIXA) VALUES (?, ?)', [movReceber, idBaixa]);
      if (destino.tipo === 'banco' && recebido > 0) {
        const idMov = await fb.movimentoBanco(tx, {
          idConta: destino.conta.id, historico: histDestino, valor: recebido, ctaDest: plano.receber, tipoLacto: 'R', data,
        });
        await fb.ligarBancoDiario(tx, idMov, movDestino);
      }
      await fb.auditar(tx, usuario?.id, `Conta recebida: ${doc} - ${brl(recebido)} - Cliente ${num(r.ID_CLIENTE)}`);
      return { id_baixa: idBaixa, recebido, total };
    });
    return out;
  });
}

/** Estorno de recebimento: apaga a baixa e lança o par invertido na mesma conta em que o dinheiro entrou. */
async function estornarRecebimento(idBaixa, usuario) {
  return withDb(async (db) => {
    const plano = await fb.contasPlano(db);
    return withTransaction(db, async (tx) => {
      const rows = await query(tx, `
        SELECT B.ID_BAIXA, B.ID_CTAREC, B.VLR_RECEB, B.VLR_DESC, B.VLR_JURO, B.VLR_ACRESC, B.ID_CTAPLA, B.ID_CONTA,
               R.DOCUMENTO, R.ID_CLIENTE, TRIM(C.NOME) AS CLIENTE
        FROM TB_CTAREC_BAIXA B
        JOIN TB_CONTA_RECEBER R ON R.ID_CTAREC = B.ID_CTAREC
        LEFT JOIN TB_CLIENTE C ON C.ID_CLIENTE = R.ID_CLIENTE
        WHERE B.ID_BAIXA = ?`, [num(idBaixa)]);
      if (!rows.length) throw new Error('Recebimento não encontrado.');
      const b = rows[0];
      const recebido = r2(b.VLR_RECEB);
      const desconto = r2(b.VLR_DESC);
      const juros = r2(num(b.VLR_JURO) + num(b.VLR_ACRESC));
      const principal = r2(recebido - juros + desconto);
      const doc = String(b.DOCUMENTO || '').trim();
      const ctaplaDestino = num(b.ID_CTAPLA) || plano.caixa;
      const t = fb.agora();
      const hist = txt(`Estorno recebimento ${doc}`, 60);
      await query(tx, 'DELETE FROM TB_CTAREC_BAIXA_MOVTO WHERE ID_BAIXA = ?', [num(idBaixa)]);
      await query(tx, 'DELETE FROM TB_CTAREC_BAIXA WHERE ID_BAIXA = ?', [num(idBaixa)]);
      const movDestino = await fb.lancar(tx, { hora: t.hora, historico: hist, tipo: 'C', valor: recebido, ctapla: ctaplaDestino });
      await fb.lancar(tx, { hora: t.hora, historico: hist, tipo: 'D', valor: principal, ctapla: plano.receber });
      if (juros > 0) await fb.lancar(tx, { hora: t.hora, historico: txt(`Estorno rec juros ${doc}`, 60), tipo: 'D', valor: juros, ctapla: plano.juros });
      if (desconto > 0) await fb.lancar(tx, { hora: t.hora, historico: txt(`Estorno rec desconto ${doc}`, 60), tipo: 'C', valor: desconto, ctapla: plano.descontos });
      const conta = num(b.ID_CONTA) ? await fb.contaBanco(tx, b.ID_CONTA) : await fb.contaBancoPorPlano(tx, ctaplaDestino);
      if (conta && recebido > 0) {
        const idMov = await fb.movimentoBanco(tx, {
          idConta: conta.id, historico: hist, valor: -recebido, ctaDest: plano.receber, tipoLacto: 'P',
        });
        await fb.ligarBancoDiario(tx, idMov, movDestino);
      }
      await fb.auditar(tx, usuario?.id, `Conta receber estornada: ${doc} - ${brl(recebido)} - Cliente ${num(b.ID_CLIENTE)}`);
      return { id_ctarec: num(b.ID_CTAREC) };
    });
  });
}

/* ------------------------------------------------------------------ */
/* Contas a pagar                                                      */
/* ------------------------------------------------------------------ */


function mapPagar(r, hoje) {
  const valor = r2(r.VLR_CTAPAG);
  const baixado = r2(r.BAIXADO);
  const vencto = dataIso(r.DT_VENCTO);
  return {
    id: num(r.ID_CTAPAG),
    documento: String(r.DOCUMENTO || '').trim(),
    historico: String(r.HISTORICO || '').trim(),
    emissao: dataIso(r.DT_EMISSAO),
    vencimento: vencto,
    valor,
    baixado,
    pago: r2(r.PAGO),
    saldo: r2(Math.max(0, valor - baixado)),
    ultima_baixa: dataIso(r.ULT_BAIXA),
    id_fornecedor: num(r.ID_FORNEC),
    fornecedor: String(r.FORNECEDOR || '').trim() || `Fornecedor ${num(r.ID_FORNEC)}`,
    conta_despesa: String(r.DESPESA || '').trim(),
    situacao: situacaoTitulo(valor, baixado, vencto, hoje),
    atraso: vencto && vencto < hoje && valor - baixado > 0.004
      ? Math.round((Date.parse(`${hoje}T12:00:00Z`) - Date.parse(`${vencto}T12:00:00Z`)) / 86400000) : 0,
  };
}

async function listarPagar(filtros = {}) {
  return withDb(async (db) => {
    const o = await fb.origemTitulos(db);
    exigirTabelas('TB_CONTA_PAGAR', 'TB_CTAPAG_BAIXA');
    const hoje = isoHoje();
    const situacao = String(filtros.situacao || 'abertos');
    const campo = filtros.campo === 'emissao' ? 'P.DT_EMISSAO' : 'P.DT_VENCTO';
    const { de, ate } = periodo(filtros, situacao === 'abertos' ? 3650 : 30, situacao === 'abertos' ? 3650 : 30);
    const where = [`${campo} >= ? AND ${campo} <= ?`];
    const params = [de, ate];
    if (o.filtroPag()) where.push(o.filtroPag());
    const q = txt(filtros.q, 60).toUpperCase();
    if (q) {
      where.push('(UPPER(P.DOCUMENTO) CONTAINING ? OR UPPER(COALESCE(P.HISTORICO, \'\')) CONTAINING ? OR UPPER(COALESCE(F.NOME, \'\')) CONTAINING ?)');
      params.push(q, q, q);
    }
    if (situacao === 'abertos' || situacao === 'vencidos') where.push(`P.VLR_CTAPAG - ${o.bxPag()} > 0.004`);
    if (situacao === 'vencidos') {
      where.push('P.DT_VENCTO < ?');
      params.push(hoje);
    }
    if (situacao === 'pagos') where.push(`P.VLR_CTAPAG - ${o.bxPag()} <= 0.004`);
    const rows = await query(db, `
      SELECT FIRST 1500 P.ID_CTAPAG, P.DOCUMENTO, P.HISTORICO, P.DT_EMISSAO, P.DT_VENCTO, P.VLR_CTAPAG, P.ID_FORNEC,
             TRIM(F.NOME) AS FORNECEDOR, TRIM(PL.DESCRICAO) AS DESPESA,
             ${o.bxPag()} AS BAIXADO,
             (SELECT COALESCE(SUM(B.VLR_PAGO), 0) FROM TB_CTAPAG_BAIXA B WHERE B.ID_CTAPAG = P.ID_CTAPAG) AS PAGO,
             (SELECT MAX(B.DT_BAIXA) FROM TB_CTAPAG_BAIXA B WHERE B.ID_CTAPAG = P.ID_CTAPAG) AS ULT_BAIXA
      FROM TB_CONTA_PAGAR P
      LEFT JOIN TB_FORNECEDOR F ON F.ID_FORNEC = P.ID_FORNEC
      LEFT JOIN TB_PLANO_CONTAS PL ON PL.ID_CTAPLA = P.ID_CTAPLA_ORIGEM
      WHERE ${where.join(' AND ')}
      ORDER BY P.DT_VENCTO, P.ID_CTAPAG`, params);
    const titulos = rows.map((r) => mapPagar(r, hoje));
    const resumo = { aberto: 0, vencido: 0, pago: 0, quantidade: titulos.length };
    for (const t of titulos) {
      if (t.situacao === 'vencido') resumo.vencido = r2(resumo.vencido + t.saldo);
      if (t.situacao !== 'pago') resumo.aberto = r2(resumo.aberto + t.saldo);
      resumo.pago = r2(resumo.pago + t.pago);
    }
    return { titulos, resumo, de, ate };
  });
}

async function detalhePagar(id) {
  return withDb(async (db) => {
    const o = await fb.origemTitulos(db);
    const hoje = isoHoje();
    const rows = await query(db, `
      SELECT P.ID_CTAPAG, P.DOCUMENTO, P.HISTORICO, P.DT_EMISSAO, P.DT_VENCTO, P.VLR_CTAPAG, P.ID_FORNEC,
             TRIM(F.NOME) AS FORNECEDOR, TRIM(PL.DESCRICAO) AS DESPESA, ${o.bxPag()} AS BAIXADO,
             (SELECT COALESCE(SUM(B.VLR_PAGO), 0) FROM TB_CTAPAG_BAIXA B WHERE B.ID_CTAPAG = P.ID_CTAPAG) AS PAGO,
             (SELECT MAX(B.DT_BAIXA) FROM TB_CTAPAG_BAIXA B WHERE B.ID_CTAPAG = P.ID_CTAPAG) AS ULT_BAIXA
      FROM TB_CONTA_PAGAR P
      LEFT JOIN TB_FORNECEDOR F ON F.ID_FORNEC = P.ID_FORNEC
      LEFT JOIN TB_PLANO_CONTAS PL ON PL.ID_CTAPLA = P.ID_CTAPLA_ORIGEM
      WHERE P.ID_CTAPAG = ?`, [num(id)]);
    if (!rows.length) throw new Error('Conta a pagar não encontrada.');
    const titulo = mapPagar(rows[0], hoje);
    const baixas = await query(db, `
      SELECT B.ID_BAIXA, B.DT_BAIXA, B.VLR_PAGO, B.VLR_DESC, B.VLR_ACRESC, B.TIP_PAGTO, TRIM(PL.DESCRICAO) AS ORIGEM
      FROM TB_CTAPAG_BAIXA B LEFT JOIN TB_PLANO_CONTAS PL ON PL.ID_CTAPLA = B.ID_CTAPLA
      WHERE B.ID_CTAPAG = ? ORDER BY B.ID_BAIXA`, [titulo.id]);
    titulo.baixas = baixas.map((b) => ({
      id: num(b.ID_BAIXA),
      data: dataIso(b.DT_BAIXA),
      valor: r2(b.VLR_PAGO),
      desconto: r2(b.VLR_DESC),
      juros: r2(b.VLR_ACRESC),
      tipo: String(b.TIP_PAGTO || '').trim() === 'P' ? 'Parcial' : 'Total',
      origem: String(b.ORIGEM || '').trim(),
    }));
    return { titulo };
  });
}

/** Nova conta a pagar: uma linha por parcela (DOC, DOC-01, DOC-02...) e o par D despesa / C fornecedores em cada uma. */
async function novoPagar(body, usuario) {
  const valor = r2(body?.valor);
  if (!(valor > 0)) throw new Error('Informe o valor.');
  const idFornec = num(body?.id_fornecedor);
  if (!idFornec) throw new Error('Escolha o fornecedor.');
  const idDespesa = num(body?.id_ctapla);
  if (!idDespesa) throw new Error('Escolha a conta de despesa.');
  const parcelas = Math.max(1, Math.min(120, Math.trunc(num(body?.parcelas) || 1)));
  const intervalo = Math.max(1, Math.trunc(num(body?.intervalo) || 30));
  const primeiro = dataInformada(body?.vencimento, somarDias(isoHoje(), 30));
  const historico = txt(body?.historico, 100) || 'Conta lançada pelo Gestor';
  const valorParcela = body?.valor_por_parcela ? valor : null;
  return withDb(async (db) => {
    exigirTabelas('TB_CONTA_PAGAR', 'TB_CTAPAG_MOVTO');
    const plano = await fb.contasPlano(db);
    const forn = await query(db, 'SELECT TRIM(NOME) AS NOME FROM TB_FORNECEDOR WHERE ID_FORNEC = ?', [idFornec]);
    if (!forn.length) throw new Error('Fornecedor não encontrado.');
    const nomeForn = String(forn[0].NOME || '').trim();
    const ids = await withTransaction(db, async (tx) => {
      const t = fb.agora();
      const out = [];
      let resto = valor;
      for (let i = 0; i < parcelas; i += 1) {
        let v;
        if (valorParcela) v = valorParcela;
        else {
          v = i === parcelas - 1 ? r2(resto) : r2(valor / parcelas);
          resto = r2(resto - v);
        }
        const id = await fb.gen(tx, 'GEN_TB_CTAPAG_ID');
        const base = txt(body?.documento, 20) || String(id);
        const doc = i === 0 ? base : `${base}-${String(i).padStart(2, '0')}`;
        await query(tx, `
          INSERT INTO TB_CONTA_PAGAR (ID_CTAPAG, DOCUMENTO, HISTORICO, DT_EMISSAO, DT_VENCTO, VLR_CTAPAG, TIP_CTAPAG,
            ID_PORTADOR, ID_FORNEC, ID_CTAPLA_ORIGEM, ID_CONTA, CTA_MANUAL)
          VALUES (?, ?, ?, ?, ?, ?, 'D', ?, ?, ?, ?, 'S')`, [
          id, doc.slice(0, 25), historico, t.data, somarDias(primeiro, i * intervalo), v,
          num(body?.id_portador) || 1, idFornec, idDespesa, num(body?.id_conta) || null,
        ]);
        const d = await fb.lancar(tx, { hora: t.horaMin, historico: txt(`${historico} doc.${doc}`, 60), tipo: 'D', valor: v, ctapla: idDespesa });
        const c = await fb.lancar(tx, { hora: t.horaMin, historico: txt(`doc.${doc}-${nomeForn}`, 60), tipo: 'C', valor: v, ctapla: plano.fornecedores });
        await query(tx, 'INSERT INTO TB_CTAPAG_MOVTO (ID_MOVTO, ID_CTAPAG) VALUES (?, ?)', [d, id]);
        await query(tx, 'INSERT INTO TB_CTAPAG_MOVTO (ID_MOVTO, ID_CTAPAG) VALUES (?, ?)', [c, id]);
        out.push(id);
      }
      await fb.auditar(tx, usuario?.id, `Conta a pagar incluída pelo Gestor: ${txt(body?.documento, 20) || out[0]} - ${brl(valorParcela ? valor * parcelas : valor)} - Fornecedor ${idFornec}`);
      return out;
    });
    return { ids };
  });
}

/** Paga um título. origem = { tipo: 'caixa' } ou { tipo: 'banco', id_conta }. */
async function pagar(id, body, usuario) {
  const idCtapag = num(id);
  const desconto = r2(body?.desconto);
  const juros = r2(body?.juros);
  const data = dataInformada(body?.data, isoHoje());
  if (desconto < 0 || juros < 0) throw new Error('Desconto e juros não podem ser negativos.');
  return withDb(async (db) => {
    const o = await fb.origemTitulos(db);
    exigirTabelas('TB_CTAPAG_BAIXA', 'TB_CTAPAG_BAIXA_MOVTO');
    const plano = await fb.contasPlano(db);
    const origem = await fb.resolverDestino(db, body?.origem);
    return withTransaction(db, async (tx) => {
      const rows = await query(tx, `
        SELECT P.ID_CTAPAG, P.DOCUMENTO, P.HISTORICO, P.VLR_CTAPAG, P.ID_FORNEC, TRIM(F.NOME) AS FORNECEDOR, ${o.bxPag()} AS BAIXADO
        FROM TB_CONTA_PAGAR P LEFT JOIN TB_FORNECEDOR F ON F.ID_FORNEC = P.ID_FORNEC
        WHERE P.ID_CTAPAG = ?`, [idCtapag]);
      if (!rows.length) throw new Error('Conta a pagar não encontrada.');
      const p = rows[0];
      const saldo = r2(num(p.VLR_CTAPAG) - num(p.BAIXADO));
      if (saldo <= 0.004) throw new Error('Esta conta já está paga.');
      const principal = r2(body?.principal != null ? body.principal : saldo);
      if (!(principal > 0)) throw new Error('Informe o valor a pagar.');
      if (principal > saldo + 0.004) throw new Error(`O valor passa do saldo da conta (${brl(saldo)}).`);
      if (desconto > principal) throw new Error('O desconto passa do valor pago.');
      const pago = r2(principal - desconto + juros);
      const total = principal >= saldo - 0.004;
      const t = fb.agora();
      const doc = String(p.DOCUMENTO || '').trim();
      const fornecedor = String(p.FORNECEDOR || '').trim();
      const idBaixa = await fb.gen(tx, 'GEN_TB_CTAPAG_BAIXA_ID');
      await query(tx, `
        INSERT INTO TB_CTAPAG_BAIXA (ID_BAIXA, ID_CTAPAG, DT_BAIXA, HR_BAIXA, VLR_PAGO, VLR_DESC, VLR_ACRESC, TIP_PAGTO, ID_CTAPLA)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`, [
        idBaixa, idCtapag, data, t.horaMin, pago, desconto, juros, total ? 'T' : 'P', origem.ctapla,
      ]);
      const hist = txt(`Pgto doc.${doc}-${String(p.HISTORICO || '').trim()}`, 60);
      const movForn = await fb.lancar(tx, { data, hora: t.horaMin, historico: hist, tipo: 'D', valor: principal, ctapla: plano.fornecedores });
      if (juros > 0) await fb.lancar(tx, { data, hora: t.horaMin, historico: hist, tipo: 'D', valor: juros, ctapla: plano.jurosPagos });
      if (desconto > 0) await fb.lancar(tx, { data, hora: t.horaMin, historico: hist, tipo: 'C', valor: desconto, ctapla: plano.outrasReceitas });
      const histOrigem = txt(`Pagto. Contas ${doc} - ${fornecedor}`, 100);
      const movOrigem = await fb.lancar(tx, { data, hora: t.hora, historico: histOrigem, tipo: 'C', valor: pago, ctapla: origem.ctapla });
      await query(tx, 'INSERT INTO TB_CTAPAG_BAIXA_MOVTO (ID_MOVTO, ID_BAIXA) VALUES (?, ?)', [movForn, idBaixa]);
      if (origem.tipo === 'banco' && pago > 0) {
        const idMov = await fb.movimentoBanco(tx, {
          idConta: origem.conta.id, historico: histOrigem, valor: -pago, ctaDest: plano.fornecedores, tipoLacto: 'P', idPagar: idCtapag, data,
        });
        await fb.ligarBancoDiario(tx, idMov, movOrigem);
      }
      await fb.auditar(tx, usuario?.id, `Conta paga: ${doc} - ${brl(pago)} - Fornecedor ${num(p.ID_FORNEC)} - ${fornecedor}`);
      return { id_baixa: idBaixa, pago, total };
    });
  });
}

/** Estorno de pagamento. credito = true grava crédito para o fornecedor (TB_CRED_FORNEC), como a opção do Clipp. */
async function estornarPagamento(idBaixa, body, usuario) {
  return withDb(async (db) => {
    const plano = await fb.contasPlano(db);
    return withTransaction(db, async (tx) => {
      const rows = await query(tx, `
        SELECT B.ID_BAIXA, B.ID_CTAPAG, B.VLR_PAGO, B.VLR_DESC, B.VLR_ACRESC, B.ID_CTAPLA, P.DOCUMENTO, P.ID_FORNEC
        FROM TB_CTAPAG_BAIXA B JOIN TB_CONTA_PAGAR P ON P.ID_CTAPAG = B.ID_CTAPAG
        WHERE B.ID_BAIXA = ?`, [num(idBaixa)]);
      if (!rows.length) throw new Error('Pagamento não encontrado.');
      const b = rows[0];
      const pago = r2(b.VLR_PAGO);
      const desconto = r2(b.VLR_DESC);
      const juros = r2(b.VLR_ACRESC);
      const principal = r2(pago - juros + desconto);
      const doc = String(b.DOCUMENTO || '').trim();
      const ctaplaOrigem = num(b.ID_CTAPLA) || plano.caixa;
      const t = fb.agora();
      const hist = txt(`Estorno pagamento ${doc}`, 60);
      await query(tx, 'DELETE FROM TB_CTAPAG_BAIXA_MOVTO WHERE ID_BAIXA = ?', [num(idBaixa)]);
      await query(tx, 'DELETE FROM TB_CTAPAG_BAIXA WHERE ID_BAIXA = ?', [num(idBaixa)]);
      const movOrigem = await fb.lancar(tx, { hora: t.hora, historico: hist, tipo: 'D', valor: pago, ctapla: ctaplaOrigem });
      await fb.lancar(tx, { hora: t.hora, historico: hist, tipo: 'C', valor: principal, ctapla: plano.fornecedores });
      if (juros > 0) await fb.lancar(tx, { hora: t.hora, historico: txt(`Estorno pgto juros ${doc}`, 60), tipo: 'C', valor: juros, ctapla: plano.jurosPagos });
      if (desconto > 0) await fb.lancar(tx, { hora: t.hora, historico: txt(`Estorno pgto desconto ${doc}`, 60), tipo: 'D', valor: desconto, ctapla: plano.outrasReceitas });
      const conta = await fb.contaBancoPorPlano(tx, ctaplaOrigem);
      if (conta && pago > 0) {
        const idMov = await fb.movimentoBanco(tx, {
          idConta: conta.id, historico: hist, valor: pago, ctaDest: plano.fornecedores, tipoLacto: 'R', idPagar: num(b.ID_CTAPAG),
        });
        await fb.ligarBancoDiario(tx, idMov, movOrigem);
      }
      if (body?.credito && hasTable('TB_CRED_FORNEC')) {
        await query(tx, `
          INSERT INTO TB_CRED_FORNEC (ID_CRED_FORNEC, ID_FORNECEDOR, VLR_CREDITO, VLR_DEBITO, DATA, OBS, ID_CTAPAG)
          VALUES (0, ?, ?, 0, ?, ?, ?)`, [num(b.ID_FORNEC), pago, `${t.data} ${t.hora}`, txt(`Estorno de crédito fornecedor doc: ${doc}`, 200), num(b.ID_CTAPAG)]);
      }
      await fb.auditar(tx, usuario?.id, `Conta pagar estornada: ${doc} - ${brl(pago)} - Fornecedor ${num(b.ID_FORNEC)}`);
      return { id_ctapag: num(b.ID_CTAPAG) };
    });
  });
}

/* ------------------------------------------------------------------ */
/* Caixa diário                                                        */
/* ------------------------------------------------------------------ */

/** Lançamentos de uma conta do plano (padrão: Caixa Geral) no período, com saldo anterior e saldo corrido. */
async function caixaDiario(filtros = {}) {
  return withDb(async (db) => {
    exigirTabelas('TB_MOVDIARIO');
    const plano = await fb.contasPlano(db);
    const hoje = isoHoje();
    const de = dataInformada(filtros.de, hoje);
    const ate = dataInformada(filtros.ate, de);
    const conta = num(filtros.id_ctapla) || plano.caixa;
    const ant = await query(db, `
      SELECT COALESCE(SUM(IIF(TIP_MOVTO = 'D', VLR_MOVTO, -VLR_MOVTO)), 0) AS S
      FROM TB_MOVDIARIO WHERE ID_CTAPLA = ? AND DT_MOVTO < ?`, [conta, de]);
    const rows = await query(db, `
      SELECT M.ID_MOVTO, M.DT_MOVTO, M.HR_MOVTO, TRIM(M.HISTORICO) AS HISTORICO, M.TIP_MOVTO, M.VLR_MOVTO, M.ID_MOVTO_VINC,
             (SELECT FIRST 1 TRIM(P2.DESCRICAO) FROM TB_MOVDIARIO M2 JOIN TB_PLANO_CONTAS P2 ON P2.ID_CTAPLA = M2.ID_CTAPLA
               WHERE M2.ID_MOVTO = M.ID_MOVTO_VINC) AS CONTRA
      FROM TB_MOVDIARIO M
      WHERE M.ID_CTAPLA = ? AND M.DT_MOVTO BETWEEN ? AND ?
      ORDER BY M.DT_MOVTO, M.HR_MOVTO, M.ID_MOVTO`, [conta, de, ate]);
    let saldo = r2(ant[0]?.S);
    const saldoAnterior = saldo;
    let entradas = 0;
    let saidas = 0;
    const lancamentos = rows.map((r) => {
      const v = r2(r.VLR_MOVTO);
      const entrada = String(r.TIP_MOVTO).trim() === 'D';
      saldo = r2(saldo + (entrada ? v : -v));
      if (entrada) entradas = r2(entradas + v);
      else saidas = r2(saidas + v);
      const hora = r.HR_MOVTO instanceof Date ? `${String(r.HR_MOVTO.getHours()).padStart(2, '0')}:${String(r.HR_MOVTO.getMinutes()).padStart(2, '0')}` : String(r.HR_MOVTO || '').slice(0, 5);
      const hist = String(r.HISTORICO || '');
      return {
        id: num(r.ID_MOVTO),
        data: dataIso(r.DT_MOVTO),
        hora,
        historico: hist,
        entrada: entrada ? v : 0,
        saida: entrada ? 0 : v,
        saldo,
        contra: String(r.CONTRA || '').trim(),
        manual: num(r.ID_MOVTO_VINC) > 0 && !/^Estorno/i.test(hist),
      };
    });
    // Vendas em dinheiro dos caixas do PDV ainda abertos: só entram no caixa diário no fechamento.
    let pendentePdv = 0;
    let caixasAbertos = [];
    if (hasTable('TB_PDV_MOV') && hasTable('TB_PDV_VENDA') && hasTable('TB_NFVENDA_FMAPAGTO_NFCE')) {
      const abertos = await query(db, `
        SELECT M.ID_PDV_MOV, M.ID_PDV, M.DT_HR_ABERTURA,
               (SELECT COALESCE(SUM(F.VLR_PAGTO), 0) FROM TB_PDV_VENDA PV
                  JOIN TB_NFVENDA N ON N.ID_NFVENDA = PV.ID_NFVENDA AND N.STATUS <> 'C'
                  JOIN TB_NFVENDA_FMAPAGTO_NFCE F ON F.ID_NFVENDA = N.ID_NFVENDA AND TRIM(F.MEIO_PAGTO) = '01'
                WHERE PV.ID_PDV_MOV = M.ID_PDV_MOV) AS DINHEIRO
        FROM TB_PDV_MOV M WHERE M.DT_HR_FECHAMENTO IS NULL ORDER BY M.ID_PDV_MOV`);
      caixasAbertos = abertos.map((a) => ({
        id: num(a.ID_PDV_MOV), pdv: num(a.ID_PDV), abertura: a.DT_HR_ABERTURA, dinheiro: r2(a.DINHEIRO),
      }));
      pendentePdv = r2(caixasAbertos.reduce((s, a) => s + a.dinheiro, 0));
    }
    return {
      de, ate, conta, saldo_anterior: saldoAnterior, entradas, saidas, saldo, lancamentos,
      pendente_pdv: pendentePdv, caixas_abertos: caixasAbertos,
    };
  });
}

/** Entrada ou saída de caixa: par entre o Caixa Geral e a conta escolhida, ligados entre si. */
async function lancamentoCaixa(body, usuario) {
  const valor = r2(body?.valor);
  if (!(valor > 0)) throw new Error('Informe o valor.');
  const contra = num(body?.id_ctapla);
  if (!contra) throw new Error('Escolha a conta do plano.');
  const historico = txt(body?.historico, 60);
  if (!historico) throw new Error('Informe o histórico.');
  const entrada = body?.tipo !== 'saida';
  const data = dataInformada(body?.data, isoHoje());
  return withDb(async (db) => {
    const plano = await fb.contasPlano(db);
    const caixa = num(body?.id_caixa) || plano.caixa;
    if (contra === caixa) throw new Error('A conta escolhida é o próprio caixa.');
    return withTransaction(db, async (tx) => {
      const t = fb.agora();
      const p = await fb.par(tx, {
        historico, data, hora: t.horaMin, valor, vincular: true,
        debito: entrada ? caixa : contra,
        credito: entrada ? contra : caixa,
      });
      await fb.auditar(tx, usuario?.id, `${entrada ? 'Entrada' : 'Saída'} de caixa: ${historico} - ${brl(valor)}`);
      return { ids: [p.d, p.c] };
    });
  });
}

/** Estorno de lançamento manual do caixa: par invertido "Estorno-dd/mm/aaaa-<histórico>", sem vínculo, como o Clipp. */
async function estornarLancamento(idMovto, usuario) {
  return withDb(async (db) => withTransaction(db, async (tx) => {
    const rows = await query(tx, `
      SELECT M.ID_MOVTO, M.DT_MOVTO, TRIM(M.HISTORICO) AS HISTORICO, M.TIP_MOVTO, M.VLR_MOVTO, M.ID_CTAPLA, M.ID_MOVTO_VINC
      FROM TB_MOVDIARIO M WHERE M.ID_MOVTO = ?`, [num(idMovto)]);
    if (!rows.length) throw new Error('Lançamento não encontrado.');
    const a = rows[0];
    if (!num(a.ID_MOVTO_VINC)) throw new Error('Só os lançamentos manuais do caixa podem ser estornados aqui. Os de vendas e contas são estornados pela própria conta.');
    const vinc = await query(tx, 'SELECT ID_MOVTO, TIP_MOVTO, VLR_MOVTO, ID_CTAPLA FROM TB_MOVDIARIO WHERE ID_MOVTO = ?', [num(a.ID_MOVTO_VINC)]);
    if (!vinc.length) throw new Error('A outra ponta do lançamento não foi encontrada.');
    const banco = await query(tx, 'SELECT FIRST 1 1 AS X FROM TB_BANCO_CTA WHERE ID_CTAPLA IN (?, ?)', [num(a.ID_CTAPLA), num(vinc[0].ID_CTAPLA)]);
    if (banco.length) throw new Error('Este lançamento movimentou uma conta bancária. Faça a transferência de volta pela tela de Bancos.');
    const ja = await query(tx, `SELECT FIRST 1 1 AS X FROM TB_MOVDIARIO WHERE HISTORICO STARTING WITH 'Estorno-' AND HISTORICO CONTAINING ? AND VLR_MOVTO = ? AND ID_CTAPLA = ?`, [
      String(a.HISTORICO || '').slice(0, 30), r2(a.VLR_MOVTO), num(a.ID_CTAPLA)]);
    if (ja.length) throw new Error('Este lançamento já foi estornado.');
    const dt = dataIso(a.DT_MOVTO) || isoHoje();
    const hist = txt(`Estorno-${dt.slice(8, 10)}/${dt.slice(5, 7)}/${dt.slice(0, 4)}-${a.HISTORICO}`, 60);
    const t = fb.agora();
    for (const m of [a, vinc[0]]) {
      await fb.lancar(tx, {
        hora: t.horaMin, historico: hist, tipo: String(m.TIP_MOVTO).trim() === 'D' ? 'C' : 'D', valor: m.VLR_MOVTO, ctapla: m.ID_CTAPLA,
      });
    }
    await fb.auditar(tx, usuario?.id, `Lançamento de caixa estornado: ${a.HISTORICO} - ${brl(a.VLR_MOVTO)}`);
    return { ok: true };
  }));
}

/* ------------------------------------------------------------------ */
/* Bancos                                                              */
/* ------------------------------------------------------------------ */

async function bancos() {
  return withDb(async (db) => ({ contas: await lerContasBanco(db) }));
}

async function extratoBanco(idConta, filtros = {}) {
  return withDb(async (db) => {
    exigirTabelas('TB_BANCO_CTA_MOVTO');
    const conta = await fb.contaBanco(db, idConta);
    const hoje = isoHoje();
    const de = dataInformada(filtros.de, somarDias(hoje, -30));
    const ate = dataInformada(filtros.ate, hoje);
    const ant = await query(db, 'SELECT COALESCE(SUM(VALOR), 0) AS S FROM TB_BANCO_CTA_MOVTO WHERE ID_CONTA = ? AND DT_MOVTO < ?', [conta.id, de]);
    const rows = await query(db, `
      SELECT M.ID_MOVBCO, M.DT_MOVTO, TRIM(M.HISTORICO) AS HISTORICO, M.VALOR, TRIM(M.TIPO_LACTO) AS TIPO, M.ID_CTA_DEST,
             TRIM(P.DESCRICAO) AS CONTRA, M.DT_CONCILIA
      FROM TB_BANCO_CTA_MOVTO M LEFT JOIN TB_PLANO_CONTAS P ON P.ID_CTAPLA = M.ID_CTA_DEST
      WHERE M.ID_CONTA = ? AND M.DT_MOVTO BETWEEN ? AND ?
      ORDER BY M.DT_MOVTO, M.ID_MOVBCO`, [conta.id, de, ate]);
    let saldo = r2(ant[0]?.S);
    const saldoAnterior = saldo;
    const TIPOS = { R: 'Recebimento', P: 'Pagamento', T: 'Transferência', D: 'Depósito', S: 'Saque', E: 'Estorno' };
    const movimentos = rows.map((r) => {
      const v = r2(r.VALOR);
      saldo = r2(saldo + v);
      return {
        id: num(r.ID_MOVBCO), data: dataIso(r.DT_MOVTO), historico: String(r.HISTORICO || ''), valor: v, saldo,
        tipo: TIPOS[String(r.TIPO || '')] || String(r.TIPO || ''), contra: String(r.CONTRA || '').trim(), conciliado: !!r.DT_CONCILIA,
      };
    });
    return { conta, de, ate, saldo_anterior: saldoAnterior, saldo, movimentos };
  });
}

/* ------------------------------------------------------------------ */
/* Conciliação bancária pelo OFX                                       */
/* ------------------------------------------------------------------ */

/**
 * Lê o OFX e mostra lado a lado com o movimento da conta no sistema, já com os pares sugeridos
 * (mesmo valor, data até 5 dias). Nada é gravado aqui.
 */
async function conciliacaoPrevia(idConta, body) {
  const ofx = require('./ofx');
  const extrato = ofx.lerOfx(body?.texto);
  if (!extrato.lancamentos.length) throw new Error('O extrato não tem lançamentos.');
  return withDb(async (db) => {
    exigirTabelas('TB_BANCO_CTA_MOVTO');
    const conta = await fb.contaBanco(db, idConta);
    const de = somarDias(extrato.de, -5);
    const ate = somarDias(extrato.ate, 5);
    const rows = await query(db, `
      SELECT M.ID_MOVBCO, M.DT_MOVTO, TRIM(M.HISTORICO) AS HISTORICO, M.VALOR, TRIM(M.TIPO_LACTO) AS TIPO, M.DT_CONCILIA,
             TRIM(P.DESCRICAO) AS CONTRA
      FROM TB_BANCO_CTA_MOVTO M LEFT JOIN TB_PLANO_CONTAS P ON P.ID_CTAPLA = M.ID_CTA_DEST
      WHERE M.ID_CONTA = ? AND M.DT_MOVTO >= ? AND M.DT_MOVTO <= ?
      ORDER BY M.DT_MOVTO, M.ID_MOVBCO`, [conta.id, de, ate]);
    const sistema = rows.map((r) => ({
      id: num(r.ID_MOVBCO), data: dataIso(r.DT_MOVTO), historico: String(r.HISTORICO || ''), valor: r2(r.VALOR),
      contra: String(r.CONTRA || ''), conciliado: !!r.DT_CONCILIA, conciliado_em: fb.dataSql(r.DT_CONCILIA),
    }));
    const pares = ofx.sugerirPares(extrato.lancamentos, sistema);
    const somaExtrato = r2(extrato.lancamentos.reduce((t, l) => t + l.valor, 0));
    const somaSistema = r2(sistema.filter((m) => m.data >= extrato.de && m.data <= extrato.ate).reduce((t, m) => t + m.valor, 0));
    return { conta, extrato, sistema, pares, soma_extrato: somaExtrato, soma_sistema: somaSistema };
  });
}

/**
 * Grava a conciliação: marca DT_CONCILIA nos movimentos conferidos (com a data em que o banco lançou),
 * acerta a conta (DT_ULTCONC = fim do extrato, SD_BANCO = saldo do extrato). Daí para trás nada mais entra.
 * As triggers do Clipp não mexem no saldo por causa do DT_CONCILIA (estudo de ATUAL_TB_BANCO_CTA_MOVTO).
 */
async function conciliar(idConta, body, usuario) {
  const pares = (Array.isArray(body?.pares) ? body.pares : [])
    .map((p) => ({ id: num(p.id_movbco), data: dataInformada(p.data, null) }))
    .filter((p) => p.id && p.data);
  const ate = dataInformada(body?.ate, null);
  if (!ate) throw new Error('Informe até que dia o extrato foi conferido.');
  if (!pares.length) throw new Error('Nenhum par conferido para conciliar.');
  return withDb(async (db) => {
    const conta = await fb.contaBanco(db, idConta);
    if (!conta.ativa) throw new Error(`A conta ${conta.descricao} está inativa.`);
    return withTransaction(db, async (tx) => {
      const ids = pares.map((p) => p.id);
      const rows = await query(tx, `SELECT ID_MOVBCO, ID_CONTA, DT_CONCILIA FROM TB_BANCO_CTA_MOVTO WHERE ID_MOVBCO IN (${ids.map(() => '?').join(',')})`, ids);
      if (rows.length !== ids.length || rows.some((r) => num(r.ID_CONTA) !== conta.id)) throw new Error('Há movimento que não é desta conta.');
      if (rows.some((r) => r.DT_CONCILIA)) throw new Error('Há movimento que já estava conciliado. Leia o extrato de novo.');
      for (const p of pares) {
        await query(tx, 'UPDATE TB_BANCO_CTA_MOVTO SET DT_CONCILIA = ? WHERE ID_MOVBCO = ?', [p.data, p.id]);
      }
      const novaData = conta.ultima_conciliacao && conta.ultima_conciliacao > ate ? conta.ultima_conciliacao : ate;
      const saldo = body?.saldo_banco != null && body.saldo_banco !== '' ? r2(body.saldo_banco) : null;
      await query(tx, `UPDATE TB_BANCO_CTA SET DT_ULTCONC = ?${saldo != null ? ', SD_BANCO = ?' : ''} WHERE ID_CONTA = ?`,
        saldo != null ? [novaData, saldo, conta.id] : [novaData, conta.id]);
      await fb.auditar(tx, usuario?.id, `Conciliação bancária ${conta.descricao}: ${pares.length} movimento(s) até ${ate}${saldo != null ? ` · saldo do banco ${brl(saldo)}` : ''}`);
      return { conciliados: pares.length, ate: novaData, saldo_banco: saldo };
    });
  });
}

/**
 * Transferência entre caixa e bancos.
 * Banco → banco: dois movimentos T (sai de um, entra no outro) e o par D destino / C origem.
 * Caixa → banco: depósito D no banco e o par D banco / C caixa, ligados.
 * Banco → caixa: saque S no banco e o par D caixa / C banco.
 */
async function transferir(body, usuario) {
  const valor = r2(body?.valor);
  if (!(valor > 0)) throw new Error('Informe o valor.');
  const historico = txt(body?.historico, 60) || 'Transferência';
  const data = dataInformada(body?.data, isoHoje());
  return withDb(async (db) => {
    const origem = await fb.resolverDestino(db, body?.origem);
    const destino = await fb.resolverDestino(db, body?.destino);
    if (origem.ctapla === destino.ctapla) throw new Error('A origem e o destino são a mesma conta.');
    return withTransaction(db, async (tx) => {
      const t = fb.agora();
      const p = await fb.par(tx, {
        historico, data, hora: t.horaMin, valor, debito: destino.ctapla, credito: origem.ctapla, vincular: origem.tipo === 'caixa' || destino.tipo === 'caixa',
      });
      if (origem.tipo === 'banco' && destino.tipo === 'banco') {
        const sai = await fb.movimentoBanco(tx, { idConta: origem.conta.id, historico, valor: -valor, ctaDest: destino.ctapla, tipoLacto: 'T', data });
        const entra = await fb.movimentoBanco(tx, { idConta: destino.conta.id, historico, valor, ctaDest: origem.ctapla, tipoLacto: 'T', data });
        await fb.ligarBancoDiario(tx, sai, p.c);
        await fb.ligarBancoDiario(tx, entra, p.d);
      } else if (destino.tipo === 'banco') {
        await fb.movimentoBanco(tx, { idConta: destino.conta.id, historico, valor, ctaDest: origem.ctapla, tipoLacto: 'D', data });
      } else if (origem.tipo === 'banco') {
        const sai = await fb.movimentoBanco(tx, { idConta: origem.conta.id, historico, valor: -valor, ctaDest: destino.ctapla, tipoLacto: 'S', data });
        await fb.ligarBancoDiario(tx, sai, p.c);
      }
      await fb.auditar(tx, usuario?.id, `Transferência: ${historico} - ${brl(valor)}`);
      return { ok: true };
    });
  });
}

/** Lançamento avulso no banco (tarifa, rendimento, saque para despesa): par entre o banco e a conta do plano escolhida. */
async function lancamentoBanco(idConta, body, usuario) {
  const valor = r2(body?.valor);
  if (!(valor > 0)) throw new Error('Informe o valor.');
  const contra = num(body?.id_ctapla);
  if (!contra) throw new Error('Escolha a conta do plano.');
  const historico = txt(body?.historico, 60);
  if (!historico) throw new Error('Informe o histórico.');
  const entrada = body?.tipo === 'entrada';
  const data = dataInformada(body?.data, isoHoje());
  return withDb(async (db) => {
    const conta = await fb.contaBanco(db, idConta);
    if (contra === conta.ctapla) throw new Error('A conta escolhida é a própria conta bancária.');
    return withTransaction(db, async (tx) => {
      const t = fb.agora();
      const idMov = await fb.movimentoBanco(tx, {
        idConta: conta.id, historico, valor: entrada ? valor : -valor, ctaDest: contra, tipoLacto: entrada ? 'D' : 'S', data,
      });
      const p = await fb.par(tx, {
        historico, data, hora: t.horaMin, valor, debito: entrada ? conta.ctapla : contra, credito: entrada ? contra : conta.ctapla,
      });
      await fb.ligarBancoDiario(tx, idMov, entrada ? p.d : p.c);
      await fb.auditar(tx, usuario?.id, `Movimento bancário (${conta.descricao}): ${historico} - ${brl(valor)}`);
      return { id: idMov };
    });
  });
}

/* ------------------------------------------------------------------ */
/* Resumo                                                              */
/* ------------------------------------------------------------------ */

async function resumo() {
  return withDb(async (db) => {
    const o = await fb.origemTitulos(db);
    const hoje = isoHoje();
    const plano = await fb.contasPlano(db);
    const out = { hoje, receber: {}, pagar: {}, caixa: 0, bancos: [] };
    if (hasTable('TB_CONTA_RECEBER')) {
      const r = await query(db, `
        SELECT COALESCE(SUM(R.VLR_CTAREC - ${o.bxRec()}), 0) AS ABERTO,
               COALESCE(SUM(IIF(R.DT_VENCTO < ?, R.VLR_CTAREC - ${o.bxRec()}, 0)), 0) AS VENCIDO,
               COALESCE(SUM(IIF(R.DT_VENCTO = ?, R.VLR_CTAREC - ${o.bxRec()}, 0)), 0) AS HOJE,
               COUNT(*) AS N
        FROM TB_CONTA_RECEBER R WHERE R.VLR_CTAREC - ${o.bxRec()} > 0.004${o.filtroRec() ? ` AND ${o.filtroRec()}` : ''}`, [hoje, hoje]);
      out.receber = { aberto: r2(r[0]?.ABERTO), vencido: r2(r[0]?.VENCIDO), hoje: r2(r[0]?.HOJE), quantidade: num(r[0]?.N) };
    }
    if (hasTable('TB_CONTA_PAGAR')) {
      const p = await query(db, `
        SELECT COALESCE(SUM(P.VLR_CTAPAG - ${o.bxPag()}), 0) AS ABERTO,
               COALESCE(SUM(IIF(P.DT_VENCTO < ?, P.VLR_CTAPAG - ${o.bxPag()}, 0)), 0) AS VENCIDO,
               COALESCE(SUM(IIF(P.DT_VENCTO = ?, P.VLR_CTAPAG - ${o.bxPag()}, 0)), 0) AS HOJE,
               COUNT(*) AS N
        FROM TB_CONTA_PAGAR P WHERE P.VLR_CTAPAG - ${o.bxPag()} > 0.004${o.filtroPag() ? ` AND ${o.filtroPag()}` : ''}`, [hoje, hoje]);
      out.pagar = { aberto: r2(p[0]?.ABERTO), vencido: r2(p[0]?.VENCIDO), hoje: r2(p[0]?.HOJE), quantidade: num(p[0]?.N) };
    }
    if (hasTable('TB_MOVDIARIO')) {
      const c = await query(db, `SELECT COALESCE(SUM(IIF(TIP_MOVTO = 'D', VLR_MOVTO, -VLR_MOVTO)), 0) AS S FROM TB_MOVDIARIO WHERE ID_CTAPLA = ?`, [plano.caixa]);
      out.caixa = r2(c[0]?.S);
    }
    out.bancos = (await lerContasBanco(db)).filter((c) => c.ativa);
    return out;
  });
}

module.exports = {
  conciliacaoPrevia,
  conciliar,
  apoio,
  buscarPessoas,
  resumo,
  listarReceber,
  detalheReceber,
  novoReceber,
  receber,
  estornarRecebimento,
  listarPagar,
  detalhePagar,
  novoPagar,
  pagar,
  estornarPagamento,
  caixaDiario,
  lancamentoCaixa,
  estornarLancamento,
  bancos,
  extratoBanco,
  transferir,
  lancamentoBanco,
};
