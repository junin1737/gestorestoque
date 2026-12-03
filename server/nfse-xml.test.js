'use strict';

const crypto = require('crypto');
const assert = require('assert');
const forge = require('node-forge');
const xml = require('./nfse-xml');

function certificadoTeste() {
  const keys = forge.pki.rsa.generateKeyPair(2048);
  const cert = forge.pki.createCertificate();
  cert.publicKey = keys.publicKey;
  cert.serialNumber = '01';
  cert.validity.notBefore = new Date();
  cert.validity.notAfter = new Date(Date.now() + 86400000);
  const attrs = [{ name: 'commonName', value: 'NFSe Teste' }];
  cert.setSubject(attrs);
  cert.setIssuer(attrs);
  cert.sign(keys.privateKey, forge.md.sha256.create());
  const p12Asn1 = forge.pkcs12.toPkcs12Asn1(keys.privateKey, [cert], 'senha-teste', { algorithm: '3des' });
  const pfx = Buffer.from(forge.asn1.toDer(p12Asn1).getBytes(), 'binary');
  return { pfx, senha: 'senha-teste', publicPem: forge.pki.publicKeyToPem(keys.publicKey) };
}

function testarId() {
  const { id, serie, nDps } = xml.idDps({ cMun: '3162104', cnpj: '18602037000155', serie: '1', nDps: 7 });
  assert.strictEqual(id, 'DPS316210421860203700015500001000000000000007');
  assert.strictEqual(id.length, 45);
  assert.strictEqual(serie, '00001');
  assert.strictEqual(nDps, '7');
}

function testarDpsAssinada() {
  const { inf, id } = xml.montarInfDps({
    tpAmb: '2',
    cMun: '3162104',
    cnpj: '18602037000155',
    serie: '1',
    nDps: 1,
    nomePrestador: 'Loja Teste',
    opSimpNac: '3',
    regApTribSN: '1',
    tomador: { doc: '12345678901', nome: 'Maria da Silva' },
    cTribNac: '140101',
    descricao: 'Manutenção de notebook',
    valor: 150,
    quando: new Date('2026-12-03T15:04:05Z'),
  });
  assert.ok(inf.startsWith(`<infDPS xmlns="http://www.sped.fazenda.gov.br/nfse" Id="${id}">`));
  assert.ok(inf.includes('<tpAmb>2</tpAmb>'));
  assert.ok(inf.includes('<serie>00001</serie>'));
  assert.ok(inf.includes('<nDPS>1</nDPS>'));
  assert.ok(inf.includes('<CPF>12345678901</CPF>'));
  assert.ok(inf.includes('<vServ>150.00</vServ>'));
  assert.ok(inf.includes('<cTribNac>140101</cTribNac>'));
  assert.ok(!inf.includes('/>'));

  const { pfx, senha, publicPem } = certificadoTeste();
  const { keyPem, certB64 } = xml.pemDoPfx(pfx, senha);
  const ass = xml.assinarInfDps(inf, id, keyPem, certB64);
  const verify = crypto.createVerify('RSA-SHA256');
  verify.update(ass.signedInfo, 'utf8');
  assert.strictEqual(verify.verify(publicPem, ass.signatureValue, 'base64'), true);
  assert.ok(ass.xml.includes(`<Reference URI="#${id}">`));
  const aberto = xml.gunzipB64(xml.gzipB64(ass.xml));
  assert.strictEqual(aberto, ass.xml);
}

function testarCancelamento() {
  const chave = '3'.repeat(50);
  const ped = xml.montarPedidoCancelamento({
    tpAmb: '2',
    cnpj: '18602037000155',
    chave,
    cMotivo: '1',
    xMotivo: 'Erro na descricao do servico prestado',
  });
  assert.strictEqual(ped.id, `PRE${chave}101101`);
  assert.ok(ped.inf.includes('<xDesc>Cancelamento de NFS-e</xDesc>'));
  assert.throws(() => xml.montarPedidoCancelamento({
    tpAmb: '2', cnpj: '18602037000155', chave, cMotivo: '1', xMotivo: 'curto',
  }));
}

testarId();
testarDpsAssinada();
testarCancelamento();
console.log('nfse-xml ok');
