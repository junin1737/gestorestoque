'use strict';
/**
 * Acesso online: conexão de SAÍDA (WebSocket) do computador servidor até o servidor de passagem.
 * Cada requisição recebida é repassada ao servidor HTTP interno do túnel (127.0.0.1:porta aleatória),
 * que o origem.js reconhece como remoto — nada que chega pela internet conta como computador servidor.
 */
const crypto = require('crypto');
const dns = require('dns');
const fs = require('fs');
const http = require('http');
const https = require('https');
const net = require('net');
const path = require('path');
const tls = require('tls');
const WebSocket = require('ws');
const { getAppDataDir } = require('./config');
const licenca = require('./licenca');
const aparelhos = require('./aparelhos');

const RELAY_URL = (process.env.GESTOR_RELAY_URL || 'wss://acesso.smsjrdeveloper.com.br').replace(/\/+$/, '');
const LINK_BASE = RELAY_URL.replace(/^ws/i, 'http');
const PEDACO = 256 * 1024;
const MAX_CORPO = 12 * 1024 * 1024;
const PING_MS = 25 * 1000;
const SEM_PONG_MS = 70 * 1000;
const ESPERA_MIN_MS = 2000;
const ESPERA_MAX_MS = 30 * 1000;
/** Tempo para abrir o túnel (DNS + conexão + TLS + resposta do servidor); redes de loja/4G podem ser lentas. */
const ABERTURA_MS = 30 * 1000;
/** Um tropeço isolado não vira aviso vermelho: só depois desta quantidade de falhas seguidas. */
const FALHAS_PARA_AVISO = 2;
const LOG_MAX_BYTES = 256 * 1024;
const TIMEOUT_REQ_MS = 85 * 1000;
const HOP = new Set(['connection', 'keep-alive', 'transfer-encoding', 'upgrade', 'te', 'trailer',
  'proxy-authorization', 'proxy-authenticate', 'content-length']);
