'use strict';

/**
 * NFS-e nacional a partir da ordem de serviço.
 * A nota leva só os itens de serviço (tipo 9). Produto da mesma O.S fica de fora.
 * A Sefin Nacional recebe a DPS assinada com o certificado A1 da tela de serviço.
 */

const fs = require('fs');
const path = require('path');
const https = require('https');
const { withDb, query, hasTable, columnExists, refreshTables } = require('./db');
const { loadAppConfig, saveAppConfig, getAppDataDir } = require('./config');
const { sqlTimestamp } = require('./datetime');
const certificado = require('./certificado');
const osMod = require('./os');
const xml = require('./nfse-xml');

const TABELA = 'GESTOR_NFSE';
const GERADOR = 'GESTOR_GEN_NFSE';


function num(v) {
  const n = Number(v);
  return Number.isFinite(n) ? n : 0;
}
function txt(v, max) {
  const s = String(v ?? '').replace(/\s+/g, ' ').trim();
  return max ? s.slice(0, max) : s;
}
function configNfse() {
  const cfg = loadAppConfig().nfse || {};
  const op = ['1', '2', '3'].includes(String(cfg.opSimpNac || '')) ? String(cfg.opSimpNac) : '';
  const reg = ['1', '2', '3'].includes(String(cfg.regApTribSN || '')) ? String(cfg.regApTribSN) : '1';
  const serie = Math.min(99999, Math.max(1, parseInt(cfg.serie, 10) || 1));
  return {
    cTribNac: String(cfg.cTribNac || '').replace(/\D/g, '').slice(0, 6),
    cNbs: String(cfg.cNbs || '').replace(/\D/g, '').slice(0, 9),
    serie: String(serie),
    opSimpNac: op,
    regApTribSN: reg,
    regEspTrib: ['0', '1', '2', '3', '4', '5', '6', '9'].includes(String(cfg.regEspTrib || '0')) ? String(cfg.regEspTrib || '0') : '0',
    im: txt(cfg.im, 15),
    ambiente: cfg.ambiente === 'producao' ? 'producao' : 'homologacao',
  };
}

function salvarConfig(body) {
  const atual = loadAppConfig();
  const cTribNac = String(body?.cTribNac || '').replace(/\D/g, '');
  const cNbs = String(body?.cNbs || '').replace(/\D/g, '');
  if (cTribNac && !/^\d{6}$/.test(cTribNac)) throw new Error('O código de tributação nacional tem 6 dígitos.');
  if (cNbs && !/^\d{9}$/.test(cNbs)) throw new Error('O código NBS tem 9 dígitos.');
  const serie = parseInt(body?.serie, 10);
  atual.nfse = {
    ...configNfse(),
    cTribNac,
    cNbs,
    serie: Number.isFinite(serie) && serie > 0 ? String(serie) : configNfse().serie,
    opSimpNac: ['1', '2', '3'].includes(String(body?.opSimpNac || '')) ? String(body.opSimpNac) : '',
    regApTribSN: ['1', '2', '3'].includes(String(body?.regApTribSN || '')) ? String(body.regApTribSN) : '1',
    regEspTrib: ['0', '1', '2', '3', '4', '5', '6', '9'].includes(String(body?.regEspTrib ?? '0')) ? String(body.regEspTrib ?? '0') : '0',
    im: txt(body?.im, 15),
    ambiente: body?.ambiente === 'producao' ? 'producao' : 'homologacao',
  };
  saveAppConfig(atual);
  return lerConfigPublica();
}

async function lerConfigPublica() {
  const fiscal = certificado.publicFiscalConfig();
  const cfg = configNfse();
  let municipio = null;
  try {
    municipio = await withDb(async (db) => {
      const loja = await prestador(db);
      return {
        cMun: loja.cMun,
        cidade: loja.cidade,
        uf: loja.uf,
        nome: loja.nome,
        cnpj: loja.cnpj,
      };
    });
  } catch {
    municipio = null;
  }
  return {
    ...cfg,
    tpAmb: cfg.ambiente === 'producao' ? '1' : '2',
    certificado: fiscal.tipo === 'a1' && !!fiscal.arquivoPfx && fiscal.hasSenha ? 'a1' : fiscal.tipo || '',
    municipio,
  };
}

