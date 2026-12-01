/**
 * Servidor de passagem do acesso online do Gestor Estoque.
 *
 * - O Gestor (PC da loja) abre um WebSocket de SAÍDA para /tunel/conectar, apresentando a licença
 *   assinada pelo painel (Ed25519) e o segredo do túnel. Nenhuma porta é aberta na loja e o
 *   Firebird nunca é exposto.
 * - Cada túnel é um Durable Object (um por loja). O celular entra por /t/<id> (vindo do QR Code),
 *   recebe o cookie de roteamento e todas as requisições seguintes são repassadas pelo WebSocket.
 * - Autenticação de usuário, permissões e pareamento de aparelho continuam sendo feitos pelo Gestor.
 */

// Par da LICENCA_PRIVATE_KEY do servidor de licenças (mesma chave pública embutida no Gestor).
const CHAVE_PUBLICA_SPKI = 'MCowBQYDK2VwAyEAVzRoulQmBLiOEDO+6ohBDvRKXTPWppJNBfHRLROAlq8=';
const APLICACAO = 'GestorEstoque';
const ID_RE = /^[a-z2-7]{20,32}$/;
const COOKIE_TUNEL = 'gestor_tunel';
/** Corpo máximo de requisição (fotos da chave já chegam reduzidas pelo painel). */
const MAX_CORPO = 12 * 1024 * 1024;
const MAX_RESPOSTA = 50 * 1024 * 1024;
/** Pedaço de corpo por mensagem do WebSocket (base64 cresce ~33%; fica bem abaixo de 1 MiB). */
const PEDACO = 256 * 1024;
const TIMEOUT_MS = 90 * 1000;
const LIMITE_POR_MINUTO = 600;
/** O Gestor manda "ping" a cada 25 s; sem ping há mais que isso, a conexão está morta (queda de internet). */
const SEM_PING_MS = 90 * 1000;
const WS_ABERTO = 1;
/** Endereço por loja: <nse>.<domínio>, apontando para o túnel da instalação dona daquele NSE. */
const DOMINIO_PADRAO = 'smsjrdeveloper.com.br';
/** O NSE do Clipp sempre tem dígitos; subdomínios só com letras (blog, loja…) seguem para a origem. */
const APELIDO_RE = /^(?=[a-z]*[0-9])[a-z0-9]{4,40}$/;
const RESERVADOS = new Set(['www', 'acesso', 'painel', 'api', 'admin', 'mail', 'smtp', 'ftp', 'webmail', 'cpanel', 'ns1', 'ns2']);
const CACHE_APELIDO_MS = 60 * 1000;

const enc = new TextEncoder();
const dec = new TextDecoder();

function b64ParaBytes(b64) {
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i += 1) out[i] = bin.charCodeAt(i);
  return out;
}

function bytesParaB64(bytes) {
  let bin = '';
  const passo = 0x8000;
  for (let i = 0; i < bytes.length; i += passo) {
    bin += String.fromCharCode.apply(null, bytes.subarray(i, i + passo));
  }
  return btoa(bin);
}

async function sha256Hex(texto) {
  const h = new Uint8Array(await crypto.subtle.digest('SHA-256', enc.encode(texto)));
  return [...h].map((b) => b.toString(16).padStart(2, '0')).join('');
}

function iguaisTempoConstante(a, b) {
  const x = enc.encode(String(a));
  const y = enc.encode(String(b));
  if (x.length !== y.length) return false;
  return crypto.subtle.timingSafeEqual(x, y);
}

let chavePublica = null;
async function obterChavePublica() {
  if (!chavePublica) {
    chavePublica = await crypto.subtle.importKey('spki', b64ParaBytes(CHAVE_PUBLICA_SPKI), { name: 'Ed25519' }, false, ['verify']);
  }
  return chavePublica;
}

