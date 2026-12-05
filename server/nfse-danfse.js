'use strict';

/**
 * DANFSe v2.0 a partir do XML autorizado.
 * O layout segue a NT 008 do Sistema Nacional NFS-e: uma página A4, blocos do modelo
 * e a tarja de homologação. Só entra o que o XML trouxe.
 */

const QRCode = require('qrcode');

function esc(v) {
  return String(v ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function folha(xml, nome) {
  const m = String(xml || '').match(new RegExp(`<${nome}\\b[^>]*>([^<]*)</${nome}>`, 'i'));
  return m ? m[1].trim() : '';
}

function bloco(xml, nome) {
  const m = String(xml || '').match(new RegExp(`<${nome}\\b[^>]*>([\\s\\S]*?)</${nome}>`, 'i'));
  return m ? m[1] : '';
}

function dataHora(iso) {
  const m = String(iso || '').match(/^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2}):(\d{2})/);
  if (!m) return iso || '—';
  return `${m[3]}/${m[2]}/${m[1]} ${m[4]}:${m[5]}:${m[6]}`;
}

function data(iso) {
  const m = String(iso || '').match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (!m) return iso || '—';
  return `${m[3]}/${m[2]}/${m[1]}`;
}

function dinheiro(v) {
  const n = Number(String(v || '').replace(',', '.'));
  if (!Number.isFinite(n)) return v || '—';
  return n.toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

function doc(v) {
  const d = String(v || '').replace(/\D/g, '');
  if (d.length === 11) return d.replace(/(\d{3})(\d{3})(\d{3})(\d{2})/, '$1.$2.$3-$4');
  if (d.length === 14) return d.replace(/(\d{2})(\d{3})(\d{3})(\d{4})(\d{2})/, '$1.$2.$3/$4-$5');
  return v || '—';
}

const TRIB_ISSQN = {
  1: 'Operação tributável',
  2: 'Imunidade',
  3: 'Exportação de serviço',
  4: 'Não incidência',
};
const RET_ISSQN = {
  1: 'Não retido',
  2: 'Retido pelo tomador',
  3: 'Retido pelo intermediário',
};
const SIMPLES = {
  1: 'Não optante',
  2: 'Optante — MEI',
  3: 'Optante — ME/EPP',
};
const EMITENTE = { 1: 'Prestador', 2: 'Tomador', 3: 'Intermediário' };
const AMBIENTE = { 1: 'Produção', 2: 'Homologação' };

function campo(rotulo, valor) {
  return `<div class="campo"><span>${esc(rotulo)}</span><strong>${esc(valor || '—')}</strong></div>`;
}

async function html({ xml, nota, cidade, uf }) {
  const dps = bloco(xml, 'infDPS') || xml;
  const prest = bloco(dps, 'prest');
  const toma = bloco(dps, 'toma');
  const serv = bloco(dps, 'serv');
  const valores = bloco(serv, 'valores') || bloco(dps, 'valores');
  const trib = bloco(valores, 'trib');
  const tribMun = bloco(trib, 'tribMun') || trib;
  const tpAmb = folha(dps, 'tpAmb') || (nota?.ambiente === 'producao' ? '1' : '2');
  const chave = String(nota?.chave || folha(xml, 'id') || '').replace(/\D/g, '').slice(0, 50);
  const consulta = `https://www.nfse.gov.br/ConsultaPublica/?tpc=1&chave=${chave}`;
  let qr = '';
  if (chave.length === 50) {
    try {
      qr = await QRCode.toDataURL(consulta, { margin: 0, width: 128, errorCorrectionLevel: 'M' });
    } catch {
      qr = '';
    }
  }
  const munXml = folha(xml, 'xLocEmi') || cidade || '';
  const ufXml = folha(xml, 'UF') || uf || '';
  const municipio = [munXml, ufXml].filter(Boolean).join(' / ');
  const cTrib = folha(serv, 'cTribNac') || nota?.cTribNac || '';
  const mostraMun = !cTrib.startsWith('99');
  const vServ = folha(bloco(valores, 'vServPrest') || valores, 'vServ') || String(nota?.valor ?? '');
  const tribIss = folha(tribMun, 'tribISSQN');
  const retIss = folha(tribMun, 'tpRetISSQN');
  const nomePrest = folha(prest, 'xNome');
  const docPrest = folha(prest, 'CNPJ') || folha(prest, 'CPF') || nota?.cnpj || '';
  const nomeToma = folha(toma, 'xNome');
  const docToma = folha(toma, 'CNPJ') || folha(toma, 'CPF');
  const homo = tpAmb === '2';

  return `<!DOCTYPE html>
<html lang="pt-BR">
<head>
<meta charset="utf-8">
<title>DANFSe ${esc(chave || nota?.idDps || '')}</title>
<style>
  @page { size: A4 portrait; margin: 0.2cm; }
  * { box-sizing: border-box; }
  body { margin: 0; color: #000; background: #fff; font-family: "Segoe UI", "Microsoft Sans Serif", Arial, sans-serif; }
  .folha { width: 20.6cm; margin: 0 auto; border: 1pt solid #000; }
  .topo { display: grid; grid-template-columns: 4.2cm 1fr 5.2cm; border-bottom: 0.5pt solid #000; background: #f2f2f2; min-height: 1.3cm; }
  .marca { display: flex; align-items: center; justify-content: center; font-family: Arial, sans-serif; font-weight: 700; font-size: 14pt; letter-spacing: 0.04em; }
  .titulo { text-align: center; padding: 0.12cm 0.2cm; font-family: Arial, sans-serif; }
  .titulo h1 { margin: 0; font-size: 9pt; }
  .titulo p { margin: 0.04cm 0 0; font-size: 9pt; font-weight: 700; }
  .sem-validade { margin: 0.06cm 0 0; color: #d40000; font-family: Arial, sans-serif; font-size: 9pt; font-weight: 700; }
  .mun { padding: 0.12cm 0.16cm; font-size: 8pt; text-align: right; }
  .mun small { display: block; font-size: 6pt; }
  .id { display: grid; grid-template-columns: 1fr 2.1cm; }
  .grades { display: grid; grid-template-columns: 1fr 1fr 1fr; }
  .campo { border-top: 0.5pt solid #000; border-right: 0.5pt solid #000; padding: 0.06cm 0.12cm 0.08cm; min-height: 0.72cm; }
  .campo span { display: block; font-family: Arial, sans-serif; font-size: 6pt; font-weight: 700; }
  .campo strong { display: block; font-size: 7pt; font-weight: 400; word-break: break-word; }
  .bloco { border-top: 0.5pt solid #000; }
  .bloco > h2 { margin: 0; padding: 0.05cm 0.12cm; background: #f2f2f2; font-family: Arial, sans-serif; font-size: 7pt; letter-spacing: 0.02em; }
  .linha { display: grid; grid-template-columns: 1.4fr 1fr 1fr; }
  .linha-2 { display: grid; grid-template-columns: 1fr 1fr; }
  .desc { min-height: 2.4cm; }
  .qr { border-left: 0.5pt solid #000; padding: 0.12cm; text-align: center; }
  .qr img { width: 1.7cm; height: 1.7cm; }
  .qr p { margin: 0.08cm 0 0; font-size: 6pt; line-height: 1.25; }
  .aviso { padding: 0.1cm 0.14cm; font-size: 7pt; }
  .acoes { margin: 0.3cm auto; width: 20.6cm; display: flex; gap: 0.4cm; }
  @media print { .acoes { display: none; } body { background: #fff; } }
</style>
</head>
<body>
<div class="acoes">
  <button type="button" onclick="window.print()">Imprimir / Salvar PDF</button>
</div>
<article class="folha">
  <header class="topo">
    <div class="marca">NFS-e</div>
    <div class="titulo">
      <h1>DANFSe v2.0</h1>
      <p>Documento Auxiliar da NFS-e</p>
      ${homo ? '<p class="sem-validade">NFS-e SEM VALIDADE JURÍDICA</p>' : ''}
    </div>
    <div class="mun">
      ${mostraMun && municipio ? `<div>Município: ${esc(municipio)}</div>` : ''}
      <small>Ambiente gerador: Sistema Nacional NFS-e</small>
      <small>Ambiente: ${esc(AMBIENTE[tpAmb] || tpAmb)}</small>
    </div>
  </header>
  <section class="id">
    <div>
      ${campo('CHAVE DE ACESSO DA NFS-E', chave)}
      <div class="grades">
        ${campo('NÚMERO DA NFS-E', folha(xml, 'nNFSe'))}
        ${campo('COMPETÊNCIA DA NFS-E', data(folha(dps, 'dCompet')))}
        ${campo('DATA E HORA DA EMISSÃO DA NFS-E', dataHora(folha(xml, 'dhProc')))}
        ${campo('NÚMERO DA DPS', folha(dps, 'nDPS') || nota?.nDps)}
        ${campo('SÉRIE DA DPS', folha(dps, 'serie') || nota?.serie)}
        ${campo('DATA E HORA DA EMISSÃO DA DPS', dataHora(folha(dps, 'dhEmi')))}
      </div>
      <div class="grades">
        ${campo('EMITENTE DA NFS-E', EMITENTE[folha(dps, 'tpEmit')] || 'Prestador')}
      </div>
    </div>
    <div class="qr">
      ${qr ? `<img alt="QR Code da NFS-e" src="${qr}">` : ''}
      <p>A autenticidade desta NFS-e pode ser verificada pela leitura deste código QR ou pela consulta da chave de acesso no portal nacional da NFS-e.</p>
    </div>
  </section>
  <section class="bloco">
    <h2>PRESTADOR DO SERVIÇO</h2>
    <div class="linha">
      ${campo('CNPJ / CPF', doc(docPrest))}
      ${campo('Inscrição Municipal', folha(prest, 'IM'))}
      ${campo('Nome / Nome Empresarial', nomePrest)}
    </div>
    <div class="linha-2">
      ${campo('Simples Nacional', SIMPLES[folha(bloco(prest, 'regTrib'), 'opSimpNac')] || '—')}
      ${campo('Regime Especial de Tributação', folha(bloco(prest, 'regTrib'), 'regEspTrib') === '0' ? 'Nenhum' : (folha(bloco(prest, 'regTrib'), 'regEspTrib') || '—'))}
    </div>
  </section>
  <section class="bloco">
    <h2>TOMADOR / ADQUIRENTE DA OPERAÇÃO</h2>
    ${docToma
      ? `<div class="linha">${campo('CNPJ / CPF', doc(docToma))}${campo('Nome / Nome Empresarial', nomeToma)}</div>`
      : '<p class="aviso">TOMADOR/ADQUIRENTE DA OPERAÇÃO NÃO IDENTIFICADO NA NFS-e</p>'}
  </section>
  <section class="bloco">
    <h2>DESTINATÁRIO DA OPERAÇÃO</h2>
    <p class="aviso">O DESTINATÁRIO É O PRÓPRIO TOMADOR/ADQUIRENTE DA OPERAÇÃO</p>
  </section>
  <section class="bloco">
    <h2>INTERMEDIÁRIO DA OPERAÇÃO</h2>
    <p class="aviso">INTERMEDIÁRIO DA OPERAÇÃO NÃO IDENTIFICADO NA NFS-e</p>
  </section>
  <section class="bloco">
    <h2>SERVIÇO PRESTADO</h2>
    <div class="linha">
      ${campo('Código de Tributação Nacional', cTrib)}
      ${campo('Código NBS', folha(serv, 'cNBS'))}
      ${campo('Local da Prestação', folha(serv, 'cLocPrestacao'))}
    </div>
    <div class="desc">${campo('Descrição do Serviço', folha(serv, 'xDescServ'))}</div>
  </section>
  <section class="bloco">
    <h2>TRIBUTAÇÃO MUNICIPAL (ISSQN)</h2>
    <div class="linha">
      ${campo('Tributação do ISSQN', TRIB_ISSQN[tribIss] || tribIss || '—')}
      ${campo('Município de Incidência', folha(serv, 'cLocPrestacao'))}
      ${campo('Retenção do ISSQN', RET_ISSQN[retIss] || retIss || '—')}
    </div>
    <div class="linha">
      ${campo('Base de Cálculo', dinheiro(vServ))}
      ${campo('Alíquota', folha(tribMun, 'pAliq'))}
      ${campo('ISSQN Apurado', folha(tribMun, 'vISSQN'))}
    </div>
  </section>
  <section class="bloco">
    <h2>VALOR TOTAL DA NFS-E</h2>
    <div class="linha">
      ${campo('Valor do Serviço', dinheiro(vServ))}
      ${campo('Desconto Incondicionado', folha(valores, 'vDescIncond'))}
      ${campo('Valor Líquido da NFS-e', folha(xml, 'vLiq') || dinheiro(vServ))}
    </div>
  </section>
  <section class="bloco">
    <h2>INFORMAÇÕES COMPLEMENTARES</h2>
    <p class="aviso">Totais aproximados dos tributos federais, estaduais e municipais não informados na NFS-e.</p>
  </section>
</article>
</body>
</html>`;
}

module.exports = { html };