let esquemaPronto = false;

async function ensureNfseSchema(db) {
  if (esquemaPronto && hasTable(TABELA)) return;
  const tem = await query(db, `
    SELECT 1 AS OK FROM RDB$RELATIONS WHERE TRIM(RDB$RELATION_NAME) = ?`, [TABELA]);
  if (!tem.length) {
    await query(db, `
      CREATE TABLE ${TABELA} (
        ID INTEGER NOT NULL,
        ID_OS INTEGER,
        SERIE VARCHAR(5),
        N_DPS VARCHAR(15),
        ID_DPS VARCHAR(45),
        CHAVE VARCHAR(50),
        STATUS VARCHAR(12),
        AMBIENTE CHAR(1),
        CNPJ_PREST VARCHAR(14),
        VLR NUMERIC(15,2),
        C_TRIB_NAC VARCHAR(6),
        MOTIVO VARCHAR(1000),
        DH_EMISSAO TIMESTAMP,
        DH_PROC TIMESTAMP,
        ARQUIVO VARCHAR(255),
        CONSTRAINT PK_GESTOR_NFSE PRIMARY KEY (ID)
      )`);
    await refreshTables(db);
  }
  const gen = await query(db, `
    SELECT 1 AS OK FROM RDB$GENERATORS WHERE TRIM(RDB$GENERATOR_NAME) = ?`, [GERADOR]);
  if (!gen.length) await query(db, `CREATE GENERATOR ${GERADOR}`);
  esquemaPronto = true;
}

function comBase(fn) {
  return withDb(async (db) => {
    await ensureNfseSchema(db);
    return fn(db);
  });
}

async function gerar(db) {
  const rows = await query(db, `SELECT GEN_ID(${GERADOR}, 1) AS ID FROM RDB$DATABASE`);
  return num(rows[0]?.ID);
}

function pastaXml(cnpj) {
  const dir = path.join(getAppDataDir(), 'nfse', String(cnpj || 'sem-cnpj'));
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

function gravarArquivo(cnpj, nome, conteudo) {
  const arquivo = path.join(pastaXml(cnpj), nome);
  fs.writeFileSync(arquivo, conteudo, 'utf8');
  return arquivo;
}

function lerArquivo(arquivo) {
  if (!arquivo || !fs.existsSync(arquivo)) return '';
  return fs.readFileSync(arquivo, 'utf8');
}

function mapNota(r) {
  if (!r) return null;
  return {
    id: num(r.ID),
    id_os: num(r.ID_OS),
    serie: txt(r.SERIE),
    nDps: txt(r.N_DPS),
    idDps: txt(r.ID_DPS),
    chave: txt(r.CHAVE),
    status: txt(r.STATUS),
    ambiente: txt(r.AMBIENTE) === '1' ? 'producao' : 'homologacao',
    cnpj: txt(r.CNPJ_PREST),
    valor: num(r.VLR),
    cTribNac: txt(r.C_TRIB_NAC),
    motivo: txt(r.MOTIVO),
    arquivo: txt(r.ARQUIVO),
  };
}

async function ultimaDaOs(db, idOs) {
  const rows = await query(db, `
    SELECT FIRST 1 * FROM ${TABELA} WHERE ID_OS = ? ORDER BY ID DESC`, [num(idOs)]);
  return mapNota(rows[0]);
}

function bases(tpAmb) {
  const homo = tpAmb !== '1';
  return {
    sefin: homo
      ? 'https://sefin.producaorestrita.nfse.gov.br/API/SefinNacional'
      : 'https://sefin.nfse.gov.br/SefinNacional',
    param: homo
      ? 'https://adn.producaorestrita.nfse.gov.br/parametrizacao'
      : 'https://adn.nfse.gov.br/parametrizacao',
  };
}

function pedir(url, { method = 'GET', body, pfx, senha }) {
  return new Promise((resolve, reject) => {
    const data = body == null ? null : Buffer.from(JSON.stringify(body));
    const u = new URL(url);
    const req = https.request({
      protocol: u.protocol,
      hostname: u.hostname,
      port: u.port || 443,
      path: `${u.pathname}${u.search}`,
      method,
      pfx,
      passphrase: senha,
      minVersion: 'TLSv1.2',
      servername: u.hostname,
      headers: {
        Accept: 'application/json',
        ...(data ? {
          'Content-Type': 'application/json; charset=utf-8',
          'Content-Length': data.length,
        } : {}),
      },
      timeout: 60000,
    }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => {
        const raw = Buffer.concat(chunks).toString('utf8');
        let json = null;
        try { json = raw ? JSON.parse(raw) : null; } catch { json = null; }
        resolve({ status: res.statusCode || 0, json, raw });
      });
    });
    req.on('error', (err) => reject(new Error(err.message || 'Falha ao falar com a Sefin Nacional.')));
    req.on('timeout', () => req.destroy(new Error('A Sefin Nacional não respondeu.')));
    if (data) req.write(data);
    req.end();
  });
}

