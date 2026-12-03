'use strict';

/**
 * DPS da NFS-e nacional, leiaute 1.01 (schema DPS_v1.01).
 * O XML sai sem espaço entre as tags para o resumo SHA-256 coincidir com a
 * canonicalização exclusiva que a Sefin confere.
 */

const crypto = require('crypto');
const zlib = require('zlib');
const forge = require('node-forge');

const NS_NFSE = 'http://www.sped.fazenda.gov.br/nfse';
const NS_DS = 'http://www.w3.org/2000/09/xmldsig#';
const VERSAO = '1.01';
const VER_APLIC = 'GestorEstoque/1';

function esc(s) {
  return String(s ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

function textoFiscal(v, max) {
  const s = String(v ?? '')
    .replace(/[^\u0020-\u00FF]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, max);
  return s.replace(/^[\s]+|[\s]+$/g, '');
}

function dec(v) {
  const n = Math.round(Number(v) * 100) / 100;
  if (!Number.isFinite(n) || n < 0) throw new Error('Valor do serviço inválido.');
  return n.toFixed(2);
}

function soDigitos(v) {
  return String(v ?? '').replace(/\D/g, '');
}

/** Identificador de 45 posições: DPS + município + tipo + inscrição + série + número. CNPJ usa tipo 2. */
function idDps({ cMun, cnpj, serie, nDps }) {
  const mun = soDigitos(cMun);
  const fed = soDigitos(cnpj).padStart(14, '0');
  const ser = String(Number(serie) || 0).padStart(5, '0');
  const num = String(Number(nDps) || 0).padStart(15, '0');
  if (!/^\d{7}$/.test(mun)) throw new Error('Código IBGE do município emissor inválido.');
  if (!/^\d{14}$/.test(fed) || /^0+$/.test(fed)) throw new Error('CNPJ do prestador inválido.');
  if (!/^0{0,4}\d{1,5}$/.test(String(Number(serie)))) throw new Error('Série da DPS inválida.');
  if (!/^[1-9]\d{0,14}$/.test(String(Number(nDps)))) throw new Error('Número da DPS inválido.');
  const id = `DPS${mun}2${fed}${ser}${num}`;
  if (!/^DPS\d{42}$/.test(id)) throw new Error('Identificador da DPS inválido.');
  return { id, serie: ser, nDps: String(Number(nDps)) };
}

function dhBrasilia(date = new Date()) {
  const fmt = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'America/Sao_Paulo',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hourCycle: 'h23',
  });
  const p = Object.fromEntries(fmt.formatToParts(date).map((x) => [x.type, x.value]));
  const dia = `${p.year}-${p.month}-${p.day}`;
  return { dh: `${dia}T${p.hour}:${p.minute}:${p.second}-03:00`, dia };
}

function tag(nome, valor) {
  if (valor == null || valor === '') return '';
  return `<${nome}>${esc(valor)}</${nome}>`;
}

/**
 * @param {object} d
 * @param {string} d.tpAmb 1 produção, 2 homologação
 * @param {string} d.cMun código IBGE de 7 dígitos
 * @param {string} d.cnpj
 * @param {string} d.serie
 * @param {string|number} d.nDps
 * @param {string} [d.im]
 * @param {string} [d.nomePrestador]
 * @param {'1'|'2'|'3'} d.opSimpNac
 * @param {'1'|'2'|'3'} [d.regApTribSN] obrigatório quando opSimpNac é 3
 * @param {string} [d.regEspTrib]
 * @param {{ doc: string, nome: string }} [d.tomador]
 * @param {string} d.cTribNac
 * @param {string} [d.cNbs]
 * @param {string} d.descricao
 * @param {number} d.valor
 * @param {Date} [d.quando]
 */