/** Endereço por loja (<nse>.<domínio do servidor online>); mesmas regras do servidor de passagem. */
const DOMINIO_APELIDO = (() => {
  try {
    const h = new URL(LINK_BASE).hostname;
    if (/^[\d.]+$|^\[|localhost$/i.test(h) || h.split('.').length < 3) return '';
    return h.split('.').slice(1).join('.');
  } catch {
    return '';
  }
})();
const APELIDO_RE = /^(?=[a-z]*[0-9])[a-z0-9]{4,40}$/;
const ID_RE_TUNEL = /^[a-z2-7]{20,32}$/;
const RESERVADOS = new Set(['www', 'acesso', 'painel', 'api', 'admin', 'mail', 'smtp', 'ftp', 'webmail', 'cpanel', 'ns1', 'ns2']);
const APELIDO_REVER_MS = 10 * 60 * 1000;
const APELIDO_CONFIRMADO_MS = 6 * 60 * 60 * 1000;

let porta = 0;
let ws = null;
let timerReconexao = null;
let timerPing = null;
let ultimoPong = 0;
let espera = ESPERA_MIN_MS;
const recebendo = new Map();
const emAndamento = new Map();
const estado = { conectado: false, desde: null, ultimo_erro: null, apelido: null, falhas: 0 };
/** Últimos IPv4 que funcionaram: usados quando o DNS da loja falha ou demora. */
let ipsBons = [];
let timerApelido = null;

function arquivoConfig() {
  return path.join(getAppDataDir(), 'online.json');
}

function novoId() {
  const alfabeto = 'abcdefghijklmnopqrstuvwxyz234567';
  return [...crypto.randomBytes(20)].map((b) => alfabeto[b & 31]).join('');
}

let cfgCache = null;
function carregarConfig() {
  if (cfgCache) return cfgCache;
  let cfg = {};
  try {
    cfg = JSON.parse(fs.readFileSync(arquivoConfig(), 'utf8'));
  } catch { /* primeira vez */ }
  if (!/^[a-z2-7]{20,32}$/.test(String(cfg.tunelId || '')) || String(cfg.segredo || '').length < 32) {
    cfg = { ativo: false, tunelId: novoId(), segredo: crypto.randomBytes(32).toString('base64url') };
    salvarConfig(cfg);
  }
  cfgCache = cfg;
  return cfg;
}

function salvarConfig(cfg) {
  const tmp = `${arquivoConfig()}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(cfg, null, 2), { encoding: 'utf8', mode: 0o600 });
  fs.renameSync(tmp, arquivoConfig());
  cfgCache = cfg;
}

/** Registro do acesso online (online.log na pasta de dados) para diagnosticar a rede da loja. */
function registrar(msg) {
  try {
    const arq = path.join(getAppDataDir(), 'online.log');
    try {
      if (fs.statSync(arq).size > LOG_MAX_BYTES) fs.renameSync(arq, `${arq}.1`);
    } catch { /* ainda não existe */ }
    fs.appendFileSync(arq, `${new Date().toISOString()} ${msg}\n`, 'utf8');
  } catch { /* log nunca derruba o túnel */ }
}

/**
 * Endereço que o cliente salva nos favoritos. Não leva o código de pareamento e não muda
 * quando o túnel reconecta: /f/<nse> aponta de novo para o computador da loja.
 */
function linkGerado() {
  const apelido = apelidoDaLicenca();
  if (apelido) return `${LINK_BASE}/i/${apelido}`;
  const cfg = carregarConfig();
  if (!ID_RE_TUNEL.test(String(cfg.tunelId || ''))) return '';
  return `${LINK_BASE}/t/${cfg.tunelId}`;
}

function linkFavoritos() {
  const propria = String(licenca.situacao().url_propria || '');
  if (/^https:\/\/[a-z0-9.-]+\/mtgestoronline$/.test(propria)) return propria;
  const apelido = apelidoDaLicenca();
  if (apelido) return `${LINK_BASE}/f/${apelido}`;
  return linkGerado();
}

/** Link que funciona sem DNS do NSE: o computador do cliente é quem conhece o id do túnel. */
function linkEstavel() {
  const cfg = carregarConfig();
  if (!cfg.ativo || !estado.conectado || !ID_RE_TUNEL.test(String(cfg.tunelId || ''))) return '';
  return linkFavoritos();
}

function status() {
  const cfg = carregarConfig();
  const linkTunel = `${LINK_BASE}/t/${cfg.tunelId}`;
  const link = linkFavoritos();
  const out = {
    ativo: !!cfg.ativo,
    conectado: estado.conectado,
    desde: estado.desde,
    ultimo_erro: cfg.ativo && estado.falhas >= FALHAS_PARA_AVISO ? estado.ultimo_erro : null,
    link,
    link_gerado: linkGerado(),
    dominio_proprio: /^https:\/\/[a-z0-9.-]+\/mtgestoronline$/.test(String(licenca.situacao().url_propria || '')),
    servidor: LINK_BASE,
    aparelhos: aparelhos.listar(),
    validade: aparelhos.validade(),
  };
  if (cfg.ativo) {
    const p = aparelhos.codigoAtual();
    const pareamento = `${linkTunel}?p=${p.codigo}`;
    out.pareamento = { link: pareamento, expira_em: p.expira_em };
    out.pedidos = aparelhos.listarPedidos();
  }
  return out;
}

function apelidoDaLicenca() {
  if (!DOMINIO_APELIDO) return '';
  const lic = licenca.licencaAssinada();
  let nse = '';
  try {
    nse = String(JSON.parse(lic.payload).nse || '');
  } catch {
    return '';
  }
  const a = nse.toLowerCase().replace(/[^a-z0-9]/g, '');
  return APELIDO_RE.test(a) && !RESERVADOS.has(a) ? a : '';
}

function agendarApelido(ms) {
  if (timerApelido) clearTimeout(timerApelido);
  timerApelido = setTimeout(() => {
    timerApelido = null;
    verificarApelido();
  }, ms);
  timerApelido.unref?.();
}

/**
 * Usa <nse>.<domínio> como link só depois de confirmar que aquele endereço chega neste túnel
 * (o servidor de passagem devolve o hash do túnel); senão continua no link /t/<id>.
 */
function verificarApelido() {
  const apelido = apelidoDaLicenca();
  if (!apelido || !estado.conectado) {
    estado.apelido = null;
    return;
  }
  const host = `${apelido}.${DOMINIO_APELIDO}`;
  const esperado = crypto.createHash('sha256').update(carregarConfig().tunelId).digest('hex').slice(0, 16);
  const concluir = (ok) => {
    estado.apelido = ok ? `https://${host}` : null;
    agendarApelido(ok ? APELIDO_CONFIRMADO_MS : APELIDO_REVER_MS);
  };
  const req = https.get({
    host,
    path: '/tunel/saude',
    headers: { Accept: 'application/json' },
    lookup: lookupResiliente,
    timeout: 8000,
  }, (res) => {
    let txt = '';
    res.setEncoding('utf8');
    res.on('data', (c) => { if (txt.length < 2000) txt += c; });
    res.on('end', () => {
      let ok = false;
      try {
        ok = res.statusCode === 200 && JSON.parse(txt).tunel === esperado;
      } catch { /* resposta que não é do servidor de passagem */ }
      concluir(ok);
    });
  });
  req.on('timeout', () => req.destroy(new Error('timeout')));
  req.on('error', () => concluir(false));
}