function mensagens(resposta) {
  const json = resposta?.json;
  const lista = json?.erros || json?.Erros || json?.mensagens || [];
  if (Array.isArray(lista) && lista.length) {
    return lista.map((e) => {
      const cod = e.codigo || e.Codigo || e.code || '';
      const desc = e.descricao || e.Descricao || e.mensagem || e.message || '';
      return [cod, desc].filter(Boolean).join(' — ');
    }).filter(Boolean).join(' ');
  }
  if (typeof json?.erro === 'string') return json.erro;
  if (typeof json?.message === 'string') return json.message;
  if (resposta.status >= 400) return txt(resposta.raw, 500) || `A Sefin respondeu ${resposta.status}.`;
  return '';
}

async function conferirConvenio(cMun, material, tpAmb) {
  const url = `${bases(tpAmb).param}/${cMun}/convenio`;
  try {
    const res = await pedir(url, { pfx: material.pfx, senha: material.senha });
    const flag = res.json?.aderenteEmissorNacional ?? res.json?.AderenteEmissorNacional;
    if (flag === 0 || flag === '0' || flag === false) {
      throw new Error('Este município não liberou o emissor nacional da NFS-e. A nota não pode sair por esta API.');
    }
  } catch (err) {
    if (String(err.message || '').includes('não liberou')) throw err;
  }
}

async function coluna(db, tabela, nomes) {
  for (const nome of nomes) {
    if (await columnExists(db, tabela, nome)) return nome;
  }
  return '';
}

async function prestador(db) {
  const imCol = await coluna(db, 'TB_EMITENTE', ['INSC_MUNIC', 'INSCR_MUNIC', 'INSC_MUN', 'IM']);
  const simplesCol = await coluna(db, 'TB_EMITENTE', ['SIMPLES']);
  const cidadeJoin = hasTable('TB_CIDADE_SIS')
    ? 'LEFT JOIN TB_CIDADE_SIS C ON C.ID_CIDADE = E.ID_CIDADE'
    : '';
  const cidadeSel = hasTable('TB_CIDADE_SIS')
    ? 'C.NOME AS CIDADE, C.SIGLA_UF AS UF, COALESCE(C.ID_CIDADE, E.ID_CIDADE) AS ID_CIDADE'
    : 'CAST(NULL AS VARCHAR(80)) AS CIDADE, CAST(NULL AS VARCHAR(2)) AS UF, E.ID_CIDADE';
  const rows = await query(db, `
    SELECT FIRST 1 E.CNPJ, E.NOME, E.NOME_FANTA,
           ${simplesCol ? `E.${simplesCol}` : "CAST(NULL AS VARCHAR(1))"} AS SIMPLES,
           ${imCol ? `E.${imCol}` : "CAST(NULL AS VARCHAR(20))"} AS IM,
           ${cidadeSel}
    FROM TB_EMITENTE E
    ${cidadeJoin}`);
  const r = rows[0] || {};
  const cnpj = String(r.CNPJ || '').replace(/\D/g, '');
  const cMun = String(r.ID_CIDADE || '').replace(/\D/g, '');
  const simples = String(r.SIMPLES || '').trim().toUpperCase();
  return {
    cnpj,
    nome: txt(r.NOME_FANTA) || txt(r.NOME),
    im: txt(r.IM, 15),
    cMun: /^\d{7}$/.test(cMun) ? cMun : '',
    cidade: txt(r.CIDADE),
    uf: txt(r.UF),
    opSimpNacSugerido: simples === 'S' || simples === '1' ? '3' : '1',
  };
}