/** Licença do cabeçalho X-Licenca (base64 de {payload, sig}) → dados, se assinada, liberada e válida. */
async function verificarLicenca(valor) {
  let lic;
  try {
    lic = JSON.parse(dec.decode(b64ParaBytes(String(valor || ''))));
  } catch {
    return { ok: false, erro: 'Licença ilegível.' };
  }
  if (!lic || typeof lic.payload !== 'string' || typeof lic.sig !== 'string') return { ok: false, erro: 'Licença em formato inválido.' };
  let assinaturaOk = false;
  try {
    assinaturaOk = await crypto.subtle.verify({ name: 'Ed25519' }, await obterChavePublica(), b64ParaBytes(lic.sig), enc.encode(lic.payload));
  } catch {
    assinaturaOk = false;
  }
  if (!assinaturaOk) return { ok: false, erro: 'Assinatura da licença inválida.' };
  let dados;
  try {
    dados = JSON.parse(lic.payload);
  } catch {
    return { ok: false, erro: 'Licença ilegível.' };
  }
  if (dados.v !== 1 || !dados.cnpj) return { ok: false, erro: 'Licença incompleta.' };
  if (dados.app && dados.app !== APLICACAO) return { ok: false, erro: 'Licença de outra aplicação.' };
  if (dados.status !== 'liberado') return { ok: false, erro: 'Licença não liberada.' };
  if (!(new Date(dados.valido_ate).getTime() > Date.now())) return { ok: false, erro: 'Licença vencida.' };
  return { ok: true, dados };
}

function lerCookie(request, nome) {
  const raw = request.headers.get('Cookie') || '';
  for (const parte of raw.split(';')) {
    const i = parte.indexOf('=');
    if (i < 0) continue;
    if (parte.slice(0, i).trim() === nome) return decodeURIComponent(parte.slice(i + 1).trim());
  }
  return '';
}

/** Cookies do aparelho e da sessão. Sem Expires/Max-Age o navegador apaga ao fechar. */
const COOKIES_LONGOS = {
  gestor_aparelho: 365 * 24 * 60 * 60,
  gestor_sessao: 16 * 60 * 60,
};

function nomeAparelhoLoja(id) {
  return `gestor_aparelho_${id}`;
}

function prazoCookie(nome) {
  if (nome === 'gestor_sessao') return COOKIES_LONGOS.gestor_sessao;
  if (nome === 'gestor_aparelho' || nome.startsWith('gestor_aparelho_')) return COOKIES_LONGOS.gestor_aparelho;
  return 0;
}

/** Cada loja no mesmo endereço guarda o próprio aparelho. O cookie único era trocado ao ir da matriz para a filial. */
function cookieParaLoja(raw, id) {
  const nome = nomeAparelhoLoja(id);
  let token = '';
  const partes = [];
  for (const parte of String(raw || '').split(';')) {
    const i = parte.indexOf('=');
    if (i <= 0) continue;
    const n = parte.slice(0, i).trim();
    if (n === nome) token = parte.slice(i + 1).trim();
    else if (n === 'gestor_aparelho' || n.startsWith('gestor_aparelho_') || n === COOKIE_TUNEL) continue;
    else partes.push(parte.trim());
  }
  if (token) partes.push(`gestor_aparelho=${token}`);
  return partes.filter(Boolean).join('; ');
}

function separarCookieAparelho(resp, id) {
  const headers = new Headers();
  for (const [k, v] of resp.headers) {
    if (k.toLowerCase() !== 'set-cookie') headers.append(k, v);
  }
  const lista = typeof resp.headers.getSetCookie === 'function' ? resp.headers.getSetCookie() : [];
  const nome = nomeAparelhoLoja(id);
  for (const c of lista) {
    headers.append('Set-Cookie', /^gestor_aparelho=/.test(c) ? c.replace(/^gestor_aparelho=/, `${nome}=`) : c);
  }
  headers.append('Set-Cookie', 'gestor_aparelho=; Path=/; Max-Age=0; Secure; HttpOnly; SameSite=Lax');
  return new Response(resp.body, { status: resp.status, statusText: resp.statusText, headers });
}

function garantirExpiracao(cookie) {
  const nome = String(cookie).split('=')[0].trim();
  const max = prazoCookie(nome);
  if (!max || /(?:^|;)\s*max-age\s*=\s*0\b/i.test(cookie)) return cookie;
  let out = String(cookie);
  if (!/(?:^|;)\s*max-age\s*=/i.test(out)) out += `; Max-Age=${max}`;
  if (!/(?:^|;)\s*expires\s*=/i.test(out)) out += `; Expires=${new Date(Date.now() + max * 1000).toUTCString()}`;
  if (!/(?:^|;)\s*path\s*=/i.test(out)) out += '; Path=/';
  if (!/(?:^|;)\s*secure\b/i.test(out)) out += '; Secure';
  if (!/(?:^|;)\s*httponly\b/i.test(out)) out += '; HttpOnly';
  if (!/(?:^|;)\s*samesite\s*=/i.test(out)) out += '; SameSite=Lax';
  return out;
}