function montarInfDps(d) {
  const ids = idDps(d);
  const quando = dhBrasilia(d.quando || new Date());
  const cTrib = soDigitos(d.cTribNac);
  if (!/^\d{6}$/.test(cTrib)) throw new Error('Informe o código de tributação nacional com 6 dígitos.');
  const nbs = soDigitos(d.cNbs || '');
  if (nbs && !/^\d{9}$/.test(nbs)) throw new Error('O código NBS precisa ter 9 dígitos.');
  const op = String(d.opSimpNac || '');
  if (!['1', '2', '3'].includes(op)) throw new Error('Informe a situação no Simples Nacional.');
  const regAp = String(d.regApTribSN || '');
  if (op === '3' && !['1', '2', '3'].includes(regAp)) {
    throw new Error('Para ME/EPP, informe o regime de apuração do Simples Nacional.');
  }
  const regEsp = ['0', '1', '2', '3', '4', '5', '6', '9'].includes(String(d.regEspTrib || '0'))
    ? String(d.regEspTrib || '0')
    : '0';
  const descricao = textoFiscal(d.descricao, 2000);
  if (!descricao) throw new Error('Descreva o serviço da nota.');
  const im = textoFiscal(d.im, 15);
  const doc = soDigitos(d.tomador?.doc);
  let toma = '';
  if (doc.length === 14) {
    toma = `<toma>${tag('CNPJ', doc)}${tag('xNome', textoFiscal(d.tomador.nome, 300))}</toma>`;
  } else if (doc.length === 11) {
    toma = `<toma>${tag('CPF', doc)}${tag('xNome', textoFiscal(d.tomador.nome, 300))}</toma>`;
  }
  const reg = `<regTrib>${tag('opSimpNac', op)}${op === '3' ? tag('regApTribSN', regAp) : ''}${tag('regEspTrib', regEsp)}</regTrib>`;
  const inf = `<infDPS xmlns="${NS_NFSE}" Id="${ids.id}">`
    + tag('tpAmb', d.tpAmb === '1' ? '1' : '2')
    + tag('dhEmi', quando.dh)
    + tag('verAplic', VER_APLIC)
    + tag('serie', ids.serie)
    + tag('nDPS', ids.nDps)
    + tag('dCompet', quando.dia)
    + tag('tpEmit', '1')
    + tag('cLocEmi', soDigitos(d.cMun))
    + `<prest>${tag('CNPJ', soDigitos(d.cnpj).padStart(14, '0'))}${im ? tag('IM', im) : ''}${tag('xNome', textoFiscal(d.nomePrestador, 300))}${reg}</prest>`
    + toma
    + '<serv><locPrest>'
    + tag('cLocPrestacao', soDigitos(d.cMun))
    + `</locPrest><cServ>${tag('cTribNac', cTrib)}${tag('xDescServ', descricao)}${nbs ? tag('cNBS', nbs) : ''}</cServ></serv>`
    + `<valores><vServPrest>${tag('vServ', dec(d.valor))}</vServPrest><trib><tribMun>${tag('tribISSQN', '1')}${tag('tpRetISSQN', '1')}</tribMun><totTrib>${tag('indTotTrib', '0')}</totTrib></trib></valores>`
    + '</infDPS>';
  return { inf, id: ids.id, serie: ids.serie, nDps: ids.nDps, dhEmi: quando.dh, dCompet: quando.dia };
}

function assinarInfDps(inf, id, keyPem, certB64) {
  const digest = crypto.createHash('sha256').update(Buffer.from(inf, 'utf8')).digest('base64');
  const signedInfo = `<SignedInfo xmlns="${NS_DS}">`
    + '<CanonicalizationMethod Algorithm="http://www.w3.org/2001/10/xml-exc-c14n#"></CanonicalizationMethod>'
    + '<SignatureMethod Algorithm="http://www.w3.org/2001/04/xmldsig-more#rsa-sha256"></SignatureMethod>'
    + `<Reference URI="#${id}"><Transforms>`
    + '<Transform Algorithm="http://www.w3.org/2000/09/xmldsig#enveloped-signature"></Transform>'
    + '<Transform Algorithm="http://www.w3.org/2001/10/xml-exc-c14n#"></Transform>'
    + '</Transforms><DigestMethod Algorithm="http://www.w3.org/2001/04/xmlenc#sha256"></DigestMethod>'
    + `<DigestValue>${digest}</DigestValue></Reference></SignedInfo>`;
  const signer = crypto.createSign('RSA-SHA256');
  signer.update(signedInfo, 'utf8');
  const signatureValue = signer.sign(keyPem, 'base64');
  const signature = `<Signature xmlns="${NS_DS}">${signedInfo}<SignatureValue>${signatureValue}</SignatureValue>`
    + `<KeyInfo><X509Data><X509Certificate>${certB64}</X509Certificate></X509Data></KeyInfo></Signature>`;
  const xml = `<DPS xmlns="${NS_NFSE}" versao="${VERSAO}">${inf}${signature}</DPS>`;
  return { xml, signedInfo, digest, signatureValue };
}