async function documentoCliente(db, idCliente, docSnapshot) {
  const doSnap = String(docSnapshot || '').replace(/\D/g, '');
  if (doSnap.length === 11 || doSnap.length === 14) return doSnap;
  if (!num(idCliente) || !hasTable('TB_CLIENTE')) return '';
  const temPf = hasTable('TB_CLI_PF') && await columnExists(db, 'TB_CLI_PF', 'CPF');
  const temPj = hasTable('TB_CLI_PJ') && await columnExists(db, 'TB_CLI_PJ', 'CNPJ');
  const rows = await query(db, `
    SELECT ${temPf ? 'PF.CPF' : "CAST(NULL AS VARCHAR(20))"} AS CPF,
           ${temPj ? 'PJ.CNPJ' : "CAST(NULL AS VARCHAR(20))"} AS CNPJ
    FROM TB_CLIENTE C
    ${temPf ? 'LEFT JOIN TB_CLI_PF PF ON PF.ID_CLIENTE = C.ID_CLIENTE' : ''}
    ${temPj ? 'LEFT JOIN TB_CLI_PJ PJ ON PJ.ID_CLIENTE = C.ID_CLIENTE' : ''}
    WHERE C.ID_CLIENTE = ?`, [num(idCliente)]);
  const doc = String(rows[0]?.CNPJ || rows[0]?.CPF || '').replace(/\D/g, '');
  return doc.length === 11 || doc.length === 14 ? doc : '';
}

function materialCertificado() {
  const f = certificado.getFiscalConfig();
  if (f.tipo === 'windows') {
    throw new Error('A NFS-e nacional usa o certificado A1 (.pfx) configurado na tela de serviço.');
  }
  if (!f.arquivoPfx || !f.senhaEnc) throw new Error('Configure o certificado A1 na tela de serviço antes de emitir a NFS-e.');
  const senha = certificado.abrirSenha(f.senhaEnc);
  if (!senha || !fs.existsSync(f.arquivoPfx)) throw new Error('Certificado A1 não encontrado ou senha inválida.');
  return {
    pfx: fs.readFileSync(f.arquivoPfx),
    senha,
    tpAmb: f.ambiente === 'producao' ? '1' : '2',
  };
}

async function proximoNumero(db, cnpj, serie) {
  const rows = await query(db, `
    SELECT COALESCE(MAX(CAST(N_DPS AS INTEGER)), 0) AS N
    FROM ${TABELA}
    WHERE CNPJ_PREST = ? AND SERIE = ?`, [cnpj, String(serie).padStart(5, '0')]);
  return num(rows[0]?.N) + 1;
}

function valorServico(os) {
  const calc = osMod._calcular(os);
  const itens = calc.itens.filter((it) => it.tipo === 'S');
  const valor = Math.round(itens.reduce((s, it) => s + num(it.total), 0) * 100) / 100;
  const descricao = itens.map((it) => txt(it.descricao)).filter(Boolean).join('; ');
  return { itens, valor: Math.max(0, valor), descricao };
}