/**
 * O cookie que sai do Gestor passa pelo túnel e pode chegar sem prazo, virando cookie de sessão.
 * Aqui ele é regravado com validade, e um cookie já existente é renovado a cada visita.
 */
function reforcarCookies(request, resp) {
  const headers = new Headers();
  for (const [k, v] of resp.headers) {
    if (k.toLowerCase() === 'set-cookie') continue;
    headers.append(k, v);
  }
  const lista = typeof resp.headers.getSetCookie === 'function'
    ? resp.headers.getSetCookie()
    : [...resp.headers].filter(([k]) => k.toLowerCase() === 'set-cookie').map(([, v]) => v);
  const definidos = new Set();
  for (const c of lista) {
    const ajustado = garantirExpiracao(c);
    headers.append('Set-Cookie', ajustado);
    definidos.add(ajustado.split('=')[0].trim());
  }
  const raw = request?.headers?.get('Cookie') || '';
  for (const parte of raw.split(';')) {
    const i = parte.indexOf('=');
    if (i <= 0) continue;
    const nome = parte.slice(0, i).trim();
    if (nome === 'gestor_aparelho' || !prazoCookie(nome) || definidos.has(nome)) continue;
    const valor = parte.slice(i + 1).trim();
    if (!valor || valor.length > 2000) continue;
    headers.append('Set-Cookie', garantirExpiracao(`${nome}=${valor}`));
  }
  return new Response(resp.body, { status: resp.status, statusText: resp.statusText, headers });
}

function comSeguranca(resp, request) {
  const r = request ? reforcarCookies(request, resp) : new Response(resp.body, resp);
  r.headers.set('Strict-Transport-Security', 'max-age=31536000');
  return r;
}