function agendarReconexao() {
  if (timerReconexao || !carregarConfig().ativo) return;
  const ms = espera;
  espera = Math.min(espera * 2, ESPERA_MAX_MS);
  timerReconexao = setTimeout(() => {
    timerReconexao = null;
    conectar();
  }, ms);
  timerReconexao.unref?.();
}

function encerrarConexao() {
  if (timerPing) clearInterval(timerPing);
  timerPing = null;
  if (ws) {
    const w = ws;
    ws = null;
    try { w.terminate(); } catch { /* já fechado */ }
  }
  for (const req of emAndamento.values()) {
    try { req.destroy(); } catch { /* já encerrado */ }
  }
  emAndamento.clear();
  recebendo.clear();
  estado.conectado = false;
  estado.desde = null;
}

const resolverPublico = new dns.Resolver({ timeout: 4000, tries: 1 });
resolverPublico.setServers(['1.1.1.1', '8.8.8.8']);

/** DNS-over-HTTPS na Cloudflare (pelo IP): funciona mesmo com a porta 53 bloqueada para fora. */
function resolverDoh(host) {
  return new Promise((resolve, reject) => {
    const req = https.get({
      host: '1.1.1.1',
      path: `/dns-query?name=${encodeURIComponent(host)}&type=A`,
      headers: { Accept: 'application/dns-json' },
      timeout: 5000,
    }, (res) => {
      let txt = '';
      res.setEncoding('utf8');
      res.on('data', (c) => { txt += c; });
      res.on('end', () => {
        try {
          const ips = (JSON.parse(txt).Answer || []).filter((a) => a.type === 1).map((a) => a.data);
          if (ips.length) resolve(ips);
          else reject(new Error('sem resposta DoH'));
        } catch (e) {
          reject(e);
        }
      });
    });
    req.on('timeout', () => req.destroy(new Error('timeout DoH')));
    req.on('error', reject);
  });
}

/**
 * Só IPv4: o servidor online atende em IPv4 em qualquer rede, e muitas lojas têm IPv6 "meio
 * ligado" no roteador (o endereço existe, mas o pacote não sai) — a conexão ficava parada até
 * estourar o tempo. DNS do Windows primeiro; se falhar ou demorar 3 s, tenta 1.1.1.1/8.8.8.8 e
 * DNS por HTTPS ao mesmo tempo; se nada responder, usa o último IP que funcionou.
 */