async function emitir(idOs, usuario) {
  const cfg = configNfse();
  if (!/^\d{6}$/.test(cfg.cTribNac)) {
    throw new Error('Informe o código de tributação nacional da NFS-e em Serviços, na configuração.');
  }
  const material = materialCertificado();
  return osMod._comBase(async (db) => {
    await ensureNfseSchema(db);
    const os = await osMod._lerOs(db, idOs);
    if (!os) throw new Error('O.S não encontrada.');
    if (os.cancelada) throw new Error('O.S cancelada não emite NFS-e.');
    const atual = await ultimaDaOs(db, os.id);
    if (atual?.status === 'autorizada') throw new Error(`Esta O.S já tem NFS-e autorizada (${atual.chave}).`);
    const servico = valorServico(os);
    if (!servico.itens.length) throw new Error('A NFS-e cobre o serviço. Inclua ao menos um item de serviço (tipo 9) na O.S.');
    const loja = await prestador(db);
    if (loja.cnpj.length !== 14) throw new Error('O cadastro do emitente está sem CNPJ.');
    if (!/^\d{7}$/.test(loja.cMun)) {
      throw new Error('O emitente está sem município. No Clipp, grave a cidade do emitente para o código sair da TB_CIDADE_SIS.');
    }
    const docTomador = await documentoCliente(db, os.id_cliente, os.cliente?.documento);
    if (!docTomador) throw new Error('A NFS-e exige CPF ou CNPJ do cliente. Cadastre o documento antes de emitir.');
    const tpAmb = cfg.ambiente === 'producao' ? '1' : '2';
    await conferirConvenio(loja.cMun, material, tpAmb);
    const op = cfg.opSimpNac || loja.opSimpNacSugerido;
    const nDps = await proximoNumero(db, loja.cnpj, cfg.serie);
    const montada = xml.montarInfDps({
      tpAmb,
      cMun: loja.cMun,
      cnpj: loja.cnpj,
      serie: cfg.serie,
      nDps,
      im: cfg.im || loja.im,
      nomePrestador: loja.nome,
      opSimpNac: op,
      regApTribSN: cfg.regApTribSN,
      regEspTrib: cfg.regEspTrib,
      tomador: { doc: docTomador, nome: os.cliente?.nome || '' },
      cTribNac: cfg.cTribNac,
      cNbs: cfg.cNbs,
      descricao: servico.descricao || `Servico da O.S ${os.id}`,
      valor: servico.valor,
    });
    const chaves = xml.pemDoPfx(material.pfx, material.senha);
    const assinada = xml.assinarInfDps(montada.inf, montada.id, chaves.keyPem, chaves.certB64);
    const envio = await pedir(`${bases(tpAmb).sefin}/nfse`, {
      method: 'POST',
      body: { dpsXmlGZipB64: xml.gzipB64(assinada.xml) },
      pfx: material.pfx,
      senha: material.senha,
    });
    const chave = String(envio.json?.chaveAcesso || envio.json?.chave || '').replace(/\D/g, '');
    const ok = envio.status >= 200 && envio.status < 300 && /^\d{50}$/.test(chave);
    const id = await gerar(db);
    const arquivoDps = gravarArquivo(loja.cnpj, `${montada.id}-dps.xml`, assinada.xml);
    let arquivo = arquivoDps;
    let motivo = '';
    if (ok) {
      try {
        const autorizada = xml.gunzipB64(envio.json.nfseXmlGZipB64);
        arquivo = gravarArquivo(loja.cnpj, `${chave}.xml`, autorizada);
      } catch {
        motivo = 'NFS-e autorizada, mas o XML de retorno não pôde ser aberto.';
      }
    } else {
      motivo = mensagens(envio) || 'A Sefin não autorizou a DPS.';
    }
    await query(db, `
      INSERT INTO ${TABELA} (
        ID, ID_OS, SERIE, N_DPS, ID_DPS, CHAVE, STATUS, AMBIENTE, CNPJ_PREST, VLR, C_TRIB_NAC, MOTIVO, DH_EMISSAO, ARQUIVO
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ${sqlTimestamp()}, ?)`, [
      id, os.id, montada.serie, montada.nDps, montada.id, ok ? chave : null,
      ok ? 'autorizada' : 'rejeitada', tpAmb, loja.cnpj, servico.valor, cfg.cTribNac,
      txt(motivo, 1000) || null, arquivo,
    ]);
    await osMod._historico(db, os.id, usuario, ok
      ? `NFS-e autorizada ${chave}`
      : `NFS-e rejeitada: ${txt(motivo, 220)}`);
    if (!ok) throw new Error(motivo);
    return { nfse: await ultimaDaOs(db, os.id), ambiente: tpAmb === '1' ? 'producao' : 'homologacao' };
  });
}