function pagina(titulo, texto, status = 200, recarregar = false) {
  const acao = recarregar
    ? `<p><button type="button" onclick="location.reload()" style="margin-top:8px;padding:10px 16px;border:0;border-radius:8px;background:#1e3a5f;color:#fff;font-weight:600;cursor:pointer">Tentar de novo</button></p>
<script>setTimeout(function(){location.reload()},5000)</script>`
    : '';
  const html = `<!doctype html><html lang="pt-BR"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1"><title>${titulo}</title>
<style>body{margin:0;font-family:system-ui,-apple-system,Segoe UI,Roboto,sans-serif;background:#f4f6f9;color:#1a1f26;display:grid;place-items:center;min-height:100vh}
main{max-width:420px;padding:28px;text-align:center}h1{color:#1e3a5f;font-size:22px}p{color:#5a6577;line-height:1.5}
.logo{width:72px;height:72px;border-radius:18px;background:#1e3a5f;color:#fff;font:700 28px system-ui;display:grid;place-items:center;margin:0 auto 16px}</style>
</head><body><main><div class="logo">MT</div><h1>${titulo}</h1><p>${texto}</p>${acao}<p style="font-size:13px">MT Automações · (34) 3674-1937</p></main></body></html>`;
  return new Response(html, {
    status,
    headers: { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' },
  });
}

function apelidoDaNse(nse) {
  const a = String(nse || '').toLowerCase().replace(/[^a-z0-9]/g, '');
  return APELIDO_RE.test(a) && !RESERVADOS.has(a) ? a : '';
}

/** Subdomínio de um host do domínio (só um nível), ou '' se não for endereço de loja. */
function apelidoDoHost(hostname, dominio) {
  const h = String(hostname || '').toLowerCase();
  if (!h.endsWith(`.${dominio}`)) return '';
  const sub = h.slice(0, -(dominio.length + 1));
  return APELIDO_RE.test(sub) && !RESERVADOS.has(sub) ? sub : '';
}

const cacheApelidos = new Map();
function urlPropriaSegura(v) {
  try {
    const u = new URL(String(v || ''));
    if (u.protocol !== 'https:') return '';
    if (u.pathname !== '/mtgestoronline') return '';
    const host = u.hostname.toLowerCase();
    if (!host || host === 'smsjrdeveloper.com.br' || host.endsWith('.smsjrdeveloper.com.br')) return '';
    return `${u.origin}/mtgestoronline`;
  } catch {
    return '';
  }
}

async function registroApelido(env, apelido) {
  let tunel = '';
  let anterior = '';
  let urlLoja = '';
  try {
    const r = await env.APELIDO.get(env.APELIDO.idFromName(apelido)).fetch('https://apelido/');
    const j = await r.json();
    tunel = String(j.tunel || '');
    anterior = String(j.anterior || '');
    urlLoja = String(j.url || '');
  } catch { /* trata como inexistente */ }
  if (!ID_RE.test(tunel)) tunel = '';
  if (!ID_RE.test(anterior)) anterior = '';
  return { tunel, anterior, url: urlPropriaSegura(urlLoja) };
}

function cookiesDaRequisicao(request) {
  const map = new Map();
  for (const parte of (request.headers.get('Cookie') || '').split(';')) {
    const i = parte.indexOf('=');
    if (i <= 0) continue;
    map.set(parte.slice(0, i).trim(), parte.slice(i + 1).trim());
  }
  return map;
}

function cookieLongo(nome, valor) {
  return `${nome}=${valor}; Path=/; Max-Age=31536000; Secure; HttpOnly; SameSite=Lax`;
}

/** /f/<nse> é o link dos favoritos: a cada abertura aponta para o túnel atual e mantém o aparelho já autorizado. */
function entradaFavorito(request, apelido, reg) {
  const url = new URL(request.url);
  let destino = '/';
  if (url.searchParams.get('mt') === '1') destino = '/?mt=1';
  else if (url.searchParams.get('contador') === '1') destino = '/?contador=1';
  const resp = new Response(null, {
    status: 302,
    headers: { Location: destino, 'Cache-Control': 'no-store' },
  });
  resp.headers.append('Set-Cookie', cookieLongo(COOKIE_TUNEL, reg.tunel));
  const cookies = cookiesDaRequisicao(request);
  // O cookie do túnel atual vem primeiro: cada liberação (QR Code ou "Solicitar acesso") grava só ele.
  // Antes o do endereço da loja vinha na frente, guardava a chave de uma liberação anterior e era
  // copiado por cima da chave nova a cada abertura pelo favorito: o aparelho pedia liberação de novo.
  const nomes = [`gestor_aparelho_${reg.tunel}`, `gestor_aparelho_${apelido}`];
  if (reg.anterior) nomes.push(`gestor_aparelho_${reg.anterior}`);
  let token = '';
  for (const nome of nomes) {
    const valor = cookies.get(nome);
    if (valor) { token = valor; break; }
  }
  if (token) {
    resp.headers.append('Set-Cookie', cookieLongo(`gestor_aparelho_${reg.tunel}`, token));
    resp.headers.append('Set-Cookie', cookieLongo(`gestor_aparelho_${apelido}`, token));
  }
  return resp;
}

async function tunelDoApelido(env, apelido) {
  const hit = cacheApelidos.get(apelido);
  if (hit && Date.now() - hit.em < CACHE_APELIDO_MS) return hit.tunel;
  let tunel = '';
  try {
    const r = await env.APELIDO.get(env.APELIDO.idFromName(apelido)).fetch('https://apelido/');
    tunel = String((await r.json()).tunel || '');
  } catch { /* trata como inexistente */ }
  if (!ID_RE.test(tunel)) tunel = '';
  if (cacheApelidos.size > 5000) cacheApelidos.clear();
  cacheApelidos.set(apelido, { tunel, em: Date.now() });
  return tunel;
}

async function registrarApelido(env, apelido, tunel, cnpj, url) {
  try {
    const r = await env.APELIDO.get(env.APELIDO.idFromName(apelido)).fetch('https://apelido/', {
      method: 'PUT',
      body: JSON.stringify({ tunel, cnpj, url: urlPropriaSegura(url) }),
    });
    if (r.ok) cacheApelidos.set(apelido, { tunel, em: Date.now() });
  } catch { /* o Gestor continua usando o link /t/ */ }
}

/**
 * Todas as lojas dividem o mesmo endereço (acesso.<domínio>): o painel compara este identificador
 * a cada resposta e recarrega se o navegador passou a falar com outra loja (outra aba leu outro QR Code).
 * Se o painel já conhece a sua loja e manda X-Gestor-Loja, a requisição de outra loja nem chega ao Gestor.
 */
async function encaminharAoTunel(env, request, id) {
  const loja = (await sha256Hex(`loja:${id}`)).slice(0, 16);
  const esperada = request.headers.get('X-Gestor-Loja');
  if (esperada && esperada !== loja) {
    return new Response(JSON.stringify({
      ok: false,
      code: 'LOJA_TROCADA',
      error: 'Este navegador passou a acessar outra loja.',
    }), {
      status: 409,
      headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', 'X-Gestor-Loja': loja },
    });
  }
  // Cabeçalhos internos nunca vêm do cliente.
  const headers = new Headers(request.headers);
  for (const k of [...headers.keys()]) if (k.startsWith('x-relay-')) headers.delete(k);
  headers.delete('x-gestor-loja');
  const cookieLoja = cookieParaLoja(headers.get('Cookie'), id);
  if (cookieLoja) headers.set('Cookie', cookieLoja);
  else headers.delete('Cookie');
  const stub = env.TUNEL.get(env.TUNEL.idFromName(id));
  const resp = await stub.fetch(new Request(request, { headers }));
  if (resp.status === 101) return resp;
  const marcada = separarCookieAparelho(resp, id);
  marcada.headers.set('X-Gestor-Loja', loja);
  return marcada;
}

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    const dominio = String(env.DOMINIO || DOMINIO_PADRAO).toLowerCase();

    if (url.pathname === '/tunel/conectar') {
      if (request.headers.get('Upgrade') !== 'websocket') return new Response('WebSocket esperado.', { status: 426 });
      const id = String(request.headers.get('X-Tunel-Id') || '');
      if (!ID_RE.test(id)) return new Response('Túnel inválido.', { status: 400 });
      const lic = await verificarLicenca(request.headers.get('X-Licenca'));
      if (!lic.ok) return new Response(lic.erro, { status: 403 });
      const headers = new Headers(request.headers);
      headers.set('X-Relay-Cnpj', String(lic.dados.cnpj));
      headers.set('X-Relay-Nse', String(lic.dados.nse || ''));
      headers.set('X-Relay-Apelido', apelidoDaNse(lic.dados.nse));
      const stub = env.TUNEL.get(env.TUNEL.idFromName(id));
      const resp = await stub.fetch(new Request(request, { headers }));
      // O NSE vem da licença assinada: só a instalação dona dele aponta o endereço para o seu túnel.
      const apelido = apelidoDaNse(lic.dados.nse);
      if (resp.status === 101 && apelido) {
        ctx.waitUntil(registrarApelido(env, apelido, id, String(lic.dados.cnpj), urlPropriaSegura(lic.dados.url_propria)));
      }
      return resp;
    }

    if (url.hostname.toLowerCase() !== `acesso.${dominio}`) {
      const apelido = apelidoDoHost(url.hostname, dominio);
      const tunel = apelido ? await tunelDoApelido(env, apelido) : '';
      if (!tunel) {
        // A rota curinga também pega outros subdomínios do site: esses seguem para a origem normal.
        if (!apelido) return fetch(request);
        return comSeguranca(pagina('Endereço não encontrado', 'Nenhuma loja está usando este endereço. Confira o endereço ou leia o QR Code de acesso online na tela do Gestor Estoque, no computador da loja.', 404), request);
      }
      if (url.pathname === '/tunel/saude') {
        const resp = Response.json({ ok: true, tunel: (await sha256Hex(tunel)).slice(0, 16) }, { headers: { 'Cache-Control': 'no-store' } });
        return comSeguranca(resp, request);
      }
      return comSeguranca(await encaminharAoTunel(env, request, tunel), request);
    }

    const estado = url.pathname.match(/^\/t\/([a-z2-7]{20,32})\/estado$/);
    if (estado && request.method === 'GET') {
      const stub = env.TUNEL.get(env.TUNEL.idFromName(estado[1]));
      const r = await stub.fetch('https://tunel/tunel/estado');
      return comSeguranca(new Response(r.body, r));
    }

    const entrada = url.pathname.match(/^\/t\/([a-z2-7]{20,32})\/?$/);
    if (entrada) {
      const codigo = url.searchParams.get('p') || '';
      let destino = '/';
      if (/^[A-Za-z0-9_-]{16,64}$/.test(codigo)) destino = `/parear?c=${codigo}`;
      else if (url.searchParams.get('mt') === '1') destino = '/?mt=1';
      else if (url.searchParams.get('contador') === '1') destino = '/?contador=1';
      const resp = new Response(null, { status: 302, headers: { Location: destino } });
      resp.headers.append('Set-Cookie', `${COOKIE_TUNEL}=${entrada[1]}; Path=/; Max-Age=31536000; HttpOnly; Secure; SameSite=Lax`);
      return comSeguranca(resp, request);
    }

    const favorito = url.pathname.match(/^\/(?:f|i)\/([a-z0-9]{4,40})\/?$/);
    if (favorito && request.method === 'GET') {
      const apelido = favorito[1];
      const interno = url.pathname.startsWith('/i/');
      if (!APELIDO_RE.test(apelido) || RESERVADOS.has(apelido)) {
        return comSeguranca(pagina('Endereço não encontrado', 'Nenhuma loja está usando este endereço. Confira o link fixo na tela do Gestor Estoque, no computador da loja.', 404), request);
      }
      const reg = await registroApelido(env, apelido);
      if (!reg.tunel) {
        return comSeguranca(pagina('Loja desconectada', 'O computador da loja ainda não conectou com este endereço. A página tenta de novo sozinha.', 503, true), request);
      }
      if (!interno && reg.url && request.headers.get('x-gestor-interno') !== '1') {
        return comSeguranca(Response.redirect(reg.url, 302), request);
      }
      return comSeguranca(entradaFavorito(request, apelido, reg), request);
    }

    const id = lerCookie(request, COOKIE_TUNEL);
    if (!ID_RE.test(id)) {
      return comSeguranca(pagina('Gestor Estoque', 'Para acessar pela internet, leia o QR Code de acesso online na tela do Gestor Estoque, no computador da loja.'), request);
    }
    return comSeguranca(await encaminharAoTunel(env, request, id), request);
  },
};