function lookupResiliente(host, opts, cb) {
  if (typeof opts === 'function') { cb = opts; opts = {}; }
  const o = typeof opts === 'number' ? { family: opts } : { ...(opts || {}) };
  let pronto = false;
  let pendentes = 1;
  let primeiroErro = null;
  let alternativosIniciados = false;
  const responder = (ips) => (o.all ? cb(null, ips.map((ip) => ({ address: ip, family: 4 }))) : cb(null, ips[0], 4));
  const entregar = (ips) => {
    if (pronto) return;
    pronto = true;
    clearTimeout(timerAlternativos);
    responder(ips);
  };
  const falhou = (err) => {
    if (!primeiroErro) primeiroErro = err;
    pendentes -= 1;
    if (pendentes > 0 || pronto) return;
    if (!alternativosIniciados) {
      alternativos();
      return;
    }
    pronto = true;
    if (ipsBons.length) {
      registrar(`DNS falhou (${primeiroErro?.code || primeiroErro?.message}); usando último IP bom ${ipsBons[0]}`);
      responder(ipsBons);
      return;
    }
    cb(primeiroErro || new Error('DNS sem resposta'));
  };
  function alternativos() {
    if (alternativosIniciados || pronto) return;
    alternativosIniciados = true;
    pendentes += 2;
    resolverPublico.resolve4(host, (err, ips) => (!err && ips?.length ? entregar(ips) : falhou(err || new Error('sem IPv4'))));
    resolverDoh(host).then(entregar, falhou);
  }
  const timerAlternativos = setTimeout(alternativos, 3000);
  dns.lookup(host, { family: 4, all: true }, (err, lista) => {
    const ips = (lista || []).map((a) => a.address).filter((ip) => net.isIPv4(ip));
    if (!err && ips.length) entregar(ips);
    else falhou(err || new Error('sem IPv4'));
  });
}

/**
 * Conexão TLS com marcação das etapas, para o aviso dizer onde a rede da loja travou
 * (DNS, conexão, TLS ou resposta do servidor) em vez de só "tempo esgotado".
 */
function conexaoComEtapas(etapas) {
  return (options) => {
    const opts = { ...options, path: undefined };
    if (!opts.servername && opts.servername !== '') opts.servername = net.isIP(opts.host) ? '' : opts.host;
    const s = tls.connect(opts);
    s.once('lookup', (err, address) => { if (!err) etapas.dns = { ms: Date.now() - etapas.inicio, ip: address }; });
    s.once('connect', () => { etapas.tcp = Date.now() - etapas.inicio; });
    s.once('secureConnect', () => { etapas.tls = Date.now() - etapas.inicio; });
    return s;
  };
}

function descreverTravamento(etapas) {
  if (!etapas.dns) return 'o computador não achou o endereço do servidor online (DNS da loja/roteador não respondeu)';
  if (!etapas.tcp) return `a rede da loja não deixou abrir a conexão com ${etapas.dns.ip} (roteador, firewall ou internet instável)`;
  if (!etapas.tls) return 'a conexão segura não completou (antivírus ou firewall inspecionando HTTPS, ou internet muito lenta)';
  return 'o servidor online não respondeu à abertura do túnel (antivírus/proxy pode estar segurando a conexão)';
}

function enviar(obj) {
  if (ws && ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify(obj));
}