async function consultar(idOs) {
  return comBase(async (db) => ({ nfse: await ultimaDaOs(db, idOs) }));
}

async function listar() {
  return comBase(async (db) => {
    await ensureNfseSchema(db);
    const rows = await query(db, `SELECT FIRST 40 * FROM ${TABELA} ORDER BY ID DESC`);
    return { notas: rows.map(mapNota) };
  });
}

async function danfseHtml(idOs) {
  return comBase(async (db) => {
    const nota = await ultimaDaOs(db, idOs);
    if (!nota || nota.status !== 'autorizada') throw new Error('Só há DANFSe de NFS-e autorizada.');
    const corpo = lerArquivo(nota.arquivo);
    if (!corpo) throw new Error('O XML desta NFS-e não está neste computador.');
    const loja = await prestador(db);
    return require('./nfse-danfse').html({ xml: corpo, nota, cidade: loja.cidade, uf: loja.uf });
  });
}

async function xmlDaOs(idOs) {
  return comBase(async (db) => {
    const nota = await ultimaDaOs(db, idOs);
    if (!nota?.arquivo) throw new Error('Esta O.S ainda não tem XML de NFS-e.');
    const corpo = lerArquivo(nota.arquivo);
    if (!corpo) throw new Error('O arquivo da NFS-e não está neste computador.');
    return { nome: `${nota.chave || nota.idDps || nota.id}.xml`, corpo };
  });
}

async function cancelar(idOs, body, usuario) {
  const material = materialCertificado();
  return osMod._comBase(async (db) => {
    await ensureNfseSchema(db);
    const nota = await ultimaDaOs(db, idOs);
    if (!nota || nota.status !== 'autorizada') throw new Error('Não há NFS-e autorizada para cancelar.');
    const loja = await prestador(db);
    const pedido = xml.montarPedidoCancelamento({
      tpAmb: nota.ambiente === 'producao' ? '1' : '2',
      cnpj: loja.cnpj || nota.cnpj,
      chave: nota.chave,
      cMotivo: String(body?.motivo || '1'),
      xMotivo: body?.texto,
    });
    const chaves = xml.pemDoPfx(material.pfx, material.senha);
    const assinada = xml.assinarInfDps(pedido.inf, pedido.id, chaves.keyPem, chaves.certB64);
    const xmlPedido = assinada.xml
      .replace('<DPS ', '<pedRegEvento ')
      .replace('</DPS>', '</pedRegEvento>');
    const envio = await pedir(`${bases(nota.ambiente === 'producao' ? '1' : '2').sefin}/nfse/${nota.chave}/eventos`, {
      method: 'POST',
      body: { pedidoRegistroEventoXmlGZipB64: xml.gzipB64(xmlPedido) },
      pfx: material.pfx,
      senha: material.senha,
    });
    if (envio.status < 200 || envio.status >= 300) {
      throw new Error(mensagens(envio) || 'A Sefin não cancelou a NFS-e.');
    }
    gravarArquivo(nota.cnpj, `${nota.chave}-cancelamento.xml`, xmlPedido);
    await query(db, `
      UPDATE ${TABELA} SET STATUS = 'cancelada', MOTIVO = ?, DH_PROC = ${sqlTimestamp()} WHERE ID = ?`, [
      txt(body?.texto, 1000) || null, nota.id,
    ]);
    await osMod._historico(db, num(idOs), usuario, `NFS-e cancelada ${nota.chave}`);
    return { nfse: await ultimaDaOs(db, idOs) };
  });
}

module.exports = {
  lerConfigPublica,
  salvarConfig,
  emitir,
  consultar,
  listar,
  cancelar,
  xmlDaOs,
  danfseHtml,
};