/** Um por endereço de loja (NSE): guarda para qual túnel ele aponta e de qual CNPJ é. */
export class Apelido {
  constructor(ctx) {
    this.ctx = ctx;
  }

  async fetch(request) {
    if (request.method === 'PUT') {
      let dados;
      try {
        dados = await request.json();
      } catch {
        return new Response('Inválido.', { status: 400 });
      }
      const tunel = String(dados?.tunel || '');
      const cnpj = String(dados?.cnpj || '');
      if (!ID_RE.test(tunel) || !cnpj) return new Response('Inválido.', { status: 400 });
      const atual = await this.ctx.storage.get('apelido');
      if (atual && atual.cnpj !== cnpj) return new Response('Endereço pertence a outra empresa.', { status: 409 });
      const url = urlPropriaSegura(dados.url);
      if (!atual || atual.tunel !== tunel || String(atual.url || '') !== url) {
        const proximo = { tunel, cnpj, url, desde: atual?.desde || new Date().toISOString() };
        if (atual?.tunel && atual.tunel !== tunel) proximo.anterior = atual.tunel;
        else if (atual?.anterior) proximo.anterior = atual.anterior;
        await this.ctx.storage.put('apelido', proximo);
      }
      return new Response('ok');
    }
    const atual = await this.ctx.storage.get('apelido');
    return Response.json({ tunel: atual?.tunel || '', anterior: atual?.anterior || '', url: atual?.url || '' });
  }
}