function idPedidoEvento(chave) {
  const ch = soDigitos(chave);
  if (!/^\d{50}$/.test(ch)) throw new Error('Chave da NFS-e inválida.');
  const id = `PRE${ch}101101`;
  if (!/^PRE\d{56}$/.test(id)) throw new Error('Identificador do cancelamento inválido.');
  return id;
}

function montarPedidoCancelamento({ tpAmb, cnpj, chave, cMotivo, xMotivo, quando }) {
  const motivo = String(cMotivo || '');
  if (!['1', '2', '9'].includes(motivo)) throw new Error('Motivo de cancelamento inválido.');
  const texto = textoFiscal(xMotivo, 255);
  if (texto.length < 15) throw new Error('Descreva o motivo do cancelamento com pelo menos 15 caracteres.');
  const id = idPedidoEvento(chave);
  const dh = dhBrasilia(quando || new Date()).dh;
  const inf = `<infPedReg xmlns="${NS_NFSE}" Id="${id}">`
    + tag('tpAmb', tpAmb === '1' ? '1' : '2')
    + tag('verAplic', VER_APLIC)
    + tag('dhEvento', dh)
    + tag('CNPJAutor', soDigitos(cnpj).padStart(14, '0'))
    + tag('chNFSe', soDigitos(chave))
    + `<e101101>${tag('xDesc', 'Cancelamento de NFS-e')}${tag('cMotivo', motivo)}${tag('xMotivo', texto)}</e101101>`
    + '</infPedReg>';
  return { inf, id };
}

function pemDoPfx(pfx, senha) {
  const buf = Buffer.isBuffer(pfx) ? pfx : Buffer.from(pfx);
  const asn1 = forge.asn1.fromDer(forge.util.createBuffer(buf.toString('binary')));
  let p12;
  try {
    p12 = forge.pkcs12.pkcs12FromAsn1(asn1, false, String(senha || ''));
  } catch {
    throw new Error('Não foi possível abrir o certificado A1. Confira o arquivo e a senha.');
  }
  const keyOid = forge.pki.oids.pkcs8ShroudedKeyBag;
  const keyBags = p12.getBags({ bagType: keyOid })[keyOid]
    || p12.getBags({ bagType: forge.pki.oids.keyBag })[forge.pki.oids.keyBag]
    || [];
  const certBags = p12.getBags({ bagType: forge.pki.oids.certBag })[forge.pki.oids.certBag] || [];
  if (!keyBags.length || !certBags.length) throw new Error('O certificado A1 não tem chave privada.');
  const keyPem = forge.pki.privateKeyToPem(keyBags[0].key);
  const certDer = forge.asn1.toDer(forge.pki.certificateToAsn1(certBags[0].cert)).getBytes();
  const certB64 = Buffer.from(certDer, 'binary').toString('base64');
  return { keyPem, certB64 };
}

function gzipB64(xml) {
  return zlib.gzipSync(Buffer.from(xml, 'utf8')).toString('base64');
}

function gunzipB64(valor) {
  return zlib.gunzipSync(Buffer.from(String(valor || ''), 'base64')).toString('utf8');
}

module.exports = {
  VERSAO,
  montarInfDps,
  assinarInfDps,
  montarPedidoCancelamento,
  pemDoPfx,
  gzipB64,
  gunzipB64,
  idDps,
  dhBrasilia,
  textoFiscal,
};