function conectar() {
  const cfg = carregarConfig();
  if (!cfg.ativo || !porta || ws) return;
  const lic = licenca.licencaAssinada();
  if (!lic) {
    estado.ultimo_erro = 'Licença não liberada neste computador.';
    agendarReconexao();
    return;
  }
  const etapas = { inicio: Date.now() };
  const sock = new WebSocket(`${RELAY_URL}/tunel/conectar`, {
    headers: {
      'X-Tunel-Id': cfg.tunelId,
      Authorization: `Bearer ${cfg.segredo}`,
      'X-Licenca': Buffer.from(JSON.stringify(lic), 'utf8').toString('base64'),
    },
    handshakeTimeout: ABERTURA_MS,
    lookup: lookupResiliente,
    createConnection: conexaoComEtapas(etapas),
    maxPayload: 2 * 1024 * 1024,
    perMessageDeflate: false,
  });
  ws = sock;

  sock.on('unexpected-response', (_req, res) => {
    let txt = '';
    res.setEncoding('utf8');
    res.on('data', (c) => { if (txt.length < 300) txt += c; });
    res.on('end', () => {
      estado.ultimo_erro = `Servidor online recusou a conexão (${res.statusCode}${txt ? `: ${txt.trim()}` : ''}).`;
      registrar(`recusado ${res.statusCode} ${txt.trim()}`);
    });
    estado.falhas += 1;
    if (ws === sock) {
      ws = null;
      agendarReconexao();
    }
    try { sock.terminate(); } catch { /* ignorado */ }
  });

  sock.on('open', () => {
    if (ws !== sock) return;
    estado.conectado = true;
    estado.desde = new Date().toISOString();
    estado.ultimo_erro = null;
    if (estado.falhas) registrar(`conectado depois de ${estado.falhas} falha(s) (dns ${etapas.dns?.ms}ms ${etapas.dns?.ip}, tcp ${etapas.tcp}ms, tls ${etapas.tls}ms, total ${Date.now() - etapas.inicio}ms)`);
    estado.falhas = 0;
    if (etapas.dns?.ip && net.isIPv4(etapas.dns.ip)) ipsBons = [etapas.dns.ip, ...ipsBons.filter((ip) => ip !== etapas.dns.ip)].slice(0, 4);
    espera = ESPERA_MIN_MS;
    ultimoPong = Date.now();
    agendarApelido(4000);
    timerPing = setInterval(() => {
      if (!licenca.licencaAssinada()) {
        estado.ultimo_erro = 'Licença não liberada neste computador.';
        encerrarConexao();
        agendarReconexao();
        return;
      }
      if (Date.now() - ultimoPong > SEM_PONG_MS) {
        estado.ultimo_erro = 'Conexão com o servidor online parou de responder.';
        registrar('sem pong: reconectando');
        encerrarConexao();
        agendarReconexao();
        return;
      }
      try { sock.send('ping'); } catch { /* close cuida */ }
    }, PING_MS);
    timerPing.unref?.();
  });

  sock.on('message', (data, binario) => {
    if (ws !== sock || binario) return;
    const txt = data.toString('utf8');
    if (txt === 'pong') {
      ultimoPong = Date.now();
      return;
    }
    let f;
    try {
      f = JSON.parse(txt);
    } catch {
      return;
    }
    tratarQuadro(f);
  });

  sock.on('close', (code, motivo) => {
    if (ws !== sock) return;
    if (code === 4000) estado.ultimo_erro = 'Outra instalação assumiu este acesso online.';
    else if (estado.conectado) estado.ultimo_erro = `Conexão online caiu (${code}${motivo?.length ? ` ${motivo}` : ''}). Reconectando…`;
    if (estado.conectado) registrar(`caiu ${code} ${motivo || ''}`);
    encerrarConexao();
    agendarReconexao();
  });

  sock.on('error', (err) => {
    if (ws !== sock) return;
    estado.falhas += 1;
    const tempo = /handshake has timed out/i.test(err.message || '');
    estado.ultimo_erro = tempo
      ? `Sem conexão com o servidor online: ${descreverTravamento(etapas)}. Tentando de novo…`
      : `Sem conexão com o servidor online (${err.code || err.message}). Tentando de novo…`;
    registrar(`falha ${estado.falhas}: ${err.code || err.message} | dns ${etapas.dns ? `${etapas.dns.ms}ms ${etapas.dns.ip}` : '-'} tcp ${etapas.tcp ?? '-'} tls ${etapas.tls ?? '-'} | ${Date.now() - etapas.inicio}ms`);
  });
}

function tratarQuadro(f) {
  const id = String(f?.id || '');
  if (!id) return;
  if (f.t === 'req') {
    const u = String(f.u || '');
    if (!u.startsWith('/') || u.startsWith('//')) {
      enviar({ t: 'res', id, s: 400, h: [], fim: true });
      return;
    }
    const r = { m: String(f.m || 'GET').toUpperCase(), u, h: Array.isArray(f.h) ? f.h : [], partes: [], tamanho: 0 };
    if (f.fim) despachar(id, r);
    else recebendo.set(id, r);
  } else if (f.t === 'req-parte') {
    const r = recebendo.get(id);
    if (!r) return;
    const b = Buffer.from(String(f.d || ''), 'base64');
    r.tamanho += b.length;
    if (r.tamanho > MAX_CORPO) {
      recebendo.delete(id);
      enviar({ t: 'res', id, s: 413, h: [], fim: true });
      return;
    }
    r.partes.push(b);
    if (f.fim) {
      recebendo.delete(id);
      despachar(id, r);
    }
  }
}