/** Cabeçalhos que não atravessam o túnel (conexão/Cloudflare). */
const HOP = new Set(['connection', 'keep-alive', 'transfer-encoding', 'upgrade', 'te', 'trailer',
  'proxy-authorization', 'proxy-authenticate', 'content-length', 'host']);

export class Tunel {
  constructor(ctx, env) {
    this.ctx = ctx;
    this.env = env;
    this.pendentes = new Map();
    this.acessos = new Map();
    this.ctx.setWebSocketAutoResponse(new WebSocketRequestResponsePair('ping', 'pong'));
  }

  async fetch(request) {
    const url = new URL(request.url);
    if (url.pathname === '/tunel/conectar') return this.conectar(request);
    if (url.pathname === '/tunel/estado') {
      return Response.json({ ok: true, online: this.conexoesVivas().length > 0 }, { headers: { 'Cache-Control': 'no-store' } });
    }
    return this.encaminhar(request);
  }

  async conectar(request) {
    const segredo = String(request.headers.get('Authorization') || '').replace(/^Bearer\s+/i, '');
    if (segredo.length < 32) return new Response('Segredo do túnel ausente.', { status: 401 });
    const cnpj = request.headers.get('X-Relay-Cnpj') || '';
    const hash = await sha256Hex(segredo);
    const vinculo = await this.ctx.storage.get('vinculo');
    if (!vinculo) {
      // Primeiro uso: o túnel fica preso a este segredo e a esta empresa.
      await this.ctx.storage.put('vinculo', { hash, cnpj, criado_em: new Date().toISOString() });
    } else if (!iguaisTempoConstante(vinculo.hash, hash) || vinculo.cnpj !== cnpj) {
      return new Response('Túnel pertence a outra instalação.', { status: 403 });
    }

    const apelidoRota = String(request.headers.get('X-Relay-Apelido') || '');
    const tunelId = String(request.headers.get('X-Tunel-Id') || '');
    if (APELIDO_RE.test(apelidoRota) && ID_RE.test(tunelId)) {
      await this.ctx.storage.put('rota', { apelido: apelidoRota, tunelId });
    }

    for (const antigo of this.ctx.getWebSockets('gestor')) {
      try { antigo.close(4000, 'Substituido por nova conexao'); } catch { /* já fechado */ }
    }
    const par = new WebSocketPair();
    const [cliente, servidor] = Object.values(par);
    this.ctx.acceptWebSocket(servidor, ['gestor']);
    servidor.serializeAttachment({ cnpj, desde: Date.now() });
    return new Response(null, { status: 101, webSocket: cliente });
  }

