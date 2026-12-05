'use strict';

/**
 * Leitura de extrato OFX (o formato que os bancos exportam: SGML no OFX 1.x, XML no 2.x).
 * Só o que a conciliação precisa: conta, período, saldo do banco e os lançamentos (data, valor, histórico, id do banco).
 * O PDF fica para depois, banco a banco.
 */

function tag(bloco, nome) {
  // Funciona com <TAG>valor</TAG> (XML) e <TAG>valor sem fechar (SGML).
  const re = new RegExp(`<${nome}>\\s*([^<\\r\\n]*)`, 'i');
  const m = bloco.match(re);
  return m ? m[1].trim() : '';
}

/** 20261204, 20261204120000, 20261204120000[-3:BRT] → 2026-12-04 */
function dataOfx(v) {
  const m = String(v || '').match(/^(\d{4})(\d{2})(\d{2})/);
  return m ? `${m[1]}-${m[2]}-${m[3]}` : null;
}

function valorOfx(v) {
  let s = String(v || '').trim();
  if (!s) return 0;
  // Alguns bancos mandam vírgula decimal.
  if (/,\d{1,2}$/.test(s) && !/\.\d{1,2}$/.test(s)) s = s.replace(/\./g, '').replace(',', '.');
  const n = Number(s);
  return Number.isFinite(n) ? Math.round(n * 100) / 100 : 0;
}

function lerOfx(texto) {
  const t = String(texto || '');
  if (!/<OFX>/i.test(t) || !/<STMTTRN>/i.test(t) && !/<BANKTRANLIST>/i.test(t)) {
    throw new Error('O arquivo não parece um extrato OFX. Exporte o extrato no internet banking no formato OFX (Money).');
  }
  const conta = {
    banco: tag(t, 'BANKID'),
    agencia: tag(t, 'BRANCHID'),
    conta: tag(t, 'ACCTID'),
  };
  const lista = t.match(/<BANKTRANLIST>[\s\S]*?(<\/BANKTRANLIST>|$)/i)?.[0] || t;
  const de = dataOfx(tag(lista, 'DTSTART'));
  const ate = dataOfx(tag(lista, 'DTEND'));
  const blocos = lista.split(/<STMTTRN>/i).slice(1).map((b) => b.split(/<\/STMTTRN>/i)[0]);
  const lancamentos = blocos.map((b, i) => {
    const memo = tag(b, 'MEMO');
    const nome = tag(b, 'NAME');
    return {
      seq: i,
      id_banco: tag(b, 'FITID') || `${i}`,
      data: dataOfx(tag(b, 'DTPOSTED')),
      valor: valorOfx(tag(b, 'TRNAMT')),
      tipo: tag(b, 'TRNTYPE').toUpperCase(),
      historico: [nome, memo].filter((x, j, arr) => x && arr.indexOf(x) === j).join(' · ').slice(0, 200) || tag(b, 'CHECKNUM'),
      documento: tag(b, 'CHECKNUM') || tag(b, 'REFNUM'),
    };
  }).filter((l) => l.data && l.valor);
  const saldoBloco = t.match(/<LEDGERBAL>[\s\S]*?(<\/LEDGERBAL>|<AVAILBAL>|$)/i)?.[0] || '';
  const saldo = saldoBloco ? { valor: valorOfx(tag(saldoBloco, 'BALAMT')), data: dataOfx(tag(saldoBloco, 'DTASOF')) } : null;
  const datas = lancamentos.map((l) => l.data).sort();
  return {
    conta,
    de: de || datas[0] || null,
    ate: ate || datas[datas.length - 1] || null,
    saldo,
    lancamentos,
  };
}

const DIA = 86400000;
const dias = (a, b) => Math.round(Math.abs(Date.parse(`${a}T12:00:00Z`) - Date.parse(`${b}T12:00:00Z`)) / DIA);

/**
 * Sugere os pares extrato × sistema: mesmo valor (centavo a centavo) e data até 5 dias de diferença,
 * o mais perto primeiro. Cada lançamento entra em um par só.
 */
function sugerirPares(extrato, sistema, toleranciaDias = 5) {
  const candidatos = [];
  for (const e of extrato) {
    for (const s of sistema) {
      if (s.conciliado) continue;
      if (Math.abs(e.valor - s.valor) > 0.004) continue;
      const d = dias(e.data, s.data);
      if (d > toleranciaDias) continue;
      // Desempate: histórico parecido ganha.
      const parecido = palavrasComuns(e.historico, s.historico);
      candidatos.push({ e: e.seq, s: s.id, d, parecido });
    }
  }
  candidatos.sort((a, b) => a.d - b.d || b.parecido - a.parecido);
  const usadosE = new Set();
  const usadosS = new Set();
  const pares = [];
  for (const c of candidatos) {
    if (usadosE.has(c.e) || usadosS.has(c.s)) continue;
    usadosE.add(c.e);
    usadosS.add(c.s);
    pares.push({ extrato: c.e, sistema: c.s, dias: c.d, exato: c.d === 0 });
  }
  return pares;
}

function palavrasComuns(a, b) {
  const pal = (s) => new Set(String(s || '').toUpperCase().normalize('NFD').replace(/[̀-ͯ]/g, '').split(/[^A-Z0-9]+/).filter((w) => w.length >= 4));
  const x = pal(a);
  let n = 0;
  for (const w of pal(b)) if (x.has(w)) n += 1;
  return n;
}

module.exports = { lerOfx, sugerirPares, _dataOfx: dataOfx, _valorOfx: valorOfx };