function despachar(id, r) {
  const headers = {};
  for (const par of r.h) {
    if (!Array.isArray(par) || par.length < 2) continue;
    const k = String(par[0]).toLowerCase();
    const v = String(par[1]);
    if (HOP.has(k)) continue;
    if (k === 'x-gestor-ip-remoto') headers[k] = v;
    else if (headers[k] != null) headers[k] += k === 'cookie' ? `; ${v}` : `, ${v}`;
    else headers[k] = v;
  }
  const corpo = Buffer.concat(r.partes);
  if (corpo.length || !['GET', 'HEAD'].includes(r.m)) headers['content-length'] = String(corpo.length);

  const req = http.request({ host: '127.0.0.1', port: porta, method: r.m, path: r.u, headers, timeout: TIMEOUT_REQ_MS }, (res) => {
    const h = [];
    for (let i = 0; i + 1 < res.rawHeaders.length; i += 2) {
      if (!HOP.has(res.rawHeaders[i].toLowerCase())) h.push([res.rawHeaders[i], res.rawHeaders[i + 1]]);
    }
    enviar({ t: 'res', id, s: res.statusCode, h, fim: false });
    let buf = [];
    let tam = 0;
    const descarregar = (fim) => {
      const b = Buffer.concat(buf);
      buf = [];
      tam = 0;
      enviar({ t: 'res-parte', id, d: b.toString('base64'), fim });
    };
    res.on('data', (c) => {
      buf.push(c);
      tam += c.length;
      while (tam >= PEDACO) {
        const b = Buffer.concat(buf);
        enviar({ t: 'res-parte', id, d: b.subarray(0, PEDACO).toString('base64'), fim: false });
        const resto = b.subarray(PEDACO);
        buf = resto.length ? [resto] : [];
        tam = resto.length;
      }
    });
    res.on('end', () => {
      emAndamento.delete(id);
      descarregar(true);
    });
    res.on('error', () => {
      emAndamento.delete(id);
      descarregar(true);
    });
  });
  emAndamento.set(id, req);
  req.on('timeout', () => req.destroy(new Error('timeout')));
  req.on('error', () => {
    if (!emAndamento.has(id)) return;
    emAndamento.delete(id);
    enviar({ t: 'res', id, s: 502, h: [['content-type', 'text/plain; charset=utf-8']], fim: false });
    enviar({ t: 'res-parte', id, d: Buffer.from('Falha ao processar no computador da loja.').toString('base64'), fim: true });
  });
  req.end(corpo.length ? corpo : undefined);
}

/** Liga ou desliga o acesso online (só pela tela de serviço do computador servidor). */
function definirAtivo(ativo) {
  const cfg = { ...carregarConfig(), ativo: !!ativo };
  salvarConfig(cfg);
  if (timerReconexao) clearTimeout(timerReconexao);
  timerReconexao = null;
  espera = ESPERA_MIN_MS;
  encerrarConexao();
  estado.ultimo_erro = null;
  estado.falhas = 0;
  if (cfg.ativo) conectar();
  return status();
}

/** Gera novo endereço/segredo: link, QR Codes e aparelhos autorizados antigos deixam de funcionar. */
function novoEndereco() {
  const atual = carregarConfig();
  aparelhos.revogarTodos();
  estado.apelido = null;
  salvarConfig({ ativo: atual.ativo, tunelId: novoId(), segredo: crypto.randomBytes(32).toString('base64url') });
  return definirAtivo(atual.ativo);
}

function iniciar({ porta: p }) {
  porta = Number(p) || 0;
  if (carregarConfig().ativo) conectar();
}

module.exports = {
  RELAY_URL,
  iniciar,
  status,
  linkEstavel,
  definirAtivo,
  novoEndereco,
};