  limitado(ip) {
    const agora = Date.now();
    let r = this.acessos.get(ip);
    if (!r || agora - r.inicio > 60000) {
      r = { inicio: agora, n: 0 };
      this.acessos.set(ip, r);
      if (this.acessos.size > 5000) this.acessos.clear();
    }
    r.n += 1;
    return r.n > LIMITE_POR_MINUTO;
  }

  /**
   * Conexões da loja que podem atender, da mais nova para a mais antiga.
   * Depois de uma queda, a conexão antiga fica na lista (fechando, ou aberta sem resposta) junto da nova.
   */
  conexoesVivas() {
    const agora = Date.now();
    const vivas = [];
    for (const ws of this.ctx.getWebSockets('gestor')) {
      if (ws.readyState !== WS_ABERTO) continue;
      const desde = Number(ws.deserializeAttachment()?.desde) || 0;
      // O carimbo só existe depois de um ping automático. Na hibernação ele some, e a
      // conexão aberta da outra loja (sem tráfego) era fechada na hora — a tela dizia
      // "Loja desconectada" com o Gestor aberto. Sem carimbo, a conexão continua válida.
      let ping = 0;
      try {
        ping = this.ctx.getWebSocketAutoResponseTimestamp(ws)?.getTime() || 0;
      } catch { /* carimbo indisponível */ }
      if (ping && agora - ping > SEM_PING_MS) {
        try { ws.close(4001, 'Sem ping'); } catch { /* já fechado */ }
        continue;
      }
      vivas.push({ ws, desde });
    }
    return vivas.sort((a, b) => b.desde - a.desde).map((v) => v.ws);
  }

  async encaminhar(request) {
    const conexoes = this.conexoesVivas();
    if (!conexoes.length) {
      const rota = await this.ctx.storage.get('rota');
      if (rota?.apelido && rota?.tunelId && this.env?.APELIDO) {
        try {
          const r = await this.env.APELIDO.get(this.env.APELIDO.idFromName(rota.apelido)).fetch('https://apelido/');
          const atual = String((await r.json()).tunel || '');
          if (ID_RE.test(atual) && atual !== rota.tunelId) {
            const dominio = String(this.env.DOMINIO || 'smsjrdeveloper.com.br');
            return Response.redirect(`https://acesso.${dominio}/f/${rota.apelido}`, 302);
          }
        } catch { /* mostra a página abaixo */ }
      }
      return pagina('Loja desconectada', 'O computador da loja não está conectado à internet agora (ou o Gestor Estoque está fechado). A página tenta de novo sozinha.', 503, true);
    }
    const ip = request.headers.get('CF-Connecting-IP') || '';
    if (this.limitado(ip)) return new Response('Muitas requisições. Aguarde um minuto.', { status: 429 });

    const metodo = request.method.toUpperCase();
    let corpo = null;
    if (metodo !== 'GET' && metodo !== 'HEAD') {
      const tam = Number(request.headers.get('Content-Length') || 0);
      if (tam > MAX_CORPO) return new Response('Conteúdo grande demais.', { status: 413 });
      corpo = new Uint8Array(await request.arrayBuffer());
      if (corpo.length > MAX_CORPO) return new Response('Conteúdo grande demais.', { status: 413 });
    }

    const headers = [];
    for (const [k, v] of request.headers) {
      const kl = k.toLowerCase();
      if (HOP.has(kl) || kl.startsWith('cf-') || kl.startsWith('x-forwarded') || kl === 'x-real-ip' || kl === 'x-gestor-ip-remoto') continue;
      if (kl === 'cookie') {
        const resto = v.split(';').filter((p) => p.split('=')[0].trim() !== COOKIE_TUNEL).join(';').trim();
        if (resto) headers.push([k, resto]);
        continue;
      }
      headers.push([k, v]);
    }
    const url = new URL(request.url);
    headers.push(['host', url.host]);
    headers.push(['x-gestor-ip-remoto', ip]);

    const id = crypto.randomUUID();
    const resposta = new Promise((resolve) => {
      const timer = setTimeout(() => {
        this.pendentes.delete(id);
        resolve(new Response('O computador da loja demorou para responder.', { status: 504 }));
      }, TIMEOUT_MS);
      this.pendentes.set(id, { resolve, timer, status: 502, headers: [], partes: [], tamanho: 0, metodo, ws: null });
    });

    const semCorpo = !corpo || corpo.length === 0;
    let enviado = false;
    for (const ws of conexoes) {
      const p = this.pendentes.get(id);
      if (!p) break;
      p.ws = ws;
      try {
        ws.send(JSON.stringify({ t: 'req', id, m: metodo, u: url.pathname + url.search, h: headers, fim: semCorpo }));
        if (!semCorpo) {
          for (let i = 0; i < corpo.length; i += PEDACO) {
            const fim = i + PEDACO >= corpo.length;
            ws.send(JSON.stringify({ t: 'req-parte', id, d: bytesParaB64(corpo.subarray(i, i + PEDACO)), fim }));
          }
        }
        enviado = true;
        break;
      } catch {
        try { ws.close(1011, 'Falha ao enviar'); } catch { /* já fechado */ }
      }
    }
    if (!enviado) this.finalizar(id, new Response('Conexão com a loja caiu.', { status: 502 }));
    return resposta;
  }

  /** Só as requisições que estavam na conexão que caiu (a nova pode estar atendendo outras). */
  falharDaConexao(ws) {
    for (const [id, p] of [...this.pendentes]) {
      if (!p.ws || p.ws === ws) this.finalizar(id, new Response('Conexão com a loja caiu.', { status: 502 }));
    }
  }

  finalizar(id, resp) {
    const p = this.pendentes.get(id);
    if (!p) return;
    clearTimeout(p.timer);
    this.pendentes.delete(id);
    p.resolve(resp);
  }

  montarResposta(p) {
    const headers = new Headers();
    for (const [k, v] of p.headers) {
      if (HOP.has(String(k).toLowerCase())) continue;
      headers.append(k, v);
    }
    const semCorpo = p.metodo === 'HEAD' || [101, 204, 205, 304].includes(p.status);
    let corpo = null;
    if (!semCorpo) {
      corpo = new Uint8Array(p.tamanho);
      let pos = 0;
      for (const parte of p.partes) {
        corpo.set(parte, pos);
        pos += parte.length;
      }
    }
    return new Response(corpo, { status: p.status, headers });
  }

  async webSocketMessage(ws, msg) {
    if (typeof msg !== 'string') return;
    let f;
    try {
      f = JSON.parse(msg);
    } catch {
      return;
    }
    const p = f && this.pendentes.get(f.id);
    if (!p) return;
    if (f.t === 'res') {
      p.status = Number(f.s) || 502;
      p.headers = Array.isArray(f.h) ? f.h : [];
    } else if (f.t === 'res-parte' && typeof f.d === 'string' && f.d) {
      const bytes = b64ParaBytes(f.d);
      p.tamanho += bytes.length;
      if (p.tamanho > MAX_RESPOSTA) {
        this.finalizar(f.id, new Response('Resposta grande demais.', { status: 502 }));
        return;
      }
      p.partes.push(bytes);
    } else if (f.t !== 'res-parte') {
      return;
    }
    if (f.fim) this.finalizar(f.id, this.montarResposta(p));
  }

  async webSocketClose(ws, code, reason) {
    this.falharDaConexao(ws);
    try { ws.close(code, reason); } catch { /* já fechado */ }
  }

  async webSocketError(ws) {
    this.falharDaConexao(ws);
  }
}
