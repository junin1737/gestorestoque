'use strict';
const express = require('express');
const historicoProduto = require('./historico-produto');
const whatsappLoja = require('./whatsapp');
const {
  loadAppConfig,
  saveAppConfig,
  loadUsersConfig,
  saveUsersConfig,
  getUsersPath,
  MODULOS,
  ensureModulos,
  fullPermissoes,
  isMtEntradas,
  lerUsaManage,
  lerIgnorarReceberCartao,
  lerSomenteComEstoque,
  lerProdutosSimilares,
  lerConsiderarQtdOfertas,
  lerMensagemAniversario,
  lerWhatsappAviso,
  usaManageDoPedido,
  CHAVES_DASHBOARD,
  comDashboards,
  perfisDashboard,
  acessoRecusado,
} = require('./config');
const {
  withDb,
  query,
  connectSmart,
  detach,
  ensureSchema,
  activeTargets,
  writeTargets,
  blobToDataUrl,
  hasTable,
  refreshTables,
  columnExists,
  getDbMaintenanceInfo,
  releaseDatabase,
  resumeDatabase,
  nextGenId,
  withTransaction,
} = require('./db');
const estoqueFicha = require('./estoque-ficha');
const {
  AUDIT_TABLE,
  ensureAuditSchema,
  logProductChanges,
  logProductCreate,
  hasAuditTable,
} = require('./audit');
const { localNow, formatBrDateTime, mapExtractParts, sqlExtractDataHora, sqlDate } = require('./datetime');
const { resolveOrigem, somenteServidorLocal, isServidorLocal, viaTunel } = require('./origem');
const { reconciliarUsuariosDaBase } = require('./usuarios-base');
const licenca = require('./licenca');
const auth = require('./auth');
const { gerarHashSenha } = require('./senha');

const router = express.Router();
router.use(require('./dashboard-http'));
router.use(require('./os-http'));
router.use(require('./desktop-http'));
router.use(require('./financeiro-http'));
const { exigirModulo } = auth;

/** NF-e de demonstração (mock) só para treinamento — nunca em base de cliente por padrão. */
const DEMO_ATIVO = process.env.GESTOR_DEMO === '1';

function publicUser(u) {
  return {
    id: u.id,
    nome: u.nome,
    supervisor: !!u.supervisor,
    mtEntradas: isMtEntradas(u),
    revenda: require('./config').isRevenda(u),
    permissoes: u.permissoes,
    documento: String(u.documento || '').replace(/\D/g, ''),
    temSenha: temSenha(u),
  };
}

/** Supervisor e MT Entradas têm a senha conferida fora da lista de usuários. */
function temSenha(u) {
  return u.supervisor || isMtEntradas(u) || require('./config').isRevenda(u) ? true : !!u.senhaHash;
}

/** Lista da tela de login: sem permissões. */
function usuarioLogin(u) {
  return { id: u.id, nome: u.nome, supervisor: !!u.supervisor, revenda: require('./config').isRevenda(u), temSenha: temSenha(u) };
}

/** Pela internet o combo só mostra quem tem Acesso online. No computador da loja a lista continua completa. */
function listaLogin(usuarios, req) {
  const visiveis = viaTunel(req)
    ? usuarios.filter((u) => u.supervisor || u.permissoes?.online?.acesso === true || u.acessoOnline === true)
    : usuarios;
  return visiveis.map(usuarioLogin);
}

/** Sobe a cada teste/salvamento da base, para o painel recarregar mesmo quando o caminho não muda o arquivo de usuários. */
let geracaoBase = 0;

router.get('/health', (_req, res) => {
  // "base": impressão da base aberta. O painel recarrega quando ela muda (troca de banco no serviço).
  let base = '';
  try { base = `${auth.escopoBase()}:${geracaoBase}`; } catch { /* sem configuração */ }
  res.json({ ok: true, service: 'gestor-estoque', version: '1.0.0', base });
});

/**
 * Reinicia a conexão geral depois de testar/salvar o banco no serviço: esquece tudo o que foi lido
 * da base anterior. A próxima consulta refaz o schema, as tabelas e os usuários a partir da base nova.
 */
function reiniciarConexaoGeral() {
  geracaoBase += 1;
  require('./db').resetarCaches();
  for (const mod of ['./importacao-notas', './importacao-gravar']) {
    try { require(mod).limparCache(); } catch { /* módulo sem cache */ }
  }
  try { require('./compras-dfe').trocarBase(); } catch { /* sem consulta de compras */ }
  auth.limparCachesBase();
}

/** Usuários do painel desta base: só funcionários ativos agora, com o nome atual do cadastro. */
async function sincronizarUsuariosDaBase(db, appCfg) {
  const usersCfg = loadUsersConfig(appCfg);
  const rows = await query(
    db,
    `SELECT ID_FUNCIONARIO, NOME, STATUS
     FROM TB_FUNCIONARIO
     ORDER BY NOME`
  );
  const rec = reconciliarUsuariosDaBase(usersCfg.usuarios, rows.map((r) => ({
    id: Number(r.ID_FUNCIONARIO),
    nome: String(r.NOME || '').trim(),
    status: r.STATUS,
  })));
  if (rec.changed) {
    for (const u of rec.usuarios) {
      if (!u.supervisor && !isMtEntradas(u) && !require('./config').isRevenda(u)) u.permissoes = ensureModulos(u.permissoes);
    }
    usersCfg.usuarios = rec.usuarios;
    saveUsersConfig(appCfg, usersCfg);
  }
  return rec.usuarios
    .filter((u) => !u.supervisor && !isMtEntradas(u) && !require('./config').isRevenda(u))
    .map((u) => ({ id: Number(u.id), ID_FUNCIONARIO: Number(u.id), NOME: u.nome }));
}

router.get('/network', (_req, res) => {
  const os = require('os');
  const { PORT } = require('./config');
  let hostname = 'localhost';
  try { hostname = os.hostname() || hostname; } catch { /* Windows Server pode falhar no nome */ }
  try {
    const addresses = require('./rede').listarIpv4().map((a) => ({
      interface: a.interface,
      address: a.address,
      url: `http://${a.address}:${PORT}`,
    }));
    const primary = addresses[0] || null;
    res.json({
      ok: true,
      port: PORT,
      hostname,
      localUrl: `http://127.0.0.1:${PORT}`,
      hostUrl: `http://${hostname}:${PORT}`,
      primaryIp: primary ? primary.address : '127.0.0.1',
      primaryUrl: primary ? primary.url : `http://${hostname}:${PORT}`,
      addresses,
    });
  } catch (err) {
    console.warn('Leitura do IP da rede:', err.message);
    res.json({
      ok: true,
      port: PORT,
      hostname,
      localUrl: `http://127.0.0.1:${PORT}`,
      hostUrl: `http://${hostname}:${PORT}`,
      primaryIp: '127.0.0.1',
      primaryUrl: `http://${hostname}:${PORT}`,
      addresses: [],
    });
  }
});

router.get('/qrcode', async (req, res) => {
  try {
    const QRCode = require('qrcode');
    const data = String(req.query.data || '').trim();
    if (!data) return res.json({ ok: false, error: 'Informe data=' });
    const dataUrl = await QRCode.toDataURL(data, {
      errorCorrectionLevel: 'M',
      margin: 1,
      width: 280,
      color: { dark: '#111111', light: '#ffffff' },
    });
    res.json({ ok: true, dataUrl, data });
  } catch (err) {
    res.json({ ok: false, error: err.message });
  }
});

router.post('/shutdown', (req, res) => {
  if (!isServidorLocal(req)) return res.status(403).json({ ok: false, error: 'Somente no servidor local.' });
  res.json({ ok: true });
  setTimeout(() => process.exit(0), 300);
});

router.get('/licenca', (_req, res) => {
  res.json({ ok: true, licenca: licenca.situacao() });
});

router.post('/licenca/verificar', async (_req, res) => {
  res.json({ ok: true, licenca: await licenca.verificarAgora() });
});

/** Termo de uso e LGPD do primeiro acesso (texto e aceite ficam no servidor de licenças). */
router.get('/termo', async (req, res) => {
  if (!req.usuario || req.usuario.contador) return res.status(403).json({ ok: false, error: 'Sem permissão.' });
  try {
    res.json(await licenca.termoDados());
  } catch (err) {
    res.json({ ok: false, error: `Não foi possível abrir o termo: ${err.message || 'sem conexão com o servidor de licenças.'}` });
  }
});

router.post('/termo/aceite', async (req, res) => {
  if (!req.usuario || req.usuario.contador) return res.status(403).json({ ok: false, error: 'Sem permissão.' });
  const b = req.body || {};
  try {
    const r = await licenca.termoAceite({
      versao: b.versao, dono: b.dono, empresa: b.empresa, revenda: b.revenda,
      usuario: req.usuario.nome, aparelho: String(req.headers['user-agent'] || '').slice(0, 300),
    });
    res.json(r.ok ? { ...r, licenca: licenca.situacao() } : r);
  } catch (err) {
    res.json({ ok: false, error: `Não foi possível registrar o aceite: ${err.message || 'sem conexão com o servidor de licenças.'}` });
  }
});

router.post('/licenca/solicitar', somenteServidorLocal, async (req, res) => {
  try {
    res.json({ ok: true, licenca: await licenca.solicitar(req.body?.revenda_cnpj) });
  } catch (err) {
    res.json({ ok: false, error: err.message });
  }
});

router.post('/licenca/aplicar', somenteServidorLocal, async (req, res) => {
  try {
    res.json({ ok: true, licenca: await licenca.aplicarCodigoOffline(req.body?.codigo) });
  } catch (err) {
    res.json({ ok: false, error: err.message });
  }
});

router.get('/online', somenteServidorLocal, (_req, res) => {
  res.json({ ok: true, online: require('./tunel').status() });
});

router.post('/online', somenteServidorLocal, (req, res) => {
  const tunel = require('./tunel');
  const aparelhos = require('./aparelhos');
  const body = req.body || {};
  if (body.autorizarPedido) aparelhos.decidirPedido(body.autorizarPedido, true);
  else if (body.recusarPedido) aparelhos.decidirPedido(body.recusarPedido, false);
  else if (body.revogar) aparelhos.revogar(body.revogar);
  else if (body.renomear) aparelhos.renomear(body.renomear, body.nome);
  else if (body.renovar) aparelhos.renovar(body.renovar);
  else if (body.validadeDias != null) aparelhos.definirValidade(body.validadeDias);
  else if (body.revogarTodos) aparelhos.revogarTodos();
  else if (body.novoEndereco) tunel.novoEndereco();
  else if (body.ativo != null) tunel.definirAtivo(!!body.ativo);
  res.json({ ok: true, online: tunel.status() });
});

function instagramDaLicenca() {
  try {
    const sit = require('./licenca').situacao();
    return {
      conectada: sit.instagram_configurado === true,
      expira: sit.instagram_expira || null,
    };
  } catch {
    return { conectada: false, expira: null };
  }
}

router.get('/config', (req, res) => {
  const cfg = loadAppConfig();
  const conexao = isServidorLocal(req)
    ? { host: cfg.host, port: cfg.port, database: cfg.database }
    : {};
  res.json({
    ok: true,
    config: {
      ...conexao,
      sistema: cfg.sistema,
      tema: cfg.tema,
      usa_manage: lerUsaManage(cfg),
      ...(isServidorLocal(req) ? {
        rtcUrl: cfg.rtc?.url || '',
      } : {}),
      ignorarReceberCartao: lerIgnorarReceberCartao(cfg),
      somenteComEstoque: lerSomenteComEstoque(cfg),
      produtosSimilares: lerProdutosSimilares(cfg),
      considerarQtdOfertas: lerConsiderarQtdOfertas(cfg),
      mensagemAniversario: lerMensagemAniversario(cfg),
      whatsappAviso: lerWhatsappAviso(cfg),
      instagram: instagramDaLicenca(),
    },
    modulos: MODULOS,
    demo: DEMO_ATIVO,
  });
});

router.post('/preferencias/aniversario', (req, res) => {
  const current = loadAppConfig();
  const mensagem = String(req.body?.mensagem || '').trim().slice(0, 500);
  saveAppConfig({ ...current, mensagem_aniversario: mensagem });
  res.json({ ok: true, mensagemAniversario: lerMensagemAniversario({ mensagem_aniversario: mensagem }) });
});

router.post('/preferencias/whatsapp-aviso', (req, res) => {
  const current = loadAppConfig();
  const whatsappAviso = req.body?.whatsappAviso === 'auto' ? 'auto' : 'perguntar';
  saveAppConfig({ ...current, whatsapp_aviso: whatsappAviso });
  res.json({ ok: true, whatsappAviso });
});

router.post('/preferencias/somente-estoque', (req, res) => {
  const current = loadAppConfig();
  const somenteComEstoque = req.body?.somenteComEstoque === true || Number(req.body?.somenteComEstoque) === 1 ? 1 : 0;
  saveAppConfig({ ...current, somente_com_estoque: somenteComEstoque });
  res.json({ ok: true, somenteComEstoque });
});

router.post('/preferencias/produtos', (req, res) => {
  const current = loadAppConfig();
  const produtosSimilares = req.body?.produtosSimilares === true || Number(req.body?.produtosSimilares) === 1 ? 1 : 0;
  const considerarQtdOfertas = req.body?.considerarQtdOfertas === true || Number(req.body?.considerarQtdOfertas) === 1 ? 1 : 0;
  saveAppConfig({
    ...current,
    produtos_similares: produtosSimilares,
    considerar_qtd_ofertas: considerarQtdOfertas,
  });
  res.json({ ok: true, produtosSimilares, considerarQtdOfertas });
});

router.post('/dashboard/opcoes', (req, res) => {
  const current = loadAppConfig();
  const ignorar = req.body?.ignorarReceberCartao === true || Number(req.body?.ignorarReceberCartao) === 1 ? 1 : 0;
  saveAppConfig({ ...current, ignorar_receber_cartao: ignorar });
  res.json({ ok: true, ignorarReceberCartao: ignorar });
});

router.post('/tema', (req, res) => {
  const tema = String(req.body?.tema || '').trim().toLowerCase();
  if (!['claro', 'escuro', 'empresa'].includes(tema)) {
    return res.status(400).json({ ok: false, error: 'Tema inválido (claro, escuro ou empresa).' });
  }
  const current = loadAppConfig();
  saveAppConfig({ ...current, tema });
  res.json({ ok: true, tema });
});

router.post('/config', somenteServidorLocal, (req, res) => {
  const current = loadAppConfig();
  const body = req.body || {};
  const next = {
    ...current,
    host: body.host || current.host,
    port: Number(body.port) || current.port,
    database: body.database || current.database,
    user: 'SYSDBA',
    password: 'masterkey',
    sistema: body.sistema || current.sistema,
    tema: body.tema || current.tema,
    usa_manage: usaManageDoPedido(current, body),
    rtc: {
      url: body.rtcUrl !== undefined ? String(body.rtcUrl || '').trim() : (current.rtc?.url || ''),
      apiKey: String(body.rtcApiKey || '').trim() || current.rtc?.apiKey || '',
    },
  };
  saveAppConfig(next);
  if (getUsersPath(current) !== getUsersPath(next)) reiniciarConexaoGeral();
  const { rtc, password, ...publico } = next;
  res.json({ ok: true, config: { ...publico, rtcUrl: rtc?.url || '' } });
});

router.post('/connect', somenteServidorLocal, async (req, res) => {
  try {
    const current = loadAppConfig();
    const body = req.body || {};
    const cfg = {
      ...current,
      host: body.host || current.host,
      port: Number(body.port) || current.port,
      database: body.database || current.database,
      user: 'SYSDBA',
      password: 'masterkey',
      sistema: body.sistema || current.sistema,
      usa_manage: usaManageDoPedido(current, body),
    };
    saveAppConfig(cfg);
    reiniciarConexaoGeral();

    const { db, fbVersion } = await connectSmart(cfg);
    let usuariosBase = null;
    try {
      await ensureSchema(db);
      await refreshTables(db);
      try {
        usuariosBase = (await sincronizarUsuariosDaBase(db, cfg)).length;
      } catch (errUsu) {
        console.warn('Usuários da base:', errUsu.message);
      }
      const emitenteRows = await query(
        db,
        `SELECT FIRST 1 NOME_FANTA, NOME, LOGO FROM TB_EMITENTE`
      );
      const e = emitenteRows[0] || {};
      const logo = await blobToDataUrl(e.LOGO);
      licenca.verificarAgora().catch(() => {});
      res.json({
        ok: true,
        fbVersion,
        sistema: cfg.sistema,
        database: cfg.database,
        hasManagePro: hasTable('TB_ESTOQUE_2'),
        usuarios: usuariosBase,
        emitente: {
          nome_fanta: String(e.NOME_FANTA || e.NOME || '').trim(),
          logo,
        },
      });
    } finally {
      await detach(db);
    }
  } catch (err) {
    res.json({ ok: false, error: err.message });
  }
});

router.get('/emitente', async (_req, res) => {
  try {
    const data = await withDb(async (db) => {
      const rows = await query(db, `SELECT FIRST 1 NOME_FANTA, NOME, LOGO FROM TB_EMITENTE`);
      const e = rows[0] || {};
      const logo = await blobToDataUrl(e.LOGO);
      const cfg = loadAppConfig();
      return {
        nome_fanta: String(e.NOME_FANTA || e.NOME || '').trim(),
        logo,
        tem_manage: baseComManage(cfg),
        sincroniza_produto: baseComManage(cfg) ? await lerSincronizaProduto(db) : false,
      };
    });
    res.json({
      ok: true,
      emitente: { nome_fanta: data.nome_fanta, logo: data.logo },
      tem_manage: data.tem_manage,
      sincroniza_produto: data.sincroniza_produto,
    });
  } catch (err) {
    res.json({ ok: false, error: err.message, emitente: { nome_fanta: '', logo: null } });
  }
});

router.get('/funcionarios', async (req, res) => {
  try {
    const appCfg = loadAppConfig();
    const rows = await withDb((db) => sincronizarUsuariosDaBase(db, appCfg));

    const pacoteEntrada = require('./licenca').situacao().pacote_entrada === true;
    const idsAtivos = new Set(rows.map((r) => Number(r.ID_FUNCIONARIO)));
    const list = listaLogin(
      loadUsersConfig(appCfg).usuarios
        .filter((u) => (u.mtEntradas ? pacoteEntrada : true)
          && (u.supervisor || isMtEntradas(u) || require('./config').isRevenda(u) || idsAtivos.has(Number(u.id)))),
      req
    );

    res.json({ ok: true, funcionarios: list });
  } catch (err) {
    const appCfg = loadAppConfig();
    const list = listaLogin(
      loadUsersConfig(appCfg).usuarios.filter((u) => u.supervisor || isMtEntradas(u) || require('./config').isRevenda(u)),
      req
    );
    res.json({ ok: false, error: err.message, funcionarios: list });
  }
});

router.post('/login', auth.login);
router.post('/logout', auth.logout);
router.get('/sessao', auth.sessao);

function somenteSupervisor(req, res, next) {
  if (req.usuario?.supervisor) return next();
  return res.status(403).json({ ok: false, error: 'Só o supervisor cadastra os usuários do painel.' });
}

router.get('/usuarios', somenteSupervisor, async (req, res) => {
  const appCfg = loadAppConfig();
  let sincronizou = false;
  try {
    await withDb((db) => sincronizarUsuariosDaBase(db, appCfg));
    sincronizou = true;
  } catch { /* sem base agora: não mostra funcionário de uma base anterior */ }
  const cfg = loadUsersConfig(appCfg);
  const visiveis = sincronizou
    ? cfg.usuarios
    : cfg.usuarios.filter((u) => u.supervisor || isMtEntradas(u) || require('./config').isRevenda(u));
  res.json({ ok: true, usuarios: visiveis.map(publicUser), modulos: MODULOS });
});

router.post('/usuarios', somenteSupervisor, async (req, res) => {
  const appCfg = loadAppConfig();
  try { await withDb((db) => sincronizarUsuariosDaBase(db, appCfg)); } catch { /* segue com quem já está no arquivo */ }
  const cfg = loadUsersConfig(appCfg);
  const { supervisorSenha, revendaSenha, revendaNova, usuarios } = req.body || {};
  const supervisor = cfg.usuarios.find((u) => u.supervisor);
  if (revendaSenha) {
    let confere;
    try {
      confere = await require('./licenca').autorizarRevenda(revendaSenha, revendaNova);
    } catch (err) {
      return res.json({ ok: false, error: err.message || 'Não foi possível conferir a senha da revenda.' });
    }
    if (confere?.trocar) {
      return res.json({
        ok: false,
        code: 'TROCAR_SENHA_REVENDA',
        error: 'No primeiro acesso, a revenda precisa definir uma senha nova.',
      });
    }
    if (!confere?.ok) return res.json({ ok: false, error: confere?.error || 'Senha da revenda inválida.' });
  } else if (!supervisor || !(await auth.conferirSenhaUsuario(supervisor, supervisorSenha))) {
    return res.json({ ok: false, error: 'Senha de supervisor inválida.' });
  }
  const currentById = new Map(cfg.usuarios.map((u) => [Number(u.id), u]));
  const enviados = new Map((Array.isArray(usuarios) ? usuarios : []).map((u) => [Number(u.id), u]));
  // O supervisor permanece com acesso total.
  const onlinePedido = (prev) => {
    const v = enviados.get(Number(prev.id))?.permissoes?.online?.acesso;
    return typeof v === 'boolean' ? v : prev.permissoes?.online?.acesso === true;
  };
  // Só altera usuários já existentes (vindos do TB_FUNCIONARIO); a lista não cria nem apaga ninguém.
  cfg.usuarios = cfg.usuarios.map((prev) => {
    if (prev.supervisor) {
      const enviado = enviados.get(Number(prev.id));
      const origem = enviado?.permissoes ? { permissoes: enviado.permissoes } : prev;
      return {
        id: 0,
        nome: prev.nome || 'SUPERVISOR',
        supervisor: true,
        acessoOnline: true,
        permissoes: (() => {
          const permissoes = comDashboards(fullPermissoes(), origem);
          permissoes.dashboard_padrao = { acesso: true };
          if (acessoRecusado(origem?.permissoes?.condicionais?.acesso)) permissoes.condicionais = { acesso: false };
          if (acessoRecusado(origem?.permissoes?.clientes?.acesso)) permissoes.clientes = { acesso: false };
          return permissoes;
        })(),
      };
    }
    // Usuário da revenda: acesso a tudo (o pacote da revenda é que limita), não muda pela lista.
    if (require('./config').isRevenda(prev)) return prev;
    if (isMtEntradas(prev)) {
      const enviado = enviados.get(Number(prev.id));
      const origem = enviado?.permissoes ? { permissoes: enviado.permissoes } : prev;
      const permissoes = comDashboards(prev.permissoes, origem);
      if (origem?.permissoes?.condicionais && 'acesso' in origem.permissoes.condicionais) {
        permissoes.condicionais = { acesso: !acessoRecusado(origem.permissoes.condicionais.acesso) && (origem.permissoes.condicionais.acesso === true || origem.permissoes.condicionais.acesso === 'true' || origem.permissoes.condicionais.acesso === 1) };
      }
      if (origem?.permissoes?.clientes && 'acesso' in origem.permissoes.clientes) {
        permissoes.clientes = { acesso: !acessoRecusado(origem.permissoes.clientes.acesso) };
      }
      return { ...prev, acessoOnline: onlinePedido(prev), permissoes };
    }
    const u = enviados.get(Number(prev.id));
    if (!u) return prev;
    const next = {
      ...prev,
      documento: String(u.documento || '').replace(/\D/g, ''),
      permissoes: ensureModulos(u.permissoes),
    };
    if (MODULOS.online) next.permissoes.online = { acesso: onlinePedido(prev) };
    if (u.senha !== undefined && u.senha !== null && String(u.senha) !== '') {
      next.senhaHash = gerarHashSenha(String(u.senha));
      next.senhaVer = Number(prev.senhaVer || 0) + 1;
    }
    return next;
  });
  if (!currentById.has(0)) {
    cfg.usuarios.unshift({ id: 0, nome: 'SUPERVISOR', supervisor: true, permissoes: fullPermissoes() });
  }
  saveUsersConfig(appCfg, cfg);
  const salvo = loadUsersConfig(appCfg);
  res.json({ ok: true, usuarios: salvo.usuarios.map(publicUser) });
});

function descricaoExibicao(descricao, grade, cor, tamanho) {
  const base = String(descricao || '').trim();
  if (String(grade || '').trim().toUpperCase() !== 'G') return base;
  return [base, String(cor || '').trim(), String(tamanho || '').trim()].filter(Boolean).join(' - ');
}

function mapProdutoRow(r) {
  const descricao = String(r.DESCRICAO || '').trim();
  return {
    id_estoque: Number(r.ID_ESTOQUE),
    id_identificador: Number(r.ID_IDENTIFICADOR),
    descricao,
    descricao_exibicao: descricaoExibicao(descricao, r.GRADE_SERIE, r.COR, r.TAMANHO),
    qtd_reserv: Number(r.QTD_RESERV || 0),
    id_grupo: r.ID_GRUPO == null ? null : Number(r.ID_GRUPO),
    grupo: String(r.GRUPO || '').trim(),
    uni_medida: String(r.UNI_MEDIDA || '').trim(),
    prc_venda: Number(r.PRC_VENDA || 0),
    prc_custo: Number(r.PRC_CUSTO || 0),
    qtd_atual: Number(r.QTD_ATUAL || 0),
    cod_barras: String(r.COD_BARRAS || r.COD_BARRA || '').trim(),
    referencia: String(r.REFERENCIA || '').trim(),
    desc_cmpl: String(r.DESC_CMPL || '').trim(),
    grade_serie: String(r.GRADE_SERIE || 'N').trim().toUpperCase(),
    controla_lote: String(r.CONTROLA_LOTE_VENDA || 'N').trim().toUpperCase() === 'S',
    id_nivel1: r.ID_NIVEL1 == null ? null : Number(r.ID_NIVEL1),
    id_nivel2: r.ID_NIVEL2 == null ? null : Number(r.ID_NIVEL2),
    cor: String(r.COR || '').trim(),
    tamanho: String(r.TAMANHO || '').trim(),
    status: String(r.STATUS || 'A').trim().toUpperCase() === 'I' ? 'I' : 'A',
    qtd_minim: Number(r.QTD_MINIM || 0),
  };
}

async function findProdutoPorBarras(db, appCfg, code, exceptIdIdentificador) {
  const barra = String(code || '').trim();
  if (!barra) return null;
  for (const target of activeTargets(appCfg)) {
    const t = target.tables;
    if (!hasTable(t.produto)) continue;
    const params = [barra];
    let sql = `SELECT FIRST 1 I.ID_IDENTIFICADOR, E.ID_ESTOQUE, E.DESCRICAO, P.COD_BARRA
       FROM ${t.produto} P
       JOIN ${t.identificador} I ON I.ID_IDENTIFICADOR = P.ID_IDENTIFICADOR
       JOIN ${t.estoque} E ON E.ID_ESTOQUE = I.ID_ESTOQUE
      WHERE TRIM(CAST(P.COD_BARRA AS VARCHAR(60))) = ?`;
    if (exceptIdIdentificador) {
      sql += ' AND I.ID_IDENTIFICADOR <> ?';
      params.push(Number(exceptIdIdentificador));
    }
    const rows = await query(db, sql, params);
    if (!rows.length) continue;
    const r = rows[0];
    return {
      id_identificador: Number(r.ID_IDENTIFICADOR),
      id_estoque: Number(r.ID_ESTOQUE),
      descricao: String(r.DESCRICAO || '').trim(),
      cod_barras: String(r.COD_BARRA || '').trim(),
    };
  }
  return null;
}

async function findProdutoPorReferencia(db, appCfg, code) {
  const ref = String(code || '').trim();
  if (!ref) return null;
  for (const target of activeTargets(appCfg)) {
    const t = target.tables;
    if (!hasTable(t.produto)) continue;
    const rows = await query(db, `SELECT FIRST 1 I.ID_IDENTIFICADOR, E.ID_ESTOQUE, E.DESCRICAO, P.REFERENCIA
       FROM ${t.produto} P
       JOIN ${t.identificador} I ON I.ID_IDENTIFICADOR = P.ID_IDENTIFICADOR
       JOIN ${t.estoque} E ON E.ID_ESTOQUE = I.ID_ESTOQUE
      WHERE TRIM(CAST(P.REFERENCIA AS VARCHAR(60))) = ?`, [ref]);
    if (!rows.length) continue;
    const r = rows[0];
    return {
      id_identificador: Number(r.ID_IDENTIFICADOR),
      id_estoque: Number(r.ID_ESTOQUE),
      descricao: String(r.DESCRICAO || '').trim(),
      referencia: String(r.REFERENCIA || '').trim(),
    };
  }
  return null;
}

function mensagemBarrasDuplicado(item) {
  const nome = item && item.descricao ? ` no produto “${item.descricao}”` : '';
  return `Este código de barras já está cadastrado${nome}.`;
}

const nextTableId = nextGenId;

const LER_ESTOQUE = exigirModulo('estoque', 'importacao', 'alteracoes');

const LIMIAR_PARECIDO = 0.8;
const TAMANHOS_GRADE = new Set(['XXG', 'XGG', 'XXXG', 'EXG', 'EGG', 'GGG', 'XXL', 'XXXL', 'UNICO']);

function semAcento(texto) {
  return String(texto || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '');
}

function normalizarDescricao(texto) {
  return semAcento(texto).toUpperCase().replace(/[^A-Z0-9]+/g, ' ').replace(/\s+/g, ' ').trim();
}

function distanciaLevenshtein(a, b) {
  const m = a.length;
  const n = b.length;
  let ant = Array.from({ length: n + 1 }, (_, j) => j);
  for (let i = 1; i <= m; i += 1) {
    const atu = [i];
    for (let j = 1; j <= n; j += 1) {
      const custo = a[i - 1] === b[j - 1] ? 0 : 1;
      atu[j] = Math.min(ant[j] + 1, atu[j - 1] + 1, ant[j - 1] + custo);
    }
    ant = atu;
  }
  return ant[n];
}

/** 1 = igual. Usado para achar a grade que já vem escrita no nome. */
function similaridadeDescricao(a, b) {
  const x = normalizarDescricao(a);
  const y = normalizarDescricao(b);
  if (!x || !y) return 0;
  if (x === y) return 1;
  return 1 - distanciaLevenshtein(x, y) / Math.max(x.length, y.length);
}

function tokensDaDescricao(descricao) {
  return String(descricao || '')
    .toUpperCase()
    .split(/[^0-9A-ZÁÉÍÓÚÃÕÂÊÔÇ]+/)
    .filter((t) => t.length >= 3 && !TAMANHOS_GRADE.has(semAcento(t)) && !/^\d+$/.test(t));
}

/** Primeiras palavras estáveis do nome, sem a cor e o tamanho do fim. */
function raizDescricao(descricao) {
  const tokens = tokensDaDescricao(descricao);
  if (tokens.length < 2) return [];
  return tokens.slice(0, Math.min(4, tokens.length));
}

function filtrarParecidos(candidatos, ancoras, ja) {
  const descricoes = [...new Set(ancoras.map((a) => String(a.DESCRICAO || '').trim()).filter(Boolean))];
  if (!descricoes.length) return [];
  const diretos = [];
  const resto = [];
  for (const c of candidatos) {
    if (ja.has(Number(c.ID_IDENTIFICADOR))) continue;
    let melhor = 0;
    for (const desc of descricoes) {
      const nota = similaridadeDescricao(c.DESCRICAO, desc);
      if (nota > melhor) melhor = nota;
    }
    if (melhor >= LIMIAR_PARECIDO) diretos.push(c);
    else if (melhor >= 0.75) resto.push(c);
  }
  const pontes = descricoes.concat(diretos.map((d) => d.DESCRICAO));
  const viaPonte = resto.filter((c) => pontes.some((p) => similaridadeDescricao(c.DESCRICAO, p) >= LIMIAR_PARECIDO));
  return diretos.concat(viaPonte).slice(0, 40);
}

function anexarParecidos(rows, extras, raizPorId) {
  const extrasPorRaiz = new Map();
  for (const ex of extras) {
    let melhorId = null;
    let melhor = 0;
    for (const row of rows) {
      const nota = similaridadeDescricao(row.DESCRICAO, ex.DESCRICAO);
      if (nota > melhor) {
        melhor = nota;
        melhorId = Number(row.ID_IDENTIFICADOR);
      }
    }
    const chave = melhorId == null ? '' : (raizPorId.get(melhorId) || '');
    if (!chave) continue;
    if (!extrasPorRaiz.has(chave)) extrasPorRaiz.set(chave, []);
    extrasPorRaiz.get(chave).push({ ...ex, _similar: true });
  }
  const saida = [];
  const vistosId = new Set();
  const vistosRaiz = new Set();
  for (const row of rows) {
    const id = Number(row.ID_IDENTIFICADOR);
    if (vistosId.has(id)) continue;
    const chave = raizPorId.get(id);
    if (!chave) {
      vistosId.add(id);
      saida.push(row);
      continue;
    }
    if (vistosRaiz.has(chave)) continue;
    vistosRaiz.add(chave);
    for (const hit of rows) {
      const hitId = Number(hit.ID_IDENTIFICADOR);
      if (raizPorId.get(hitId) !== chave || vistosId.has(hitId)) continue;
      vistosId.add(hitId);
      saida.push(hit);
    }
    for (const ex of extrasPorRaiz.get(chave) || []) {
      const exId = Number(ex.ID_IDENTIFICADOR);
      if (vistosId.has(exId)) continue;
      vistosId.add(exId);
      saida.push(ex);
    }
  }
  return saida;
}

async function acrescentarParecidosDescricao(db, gradeSelect, gradeWhere, rows) {
  const raizPorId = new Map();
  const porRaiz = new Map();
  for (const row of rows) {
    const raiz = raizDescricao(row.DESCRICAO);
    if (raiz.length < 2) continue;
    const chave = raiz.join(' ');
    raizPorId.set(Number(row.ID_IDENTIFICADOR), chave);
    if (!porRaiz.has(chave)) porRaiz.set(chave, { raiz, ancoras: [] });
    porRaiz.get(chave).ancoras.push(row);
  }
  const grupos = [...porRaiz.values()].slice(0, 8);
  if (!grupos.length) return rows;
  const ja = new Set(rows.map((r) => Number(r.ID_IDENTIFICADOR)));
  const extras = [];
  const selectLimitado = gradeSelect.replace('SELECT', 'SELECT FIRST 200');
  for (const grupo of grupos) {
    if (extras.length >= 80) break;
    const filtros = grupo.raiz.map(() => 'UPPER(E.DESCRICAO) CONTAINING ?').join(' AND ');
    const where = [gradeWhere, filtros].filter(Boolean).join(' AND ');
    const candidatos = await query(db, `
      ${selectLimitado}
      WHERE ${where}
      ORDER BY E.ID_ESTOQUE DESC`, grupo.raiz);
    const aceitos = filtrarParecidos(candidatos, grupo.ancoras, ja).slice(0, 80 - extras.length);
    for (const item of aceitos) {
      ja.add(Number(item.ID_IDENTIFICADOR));
      extras.push(item);
    }
  }
  if (!extras.length) return rows;
  return anexarParecidos(rows, extras, raizPorId);
}

/** Junta as variações do mesmo código (id_estoque) logo depois da peça encontrada. */
function juntarGrade(rows, gradeRows, destacar) {
  const porEstoque = new Map();
  for (const g of gradeRows) {
    const id = Number(g.ID_ESTOQUE);
    if (!porEstoque.has(id)) porEstoque.set(id, []);
    porEstoque.get(id).push(g);
  }
  const saida = [];
  const vistos = new Set();
  for (const row of rows) {
    const idEst = Number(row.ID_ESTOQUE);
    const familia = porEstoque.get(idEst);
    if (!familia || familia.length < 2) {
      saida.push(row);
      continue;
    }
    if (vistos.has(idEst)) continue;
    vistos.add(idEst);
    const hits = rows.filter((r) => Number(r.ID_ESTOQUE) === idEst);
    const hitIds = new Set(hits.map((r) => Number(r.ID_IDENTIFICADOR)));
    if (destacar && hits.length === 1) saida.push({ ...hits[0], _foco: true });
    else for (const h of hits) saida.push(h);
    for (const g of familia) {
      if (!hitIds.has(Number(g.ID_IDENTIFICADOR))) saida.push({ ...g, _similar: true });
    }
  }
  return saida;
}

/** Usuário sem preço "Total" não recebe o custo (nem na resposta da API). */
function ocultarCusto(req, item) {
  if (!item || auth.podeVerCusto(req.usuario)) return item;
  return { ...item, prc_custo: null, prc_custo_manage: null };
}

/** Fila única: cadastros simultâneos (balcão + celular) não passam juntos pela checagem de código de barras. */
let filaCadastro = Promise.resolve();
function naFilaDeCadastro(fn) {
  const run = filaCadastro.then(fn, fn);
  filaCadastro = run.catch(() => {});
  return run;
}

router.get('/estoque', LER_ESTOQUE, async (req, res) => {
  try {
    const busca = String(req.query.q || '').trim();
    const statusFiltro = String(req.query.status || 'A').trim().toUpperCase();
    const buscaPorBarras = /^\d+$/.test(busca) && (String(req.query.barras || '') === '1' || busca.length > 5);
    const data = await withDb(async (db, appCfg) => {
      const targets = activeTargets(appCfg);
      const t = targets[0].tables;
      const where = [];
      const params = [];
      if (busca) {
        const soNumero = /^\d+$/.test(busca);
        const porBarras = String(req.query.barras || '') === '1' || (soNumero && busca.length > 5);
        if (porBarras && busca.length > 5) {
          where.push(`(
            TRIM(CAST(P.COD_BARRA AS VARCHAR(60))) = ?
            OR TRIM(CAST(P.COD_BARRA AS VARCHAR(60))) CONTAINING ?
          )`);
          params.push(busca, busca);
        } else if (soNumero) {
          where.push(`(
            I.ID_IDENTIFICADOR = ?
            OR CAST(I.ID_IDENTIFICADOR AS VARCHAR(20)) STARTING WITH ?
          )`);
          params.push(Number(busca), busca);
        } else {
          const termos = String(busca).split(/\s+/).map((t) => t.trim()).filter((t) => t.length >= 2);
          const lista = termos.length ? termos : [busca];
          for (const termo of lista) {
            where.push(`(
              UPPER(E.DESCRICAO) CONTAINING UPPER(?)
              OR UPPER(COALESCE(P.DESC_CMPL, '')) CONTAINING UPPER(?)
              OR UPPER(COALESCE(P.COD_BARRA, '')) CONTAINING UPPER(?)
              OR UPPER(COALESCE(P.REFERENCIA, '')) CONTAINING UPPER(?)
              OR UPPER(COALESCE(N1.DESCRICAO, '')) CONTAINING UPPER(?)
              OR UPPER(COALESCE(N2.DESCRICAO, '')) CONTAINING UPPER(?)
            )`);
            params.push(termo, termo, termo, termo, termo, termo);
          }
        }
      }
      if (statusFiltro === 'I') {
        where.push(`E.STATUS = 'I'`);
      } else if (statusFiltro === 'ALL' || statusFiltro === '*') {
        /* todos */
      } else {
        where.push(`(E.STATUS = 'A' OR E.STATUS IS NULL)`);
      }
      if (String(req.query.condicional || '') === '1') {
        where.push('COALESCE(P.QTD_RESERV, 0) > 0');
      }
      if (String(req.query.minimo || '') === '1') {
        where.push('COALESCE(P.QTD_MINIM, 0) > 0 AND COALESCE(P.QTD_ATUAL, 0) < P.QTD_MINIM');
      }
      const campoFiltro = String(req.query.campo || '');
      const opFiltro = String(req.query.op || '');
      const lerFiltro = (nome) => {
        const bruto = String(req.query[nome] || '').trim().replace(/\./g, '').replace(',', '.');
        if (!bruto) return null;
        const n = Number(bruto);
        return Number.isFinite(n) ? n : null;
      };
      const nFiltro = lerFiltro('valor');
      const nFiltro2 = lerFiltro('valor2');
      const colFiltro = campoFiltro === 'quantidade' ? 'COALESCE(P.QTD_ATUAL, 0)'
        : campoFiltro === 'preco' ? 'COALESCE(E.PRC_VENDA, 0)'
          : campoFiltro === 'codigo' ? 'E.ID_ESTOQUE'
            : campoFiltro === 'identificador' ? 'I.ID_IDENTIFICADOR'
              : '';
      if (colFiltro && nFiltro != null) {
        if (opFiltro === 'lt') {
          where.push(`${colFiltro} < ?`);
          params.push(nFiltro);
        } else if (opFiltro === 'eq') {
          where.push(`${colFiltro} = ?`);
          params.push(nFiltro);
        } else if (opFiltro === 'between' && nFiltro2 != null) {
          where.push(`${colFiltro} BETWEEN ? AND ?`);
          params.push(Math.min(nFiltro, nFiltro2), Math.max(nFiltro, nFiltro2));
        } else if (opFiltro !== 'between') {
          where.push(`${colFiltro} > ?`);
          params.push(nFiltro);
        }
      }
      const orderBy = busca && /^\d+$/.test(busca) && busca.length <= 5
        ? 'I.ID_IDENTIFICADOR ASC'
        : 'E.ID_ESTOQUE DESC, I.ID_IDENTIFICADOR DESC';
      const limite = colFiltro && nFiltro != null ? 500 : 200;
      const sql = `
        SELECT FIRST ${limite}
          E.ID_ESTOQUE, I.ID_IDENTIFICADOR, E.DESCRICAO, E.ID_GRUPO,
          G.DESCRICAO AS GRUPO, E.UNI_MEDIDA, E.PRC_VENDA, E.PRC_CUSTO,
          P.QTD_ATUAL, P.QTD_RESERV, P.COD_BARRA AS COD_BARRAS, P.REFERENCIA, P.DESC_CMPL,
          E.GRADE_SERIE, P.CONTROLA_LOTE_VENDA, P.ID_NIVEL1, P.ID_NIVEL2,
          N1.DESCRICAO AS COR, N2.DESCRICAO AS TAMANHO, E.STATUS, P.QTD_MINIM
        FROM ${t.estoque} E
        JOIN ${t.identificador} I ON I.ID_ESTOQUE = E.ID_ESTOQUE
        JOIN ${t.produto} P ON P.ID_IDENTIFICADOR = I.ID_IDENTIFICADOR
        LEFT JOIN ${t.grupo} G ON G.ID_GRUPO = E.ID_GRUPO
        LEFT JOIN ${t.nivel1} N1 ON N1.ID_NIVEL1 = P.ID_NIVEL1
        LEFT JOIN ${t.nivel2} N2 ON N2.ID_NIVEL2 = P.ID_NIVEL2
        ${where.length ? `WHERE ${where.join(' AND ')}` : ''}
        ORDER BY ${orderBy}`;
      let rows = await query(db, sql, params);
      let focoId = null;
      const querSimilares = Number(appCfg?.produtos_similares) === 1 && !!busca && rows.length;
      if (querSimilares) {
        const gradeSelect = `
          SELECT
            E.ID_ESTOQUE, I.ID_IDENTIFICADOR, E.DESCRICAO, E.ID_GRUPO,
            G.DESCRICAO AS GRUPO, E.UNI_MEDIDA, E.PRC_VENDA, E.PRC_CUSTO,
            P.QTD_ATUAL, P.QTD_RESERV, P.COD_BARRA AS COD_BARRAS, P.REFERENCIA, P.DESC_CMPL,
            E.GRADE_SERIE, P.CONTROLA_LOTE_VENDA, P.ID_NIVEL1, P.ID_NIVEL2,
            N1.DESCRICAO AS COR, N2.DESCRICAO AS TAMANHO, E.STATUS, P.QTD_MINIM
          FROM ${t.estoque} E
          JOIN ${t.identificador} I ON I.ID_ESTOQUE = E.ID_ESTOQUE
          JOIN ${t.produto} P ON P.ID_IDENTIFICADOR = I.ID_IDENTIFICADOR
          LEFT JOIN ${t.grupo} G ON G.ID_GRUPO = E.ID_GRUPO
          LEFT JOIN ${t.nivel1} N1 ON N1.ID_NIVEL1 = P.ID_NIVEL1
          LEFT JOIN ${t.nivel2} N2 ON N2.ID_NIVEL2 = P.ID_NIVEL2`;
        let gradeWhere = '';
        if (statusFiltro === 'I') gradeWhere = `E.STATUS = 'I'`;
        else if (statusFiltro !== 'ALL' && statusFiltro !== '*') gradeWhere = `(E.STATUS = 'A' OR E.STATUS IS NULL)`;
        if (buscaPorBarras) {
          const foco = rows.find((r) => String(r.COD_BARRAS || '').trim() === busca) || rows[0];
          focoId = Number(foco.ID_IDENTIFICADOR);
          const grade = await query(db, `
            ${gradeSelect}
            WHERE E.ID_ESTOQUE = ?${gradeWhere ? ` AND ${gradeWhere}` : ''}
            ORDER BY I.ID_IDENTIFICADOR`, [foco.ID_ESTOQUE]);
          if (grade.length > 1) {
            rows = [
              ...grade.filter((r) => Number(r.ID_IDENTIFICADOR) === focoId),
              ...grade.filter((r) => Number(r.ID_IDENTIFICADOR) !== focoId),
            ];
          }
        } else {
          const ids = [...new Set(rows.map((r) => Number(r.ID_ESTOQUE)).filter((n) => Number.isFinite(n)))];
          if (ids.length) {
            const grade = await query(db, `
              ${gradeSelect}
              WHERE E.ID_ESTOQUE IN (${ids.map(() => '?').join(', ')})${gradeWhere ? ` AND ${gradeWhere}` : ''}
              ORDER BY E.ID_ESTOQUE, I.ID_IDENTIFICADOR`, ids);
            rows = juntarGrade(rows, grade, rows.length === 1);
          }
        }
        rows = await acrescentarParecidosDescricao(db, gradeSelect, gradeWhere, rows);
      }
      return rows.map((r) => {
        const item = mapProdutoRow(r);
        if (r._foco) item.foco = true;
        if (r._similar) item.similar = true;
        if (focoId == null || rows.length < 2) return item;
        item.foco = Number(r.ID_IDENTIFICADOR) === focoId;
        item.similar = !item.foco;
        return item;
      });
    });
    res.json({ ok: true, itens: data.map((it) => ocultarCusto(req, it)) });
  } catch (err) {
    res.json({ ok: false, error: err.message, itens: [] });
  }
});

router.get('/estoque/codigo-barras', LER_ESTOQUE, async (req, res) => {
  const code = String(req.query.code || '').trim();
  if (!code) return res.json({ ok: true, item: null, referencia: null });
  const comReferencia = req.query.ref === '1';
  try {
    const out = await withDb(async (db, appCfg) => ({
      item: await findProdutoPorBarras(db, appCfg, code),
      referencia: comReferencia ? await findProdutoPorReferencia(db, appCfg, code) : null,
    }));
    res.json({ ok: true, ...out });
  } catch (err) {
    res.json({ ok: false, error: err.message, item: null, referencia: null });
  }
});

router.get('/estoque/:idIdentificador/historico/pdf', LER_ESTOQUE, async (req, res) => {
  try {
    const doc = await historicoProduto.consultar(req.params.idIdentificador, {
      inicio: req.query.inicio, fim: req.query.fim,
    });
    res.type('html').send(historicoProduto.htmlPdf(doc));
  } catch (err) {
    res.status(400).type('html').send(`<p>${err.message}</p>`);
  }
});

router.get('/estoque/:idIdentificador/historico', LER_ESTOQUE, async (req, res) => {
  try {
    const doc = await historicoProduto.consultar(req.params.idIdentificador, {
      inicio: req.query.inicio, fim: req.query.fim,
    });
    res.json({ ok: true, ...doc, whatsapp: historicoProduto.textoWhatsapp(doc) });
  } catch (err) {
    res.json({ ok: false, error: err.message, vendas: [], compras: [] });
  }
});

router.get('/estoque/:idIdentificador/tributacao', LER_ESTOQUE, async (req, res) => {
  try {
    const notasMod = require('./importacao-notas');
    const data = await notasMod.getSugestaoTributoEstoque(req.params.idIdentificador);
    res.json({ ok: true, ...data });
  } catch (err) {
    res.json({ ok: false, error: err.message });
  }
});

function origemDaObservacao(obs) {
  const s = String(obs || '').trim();
  const m = s.match(/^Alterado via painel \(([^)]+)\)/i);
  if (m) return m[1].trim();
  if (/^Alterado via painel/i.test(s)) return 'Painel';
  if (/^Zera saldo negativo/i.test(s)) return 'NF compra';
  return 'Clipp';
}

function usuarioDaObservacao(obs) {
  const m = String(obs || '').match(/^Alterado via painel(?: \([^)]+\))? - ([^-]+)/i);
  return m ? m[1].trim() : '';
}

/** Último registro de TB_EST_SALDO_ALTERADO do produto (contagem / ajuste de quantidade). */
async function ultimaAlteracaoQtd(db, t, idIdentificador) {
  if (!hasTable(t.saldo)) return null;
  const hasObs = await columnExists(db, t.saldo, 'OBSERVACAO');
  const rows = await query(
    db,
    `SELECT FIRST 1 S.DATA, S.HORA, S.ID_FUNCIONARIO, S.SALDO_ANTIGO, S.SALDO_NOVO,
            ${hasObs ? 'S.OBSERVACAO' : 'CAST(NULL AS VARCHAR(200)) AS OBSERVACAO'},
            ${sqlExtractDataHora('S.DATA', 'S.HORA')},
            F.NOME AS FUNCIONARIO
     FROM ${t.saldo} S
     LEFT JOIN TB_FUNCIONARIO F ON F.ID_FUNCIONARIO = S.ID_FUNCIONARIO
     WHERE S.ID_IDENTIFICADOR = ?
     ORDER BY S.DATA DESC, S.HORA DESC, S.ID DESC`,
    [idIdentificador]
  );
  const r = rows[0];
  if (!r) return null;
  const obs = String(r.OBSERVACAO || '').trim();
  const usuario = String(r.FUNCIONARIO || '').trim()
    || usuarioDaObservacao(obs)
    || (Number(r.ID_FUNCIONARIO) === 0 ? 'SUPERVISOR' : '');
  return {
    origem: origemDaObservacao(obs),
    data_hora: formatBrDateTime(r.DATA, r.HORA, mapExtractParts(r)),
    usuario,
    saldo_antigo: Number(r.SALDO_ANTIGO || 0),
    saldo_novo: Number(r.SALDO_NOVO || 0),
    observacao: obs,
  };
}

router.get('/estoque/:idIdentificador', LER_ESTOQUE, async (req, res) => {
  try {
    const id = Number(req.params.idIdentificador);
    const data = await withDb(async (db, appCfg) => {
      const t = activeTargets(appCfg)[0].tables;
      const rows = await query(
        db,
        `SELECT
          E.ID_ESTOQUE, I.ID_IDENTIFICADOR, E.DESCRICAO, E.ID_GRUPO,
          G.DESCRICAO AS GRUPO, E.UNI_MEDIDA, E.PRC_VENDA, E.PRC_CUSTO,
          P.QTD_ATUAL, P.QTD_RESERV, P.COD_BARRA AS COD_BARRAS, P.REFERENCIA, P.DESC_CMPL,
          E.GRADE_SERIE, P.CONTROLA_LOTE_VENDA, P.ID_NIVEL1, P.ID_NIVEL2,
          N1.DESCRICAO AS COR, N2.DESCRICAO AS TAMANHO, E.STATUS, P.QTD_MINIM
        FROM ${t.estoque} E
        JOIN ${t.identificador} I ON I.ID_ESTOQUE = E.ID_ESTOQUE
        JOIN ${t.produto} P ON P.ID_IDENTIFICADOR = I.ID_IDENTIFICADOR
        LEFT JOIN ${t.grupo} G ON G.ID_GRUPO = E.ID_GRUPO
        LEFT JOIN ${t.nivel1} N1 ON N1.ID_NIVEL1 = P.ID_NIVEL1
        LEFT JOIN ${t.nivel2} N2 ON N2.ID_NIVEL2 = P.ID_NIVEL2
        WHERE I.ID_IDENTIFICADOR = ?`,
        [id]
      );
      if (!rows.length) return null;
      const item = mapProdutoRow(rows[0]);
      try {
        item.extras = await estoqueFicha.ler(db, t, id);
      } catch (e) {
        console.warn('Extras do produto:', e.message);
        item.extras = null;
      }
      try {
        const fiscal = await importacaoNotas.getProdutoFiscal(id);
        if (fiscal) {
          item.ncm = fiscal.ncm;
          item.cest = fiscal.cest;
          item.anp = fiscal.anp;
          item.trib_nfe = fiscal.trib_nfe;
          item.trib_nfce = fiscal.trib_nfce;
          item.cfop = fiscal.cfop;
          item.csosn = fiscal.csosn;
        }
      } catch { /* ignore */ }
      item.lotes = [];
      item.seriais = [];
      if (item.controla_lote) {
        item.lotes = (await query(
          db,
          `SELECT ID_LOTE, NUM_LOTE, DT_VALIDAD, DT_FABRICACAO, QTD_ATUAL
           FROM ${t.lote} WHERE ID_IDENTIFICADOR = ? ORDER BY DT_VALIDAD`,
          [id]
        )).map((l) => ({
          id_lote: Number(l.ID_LOTE),
          num_lote: String(l.NUM_LOTE || '').trim(),
          dt_validade: l.DT_VALIDAD,
          dt_fabricacao: l.DT_FABRICACAO,
          qtd_atual: Number(l.QTD_ATUAL || 0),
        }));
      }
      if (item.grade_serie === 'S') {
        item.seriais = (await query(
          db,
          `SELECT ID_SERIAL, NUM_SERIAL, STATUS
           FROM ${t.serial} WHERE ID_IDENTIFICADOR = ? ORDER BY NUM_SERIAL`,
          [id]
        )).map((s) => ({
          id_serial: Number(s.ID_SERIAL),
          num_serial: String(s.NUM_SERIAL || '').trim(),
          status: String(s.STATUS || 'A').trim(),
        }));
      }
      try {
        const tw = (writeTargets(appCfg)[0] || activeTargets(appCfg)[0]).tables;
        item.ultima_alteracao = await ultimaAlteracaoQtd(db, tw, id);
      } catch (e) {
        console.warn('Última alteração:', e.message);
        item.ultima_alteracao = null;
      }
      item.tem_manage = baseComManage(appCfg);
      item.sincroniza_produto = false;
      item.qtd_manage = null;
      if (item.tem_manage) {
        item.sincroniza_produto = await lerSincronizaProduto(db);
        const prod2 = await query(
          db,
          'SELECT FIRST 1 QTD_ATUAL FROM TB_EST_PRODUTO_2 WHERE ID_IDENTIFICADOR = ?',
          [id]
        );
        if (prod2.length) item.qtd_manage = Number(prod2[0].QTD_ATUAL || 0);
        const preco2 = await query(
          db,
          `SELECT FIRST 1 E.PRC_VENDA, E.PRC_CUSTO
           FROM TB_EST_IDENTIFICADOR_2 I
           JOIN TB_ESTOQUE_2 E ON E.ID_ESTOQUE = I.ID_ESTOQUE
           WHERE I.ID_IDENTIFICADOR = ?`,
          [id]
        );
        if (preco2.length) {
          item.prc_venda_manage = Number(preco2[0].PRC_VENDA || 0);
          item.prc_custo_manage = Number(preco2[0].PRC_CUSTO || 0);
        }
      }
      return item;
    });
    if (!data) return res.json({ ok: false, error: 'Produto não encontrado.' });
    if (data.extras && !auth.podeVerCusto(req.usuario)) data.extras.prc_medio = null;
    res.json({ ok: true, item: ocultarCusto(req, data) });
  } catch (err) {
    res.json({ ok: false, error: err.message });
  }
});

router.get('/estoque-subgrupos', LER_ESTOQUE, async (_req, res) => {
  try {
    res.json({ ok: true, subgrupos: await withDb((db) => estoqueFicha.subgrupos(db)) });
  } catch (err) {
    res.json({ ok: false, error: err.message, subgrupos: [] });
  }
});

/** Campos da ficha nova (observação, mínimo, atacado, comissão, peso, subgrupo). Chamada depois do salvar normal. */
router.put('/estoque/:idIdentificador/extras', exigirModulo('estoque', 'importacao'), async (req, res) => {
  try {
    const id = Number(req.params.idIdentificador);
    if (!Number.isInteger(id) || id <= 0) throw new Error('Produto inválido.');
    const niveis = {
      ficha: auth.nivel(req.usuario, 'estoque', 'ficha'),
      precos: auth.nivel(req.usuario, 'estoque', 'precos'),
      quantidades: auth.nivel(req.usuario, 'estoque', 'quantidades'),
    };
    const out = await withDb((db, appCfg) => withTransaction(db, (tx) => (
      estoqueFicha.gravar(tx, [activeTargets(appCfg)[0]], id, req.body || {}, niveis)
    )));
    res.json({ ok: true, ...out });
  } catch (err) {
    res.json({ ok: false, error: err.message });
  }
});

router.get('/grupos', LER_ESTOQUE, async (_req, res) => {
  try {
    const data = await withDb(async (db, appCfg) => {
      const t = activeTargets(appCfg)[0].tables;
      const rows = await query(db, `SELECT ID_GRUPO, DESCRICAO FROM ${t.grupo} ORDER BY DESCRICAO`);
      return rows.map((r) => ({ id_grupo: Number(r.ID_GRUPO), descricao: String(r.DESCRICAO || '').trim() }));
    });
    res.json({ ok: true, grupos: data });
  } catch (err) {
    res.json({ ok: false, error: err.message, grupos: [] });
  }
});

router.get('/unidades', LER_ESTOQUE, async (_req, res) => {
  try {
    const data = await withDb(async (db) => {
      const rows = await query(
        db,
        `SELECT UNIDADE, DESCRICAO
         FROM TB_UNI_MEDIDA
         WHERE STATUS = 'A' OR STATUS IS NULL
         ORDER BY DESCRICAO`
      );
      return rows.map((r) => ({
        unidade: String(r.UNIDADE || '').trim(),
        descricao: String(r.DESCRICAO || '').trim(),
      }));
    });
    res.json({ ok: true, unidades: data });
  } catch (err) {
    res.json({ ok: false, error: err.message, unidades: [] });
  }
});

router.post('/estoque', exigirModulo('estoque', 'importacao'), async (req, res) => {
  try {
    const body = req.body || {};
    const descricao = String(body.descricao || '').trim().slice(0, 120);
    if (!descricao) return res.json({ ok: false, error: 'Informe a descrição do produto.' });
    const uni = String(body.uni_medida || 'UN').trim().slice(0, 3) || 'UN';
    const prcVenda = Number(body.prc_venda != null ? body.prc_venda : 0.01) || 0.01;
    const prcCusto = auth.podeVerCusto(req.usuario) && body.prc_custo != null && body.prc_custo !== ''
      ? Number(body.prc_custo) : null;
    const qtd = Number(body.qtd_atual != null ? body.qtd_atual : 0) || 0;
    const idGrupo = body.id_grupo === '' || body.id_grupo == null ? null : Number(body.id_grupo);
    const codBarras = String(body.cod_barras || '').trim().slice(0, 18);
    const referencia = String(body.referencia || '').trim().slice(0, 18);
    const descCmpl = String(body.desc_cmpl || '').trim().slice(0, 30);
    const gradeSerie = String(body.grade_serie || 'N').trim().toUpperCase() || 'N';
    const usuarioNome = req.usuario.nome;
    const idFuncionario = req.usuario.id;

    const created = await naFilaDeCadastro(() => withDb(async (db, appCfg) => {
      if (codBarras) {
        const dup = await findProdutoPorBarras(db, appCfg, codBarras);
        if (dup) throw new Error(mensagemBarrasDuplicado(dup));
      }
      const targets = writeTargets(appCfg);
      // IDs separados: em grade vários identificadores compartilham o mesmo ID_ESTOQUE
      const tPrimary = targets[0].tables;
      const idEstoque = await nextTableId(db, tPrimary.genEstoque, tPrimary.estoque, 'ID_ESTOQUE');
      const idIdentificador = await nextTableId(
        db,
        tPrimary.genIdentificador,
        tPrimary.identificador,
        'ID_IDENTIFICADOR'
      );

      let first = null;
      for (const target of targets) {
        const t = target.tables;
        await query(
          db,
          `INSERT INTO ${t.estoque}
            (ID_ESTOQUE, DESCRICAO, STATUS, ID_GRUPO, UNI_MEDIDA, PRC_VENDA, PRC_CUSTO, GRADE_SERIE, ID_TIPOITEM, FRACIONADO)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, '0', 'N')`,
          [
            idEstoque,
            descricao,
            String(body.status || 'A').trim().toUpperCase() === 'I' ? 'I' : 'A',
            idGrupo,
            uni,
            prcVenda,
            prcCusto,
            gradeSerie,
          ]
        );
        await query(
          db,
          `INSERT INTO ${t.identificador} (ID_IDENTIFICADOR, ID_ESTOQUE) VALUES (?, ?)`,
          [idIdentificador, idEstoque]
        );
        await query(
          db,
          `INSERT INTO ${t.produto}
            (ID_IDENTIFICADOR, QTD_ATUAL, COD_BARRA, REFERENCIA, DESC_CMPL, CONTROLA_LOTE_VENDA, STATUS)
           VALUES (?, ?, ?, ?, ?, 'N', 'A')`,
          [idIdentificador, qtd, codBarras || null, referencia || null, descCmpl || null]
        );
        if (!first) first = { id_estoque: idEstoque, id_identificador: idIdentificador };
      }
      let avisoManage = null;
      const qtdManage = numCampo(body.qtd_manage);
      const sincronizaNovo = baseComManage(appCfg) ? await lerSincronizaProduto(db) : false;
      if (first && qtdManage != null && baseComManage(appCfg)) {
        const gravou = await gravarQtdSomenteManage(db, idIdentificador, qtdManage);
        if (!gravou) {
          avisoManage = 'Produto gravado no Clipp. Ele ainda não está no Manage, então a quantidade do Manage não foi aplicada.';
        } else if (Math.abs(qtdManage - qtd) > 1e-6) {
          await registrarSaldoManage(db, {
            id: idIdentificador,
            antigo: qtd,
            novo: qtdManage,
            idFuncionario,
            usuario: usuarioNome,
            origem: 'painel',
          });
        }
      }
      if (first && !sincronizaNovo && baseComManage(appCfg)) {
        const vendaManage = numCampo(body.prc_venda_manage);
        const custoManage = auth.podeVerCusto(req.usuario) ? numCampo(body.prc_custo_manage) : null;
        if (vendaManage != null || custoManage != null) {
          const gravouPreco = await gravarPrecoSomenteManage(db, idIdentificador, {
            venda: vendaManage,
            custo: custoManage,
          });
          if (!gravouPreco && !avisoManage) {
            avisoManage = 'Produto gravado no Clipp. Ele ainda não está no Manage, então o preço do Manage não foi aplicado.';
          }
        }
      }
      if (first) {
        try {
          await logProductCreate(db, {
            id_identificador: first.id_identificador,
            id_estoque: first.id_estoque,
            descricao,
            id_funcionario: idFuncionario,
            usuario: usuarioNome,
            detalhe: [
              `Descrição: ${descricao}`,
              `Unidade: ${uni}`,
              `Venda: ${prcVenda}`,
              prcCusto != null ? `Custo: ${prcCusto}` : null,
              `Qtd: ${qtd}`,
              codBarras ? `Barras: ${codBarras}` : null,
              `Estoque #${idEstoque} / Ident. #${idIdentificador}`,
            ].filter(Boolean).join(' | '),
          });
        } catch (e) {
          console.warn('Falha ao auditar cadastro:', e.message);
        }
      }
      return { item: first, aviso: avisoManage };
    }));

    res.json({ ok: true, item: created && created.item, aviso: created && created.aviso });
  } catch (err) {
    res.json({ ok: false, error: err.message });
  }
});

router.post('/grupos', exigirModulo('estoque', 'importacao'), async (req, res) => {
  try {
    const descricao = String((req.body && req.body.descricao) || '').trim().slice(0, 50);
    if (!descricao) return res.json({ ok: false, error: 'Informe a descrição do grupo.' });
    const grupo = await withDb(async (db, appCfg) => {
      const targets = writeTargets(appCfg);
      let created = null;
      for (const target of targets) {
        const t = target.tables;
        if (!hasTable(t.grupo.replace(/_2$/, '')) && target.manage) continue;
        if (!hasTable(t.grupo) && target.manage) continue;
        const igual = await query(db, `
          SELECT FIRST 1 ID_GRUPO, DESCRICAO FROM ${t.grupo}
          WHERE UPPER(TRIM(DESCRICAO)) = UPPER(?)`, [descricao]);
        if (igual.length) {
          created = { id_grupo: Number(igual[0].ID_GRUPO), descricao: String(igual[0].DESCRICAO || '').trim(), existente: true };
          continue;
        }
        const id = await nextTableId(db, t.genGrupo, t.grupo, 'ID_GRUPO');
        await query(db, `INSERT INTO ${t.grupo} (ID_GRUPO, DESCRICAO) VALUES (?, ?)`, [id, descricao]);
        created = { id_grupo: id, descricao };
      }
      return created;
    });
    res.json({ ok: true, grupo });
  } catch (err) {
    res.json({ ok: false, error: err.message });
  }
});

const txtCampo = (v) => {
  const s = v == null ? '' : String(v).trim();
  return s === '' ? null : s;
};
const numCampo = (v) => (v == null || v === '' || !Number.isFinite(Number(v)) ? null : Number(v));
const intCampo = (v) => (v == null || v === '' ? null : Number(v));
const digCampo = (v) => txtCampo(String(v ?? '').replace(/\D/g, ''));

/** Campos editáveis da ficha: coluna atual, normalização e permissão exigida. */
const CAMPOS_EDICAO = [
  { k: 'descricao', rotulo: 'Descrição', col: 'DESCRICAO', norm: txtCampo, perm: 'ficha' },
  { k: 'id_grupo', rotulo: 'Grupo', col: 'ID_GRUPO', norm: intCampo, perm: 'ficha' },
  { k: 'uni_medida', rotulo: 'Unidade', col: 'UNI_MEDIDA', norm: txtCampo, perm: 'ficha' },
  { k: 'cod_barras', rotulo: 'Código de barras', col: 'COD_BARRA', norm: txtCampo, perm: 'ficha' },
  { k: 'referencia', rotulo: 'Referência', col: 'REFERENCIA', norm: txtCampo, perm: 'ficha' },
  { k: 'desc_cmpl', rotulo: 'Descrição complementar', col: 'DESC_CMPL', norm: txtCampo, perm: 'ficha' },
  { k: 'grade_serie', rotulo: 'Grade/série', col: 'GRADE_SERIE', norm: (v) => txtCampo(v)?.toUpperCase() || 'N', perm: 'ficha' },
  { k: 'status', rotulo: 'Situação', col: 'STATUS', norm: (v) => (String(v ?? '').trim().toUpperCase() === 'I' ? 'I' : 'A'), perm: 'ficha' },
  { k: 'id_nivel1', rotulo: 'Cor', col: 'ID_NIVEL1', norm: intCampo, perm: 'ficha' },
  { k: 'id_nivel2', rotulo: 'Tamanho', col: 'ID_NIVEL2', norm: intCampo, perm: 'ficha' },
  { k: 'controla_lote', rotulo: 'Controla lote', col: 'CONTROLA_LOTE_VENDA', norm: (v) => (v === true || String(v ?? '').trim().toUpperCase() === 'S' ? 'S' : 'N'), perm: 'ficha' },
  { k: 'prc_venda', rotulo: 'Preço de venda', col: 'PRC_VENDA', norm: numCampo, perm: 'venda' },
  { k: 'prc_custo', rotulo: 'Preço de custo', col: 'PRC_CUSTO', norm: numCampo, perm: 'custo' },
  { k: 'cfop', rotulo: 'CFOP', col: 'CFOP', norm: txtCampo, perm: 'ficha', fiscal: true },
  { k: 'cfop_nf', rotulo: 'CFOP NF', col: 'CFOP_NF', norm: txtCampo, perm: 'ficha', fiscal: true },
  { k: 'cst_pis', rotulo: 'CST PIS', col: 'CST_PIS', norm: txtCampo, perm: 'ficha', fiscal: true },
  { k: 'cst_cofins', rotulo: 'CST COFINS', col: 'CST_COFINS', norm: txtCampo, perm: 'ficha', fiscal: true },
  { k: 'pis', rotulo: 'PIS', col: 'PIS', norm: (v) => numCampo(v) ?? 0, perm: 'ficha', fiscal: true },
  { k: 'cofins', rotulo: 'COFINS', col: 'COFINS', norm: (v) => numCampo(v) ?? 0, perm: 'ficha', fiscal: true },
  { k: 'id_cti', rotulo: 'CTI', col: 'ID_CTI', norm: txtCampo, perm: 'ficha', fiscal: true },
  { k: 'id_cti_cfe', rotulo: 'CTI CF-e', col: 'ID_CTI_CFE', norm: txtCampo, perm: 'ficha', fiscal: true },
  { k: 'cst', rotulo: 'CST', col: 'CST', norm: txtCampo, perm: 'ficha', fiscal: true },
  { k: 'csosn', rotulo: 'CSOSN', col: 'CSOSN', norm: txtCampo, perm: 'ficha', fiscal: true },
  { k: 'cst_cfe', rotulo: 'CST CF-e', col: 'CST_CFE', norm: txtCampo, perm: 'ficha', fiscal: true },
  { k: 'csosn_cfe', rotulo: 'CSOSN CF-e', col: 'CSOSN_CFE', norm: txtCampo, perm: 'ficha', fiscal: true },
  { k: 'ncm', rotulo: 'NCM', col: 'COD_NCM', norm: digCampo, perm: 'ficha', fiscal: true },
  { k: 'cest', rotulo: 'CEST', col: 'COD_CEST', norm: digCampo, perm: 'ficha', fiscal: true },
];

function mesmoValor(a, b) {
  if (a === b) return true;
  if (typeof a === 'number' && typeof b === 'number') return Math.abs(a - b) < 1e-6;
  return a != null && b != null && String(a) === String(b);
}

function erroConflito(conflitos) {
  const err = new Error(conflitos.length === 1
    ? `O campo ${conflitos[0].rotulo} foi alterado por outra pessoa enquanto a tela estava aberta.`
    : 'Outra pessoa alterou este produto enquanto a tela estava aberta.');
  err.code = 'CONFLITO';
  err.conflitos = conflitos;
  return err;
}

/**
 * Mantém só o que realmente muda e o usuário pode alterar. Campo igual ao do banco é ignorado
 * (sem exigir permissão). Se `antes` (valor que estava na tela) difere do banco, é conflito:
 * outra pessoa alterou o mesmo campo — devolve para o usuário decidir (forcar=true sobrescreve).
 */
async function prepararEdicao(db, appCfg, id, bruto, usuario) {
  const t = writeTargets(appCfg)[0].tables;
  const rows = await query(
    db,
    `SELECT E.DESCRICAO, E.ID_GRUPO, E.UNI_MEDIDA, E.PRC_VENDA, E.PRC_CUSTO, E.GRADE_SERIE, E.STATUS,
            P.QTD_ATUAL, P.COD_BARRA, P.REFERENCIA, P.DESC_CMPL, P.CONTROLA_LOTE_VENDA, P.ID_NIVEL1, P.ID_NIVEL2
     FROM ${t.estoque} E
     JOIN ${t.identificador} I ON I.ID_ESTOQUE = E.ID_ESTOQUE
     JOIN ${t.produto} P ON P.ID_IDENTIFICADOR = I.ID_IDENTIFICADOR
     WHERE I.ID_IDENTIFICADOR = ?`,
    [id]
  );
  if (!rows.length) throw new Error('Produto não encontrado.');
  const atual = { ...rows[0] };
  let fiscalOk = true;
  try {
    const f = await query(
      db,
      `SELECT E.CFOP, E.CFOP_NF, E.CST_PIS, E.CST_COFINS, E.PIS, E.COFINS, E.ID_CTI, E.ID_CTI_CFE,
              P.CST, P.CSOSN, P.CST_CFE, P.CSOSN_CFE, P.COD_NCM, P.COD_CEST
       FROM ${t.estoque} E
       JOIN ${t.identificador} I ON I.ID_ESTOQUE = E.ID_ESTOQUE
       JOIN ${t.produto} P ON P.ID_IDENTIFICADOR = I.ID_IDENTIFICADOR
       WHERE I.ID_IDENTIFICADOR = ?`,
      [id]
    );
    Object.assign(atual, f[0] || {});
  } catch {
    fiscalOk = false;
  }

  const nivelFicha = auth.nivel(usuario, 'estoque', 'ficha');
  const nivelPreco = auth.nivel(usuario, 'estoque', 'precos');
  const nivelQtd = auth.nivel(usuario, 'estoque', 'quantidades');
  const pode = {
    ficha: nivelFicha === 'editar' || nivelFicha === 'total',
    venda: nivelPreco === 'editar' || nivelPreco === 'total',
    custo: nivelPreco === 'total',
    qtd: nivelQtd === 'editar' || nivelQtd === 'total',
  };
  const antes = bruto.antes && typeof bruto.antes === 'object' ? bruto.antes : {};
  const forcar = bruto.forcar === true;
  const out = { origem: bruto.origem, obs_qtd: bruto.obs_qtd };
  const semPermissao = [];
  const conflitos = [];

  for (const c of CAMPOS_EDICAO) {
    if (bruto[c.k] === undefined) continue;
    if (c.fiscal && !fiscalOk) {
      if (pode.ficha) out[c.k] = bruto[c.k];
      continue;
    }
    const novo = c.norm(bruto[c.k]);
    const noBanco = c.norm(atual[c.col]);
    if (mesmoValor(novo, noBanco)) continue;
    if (!pode[c.perm]) {
      semPermissao.push(c.rotulo);
      continue;
    }
    if (!forcar && Object.prototype.hasOwnProperty.call(antes, c.k)) {
      const visto = c.norm(antes[c.k]);
      if (!mesmoValor(visto, noBanco)) {
        conflitos.push({ campo: c.k, rotulo: c.rotulo, visto, atual: noBanco, novo });
      }
    }
    out[c.k] = bruto[c.k];
  }
  if ((bruto.trib_nfe || bruto.trib_nfce) && pode.ficha) {
    out.trib_nfe = bruto.trib_nfe;
    out.trib_nfce = bruto.trib_nfce;
  }

  const qtdBanco = Number(atual.QTD_ATUAL || 0);
  const delta = numCampo(bruto.qtd_delta);
  const abs = numCampo(bruto.qtd_atual);
  if ((delta != null && delta !== 0) || (abs != null && !mesmoValor(abs, qtdBanco))) {
    if (!pode.qtd) semPermissao.push('Quantidade');
    else if (delta != null && delta !== 0) out.qtd_delta = delta;
    else {
      const vista = numCampo(bruto.qtd_vista);
      if (!forcar && vista != null && !mesmoValor(vista, qtdBanco)) {
        conflitos.push({ campo: 'qtd_atual', rotulo: 'Quantidade', visto: vista, atual: qtdBanco, novo: abs });
      }
      out.qtd_atual = abs;
    }
  }

  if (semPermissao.length) {
    const err = new Error(`Sem permissão para alterar: ${semPermissao.join(', ')}.`);
    err.code = 'SEM_PERMISSAO';
    throw err;
  }
  if (conflitos.length) throw erroConflito(conflitos);
  return out;
}

function baseComManage(appCfg) {
  const modo = String(appCfg?.sistema || '').toLowerCase();
  return (modo === 'ambos' || modo === 'clipp+managepro')
    && hasTable('TB_ESTOQUE')
    && hasTable('TB_EST_PRODUTO_2');
}

async function lerSincronizaProduto(db) {
  if (!hasTable('TB_PARAMETRO')) return false;
  try {
    const rows = await query(
      db,
      `SELECT FIRST 1 CONTEUDO
       FROM TB_PARAMETRO
       WHERE INFORMACAO = 'MT_SINCRONIZA_PRODUTO'`
    );
    return String(rows[0]?.CONTEUDO || '').trim().toUpperCase() === 'S';
  } catch {
    return false;
  }
}

/** Só a quantidade do Manage. Preço entra em outra gravação, e só com a sincronização desligada. */
async function gravarQtdSomenteManage(db, id, qtd) {
  const rows = await query(
    db,
    'SELECT FIRST 1 ID_IDENTIFICADOR FROM TB_EST_PRODUTO_2 WHERE ID_IDENTIFICADOR = ?',
    [id]
  );
  if (!rows.length) return false;
  await query(
    db,
    'UPDATE TB_EST_PRODUTO_2 SET QTD_ATUAL = ? WHERE ID_IDENTIFICADOR = ?',
    [qtd, id]
  );
  return true;
}

async function gravarPrecoSomenteManage(db, id, { venda, custo }) {
  if (!hasTable('TB_ESTOQUE_2') || !hasTable('TB_EST_IDENTIFICADOR_2')) return false;
  const rows = await query(
    db,
    'SELECT FIRST 1 ID_ESTOQUE FROM TB_EST_IDENTIFICADOR_2 WHERE ID_IDENTIFICADOR = ?',
    [id]
  );
  if (!rows.length) return false;
  const sets = [];
  const params = [];
  if (venda != null) { sets.push('PRC_VENDA = ?'); params.push(venda); }
  if (custo != null) { sets.push('PRC_CUSTO = ?'); params.push(custo); }
  if (!sets.length) return true;
  params.push(Number(rows[0].ID_ESTOQUE));
  await query(db, `UPDATE TB_ESTOQUE_2 SET ${sets.join(', ')} WHERE ID_ESTOQUE = ?`, params);
  return true;
}

async function registrarSaldoManage(db, { id, antigo, antes, novo, idFuncionario, usuario, origem, obsExtra }) {
  if (!hasTable('TB_EST_SALDO_ALTERADO_2')) return;
  const saldoAntigo = Number(antigo != null ? antigo : antes);
  const saldoNovo = Number(novo);
  if (!Number.isFinite(saldoAntigo) || !Number.isFinite(saldoNovo)) return;
  if (Math.abs(saldoNovo - saldoAntigo) < 1e-6) return;
  const gen = await query(db, 'SELECT GEN_ID(GEN_TB_EST_SALDO_ALTERADO_ID, 1) AS ID FROM RDB$DATABASE');
  const nextId = Number(gen[0].ID);
  let prcMedio = 0;
  try {
    const pm = await query(db, 'SELECT FIRST 1 PRC_MEDIO FROM TB_EST_PRODUTO_2 WHERE ID_IDENTIFICADOR = ?', [id]);
    prcMedio = Number(pm[0]?.PRC_MEDIO || 0);
    if (!Number.isFinite(prcMedio)) prcMedio = 0;
  } catch { /* coluna ausente */ }
  const agora = localNow();
  const obs = `Alterado via painel (${origem || 'painel'}) - ${usuario || ''}${obsExtra ? ` - ${obsExtra}` : ''}`.slice(0, 200);
  const hasObs = await columnExists(db, 'TB_EST_SALDO_ALTERADO_2', 'OBSERVACAO');
  if (hasObs) {
    await query(
      db,
      `INSERT INTO TB_EST_SALDO_ALTERADO_2
        (ID, DATA, ID_IDENTIFICADOR, SALDO_ANTIGO, SALDO_NOVO, PRC_MEDIO, HORA, ID_FUNCIONARIO, OBSERVACAO)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [nextId, agora.dataSql, id, saldoAntigo, saldoNovo, prcMedio, agora.horaSql, idFuncionario || 0, obs]
    );
  } else {
    await query(
      db,
      `INSERT INTO TB_EST_SALDO_ALTERADO_2
        (ID, DATA, ID_IDENTIFICADOR, SALDO_ANTIGO, SALDO_NOVO, PRC_MEDIO, HORA, ID_FUNCIONARIO)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      [nextId, agora.dataSql, id, saldoAntigo, saldoNovo, prcMedio, agora.horaSql, idFuncionario || 0]
    );
  }
}

/** Apaga o lançamento automático da trigger e grava um só, com o saldo final do Manage. */
async function fecharMovimentoManage(db, ctx) {
  if (ctx.antes == null || !hasTable('TB_EST_PRODUTO_2')) return;
  const agora = await query(
    db,
    'SELECT FIRST 1 QTD_ATUAL FROM TB_EST_PRODUTO_2 WHERE ID_IDENTIFICADOR = ?',
    [ctx.id]
  );
  if (!agora.length) return;
  const novo = Number(agora[0].QTD_ATUAL || 0);
  if (hasTable('TB_EST_SALDO_ALTERADO_2')) {
    if (ctx.maxSaldo == null) {
      await query(db, 'DELETE FROM TB_EST_SALDO_ALTERADO_2 WHERE ID_IDENTIFICADOR = ?', [ctx.id]);
    } else {
      await query(
        db,
        'DELETE FROM TB_EST_SALDO_ALTERADO_2 WHERE ID_IDENTIFICADOR = ? AND ID > ?',
        [ctx.id, ctx.maxSaldo]
      );
    }
  }
  await registrarSaldoManage(db, { ...ctx, antigo: Number(ctx.antes), novo });
}

async function lerManageAntesQtd(db, id) {
  const prod2 = await query(
    db,
    'SELECT FIRST 1 QTD_ATUAL FROM TB_EST_PRODUTO_2 WHERE ID_IDENTIFICADOR = ?',
    [id]
  );
  if (!prod2.length) return null;
  let maxSaldo = null;
  if (hasTable('TB_EST_SALDO_ALTERADO_2')) {
    const mx = await query(
      db,
      'SELECT MAX(ID) AS ID FROM TB_EST_SALDO_ALTERADO_2 WHERE ID_IDENTIFICADOR = ?',
      [id]
    );
    maxSaldo = mx[0] && mx[0].ID != null ? Number(mx[0].ID) : null;
  }
  return { qtd: Number(prod2[0].QTD_ATUAL || 0), maxSaldo };
}

/**
 * No Clipp+Manage a trigger XX_PR_UPD_NIVEL já soma o delta em TB_EST_PRODUTO_2.
 * Sim: deixa esse envio. Se a trigger não mexeu (redução com MT_ABAIXA_EST_SINC diferente de S), aplica o delta.
 * Não: devolve a quantidade de antes e apaga só o lançamento novo de TB_EST_SALDO_ALTERADO_2.
 */
async function conciliarManageQtd(db, { id, antes, saldoAntigo, novaQtd, enviar }) {
  if (!antes || novaQtd == null) return;
  const delta = Number((Number(novaQtd) - Number(saldoAntigo)).toFixed(6));
  const agora = await query(
    db,
    'SELECT FIRST 1 QTD_ATUAL FROM TB_EST_PRODUTO_2 WHERE ID_IDENTIFICADOR = ?',
    [id]
  );
  if (!agora.length) return;
  const qtd2 = Number(agora[0].QTD_ATUAL || 0);
  const aplicado = Number((qtd2 - antes.qtd).toFixed(6));
  if (!enviar) {
    if (Math.abs(aplicado) > 1e-6) {
      await query(
        db,
        'UPDATE TB_EST_PRODUTO_2 SET QTD_ATUAL = ? WHERE ID_IDENTIFICADOR = ?',
        [antes.qtd, id]
      );
    }
    if (hasTable('TB_EST_SALDO_ALTERADO_2')) {
      if (antes.maxSaldo == null) {
        await query(db, 'DELETE FROM TB_EST_SALDO_ALTERADO_2 WHERE ID_IDENTIFICADOR = ?', [id]);
      } else {
        await query(
          db,
          'DELETE FROM TB_EST_SALDO_ALTERADO_2 WHERE ID_IDENTIFICADOR = ? AND ID > ?',
          [id, antes.maxSaldo]
        );
      }
    }
    return;
  }
  if (Math.abs(aplicado) <= 1e-6 && Math.abs(delta) > 1e-9) {
    await query(
      db,
      'UPDATE TB_EST_PRODUTO_2 SET QTD_ATUAL = COALESCE(QTD_ATUAL, 0) + ? WHERE ID_IDENTIFICADOR = ?',
      [delta, id]
    );
  }
}

router.put('/estoque/:idIdentificador', exigirModulo('estoque', 'importacao'), async (req, res) => {
  try {
    const id = Number(req.params.idIdentificador);
    const bruto = req.body || {};
    const usuarioNome = req.usuario.nome;
    const idFuncionario = req.usuario.id;
    const origem = await resolveOrigem(req, bruto);
    const obsQtdExtra = String(bruto.obs_qtd || '').trim().slice(0, 120);
    const result = await withDb(async (db, appCfg) => {
      const modoDuploAtivo = baseComManage(appCfg);
      const sincronizaProduto = modoDuploAtivo ? await lerSincronizaProduto(db) : false;
      const qtdManagePedida = numCampo(bruto.qtd_manage);
      if (qtdManagePedida != null && modoDuploAtivo) {
        const nivelQtd = auth.nivel(req.usuario, 'estoque', 'quantidades');
        if (nivelQtd !== 'editar' && nivelQtd !== 'total') {
          throw new Error('Sem permissão para alterar a quantidade do Manage.');
        }
        const existeManage = await query(
          db,
          'SELECT FIRST 1 ID_IDENTIFICADOR FROM TB_EST_PRODUTO_2 WHERE ID_IDENTIFICADOR = ?',
          [id]
        );
        if (!existeManage.length) throw new Error('Este produto não está no Manage.');
      }
      const body = await prepararEdicao(db, appCfg, id, bruto, req.usuario);
      const barra = body.cod_barras !== undefined ? String(body.cod_barras || '').trim() : '';
      if (barra) {
        const dup = await findProdutoPorBarras(db, appCfg, barra, id);
        if (dup) throw new Error(mensagemBarrasDuplicado(dup));
      }
      const targets = writeTargets(appCfg);
      let updated = null;
      let snapshotAntes = null;
      let snapshotDepois = null;

      for (const target of targets) {
        const t = target.tables;
        const cur = await query(
          db,
          `SELECT E.ID_ESTOQUE, E.DESCRICAO, E.ID_GRUPO, E.UNI_MEDIDA, E.PRC_VENDA, E.PRC_CUSTO,
                  E.GRADE_SERIE, E.STATUS, P.QTD_ATUAL, P.PRC_MEDIO, P.COD_BARRA, P.REFERENCIA, P.DESC_CMPL,
                  P.CONTROLA_LOTE_VENDA, P.ID_NIVEL1, P.ID_NIVEL2
           FROM ${t.estoque} E
           JOIN ${t.identificador} I ON I.ID_ESTOQUE = E.ID_ESTOQUE
           JOIN ${t.produto} P ON P.ID_IDENTIFICADOR = I.ID_IDENTIFICADOR
           WHERE I.ID_IDENTIFICADOR = ?`,
          [id]
        );
        if (!cur.length) continue;
        const row = cur[0];
        const idEstoque = Number(row.ID_ESTOQUE);
        const qtdAntiga = Number(row.QTD_ATUAL || 0);
        const prcMedio = Number(row.PRC_MEDIO || row.PRC_CUSTO || 0);
        const statusAtual = String(row.STATUS || 'A').trim().toUpperCase() === 'I' ? 'I' : 'A';

        const antes = {
          descricao: String(row.DESCRICAO || '').trim(),
          id_grupo: row.ID_GRUPO == null ? null : Number(row.ID_GRUPO),
          uni_medida: String(row.UNI_MEDIDA || '').trim(),
          prc_venda: Number(row.PRC_VENDA || 0),
          prc_custo: Number(row.PRC_CUSTO || 0),
          grade_serie: String(row.GRADE_SERIE || 'N').trim().toUpperCase(),
          status: statusAtual,
          qtd_atual: qtdAntiga,
          cod_barras: String(row.COD_BARRA || '').trim(),
          referencia: String(row.REFERENCIA || '').trim(),
          desc_cmpl: String(row.DESC_CMPL || '').trim(),
          controla_lote: String(row.CONTROLA_LOTE_VENDA || 'N').trim().toUpperCase() === 'S',
          id_nivel1: row.ID_NIVEL1 == null ? null : Number(row.ID_NIVEL1),
          id_nivel2: row.ID_NIVEL2 == null ? null : Number(row.ID_NIVEL2),
        };
        if (!snapshotAntes) snapshotAntes = { ...antes, id_estoque: idEstoque };

        const estSets = [];
        const estParams = [];
        if (body.descricao !== undefined) { estSets.push('DESCRICAO = ?'); estParams.push(String(body.descricao).slice(0, 120)); }
        if (body.id_grupo !== undefined) {
          estSets.push('ID_GRUPO = ?');
          estParams.push(body.id_grupo === null || body.id_grupo === '' ? null : Number(body.id_grupo));
        }
        if (body.uni_medida !== undefined) { estSets.push('UNI_MEDIDA = ?'); estParams.push(String(body.uni_medida).slice(0, 3)); }
        if (body.cfop !== undefined) { estSets.push('CFOP = ?'); estParams.push(String(body.cfop || '').trim() || null); }
        if (body.cfop_nf !== undefined) { estSets.push('CFOP_NF = ?'); estParams.push(String(body.cfop_nf || '').trim() || null); }
        if (body.cst_pis !== undefined) { estSets.push('CST_PIS = ?'); estParams.push(String(body.cst_pis || '').trim() || null); }
        if (body.cst_cofins !== undefined) { estSets.push('CST_COFINS = ?'); estParams.push(String(body.cst_cofins || '').trim() || null); }
        if (body.pis !== undefined) { estSets.push('PIS = ?'); estParams.push(Number(body.pis || 0)); }
        if (body.cofins !== undefined) { estSets.push('COFINS = ?'); estParams.push(Number(body.cofins || 0)); }
        if (body.id_cti !== undefined) { estSets.push('ID_CTI = ?'); estParams.push(String(body.id_cti || '').trim() || null); }
        if (body.id_cti_cfe !== undefined) { estSets.push('ID_CTI_CFE = ?'); estParams.push(String(body.id_cti_cfe || '').trim() || null); }
        if (body.prc_venda !== undefined) { estSets.push('PRC_VENDA = ?'); estParams.push(Number(body.prc_venda)); }
        if (body.prc_custo !== undefined) { estSets.push('PRC_CUSTO = ?'); estParams.push(Number(body.prc_custo)); }
        if (body.grade_serie !== undefined) { estSets.push('GRADE_SERIE = ?'); estParams.push(String(body.grade_serie)); }
        let statusNovo = null;
        if (body.status !== undefined) {
          statusNovo = String(body.status).trim().toUpperCase() === 'I' ? 'I' : 'A';
          estSets.push('STATUS = ?');
          estParams.push(statusNovo);
        }
        if (estSets.length) {
          estParams.push(idEstoque);
          await query(db, `UPDATE ${t.estoque} SET ${estSets.join(', ')} WHERE ID_ESTOQUE = ?`, estParams);
        }

        const prodSets = [];
        const prodParams = [];
        if (body.cod_barras !== undefined) { prodSets.push('COD_BARRA = ?'); prodParams.push(String(body.cod_barras).trim().slice(0, 18) || null); }
        if (body.referencia !== undefined) { prodSets.push('REFERENCIA = ?'); prodParams.push(String(body.referencia).trim().slice(0, 18) || null); }
        if (body.desc_cmpl !== undefined) { prodSets.push('DESC_CMPL = ?'); prodParams.push(String(body.desc_cmpl).trim().slice(0, 30) || null); }
        if (body.cst !== undefined) { prodSets.push('CST = ?'); prodParams.push(String(body.cst || '').trim() || null); }
        if (body.csosn !== undefined) { prodSets.push('CSOSN = ?'); prodParams.push(String(body.csosn || '').trim() || null); }
        if (body.cst_cfe !== undefined) { prodSets.push('CST_CFE = ?'); prodParams.push(String(body.cst_cfe || '').trim() || null); }
        if (body.csosn_cfe !== undefined) { prodSets.push('CSOSN_CFE = ?'); prodParams.push(String(body.csosn_cfe || '').trim() || null); }
        if (body.ncm !== undefined) { prodSets.push('COD_NCM = ?'); prodParams.push(String(body.ncm || '').replace(/\D/g, '').slice(0, 8) || null); }
        if (body.cest !== undefined) { prodSets.push('COD_CEST = ?'); prodParams.push(String(body.cest || '').replace(/\D/g, '').slice(0, 7) || null); }
        if (body.id_nivel1 !== undefined) {
          prodSets.push('ID_NIVEL1 = ?');
          prodParams.push(body.id_nivel1 === '' || body.id_nivel1 == null ? null : Number(body.id_nivel1));
        }
        if (body.id_nivel2 !== undefined) {
          prodSets.push('ID_NIVEL2 = ?');
          prodParams.push(body.id_nivel2 === '' || body.id_nivel2 == null ? null : Number(body.id_nivel2));
        }
        if (body.controla_lote !== undefined) {
          prodSets.push('CONTROLA_LOTE_VENDA = ?');
          prodParams.push(body.controla_lote ? 'S' : 'N');
        }
        if (prodSets.length) {
          prodParams.push(id);
          await query(db, `UPDATE ${t.produto} SET ${prodSets.join(', ')} WHERE ID_IDENTIFICADOR = ?`, prodParams);
        }

        // Ajuste (+/−) vai como delta para não perder vendas feitas enquanto a tela estava aberta;
        // valor absoluto só quando o usuário digitou a contagem.
        const qtdDelta = body.qtd_delta != null && body.qtd_delta !== '' ? Number(body.qtd_delta) : null;
        const qtdAbs = qtdDelta === null && body.qtd_atual !== undefined && body.qtd_atual !== null
          ? Number(body.qtd_atual) : null;
        let novaQtd = null;
        let saldoAntigo = qtdAntiga;
        const querDelta = qtdDelta !== null && Number.isFinite(qtdDelta) && qtdDelta !== 0;
        const querAbs = qtdAbs !== null && Number.isFinite(qtdAbs);
        let nextSaldoId = null;
        let manageAntes = null;
        const modoSistema = String(appCfg.sistema || '').toLowerCase();
        const replicarManage = (modoSistema === 'ambos' || modoSistema === 'clipp+managepro')
          && t.produto === 'TB_EST_PRODUTO'
          && hasTable('TB_EST_PRODUTO_2');
        if (replicarManage && (querDelta || querAbs || qtdManagePedida != null)) {
          manageAntes = await lerManageAntesQtd(db, id);
        }
        if ((querDelta || querAbs) && hasTable(t.saldo)) {
          try {
            const gen = await query(db, `SELECT GEN_ID(${t.genSaldo}, 1) AS ID FROM RDB$DATABASE`);
            nextSaldoId = Number(gen[0].ID);
          } catch {
            throw new Error(`Generator ${t.genSaldo} não encontrado na base — quantidade não alterada.`);
          }
        }
        if (querDelta) {
          await query(
            db,
            `UPDATE ${t.produto} SET QTD_ATUAL = COALESCE(QTD_ATUAL, 0) + ? WHERE ID_IDENTIFICADOR = ?`,
            [qtdDelta, id]
          );
          const after = await query(db, `SELECT FIRST 1 QTD_ATUAL FROM ${t.produto} WHERE ID_IDENTIFICADOR = ?`, [id]);
          novaQtd = Number(after[0]?.QTD_ATUAL || 0);
          saldoAntigo = Number((novaQtd - qtdDelta).toFixed(6));
        } else if (querAbs) {
          const before = await query(db, `SELECT FIRST 1 QTD_ATUAL FROM ${t.produto} WHERE ID_IDENTIFICADOR = ?`, [id]);
          const atualAgora = Number(before[0]?.QTD_ATUAL || 0);
          if (qtdAbs !== atualAgora) {
            await query(db, `UPDATE ${t.produto} SET QTD_ATUAL = ? WHERE ID_IDENTIFICADOR = ?`, [qtdAbs, id]);
            saldoAntigo = atualAgora;
            novaQtd = qtdAbs;
          }
        }

        if (novaQtd !== null && nextSaldoId) {
          const nextId = nextSaldoId;
          const obs = `Alterado via painel (${origem}) - ${usuarioNome}${obsQtdExtra ? ` - ${obsQtdExtra}` : ''}`.slice(0, 200);
          const agora = localNow();
          try {
            await query(
              db,
              `INSERT INTO ${t.saldo}
                (ID, DATA, ID_IDENTIFICADOR, SALDO_ANTIGO, SALDO_NOVO, PRC_MEDIO, HORA, ID_FUNCIONARIO, OBSERVACAO)
               VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
              [nextId, agora.dataSql, id, saldoAntigo, novaQtd, prcMedio, agora.horaSql, idFuncionario || 0, obs]
            );
          } catch (e) {
            if (String(e.message || '').includes('OBSERVACAO')) {
              await query(
                db,
                `INSERT INTO ${t.saldo}
                  (ID, DATA, ID_IDENTIFICADOR, SALDO_ANTIGO, SALDO_NOVO, PRC_MEDIO, HORA, ID_FUNCIONARIO)
                 VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
                [nextId, agora.dataSql, id, saldoAntigo, novaQtd, prcMedio, agora.horaSql, idFuncionario || 0]
              );
            } else throw e;
          }
        }

        if (manageAntes && novaQtd !== null && sincronizaProduto) {
          await conciliarManageQtd(db, {
            id,
            antes: manageAntes,
            saldoAntigo,
            novaQtd,
            enviar: bruto.enviar_manage !== false,
          });
        }

        if (qtdManagePedida != null && replicarManage) {
          await query(
            db,
            'UPDATE TB_EST_PRODUTO_2 SET QTD_ATUAL = ? WHERE ID_IDENTIFICADOR = ?',
            [qtdManagePedida, id]
          );
        }

        if (manageAntes && replicarManage) {
          await fecharMovimentoManage(db, {
            id,
            antes: manageAntes.qtd,
            maxSaldo: manageAntes.maxSaldo,
            idFuncionario,
            usuario: usuarioNome,
            origem,
            obsExtra: obsQtdExtra,
          });
        }

        if (!snapshotDepois) {
          snapshotDepois = {
            ...antes,
            ...(body.descricao !== undefined ? { descricao: String(body.descricao) } : {}),
            ...(body.id_grupo !== undefined ? { id_grupo: body.id_grupo === null || body.id_grupo === '' ? null : Number(body.id_grupo) } : {}),
            ...(body.uni_medida !== undefined ? { uni_medida: String(body.uni_medida) } : {}),
            ...(body.prc_venda !== undefined ? { prc_venda: Number(body.prc_venda) } : {}),
            ...(body.prc_custo !== undefined ? { prc_custo: Number(body.prc_custo) } : {}),
            ...(body.grade_serie !== undefined ? { grade_serie: String(body.grade_serie) } : {}),
            ...(body.cod_barras !== undefined ? { cod_barras: String(body.cod_barras) } : {}),
            ...(body.referencia !== undefined ? { referencia: String(body.referencia) } : {}),
            ...(body.desc_cmpl !== undefined ? { desc_cmpl: String(body.desc_cmpl) } : {}),
            ...(body.id_nivel1 !== undefined ? { id_nivel1: body.id_nivel1 === '' || body.id_nivel1 == null ? null : Number(body.id_nivel1) } : {}),
            ...(body.id_nivel2 !== undefined ? { id_nivel2: body.id_nivel2 === '' || body.id_nivel2 == null ? null : Number(body.id_nivel2) } : {}),
            ...(body.controla_lote !== undefined ? { controla_lote: !!body.controla_lote } : {}),
            ...(statusNovo != null ? { status: statusNovo } : {}),
            ...(novaQtd !== null ? { qtd_atual: novaQtd } : {}),
          };
        }

        updated = { id_identificador: id, id_estoque: idEstoque };
      }

      if (updated && modoDuploAtivo && !sincronizaProduto) {
        const vendaManage = numCampo(bruto.prc_venda_manage);
        const custoManage = auth.podeVerCusto(req.usuario) ? numCampo(bruto.prc_custo_manage) : null;
        if (vendaManage != null || custoManage != null) {
          if (vendaManage != null) {
            const nivelPreco = auth.nivel(req.usuario, 'estoque', 'precos');
            if (nivelPreco !== 'editar' && nivelPreco !== 'total') {
              throw new Error('Sem permissão para alterar o preço de venda do Manage.');
            }
          }
          if (custoManage != null && auth.nivel(req.usuario, 'estoque', 'precos') !== 'total') {
            throw new Error('Sem permissão para alterar o custo do Manage.');
          }
          const gravouPreco = await gravarPrecoSomenteManage(db, id, { venda: vendaManage, custo: custoManage });
          if (!gravouPreco) throw new Error('Este produto não está no Manage.');
        }
      }

      if (updated && (body.trib_nfe || body.trib_nfce)) {
        try {
          const { upsertEstTributosReforma } = require('./importacao-gravar');
          await upsertEstTributosReforma(db, id, {
            trib_nfe: body.trib_nfe || {},
            trib_nfce: body.trib_nfce || {},
          });
        } catch (e) {
          console.warn('Reforma tributária (cadastro):', e.message);
        }
      }

      if (updated && snapshotAntes && snapshotDepois) {
        try {
          await logProductChanges(db, {
            antes: snapshotAntes,
            depois: snapshotDepois,
            id_identificador: updated.id_identificador,
            id_estoque: updated.id_estoque,
            id_funcionario: idFuncionario,
            usuario: usuarioNome,
            origem,
          });
        } catch (e) {
          console.warn('Falha ao auditar alteração:', e.message);
        }
      }
      return updated;
    });
    if (!result) return res.json({ ok: false, error: 'Produto não encontrado nas tabelas do modo configurado.' });
    res.json({ ok: true, item: result });
  } catch (err) {
    res.json({
      ok: false,
      error: err.message,
      ...(err.code ? { code: err.code } : {}),
      ...(err.conflitos ? { conflitos: err.conflitos } : {}),
    });
  }
});

function segundosHora(hora) {
  if (hora instanceof Date && !Number.isNaN(hora.getTime())) {
    return hora.getHours() * 3600 + hora.getMinutes() * 60 + hora.getSeconds();
  }
  const m = String(hora || '').match(/(\d{1,2}):(\d{2})(?::(\d{2}))?/);
  if (!m) return null;
  return Number(m[1]) * 3600 + Number(m[2]) * 60 + Number(m[3] || 0);
}

function diaChave(data) {
  if (data instanceof Date && !Number.isNaN(data.getTime())) {
    const m = String(data.getMonth() + 1).padStart(2, '0');
    const d = String(data.getDate()).padStart(2, '0');
    return `${data.getFullYear()}-${m}-${d}`;
  }
  return String(data || '').slice(0, 10);
}

function movimentoPerto(a, b) {
  if (Number(a.id_identificador) !== Number(b.id_identificador)) return false;
  if (diaChave(a.data) !== diaChave(b.data)) return false;
  const sa = segundosHora(a.hora);
  const sb = segundosHora(b.hora);
  if (sa == null || sb == null) return false;
  return Math.abs(sa - sb) <= 5;
}

function juntarLadosQuantidade(clipp, manage, itens) {
  const usados = new Set();
  for (const c of clipp) {
    let melhor = null;
    let dist = 99;
    for (const m of manage) {
      if (usados.has(m)) continue;
      if (!movimentoPerto(c, m)) continue;
      const d = Math.abs((segundosHora(c.hora) || 0) - (segundosHora(m.hora) || 0));
      if (d < dist) {
        dist = d;
        melhor = m;
      }
    }
    c.clipp_dif = c.diferenca;
    c.manage_dif = 0;
    if (melhor) {
      usados.add(melhor);
      c.manage_dif = melhor.diferenca;
    }
  }
  for (const m of manage) {
    if (usados.has(m)) continue;
    m.clipp_dif = 0;
    m.manage_dif = m.diferenca;
    itens.push(m);
  }
}

function mapSaldoAlteracao(r) {
  const antigo = Number(r.SALDO_ANTIGO || 0);
  const novo = Number(r.SALDO_NOVO || 0);
  const parts = mapExtractParts(r);
  return {
    id: `q-${Number(r.ID)}`,
    origem: 'saldo',
    tipo: 'quantidade',
    data: r.DATA,
    hora: r.HORA,
    data_hora: formatBrDateTime(r.DATA, r.HORA, parts),
    id_identificador: Number(r.ID_IDENTIFICADOR),
    id_estoque: Number(r.ID_ESTOQUE),
    descricao: String(r.DESCRICAO || '').trim(),
    uni_medida: String(r.UNI_MEDIDA || '').trim(),
    cod_barras: String(r.COD_BARRAS || '').trim(),
    saldo_antigo: antigo,
    saldo_novo: novo,
    diferenca: novo - antigo,
    resumo: 'Quantidade',
    detalhe: `${antigo} → ${novo}`,
    id_funcionario: Number(r.ID_FUNCIONARIO || 0),
    funcionario: String(r.FUNCIONARIO || '').trim() || (Number(r.ID_FUNCIONARIO) === 0 ? 'SUPERVISOR' : '—'),
    observacao: String(r.OBSERVACAO || '').trim(),
  };
}

function mapGestorAlteracao(r) {
  const parts = mapExtractParts(r);
  return {
    id: `g-${Number(r.ID)}`,
    origem: 'gestor',
    tipo: String(r.TIPO || 'ficha').trim().toLowerCase(),
    data: r.DATA,
    hora: r.HORA,
    data_hora: formatBrDateTime(r.DATA, r.HORA, parts),
    id_identificador: Number(r.ID_IDENTIFICADOR),
    id_estoque: Number(r.ID_ESTOQUE),
    descricao: String(r.DESCRICAO || '').trim(),
    uni_medida: String(r.UNI_MEDIDA || '').trim(),
    cod_barras: String(r.COD_BARRAS || '').trim(),
    saldo_antigo: null,
    saldo_novo: null,
    diferenca: null,
    resumo: String(r.RESUMO || '').trim(),
    detalhe: String(r.DETALHE || '').trim(),
    id_funcionario: Number(r.ID_FUNCIONARIO || 0),
    funcionario: String(r.FUNCIONARIO || r.USUARIO || '').trim() || (Number(r.ID_FUNCIONARIO) === 0 ? 'SUPERVISOR' : '—'),
    observacao: String(r.OBSERVACAO || '').trim(),
  };
}

router.get('/alteracoes', exigirModulo('alteracoes'), async (req, res) => {
  try {
    const idUsuario = req.usuario.id;
    const supervisor = !!req.usuario.supervisor;
    const todos = supervisor && (String(req.query.todos || '') === '1' || String(req.query.todos || '') === 'true');
    const dias = Math.min(365, Math.max(1, Number(req.query.dias) || 30));
    const busca = String(req.query.q || '').trim();
    const tipo = String(req.query.tipo || 'todos').trim().toLowerCase();

    const data = await withDb(async (db, appCfg) => {
      const t = activeTargets(appCfg)[0].tables;
      const itens = [];

      const wantQty = tipo === 'todos' || tipo === 'quantidade';
      const wantGestor = tipo === 'todos' || ['ficha', 'precos', 'cadastro'].includes(tipo);
      const wantNotas = tipo === 'todos' || tipo === 'notas';

      if (wantQty && hasTable(t.saldo)) {
        const hasObs = await columnExists(db, t.saldo, 'OBSERVACAO');
        const where = [`S.DATA >= DATEADD(-${dias} DAY TO ${sqlDate()})`];
        const params = [];
        if (!todos) {
          where.push('S.ID_FUNCIONARIO = ?');
          params.push(idUsuario || 0);
        }
        if (busca) {
          where.push(`(
            UPPER(E.DESCRICAO) CONTAINING UPPER(?)
            OR UPPER(COALESCE(F.NOME, '')) CONTAINING UPPER(?)
            OR CAST(E.ID_ESTOQUE AS VARCHAR(20)) CONTAINING ?
            ${hasObs ? 'OR UPPER(COALESCE(S.OBSERVACAO, \'\')) CONTAINING UPPER(?)' : ''}
          )`);
          params.push(busca, busca, busca);
          if (hasObs) params.push(busca);
        }
        const obsSelect = hasObs ? 'S.OBSERVACAO' : `CAST(NULL AS VARCHAR(200)) AS OBSERVACAO`;
        const extract = sqlExtractDataHora('S.DATA', 'S.HORA');
        const rows = await query(
          db,
          `SELECT FIRST 400
            S.ID, S.DATA, S.HORA, S.ID_IDENTIFICADOR,
            S.SALDO_ANTIGO, S.SALDO_NOVO, S.ID_FUNCIONARIO,
            ${obsSelect},
            ${extract},
            E.ID_ESTOQUE, E.DESCRICAO, E.UNI_MEDIDA,
            P.COD_BARRA AS COD_BARRAS,
            F.NOME AS FUNCIONARIO
          FROM ${t.saldo} S
          JOIN ${t.identificador} I ON I.ID_IDENTIFICADOR = S.ID_IDENTIFICADOR
          JOIN ${t.estoque} E ON E.ID_ESTOQUE = I.ID_ESTOQUE
          JOIN ${t.produto} P ON P.ID_IDENTIFICADOR = I.ID_IDENTIFICADOR
          LEFT JOIN TB_FUNCIONARIO F ON F.ID_FUNCIONARIO = S.ID_FUNCIONARIO
          WHERE ${where.join(' AND ')}
          ORDER BY S.DATA DESC, S.HORA DESC, S.ID DESC`,
          params
        );
        const lancamentosClipp = rows.map(mapSaldoAlteracao);
        itens.push(...lancamentosClipp);
        if (baseComManage(appCfg) && hasTable('TB_EST_SALDO_ALTERADO_2')) {
          try {
            const hasObs2 = await columnExists(db, 'TB_EST_SALDO_ALTERADO_2', 'OBSERVACAO');
            const where2 = [`S.DATA >= DATEADD(-${dias} DAY TO ${sqlDate()})`];
            const params2 = [];
            if (!todos) {
              where2.push('S.ID_FUNCIONARIO = ?');
              params2.push(idUsuario || 0);
            }
            if (busca) {
              where2.push(`(
                UPPER(E.DESCRICAO) CONTAINING UPPER(?)
                OR UPPER(COALESCE(F.NOME, '')) CONTAINING UPPER(?)
                OR CAST(E.ID_ESTOQUE AS VARCHAR(20)) CONTAINING ?
                ${hasObs2 ? 'OR UPPER(COALESCE(S.OBSERVACAO, \'\')) CONTAINING UPPER(?)' : ''}
              )`);
              params2.push(busca, busca, busca);
              if (hasObs2) params2.push(busca);
            }
            const obs2 = hasObs2 ? 'S.OBSERVACAO' : 'CAST(NULL AS VARCHAR(200)) AS OBSERVACAO';
            const rows2 = await query(
              db,
              `SELECT FIRST 400
                S.ID, S.DATA, S.HORA, S.ID_IDENTIFICADOR,
                S.SALDO_ANTIGO, S.SALDO_NOVO, S.ID_FUNCIONARIO,
                ${obs2},
                ${extract},
                E.ID_ESTOQUE, E.DESCRICAO, E.UNI_MEDIDA,
                P.COD_BARRA AS COD_BARRAS,
                F.NOME AS FUNCIONARIO
              FROM TB_EST_SALDO_ALTERADO_2 S
              JOIN ${t.identificador} I ON I.ID_IDENTIFICADOR = S.ID_IDENTIFICADOR
              JOIN ${t.estoque} E ON E.ID_ESTOQUE = I.ID_ESTOQUE
              JOIN ${t.produto} P ON P.ID_IDENTIFICADOR = I.ID_IDENTIFICADOR
              LEFT JOIN TB_FUNCIONARIO F ON F.ID_FUNCIONARIO = S.ID_FUNCIONARIO
              WHERE ${where2.join(' AND ')}
              ORDER BY S.DATA DESC, S.HORA DESC, S.ID DESC`,
              params2
            );
            juntarLadosQuantidade(lancamentosClipp, rows2.map((r) => ({ ...mapSaldoAlteracao(r), id: `q2-${Number(r.ID)}` })), itens);
          } catch (e) {
            console.warn('Alterações Manage:', e.message);
          }
        }
      }

      if (wantGestor) {
        try {
          if (!hasAuditTable()) await ensureAuditSchema(db);
        } catch { /* ignore */ }
        if (hasAuditTable()) {
          const where = [`A.DATA >= DATEADD(-${dias} DAY TO ${sqlDate()})`];
          const params = [];
          if (tipo !== 'todos') {
            where.push('A.TIPO = ?');
            params.push(tipo);
          }
          if (!todos) {
            where.push('A.ID_FUNCIONARIO = ?');
            params.push(idUsuario || 0);
          }
          if (busca) {
            where.push(`(
              UPPER(COALESCE(E.DESCRICAO, '')) CONTAINING UPPER(?)
              OR UPPER(COALESCE(A.USUARIO, '')) CONTAINING UPPER(?)
              OR UPPER(COALESCE(A.RESUMO, '')) CONTAINING UPPER(?)
              OR UPPER(COALESCE(A.DETALHE, '')) CONTAINING UPPER(?)
              OR CAST(A.ID_ESTOQUE AS VARCHAR(20)) CONTAINING ?
            )`);
            params.push(busca, busca, busca, busca, busca);
          }
          const extract = sqlExtractDataHora('A.DATA', 'A.HORA');
          const rows = await query(
            db,
            `SELECT FIRST 400
              A.ID, A.DATA, A.HORA, A.ID_IDENTIFICADOR, A.ID_ESTOQUE,
              A.TIPO, A.RESUMO, A.DETALHE, A.ID_FUNCIONARIO, A.USUARIO, A.OBSERVACAO,
              ${extract},
              E.DESCRICAO, E.UNI_MEDIDA, P.COD_BARRA AS COD_BARRAS,
              F.NOME AS FUNCIONARIO
            FROM ${AUDIT_TABLE} A
            LEFT JOIN ${t.identificador} I ON I.ID_IDENTIFICADOR = A.ID_IDENTIFICADOR
            LEFT JOIN ${t.estoque} E ON E.ID_ESTOQUE = COALESCE(I.ID_ESTOQUE, A.ID_ESTOQUE)
            LEFT JOIN ${t.produto} P ON P.ID_IDENTIFICADOR = A.ID_IDENTIFICADOR
            LEFT JOIN TB_FUNCIONARIO F ON F.ID_FUNCIONARIO = A.ID_FUNCIONARIO
            WHERE ${where.join(' AND ')}
            ORDER BY A.DATA DESC, A.HORA DESC, A.ID DESC`,
            params
          );
          itens.push(...rows.map(mapGestorAlteracao));
        }
      }

      if (wantNotas) {
        try {
          const fmtQtd = (n) => Number(n || 0).toLocaleString('pt-BR', { maximumFractionDigits: 3 });
          const fmtMoney = (n) => Number(n || 0).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });
          const origemSql = (comTabela) => `CASE WHEN ${comTabela ? `EXISTS (
                  SELECT 1 FROM TB_MT_NF_ORIGEM O
                  WHERE O.ID_NFCOMPRA = N.ID_NFCOMPRA AND O.ORIGEM = 'G'
                ) OR ` : ''}EXISTS (
                  SELECT 1 FROM TB_NFC_CTAPAG L
                  JOIN TB_CONTA_PAGAR C ON C.ID_CTAPAG = L.ID_CTAPAG
                  WHERE L.ID_NFCOMPRA = N.ID_NFCOMPRA
                    AND C.OBSERVACAO CONTAINING 'Gestor Estoque'
                ) THEN 'Gestor' ELSE 'Clipp' END`;
          let nfRows = [];
          try {
            nfRows = await query(db, `
              SELECT FIRST 200
                N.ID_NFCOMPRA, N.NF_NUMERO, N.NF_SERIE, N.DT_ENTRADA, N.DT_EMISSAO, N.STATUS,
                ${origemSql(true)} AS ENTRADA,
                F.NOME_FANTA AS FORNEC_FANTA, F.NOME AS FORNEC_NOME,
                (SELECT COUNT(*) FROM TB_NFC_ITEM I WHERE I.ID_NFCOMPRA = N.ID_NFCOMPRA) AS QTD_ITENS,
                (SELECT COALESCE(SUM(I.QTD_ITEM), 0) FROM TB_NFC_ITEM I WHERE I.ID_NFCOMPRA = N.ID_NFCOMPRA) AS QTD_ESTOQUE,
                (SELECT COALESCE(SUM(I.VLR_TOTAL), 0) FROM TB_NFC_ITEM I WHERE I.ID_NFCOMPRA = N.ID_NFCOMPRA) AS VLR_ESTOQUE,
                (SELECT COUNT(*) FROM TB_NFC_CTAPAG L WHERE L.ID_NFCOMPRA = N.ID_NFCOMPRA) AS QTD_PARC,
                (SELECT COALESCE(SUM(C.VLR_CTAPAG), 0)
                   FROM TB_NFC_CTAPAG L
                   JOIN TB_CONTA_PAGAR C ON C.ID_CTAPAG = L.ID_CTAPAG
                   WHERE L.ID_NFCOMPRA = N.ID_NFCOMPRA) AS VLR_FIN
              FROM TB_NFCOMPRA N
              LEFT JOIN TB_FORNECEDOR F ON F.ID_FORNEC = N.ID_FORNEC
              WHERE N.DT_ENTRADA >= DATEADD(-${dias} DAY TO ${sqlDate()})
                AND UPPER(TRIM(COALESCE(N.STATUS, ''))) <> 'C'
              ORDER BY N.DT_ENTRADA DESC, N.ID_NFCOMPRA DESC`);
          } catch (errRico) {
            console.warn('Alterações notas (estoque/financeiro):', errRico.message);
            nfRows = await query(db, `
              SELECT FIRST 200
                N.ID_NFCOMPRA, N.NF_NUMERO, N.NF_SERIE, N.DT_ENTRADA, N.DT_EMISSAO, N.STATUS,
                ${origemSql(false)} AS ENTRADA,
                F.NOME_FANTA AS FORNEC_FANTA, F.NOME AS FORNEC_NOME,
                (SELECT COUNT(*) FROM TB_NFC_ITEM I WHERE I.ID_NFCOMPRA = N.ID_NFCOMPRA) AS QTD_ITENS,
                (SELECT COALESCE(SUM(I.QTD_ITEM), 0) FROM TB_NFC_ITEM I WHERE I.ID_NFCOMPRA = N.ID_NFCOMPRA) AS QTD_ESTOQUE,
                (SELECT COALESCE(SUM(I.VLR_TOTAL), 0) FROM TB_NFC_ITEM I WHERE I.ID_NFCOMPRA = N.ID_NFCOMPRA) AS VLR_ESTOQUE,
                (SELECT COALESCE(SUM(C.VLR_CTAPAG), 0)
                   FROM TB_NFC_CTAPAG L
                   JOIN TB_CONTA_PAGAR C ON C.ID_CTAPAG = L.ID_CTAPAG
                   WHERE L.ID_NFCOMPRA = N.ID_NFCOMPRA) AS VLR_FIN,
                (SELECT COUNT(*) FROM TB_NFC_CTAPAG L WHERE L.ID_NFCOMPRA = N.ID_NFCOMPRA) AS QTD_PARC
              FROM TB_NFCOMPRA N
              LEFT JOIN TB_FORNECEDOR F ON F.ID_FORNEC = N.ID_FORNEC
              WHERE N.DT_ENTRADA >= DATEADD(-${dias} DAY TO ${sqlDate()})
                AND UPPER(TRIM(COALESCE(N.STATUS, ''))) <> 'C'
              ORDER BY N.DT_ENTRADA DESC, N.ID_NFCOMPRA DESC`);
          }
          itens.push(...nfRows.map((r) => {
            const entrada = String(r.ENTRADA || '').trim() === 'Gestor' ? 'Gestor' : 'Clipp';
            const qtdItens = Number(r.QTD_ITENS || 0);
            const qtdParc = Number(r.QTD_PARC || 0);
            const temResumo = r.QTD_ITENS != null || r.QTD_PARC != null;
            const finTxt = qtdParc > 0
              ? `Financeiro: ${fmtMoney(r.VLR_FIN)} em ${qtdParc} parcela${qtdParc === 1 ? '' : 's'}`
              : 'Financeiro: sem parcelas';
            const detalhe = temResumo
              ? `Entrada no ${entrada} · Estoque: ${qtdItens} ${qtdItens === 1 ? 'item' : 'itens'}, qtd ${fmtQtd(r.QTD_ESTOQUE)}, ${fmtMoney(r.VLR_ESTOQUE)} · ${finTxt}`
              : `Entrada no ${entrada} · Emissão ${r.DT_EMISSAO || '—'} · status ${String(r.STATUS || '').trim() || '—'}`;
            return {
              id: `nf-${Number(r.ID_NFCOMPRA)}`,
              origem: 'nota',
              tipo: 'notas',
              entrada,
              data: r.DT_ENTRADA,
              hora: null,
              data_hora: null,
              id_identificador: null,
              id_estoque: Number(r.ID_NFCOMPRA),
              descricao: `NF ${r.NF_NUMERO}/${String(r.NF_SERIE || '').trim()}`,
              uni_medida: '',
              cod_barras: '',
              saldo_antigo: null,
              saldo_novo: null,
              diferenca: null,
              resumo: String(r.FORNEC_FANTA || r.FORNEC_NOME || '').trim() || 'Nota lançada',
              detalhe,
              id_funcionario: 0,
              funcionario: entrada,
              observacao: '',
            };
          }));
        } catch (e) {
          console.warn('Alterações notas lançadas:', e.message);
        }
      }

      itens.sort((a, b) => {
        const da = new Date(a.data || 0).getTime();
        const db_ = new Date(b.data || 0).getTime();
        if (db_ !== da) return db_ - da;
        return String(b.hora || '').localeCompare(String(a.hora || ''));
      });
      return itens.slice(0, 400);
    });

    res.json({ ok: true, itens: data, dias, tipo, escopo: todos ? 'todos' : 'usuario' });
  } catch (err) {
    res.json({ ok: false, error: err.message, itens: [] });
  }
});

router.get('/niveis', LER_ESTOQUE, async (_req, res) => {
  try {
    const data = await withDb(async (db, appCfg) => {
      const t = activeTargets(appCfg)[0].tables;
      const nivel1 = (await query(db, `SELECT ID_NIVEL1, DESCRICAO FROM ${t.nivel1} ORDER BY DESCRICAO`))
        .map((r) => ({ id: Number(r.ID_NIVEL1), descricao: String(r.DESCRICAO || '').trim() }));
      const nivel2 = (await query(db, `SELECT ID_NIVEL2, DESCRICAO FROM ${t.nivel2} ORDER BY DESCRICAO`))
        .map((r) => ({ id: Number(r.ID_NIVEL2), descricao: String(r.DESCRICAO || '').trim() }));
      return { nivel1, nivel2 };
    });
    res.json({ ok: true, ...data });
  } catch (err) {
    res.json({ ok: false, error: err.message, nivel1: [], nivel2: [] });
  }
});

const importacaoStaging = require('./importacao-staging');
const importacaoFornecedor = require('./importacao-fornecedor');
const importacaoParams = require('./importacao-params');
const importacaoNotas = require('./importacao-notas');

function guardImportacaoSupervisor(req, res) {
  if (auth.temAcesso(req.usuario, 'importacao')) return true;
  res.status(403).json({ ok: false, code: 'SEM_PERMISSAO', error: 'Sem permissão para notas de entrada.' });
  return false;
}

router.get('/importacao/sessoes', (req, res) => {
  if (!guardImportacaoSupervisor(req, res)) return;
  try {
    res.json({ ok: true, sessoes: importacaoStaging.listSessoes() });
  } catch (err) {
    res.json({ ok: false, error: err.message, sessoes: [] });
  }
});

router.get('/importacao/notas', async (req, res) => {
  if (!guardImportacaoSupervisor(req, res)) return;
  try {
    const notas = await importacaoNotas.listNotasCadastradas({
      de: req.query.de,
      ate: req.query.ate,
      nfNumero: req.query.nf || req.query.nnf || req.query.numero,
      fornecedor: req.query.fornecedor || req.query.forn || '',
      dataCampo: req.query.data_campo || req.query.dataCampo || 'entrada',
    });
    let sessoes = importacaoStaging.listSessoes();
    let cnpjBase = '';
    try {
      const emitRows = await withDb((db) => query(db, 'SELECT FIRST 1 CNPJ FROM TB_EMITENTE'));
      cnpjBase = String(emitRows[0]?.CNPJ || '').replace(/\D/g, '');
    } catch { /* sem emitente */ }
    const daBase = (s) => {
      const doc = String(s.cnpjBase || s.dest_cnpj || s.xml?.dest?.CNPJ || s.xml?.dest?.CPF || '').replace(/\D/g, '');
      return !cnpjBase || !doc || doc === cnpjBase;
    };
    if (cnpjBase) sessoes = sessoes.filter(daBase);
    const nnf = String(req.query.nf || req.query.nnf || req.query.numero || '').replace(/\D/g, '');
    const fornQ = String(req.query.fornecedor || req.query.forn || '').trim().toLowerCase();
    if (nnf) {
      sessoes = sessoes.filter((s) => String(s.xml?.ide?.nNF || '').includes(nnf));
    }
    if (fornQ) {
      sessoes = sessoes.filter((s) => {
        const nome = `${s.xml?.emit?.xFant || ''} ${s.xml?.emit?.xNome || ''} ${s.fornecedor?.cadastro?.nome_fanta || ''} ${s.fornecedor?.cadastro?.nome || ''}`.toLowerCase();
        return nome.includes(fornQ);
      });
    }
    let confirmadas = importacaoStaging.listSessoesConfirmadas();
    if (cnpjBase) confirmadas = confirmadas.filter(daBase);
    let resumo = null;
    if (req.query.resumo === '1') {
      try {
        resumo = await importacaoNotas.resumoMes();
      } catch { /* cartões ficam vazios */ }
    }
    res.json({ ok: true, notas, sessoes, confirmadas, resumo });
  } catch (err) {
    res.json({ ok: false, error: err.message, notas: [], sessoes: [] });
  }
});

router.get('/importacao/formas-pagto', async (req, res) => {
  if (!guardImportacaoSupervisor(req, res)) return;
  try {
    res.json({ ok: true, itens: await importacaoNotas.listFormasPagto() });
  } catch (err) {
    res.json({ ok: false, error: err.message, itens: [] });
  }
});

router.get('/importacao/parcelamentos', async (req, res) => {
  if (!guardImportacaoSupervisor(req, res)) return;
  try {
    res.json({
      ok: true,
      itens: await importacaoNotas.listParcelamentos(req.query.id_fmapgto || req.query.idFmapgto),
    });
  } catch (err) {
    res.json({ ok: false, error: err.message, itens: [] });
  }
});

router.get('/importacao/nf-duplicada', async (req, res) => {
  if (!guardImportacaoSupervisor(req, res)) return;
  try {
    const dup = await importacaoNotas.findNfDuplicada({
      chave: req.query.chave,
      nfNumero: req.query.nf || req.query.nnf,
      serie: req.query.serie,
      idFornec: req.query.id_fornec,
      cnpj: req.query.cnpj,
    });
    res.json({ ok: true, duplicada: !!dup, nota: dup || null });
  } catch (err) {
    res.json({ ok: false, error: err.message, duplicada: false, nota: null });
  }
});

router.get('/importacao/params/cfop', async (req, res) => {
  if (!guardImportacaoSupervisor(req, res)) return;
  try {
    const itens = await importacaoParams.listCfopConv();
    let natureza_sugerida = null;
    try {
      natureza_sugerida = await importacaoNotas.resolverNaturezaPadrao();
    } catch (e) {
      console.warn('Natureza sugerida:', e.message);
    }
    res.json({
      ok: true,
      itens,
      saida: importacaoParams.getSaidaPadrao(),
      conversoes: importacaoParams.listConversoes(),
      natureza_sugerida,
    });
  } catch (err) {
    res.json({ ok: false, error: err.message, itens: [], csosn_padrao: '102', saida: null });
  }
});

router.post('/importacao/params/cclass-000001', async (req, res) => {
  if (!guardImportacaoSupervisor(req, res)) return;
  try {
    const out = await importacaoNotas.atribuirCclassTodos('000001');
    res.json(out);
  } catch (err) {
    res.json({ ok: false, error: err.message });
  }
});

router.put('/importacao/params/cfop', async (req, res) => {
  if (!guardImportacaoSupervisor(req, res)) return;
  try {
    const itens = await importacaoParams.saveCfopConv(req.body?.itens || []);
    const saida = req.body?.saida != null
      ? importacaoParams.setSaidaPadrao(req.body.saida)
      : importacaoParams.getSaidaPadrao();
    const conversoes = req.body?.conversoes != null
      ? importacaoParams.saveConversoes(req.body.conversoes)
      : importacaoParams.listConversoes();
    res.json({ ok: true, itens, saida, conversoes });
  } catch (err) {
    res.json({ ok: false, error: err.message });
  }
});

router.get('/importacao/unidades', async (req, res) => {
  if (!guardImportacaoSupervisor(req, res)) return;
  try {
    res.json({ ok: true, itens: await importacaoNotas.listUnidades(req.query.q) });
  } catch (err) {
    res.json({ ok: false, error: err.message, itens: [] });
  }
});

router.post('/importacao/unidades', async (req, res) => {
  if (!guardImportacaoSupervisor(req, res)) return;
  try {
    const item = await importacaoNotas.cadastrarUnidade(req.body || {});
    res.json({ ok: true, item });
  } catch (err) {
    res.json({ ok: false, error: err.message });
  }
});

router.get('/importacao/naturezas', async (req, res) => {
  if (!guardImportacaoSupervisor(req, res)) return;
  try {
    res.json({ ok: true, itens: await importacaoNotas.listNaturezas(req.query.q) });
  } catch (err) {
    res.json({ ok: false, error: err.message, itens: [] });
  }
});

router.get('/importacao/class-trib', async (req, res) => {
  if (!guardImportacaoSupervisor(req, res)) return;
  try {
    res.json({ ok: true, itens: await importacaoNotas.listClassTrib(req.query.q, req.query.id) });
  } catch (err) {
    res.json({ ok: false, error: err.message, itens: [] });
  }
});

router.get('/importacao/cst-icms', async (req, res) => {
  if (!guardImportacaoSupervisor(req, res)) return;
  try {
    res.json({ ok: true, itens: await importacaoNotas.listCstIcms(req.query.q) });
  } catch (err) {
    res.json({ ok: false, error: err.message, itens: [] });
  }
});

router.get('/importacao/csosn', async (req, res) => {
  if (!guardImportacaoSupervisor(req, res)) return;
  try {
    res.json({ ok: true, itens: await importacaoNotas.listCsosn(req.query.q) });
  } catch (err) {
    res.json({ ok: false, error: err.message, itens: [] });
  }
});

router.get('/importacao/anp', async (req, res) => {
  if (!guardImportacaoSupervisor(req, res)) return;
  try {
    res.json({ ok: true, itens: await importacaoNotas.listAnp(req.query.q) });
  } catch (err) {
    res.json({ ok: false, error: err.message, itens: [] });
  }
});

router.get('/importacao/cest', async (req, res) => {
  if (!guardImportacaoSupervisor(req, res)) return;
  try {
    res.json({
      ok: true,
      itens: await importacaoNotas.listCest(req.query.q, req.query.ncm),
    });
  } catch (err) {
    res.json({ ok: false, error: err.message, itens: [] });
  }
});

router.get('/importacao/taxa-uf', async (req, res) => {
  if (!guardImportacaoSupervisor(req, res)) return;
  try {
    res.json({ ok: true, itens: await importacaoNotas.listTaxaUf(req.query.q) });
  } catch (err) {
    res.json({ ok: false, error: err.message, itens: [] });
  }
});

router.get('/importacao/cfop', async (req, res) => {
  if (!guardImportacaoSupervisor(req, res)) return;
  try {
    res.json({ ok: true, itens: await importacaoNotas.listCfopSis(req.query.q) });
  } catch (err) {
    res.json({ ok: false, error: err.message, itens: [] });
  }
});

router.get('/importacao/cst-pis', async (req, res) => {
  if (!guardImportacaoSupervisor(req, res)) return;
  try {
    res.json({ ok: true, itens: await importacaoNotas.listCstPis(req.query.q) });
  } catch (err) {
    res.json({ ok: false, error: err.message, itens: [] });
  }
});

router.get('/importacao/cst-cofins', async (req, res) => {
  if (!guardImportacaoSupervisor(req, res)) return;
  try {
    res.json({ ok: true, itens: await importacaoNotas.listCstCofins(req.query.q) });
  } catch (err) {
    res.json({ ok: false, error: err.message, itens: [] });
  }
});

router.get('/importacao/cst-ipi', async (req, res) => {
  if (!guardImportacaoSupervisor(req, res)) return;
  try {
    res.json({ ok: true, itens: await importacaoNotas.listCstIpi(req.query.q) });
  } catch (err) {
    res.json({ ok: false, error: err.message, itens: [] });
  }
});

router.get('/importacao/emitente-fiscal', async (req, res) => {
  if (!guardImportacaoSupervisor(req, res)) return;
  try {
    res.json({ ok: true, ...(await importacaoNotas.getEmitenteFiscal()) });
  } catch (err) {
    res.json({ ok: false, error: err.message, simples: false });
  }
});

router.get('/importacao/produto-fiscal/:id', async (req, res) => {
  if (!guardImportacaoSupervisor(req, res)) return;
  try {
    const item = await importacaoNotas.getProdutoFiscal(req.params.id);
    if (!item) return res.json({ ok: false, error: 'Produto não encontrado' });
    const conversao = importacaoParams.findConversao(null, req.params.id);
    res.json({ ok: true, item, conversao });
  } catch (err) {
    res.json({ ok: false, error: err.message });
  }
});

const importacaoEstoqueFornec = require('./importacao-estoque-fornec');
const importacaoRegra = require('./importacao-regra');

router.get('/importacao/estoque-fornecedor', async (req, res) => {
  if (!guardImportacaoSupervisor(req, res)) return;
  try {
    const item = await importacaoEstoqueFornec.buscarEstoqueFornecedor({
      idFornec: req.query.id_fornec,
      idIdentificador: req.query.id_identificador,
      codFornecedor: req.query.cod_fornecedor,
    });
    res.json({ ok: true, item });
  } catch (err) {
    res.json({ ok: false, error: err.message, item: null });
  }
});

router.post('/importacao/estoque-fornecedor', async (req, res) => {
  if (!guardImportacaoSupervisor(req, res)) return;
  try {
    const item = await importacaoEstoqueFornec.upsertEstoqueFornecedor(req.body || {});
    res.json({ ok: true, item });
  } catch (err) {
    res.json({ ok: false, error: err.message });
  }
});

router.get('/importacao/regra-tributo', async (req, res) => {
  if (!guardImportacaoSupervisor(req, res)) return;
  try {
    const item = await importacaoRegra.buscarRegra({
      idFornec: req.query.id_fornec,
      idIdentificador: req.query.id_identificador,
      codFornecedor: req.query.cod_fornecedor,
      cfopEntrada: req.query.cfop_entrada,
    });
    res.json({ ok: true, item });
  } catch (err) {
    res.json({ ok: false, error: err.message, item: null });
  }
});

router.post('/importacao/regra-tributo', async (req, res) => {
  if (!guardImportacaoSupervisor(req, res)) return;
  try {
    const item = await importacaoRegra.salvarRegra(req.body || {});
    res.json({ ok: true, item });
  } catch (err) {
    res.json({ ok: false, error: err.message });
  }
});

const importacaoCancel = require('./importacao-cancel');
const importacaoScanChave = require('./importacao-scan-chave');

router.post('/importacao/decode-chave', async (req, res) => {
  if (!guardImportacaoSupervisor(req, res)) return;
  try {
    const dataUrl = req.body?.image || req.body?.dataUrl || '';
    const out = await importacaoScanChave.decodeChaveFromDataUrl(dataUrl);
    res.json(out);
  } catch (err) {
    res.json({ ok: false, error: err.message || String(err) });
  }
});

router.post('/importacao/sessoes', async (req, res) => {
  if (!guardImportacaoSupervisor(req, res)) return;
  try {
    const body = req.body || {};
    const chave = String(body.chave || '').replace(/\D/g, '');
    const out = await importacaoStaging.createSessao({
      chave,
      xmlText: body.xmlText || body.xml || null,
      xmlPath: body.xmlPath || null,
      allowDemo: DEMO_ATIVO && (!!body.allowDemo || !!body.demo),
      ciencia: body.ciencia === true,
      usuario: req.usuario.nome,
    });
    if (!out.ok) return res.json(out);
    if (out.aviso) return res.json(out);
    const forn = await importacaoFornecedor.resolverNaImportacao(out.sessao.xml);
    importacaoStaging.setFornecedor(out.sessao.id, forn);
    const sessao = await importacaoStaging.aplicarVinculosSessao(out.sessao.id);
    const ide = sessao?.xml?.ide || {};
    const emit = sessao?.xml?.emit || {};
    const editarId = Number(sessao?.editar_id_nfcompra || body.editarIdNfcompra || 0);
    if (!editarId) {
      try {
        const dup = await importacaoNotas.findNfDuplicada({
          chave: sessao?.chave || chave,
          nfNumero: ide.nNF,
          serie: ide.serie,
          idFornec: forn?.id_fornec,
          cnpj: emit.CNPJ || forn?.cadastro?.cnpj,
        });
        if (dup) {
          try { importacaoStaging.deleteSessao(out.sessao.id); } catch (_) { /* ignore */ }
          return res.json({
            ok: false,
            error: dup.aviso || 'Esta NF já está lançada para o fornecedor e não está cancelada.',
            code: 'DUPLICADA',
            nota: dup,
          });
        }
      } catch (_) { /* base sem NFCOMPRA / falha pontual — gravação ainda valida */ }
    }
    res.json({ ok: true, sessao, fonte: out.fonte, sefazErro: out.sefazErro || null });
  } catch (err) {
    res.json({ ok: false, error: err.message, code: err.code || undefined });
  }
});

router.delete('/importacao/sessoes/:id', (req, res) => {
  if (!guardImportacaoSupervisor(req, res)) return;
  try {
    res.json(importacaoStaging.deleteSessao(req.params.id));
  } catch (err) {
    res.json({ ok: false, error: err.message });
  }
});

router.post('/importacao/sessoes/:id/cancelar', (req, res) => {
  if (!guardImportacaoSupervisor(req, res)) return;
  try {
    res.json(importacaoStaging.cancelarSessaoConfirmada(req.params.id));
  } catch (err) {
    res.json({ ok: false, error: err.message });
  }
});

router.get('/importacao/notas/:idNfcompra/resumo', async (req, res) => {
  if (!auth.temAcesso(req.usuario, 'importacao', 'alteracoes')) {
    res.status(403).json({ ok: false, code: 'SEM_PERMISSAO', error: 'Sem permissão para ver o resumo da nota.' });
    return;
  }
  try {
    const nota = await importacaoNotas.getNotaResumo(req.params.idNfcompra);
    if (!nota) return res.json({ ok: false, error: 'Nota não encontrada' });
    res.json({ ok: true, nota });
  } catch (err) {
    res.json({ ok: false, error: err.message });
  }
});

router.get('/importacao/notas/:idNfcompra/danfe', async (req, res) => {
  if (!guardImportacaoSupervisor(req, res)) return;
  try {
    const nota = await importacaoNotas.getNotaById(req.params.idNfcompra);
    if (!nota) {
      res.status(404).type('html').send('<p>Nota não encontrada</p>');
      return;
    }
    const chave = String(nota.nfe_origem || '').replace(/\D/g, '');
    if (chave.length !== 44) {
      res.status(400).type('html').send('<p>Esta nota não possui chave de acesso para o DANFE.</p>');
      return;
    }
    const { xml } = await importacaoStaging.resolveXmlPayload({ chave, allowDemo: false });
    const sessao = {
      chave,
      xml,
      itens: (xml.itens || []).map((xi) => ({ xml: xi, sistema: {} })),
      financeiro: { parcelas: xml.cobr?.dup || [] },
    };
    const { renderDanfeHtml } = require('./importacao-danfe');
    res.type('html').send(renderDanfeHtml(sessao));
  } catch (err) {
    res.status(500).type('html').send(`<p>Erro: ${String(err.message || err)}</p>`);
  }
});

router.post('/importacao/notas/:idNfcompra/editar', async (req, res) => {
  if (!guardImportacaoSupervisor(req, res)) return;
  try {
    const nota = await importacaoNotas.getNotaById(req.params.idNfcompra);
    if (!nota) {
      res.json({ ok: false, error: 'Nota não encontrada.' });
      return;
    }
    const chave = String(nota.nfe_origem || '').replace(/\D/g, '');
    if (chave.length !== 44) {
      res.json({ ok: false, error: 'Esta nota não tem chave de acesso para reabrir a conferência.' });
      return;
    }
    const out = await importacaoStaging.createSessao({
      chave,
      editarIdNfcompra: Number(nota.id_nfcompra),
      allowDemo: false,
    });
    res.json(out);
  } catch (err) {
    res.json({ ok: false, error: err.message });
  }
});

router.post('/importacao/notas/:idNfcompra/cancelar', async (req, res) => {
  if (!guardImportacaoSupervisor(req, res)) return;
  try {
    const result = await importacaoCancel.cancelarNfCompra(req.params.idNfcompra, {
      usuario: req.usuario.nome,
      idFuncionario: req.usuario.id,
    });
    importacaoStaging.marcarSessoesCanceladasPorNf({
      idNfcompra: result.id_nfcompra,
      chave: result.chave,
    });
    const contas = Number(result.contas_pagar_zeradas || 0);
    const msg = result.ja_cancelada
      ? (contas
        ? `NF ${result.nf_numero} já estava cancelada. ${contas} conta(s) a pagar residual(is) zerada(s). Pode reimportar.`
        : `NF ${result.nf_numero} já estava cancelada. Pode reimportar esta chave.`)
      : `NF ${result.nf_numero} cancelada. Estoque estornado e ${contas} conta(s) a pagar zerada(s). Pode reimportar esta chave.`;
    res.json({
      ok: true,
      ...result,
      message: msg,
    });
  } catch (err) {
    res.json({ ok: false, error: err.message });
  }
});

router.post('/importacao/sessoes/manual', async (req, res) => {
  if (!guardImportacaoSupervisor(req, res)) return;
  try {
    const out = await importacaoStaging.createSessaoManual(req.body || {});
    res.json(out);
  } catch (err) {
    res.json({ ok: false, error: err.message });
  }
});

router.post('/importacao/sessoes/:id/itens', async (req, res) => {
  if (!guardImportacaoSupervisor(req, res)) return;
  try {
    const out = await importacaoStaging.addItemManual(req.params.id, req.body || {});
    res.json(out);
  } catch (err) {
    res.json({ ok: false, error: err.message });
  }
});

router.put('/importacao/sessoes/:id/cabecalho', (req, res) => {
  if (!guardImportacaoSupervisor(req, res)) return;
  try {
    res.json(importacaoStaging.updateCabecalho(req.params.id, req.body || {}));
  } catch (err) {
    res.json({ ok: false, error: err.message });
  }
});

router.get('/importacao/sessoes/:id', async (req, res) => {
  if (!guardImportacaoSupervisor(req, res)) return;
  try {
    let sessao = importacaoStaging.getSessao(req.params.id);
    if (!sessao) return res.json({ ok: false, error: 'Sessão não encontrada' });
    if (!sessao.fornecedor && sessao.xml) {
      const forn = await importacaoFornecedor.resolverNaImportacao(sessao.xml);
      importacaoStaging.setFornecedor(sessao.id, forn);
      sessao = await importacaoStaging.aplicarVinculosSessao(sessao.id);
    }
    res.json({ ok: true, sessao });
  } catch (err) {
    res.json({ ok: false, error: err.message });
  }
});

router.get('/importacao/sessoes/:id/danfe', (req, res) => {
  if (!guardImportacaoSupervisor(req, res)) return;
  try {
    const sessao = importacaoStaging.getSessao(req.params.id);
    if (!sessao) {
      res.status(404).type('html').send('<p>Sessão não encontrada</p>');
      return;
    }
    const { renderDanfeHtml } = require('./importacao-danfe');
    res.type('html').send(renderDanfeHtml(sessao));
  } catch (err) {
    res.status(500).type('html').send(`<p>Erro: ${String(err.message || err)}</p>`);
  }
});

router.get('/importacao/fornecedores', async (req, res) => {
  if (!guardImportacaoSupervisor(req, res)) return;
  try {
    const itens = await importacaoFornecedor.buscarFornecedores(req.query.q);
    res.json({ ok: true, itens });
  } catch (err) {
    res.json({ ok: false, error: err.message, itens: [] });
  }
});

router.put('/importacao/sessoes/:id/fornecedor', async (req, res) => {
  if (!guardImportacaoSupervisor(req, res)) return;
  try {
    const body = req.body || {};
    const patch = {};
    if (body.cadastro) patch.cadastro = body.cadastro;
    if (body.id_fornec !== undefined) {
      const id = body.id_fornec ? Number(body.id_fornec) : null;
      patch.id_fornec = id;
      patch.criar_novo = !id;
      patch.origem = id ? 'manual' : 'xml';
      if (id) {
        const cad = await importacaoFornecedor.getFornecedorById(id);
        if (cad) patch.cadastro = cad;
      } else {
        const sessaoAtual = importacaoStaging.getSessao(req.params.id);
        const forn = await importacaoFornecedor.resolverNaImportacao(sessaoAtual?.xml || {});
        patch.cadastro = forn.cadastro;
      }
    }
    if (body.criar_novo !== undefined) patch.criar_novo = !!body.criar_novo;
    const out = importacaoStaging.updateFornecedor(req.params.id, patch);
    if (out?.ok && patch.id_fornec) {
      const sessao = await importacaoStaging.aplicarVinculosSessao(req.params.id);
      return res.json({ ok: true, sessao });
    }
    res.json(out);
  } catch (err) {
    res.json({ ok: false, error: err.message });
  }
});

router.post('/importacao/sessoes/:id/fornecedor/cadastrar', async (req, res) => {
  if (!guardImportacaoSupervisor(req, res)) return;
  try {
    const sessao = importacaoStaging.getSessao(req.params.id);
    if (!sessao) return res.json({ ok: false, error: 'Sessão não encontrada' });
    const cadastro = req.body?.cadastro || sessao.fornecedor?.cadastro;
    const ide = sessao.xml?.ide || {};
    const result = await importacaoFornecedor.cadastrarFornecedor(cadastro, {
      nNF: ide.nNF,
      serie: ide.serie,
    });
    importacaoStaging.updateFornecedor(req.params.id, {
      id_fornec: result.id_fornec,
      criar_novo: false,
      origem: result.ja_existia ? 'cadastro' : 'novo',
      cadastro: result.cadastro,
    });
    const sessaoAtual = await importacaoStaging.aplicarVinculosSessao(req.params.id);
    res.json({
      ok: true,
      sessao: sessaoAtual,
      message: result.ja_existia
        ? 'Fornecedor já existia no cadastro e foi vinculado.'
        : `Fornecedor cadastrado (cód. ${result.id_fornec}).`,
    });
  } catch (err) {
    res.json({ ok: false, error: err.message });
  }
});

router.get('/importacao/conversao-gestor', async (req, res) => {
  if (!guardImportacaoSupervisor(req, res)) return;
  try {
    const item = await require('./importacao-conversao-gestor').buscarConversaoGestor({
      idIdentificador: req.query.id_identificador,
      idFornec: req.query.id_fornec,
      uniXml: req.query.uni_xml,
    });
    res.json({ ok: true, item });
  } catch (err) {
    res.json({ ok: false, error: err.message });
  }
});

router.post('/importacao/conversao-gestor', async (req, res) => {
  if (!guardImportacaoSupervisor(req, res)) return;
  try {
    const out = await require('./importacao-conversao-gestor').definirFatorProduto(req.body || {});
    res.json({ ok: true, ...(out || {}) });
  } catch (err) {
    res.json({ ok: false, error: err.message });
  }
});

/** Token do login MT no servidor de licenças; sem ele (ou vencido lá) a sessão MT acabou. */
function tokenMt(req, res) {
  if (!req.usuario?.mtEntradas) {
    res.status(403).json({ ok: false, error: 'Somente o usuário MT Entradas.' });
    return null;
  }
  const token = auth.tokenMtDaSessao(req.usuario);
  if (!token) {
    res.status(403).json({ ok: false, error: 'O servidor de licenças não confirmou o acesso às empresas.' });
    return null;
  }
  return token;
}

function respostaMt(res, data) {
  if (data?.status === 401) {
    return res.status(401).json({ ok: false, code: 'AUTH', error: 'Sessão MT expirada. Entre novamente.' });
  }
  const { status: _s, ...resto } = data || {};
  return res.json(resto);
}

router.get('/mt/empresas', async (req, res) => {
  const token = tokenMt(req, res);
  if (!token) return;
  try {
    respostaMt(res, await require('./mt-empresas').listarEmpresas(token));
  } catch (err) {
    res.json({ ok: false, error: err.message, itens: [] });
  }
});

function podeAutorizarVinculo(req) {
  return !!(req.usuario && (req.usuario.supervisor || req.usuario.mtEntradas));
}

router.get('/mt/grupo', async (_req, res) => {
  try {
    res.json(await require('./mt-empresas').grupoLogin());
  } catch (err) {
    res.json({ ok: false, error: err.message, empresas: [] });
  }
});

router.get('/mt/empresas/cadastro', async (req, res) => {
  const token = tokenMt(req, res);
  if (!token) return;
  try {
    respostaMt(res, await require('./mt-empresas').listarCadastro(token));
  } catch (err) {
    res.json({ ok: false, error: err.message, itens: [] });
  }
});

router.get('/mt/vinculos', async (req, res) => {
  const token = tokenMt(req, res);
  if (!token) return;
  try {
    respostaMt(res, await require('./mt-empresas').listarVinculos(token));
  } catch (err) {
    res.json({ ok: false, error: err.message, itens: [] });
  }
});

router.delete('/mt/vinculos/:id', async (req, res) => {
  const id = Number(req.params.id);
  if (!id) return res.json({ ok: false, error: 'Vínculo inválido.' });
  const mt = req.usuario?.mtEntradas;
  const supervisor = req.usuario?.supervisor;
  if (!mt && !supervisor) {
    return res.status(403).json({ ok: false, error: 'Somente o supervisor pode remover o vínculo.' });
  }
  try {
    const token = mt ? auth.tokenMtDaSessao(req.usuario) : '';
    const data = token
      ? await require('./mt-empresas').excluirVinculo(token, id)
      : await require('./mt-empresas').excluirVinculoDaLoja(id);
    respostaMt(res, data);
  } catch (err) {
    res.json({ ok: false, error: err.message });
  }
});

router.post('/mt/vinculos', async (req, res) => {
  const token = tokenMt(req, res);
  if (!token) return;
  try {
    respostaMt(res, await require('./mt-empresas').criarVinculo(
      token,
      req.body?.cnpjMatriz,
      req.body?.cnpjFilial,
      req.body?.apelidoFilial
    ));
  } catch (err) {
    res.json({ ok: false, error: err.message });
  }
});

router.get('/mt/vinculos/pendentes', async (req, res) => {
  if (!podeAutorizarVinculo(req)) {
    return res.status(403).json({ ok: false, error: 'Somente o supervisor desta empresa pode autorizar o vínculo.' });
  }
  try {
    res.json(await require('./mt-empresas').pendentesDestaEmpresa());
  } catch (err) {
    res.json({ ok: false, error: err.message, pendentes: [], aguardando: [] });
  }
});

router.post('/mt/vinculos/aceite', async (req, res) => {
  if (!podeAutorizarVinculo(req)) {
    return res.status(403).json({ ok: false, error: 'Somente o supervisor desta empresa pode autorizar o vínculo.' });
  }
  const aceite = req.body?.aceite === 'recusado' ? 'recusado' : 'aceito';
  try {
    res.json(await require('./mt-empresas').responderVinculo(req.body?.id, aceite));
  } catch (err) {
    res.json({ ok: false, error: err.message });
  }
});

router.get('/dispositivos', somenteServidorLocal, (_req, res) => {
  res.json({ ok: true, itens: require('./dispositivos').listar() });
});

router.put('/dispositivos/:id', somenteServidorLocal, (req, res) => {
  const disp = require('./dispositivos');
  let item = null;
  if (req.body?.nome != null) item = disp.renomear(req.params.id, req.body.nome);
  if (req.body?.dias != null) item = disp.definirDias(req.params.id, req.body.dias);
  if (!item) return res.json({ ok: false, error: 'Dispositivo não encontrado.' });
  res.json({ ok: true, item, itens: disp.listar() });
});

router.put('/importacao/sessoes/:id/itens/:nItem', (req, res) => {
  if (!guardImportacaoSupervisor(req, res)) return;
  try {
    const out = importacaoStaging.updateItem(req.params.id, req.params.nItem, req.body || {});
    res.json(out);
  } catch (err) {
    res.json({ ok: false, error: err.message });
  }
});

router.post('/importacao/sessoes/:id/conferir-todos', (req, res) => {
  if (!guardImportacaoSupervisor(req, res)) return;
  try {
    res.json(importacaoStaging.conferirTodosItens(req.params.id));
  } catch (err) {
    res.json({ ok: false, error: err.message });
  }
});

router.put('/importacao/sessoes/:id/financeiro', (req, res) => {
  if (!guardImportacaoSupervisor(req, res)) return;
  try {
    const out = importacaoStaging.updateFinanceiro(req.params.id, req.body || {});
    res.json(out);
  } catch (err) {
    res.json({ ok: false, error: err.message });
  }
});

router.post('/importacao/sessoes/:id/financeiro/sugerir', async (req, res) => {
  if (!guardImportacaoSupervisor(req, res)) return;
  try {
    const out = await importacaoStaging.sugerirFinanceiroSessao(req.params.id);
    res.json(out);
  } catch (err) {
    res.json({ ok: false, error: err.message });
  }
});

router.post('/importacao/sessoes/:id/confirmar', async (req, res) => {
  if (!guardImportacaoSupervisor(req, res)) return;
  try {
    const out = await importacaoStaging.confirmarSessao(req.params.id, {
      usuario: req.usuario.nome,
      idFuncionario: req.usuario.id,
    });
    res.json(out);
  } catch (err) {
    res.json({ ok: false, error: err.message });
  }
});

router.post('/importacao/reajuste-precos', async (req, res) => {
  if (!guardImportacaoSupervisor(req, res)) return;
  try {
    const { reajustarPrecosVenda } = require('./importacao-gravar');
    const out = await reajustarPrecosVenda(req.body?.itens, {
      usuario: req.usuario?.nome || 'Supervisor',
      idFuncionario: req.usuario?.id || 0,
      nfLabel: String(req.body?.nf_numero || '').trim(),
    });
    res.json({ ok: true, ...out });
  } catch (err) {
    res.json({ ok: false, error: err.message });
  }
});

router.get('/database/status', somenteServidorLocal, (_req, res) => {
  const cfg = loadAppConfig();
  res.json({
    ok: true,
    database: cfg.database,
    ...getDbMaintenanceInfo(),
  });
});

router.post('/database/liberar', somenteServidorLocal, async (_req, res) => {
  try {
    const out = await releaseDatabase();
    res.json(out);
  } catch (err) {
    res.json({ ok: false, error: err.message });
  }
});

router.post('/database/retomar', somenteServidorLocal, (_req, res) => {
  res.json(resumeDatabase());
});

router.get('/fiscal/config', somenteServidorLocal, (_req, res) => {
  try {
    const certificado = require('./certificado');
    res.json({ ok: true, fiscal: certificado.publicFiscalConfig() });
  } catch (err) {
    res.json({ ok: false, error: err.message });
  }
});

router.post('/fiscal/config', somenteServidorLocal, (req, res) => {
  try {
    const certificado = require('./certificado');
    const body = req.body || {};
    certificado.saveFiscalConfig({
      tipo: body.tipo,
      arquivoPfx: body.arquivoPfx,
      certStore: body.certStore,
      thumbprint: body.thumbprint,
      ambiente: body.ambiente,
      senha: body.senha,
    });
    res.json({ ok: true, fiscal: certificado.publicFiscalConfig() });
  } catch (err) {
    res.json({ ok: false, error: err.message });
  }
});

router.get('/fiscal/certificados', somenteServidorLocal, async (_req, res) => {
  try {
    const certificado = require('./certificado');
    const itens = await certificado.listWindowsCertificates();
    res.json({ ok: true, itens });
  } catch (err) {
    res.json({ ok: false, error: err.message, itens: [] });
  }
});

router.post('/fiscal/testar', somenteServidorLocal, async (req, res) => {
  try {
    const certificado = require('./certificado');
    const body = req.body || {};
    let emitenteCnpj = '';
    try {
      const data = await withDb(async (db) => {
        const rows = await query(db, 'SELECT FIRST 1 CNPJ FROM TB_EMITENTE');
        return rows[0]?.CNPJ ? String(rows[0].CNPJ).replace(/\D/g, '') : '';
      });
      emitenteCnpj = data;
    } catch {
      /* base offline */
    }
    const out = await certificado.testFiscalConfig({
      tipo: body.tipo,
      arquivoPfx: body.arquivoPfx,
      thumbprint: body.thumbprint,
      certStore: body.certStore,
      ambiente: body.ambiente,
      senha: body.senha,
      emitenteCnpj,
    });
    res.json(out);
  } catch (err) {
    res.json({ ok: false, error: err.message });
  }
});

const comprasDfe = require('./compras-dfe');

function guardCompras(req, res) {
  if (require('./licenca').situacao().consultar_compras !== true) {
    res.status(403).json({ ok: false, error: 'Consultar compras não está liberado para esta loja.' });
    return false;
  }
  if (auth.temAcesso(req.usuario, 'compras')) return true;
  res.status(403).json({ ok: false, code: 'SEM_PERMISSAO', error: 'Sem permissão para consultar compras.' });
  return false;
}

router.post('/compras/sincronizar', async (req, res) => {
  if (!guardCompras(req, res)) return;
  try {
    res.json(await comprasDfe.sincronizarAoAbrir());
  } catch (err) {
    res.json({ ok: false, error: err.message, notas: [] });
  }
});

router.get('/compras', async (req, res) => {
  if (!guardCompras(req, res)) return;
  try {
    res.json(await comprasDfe.listar());
  } catch (err) {
    res.json({ ok: false, error: err.message, notas: [] });
  }
});

async function autorizadoSupervisorOuRevenda(body = {}) {
  const tipo = body.autorizacao?.tipo === 'revenda' || body.revendaSenha ? 'revenda' : 'supervisor';
  const senha = tipo === 'revenda'
    ? (body.revendaSenha || body.autorizacao?.senha)
    : (body.supervisorSenha || body.autorizacao?.senha);
  if (!String(senha || '').trim()) return false;
  if (tipo === 'revenda') {
    const confere = await licenca.autorizarRevenda(senha);
    return confere?.ok === true;
  }
  const supervisor = loadUsersConfig(loadAppConfig()).usuarios.find((u) => u.supervisor);
  return !!(supervisor && await auth.conferirSenhaUsuario(supervisor, senha));
}

router.get('/compras/parametro', (req, res) => {
  try {
    res.json({ ok: true, importarAutomatico: comprasDfe.loadStore().importarAutomatico === true });
  } catch (err) {
    res.json({ ok: false, error: err.message });
  }
});

router.post('/compras/parametro', async (req, res) => {
  try {
    if (!(await autorizadoSupervisorOuRevenda(req.body))) {
      return res.json({ ok: false, error: 'Senha do supervisor ou da revenda inválida.' });
    }
    const flag = req.body?.importarAutomatico === true || req.body?.importar_automatico === true;
    res.json({ ok: true, importarAutomatico: comprasDfe.setImportarAutomatico(flag) });
  } catch (err) {
    res.json({ ok: false, error: err.message });
  }
});

router.get('/importacao/auto-produtos', async (req, res) => {
  try {
    const autoParams = require('./importacao-auto-params');
    const data = await autoParams.buscar(req.query.q, req.query.grupo);
    res.json({ ok: true, ...data });
  } catch (err) {
    res.json({ ok: false, error: err.message, produtos: [], grupos: [] });
  }
});

router.put('/importacao/auto-produtos/:id/dados', async (req, res) => {
  try {
    const supervisorLogado = !!req.usuario?.supervisor && !req.body?.autorizacao;
    if (!supervisorLogado && !(await autorizadoSupervisorOuRevenda(req.body))) {
      return res.json({ ok: false, error: 'Senha do supervisor ou da revenda inválida.' });
    }
    const autoParams = require('./importacao-auto-params');
    const salvo = await autoParams.salvarDados(req.body?.id_fornec, req.params.id, req.body || {});
    res.json({ ok: true, ...salvo });
  } catch (err) {
    res.json({ ok: false, error: err.message });
  }
});

router.put('/importacao/auto-produtos/:id', async (req, res) => {
  try {
    const supervisorLogado = !!req.usuario?.supervisor && !req.body?.autorizacao;
    if (!supervisorLogado && !(await autorizadoSupervisorOuRevenda(req.body))) {
      return res.json({ ok: false, error: 'Senha do supervisor ou da revenda inválida.' });
    }
    const autoParams = require('./importacao-auto-params');
    const salvo = autoParams.definir(req.body?.id_fornec, req.params.id, {
      importar: req.body?.importar,
      ciencia: req.body?.ciencia,
    });
    res.json({ ok: true, ...salvo });
  } catch (err) {
    res.json({ ok: false, error: err.message });
  }
});

router.post('/importacao/auto-produtos/todos', async (req, res) => {
  try {
    if (!(await autorizadoSupervisorOuRevenda(req.body))) {
      return res.json({ ok: false, error: 'Senha do supervisor ou da revenda inválida.' });
    }
    const autoParams = require('./importacao-auto-params');
    const out = await autoParams.aplicarTodos(req.body?.marcar === true);
    res.json({ ok: true, ...out });
  } catch (err) {
    res.json({ ok: false, error: err.message });
  }
});

router.post('/compras/notas/:chave/xml', async (req, res) => {
  if (!guardCompras(req, res)) return;
  try {
    res.json(await comprasDfe.obterXmlParaImportar(req.params.chave));
  } catch (err) {
    res.json({ ok: false, error: err.message, code: err.code || '' });
  }
});

const condicionais = require('./condicionais');
const clientes = require('./clientes');
const VER_CONDICIONAL = exigirModulo('condicionais');
const LANCAR_CONDICIONAL = exigirModulo('condicionais');

const VER_CLIENTE = exigirModulo('clientes');

router.get('/clientes', VER_CLIENTE, async (req, res) => {
  try {
    res.json({ ok: true, ...(await clientes.listar(req.query)) });
  } catch (err) {
    res.json({ ok: false, error: err.message, itens: [] });
  }
});

router.get('/clientes/aniversariantes', VER_CLIENTE, async (req, res) => {
  try {
    res.json({ ok: true, ...(await clientes.aniversariantes()) });
  } catch (err) {
    res.json({ ok: false, error: err.message, itens: [] });
  }
});

router.get('/clientes/opcoes', VER_CLIENTE, async (req, res) => {
  try {
    res.json({ ok: true, ...(await clientes.opcoes()) });
  } catch (err) {
    res.json({ ok: false, error: err.message, tipos: [], enderecos: [] });
  }
});

router.get('/clientes/cidades', VER_CLIENTE, async (req, res) => {
  try {
    res.json({ ok: true, itens: await clientes.cidades(req.query.q || '', req.query.uf || '') });
  } catch (err) {
    res.json({ ok: false, error: err.message, itens: [] });
  }
});

router.get('/clientes/:id/resumo', VER_CLIENTE, async (req, res) => {
  try {
    let servicos = false;
    try {
      servicos = require('./licenca').situacao().servicos?.ativo === true
        && require('./auth').temAcesso(req.usuario, 'servicos');
    } catch { /* sem licença de serviços, a ficha segue sem as O.S */ }
    res.json({ ok: true, ...(await clientes.resumo(req.params.id, { servicos })) });
  } catch (err) {
    res.json({ ok: false, error: err.message });
  }
});

router.get('/clientes/:id', VER_CLIENTE, async (req, res) => {
  try {
    res.json({ ok: true, cliente: await clientes.detalhe(req.params.id) });
  } catch (err) {
    res.json({ ok: false, error: err.message });
  }
});

router.post('/clientes', VER_CLIENTE, async (req, res) => {
  try {
    const salvo = await clientes.salvar(req.body || {});
    res.json({ ok: true, ...salvo, cliente: await clientes.detalhe(salvo.id) });
  } catch (err) {
    res.json({ ok: false, error: err.message });
  }
});

router.get('/condicionais', VER_CONDICIONAL, async (req, res) => {
  try {
    res.json({ ok: true, ...(await condicionais.listar(req.query.status, req.query.q)) });
  } catch (err) {
    res.json({ ok: false, error: err.message, itens: [] });
  }
});

router.get('/condicionais/produtos', LANCAR_CONDICIONAL, async (req, res) => {
  try {
    res.json({ ok: true, itens: await condicionais.buscarPecas(req.query.q || '') });
  } catch (err) {
    res.json({ ok: false, error: err.message, itens: [] });
  }
});

router.get('/condicionais/clientes', LANCAR_CONDICIONAL, async (req, res) => {
  try {
    res.json({ ok: true, itens: await condicionais.buscarClientes(req.query.q || '') });
  } catch (err) {
    res.json({ ok: false, error: err.message, itens: [] });
  }
});

router.get('/condicionais/config', VER_CONDICIONAL, (_req, res) => {
  res.json({
    ok: true,
    validade_obrigatoria: condicionais.validadeObrigatoria(),
    somente_com_estoque: lerSomenteComEstoque(loadAppConfig()) === 1,
  });
});

router.get('/condicionais/vendedores', LANCAR_CONDICIONAL, async (req, res) => {
  try {
    res.json({ ok: true, itens: await condicionais.listarVendedores() });
  } catch (err) {
    res.json({ ok: false, error: err.message, itens: [] });
  }
});

router.get('/condicionais/pagamentos', VER_CONDICIONAL, async (req, res) => {
  try {
    res.json({ ok: true, itens: await condicionais.listarPagamentos() });
  } catch (err) {
    res.json({ ok: false, error: err.message, itens: [] });
  }
});

router.get('/condicionais/produto/:id', VER_CONDICIONAL, async (req, res) => {
  try {
    res.json({ ok: true, ...(await condicionais.doProduto(req.params.id)) });
  } catch (err) {
    res.json({ ok: false, error: err.message, reservas: [], condicionais: [] });
  }
});

router.get('/condicionais/:id/pdf', VER_CONDICIONAL, async (req, res) => {
  try {
    const doc = await condicionais.detalhe(req.params.id);
    let loja = { nome: '', endereco: '', telefone: '' };
    try {
      loja = await condicionais.lojaEmitente();
    } catch { /* a folha segue sem o cabeçalho da loja */ }
    const formato = String(req.query.formato || 'a4');
    const validade = String(req.query.validade || '');
    res.type('html').send(condicionais.htmlFolha(doc, loja, { formato, validade }));
  } catch (err) {
    res.status(400).type('html').send(`<p>${err.message}</p>`);
  }
});

router.post('/whatsapp/enviar', async (req, res) => {
  try {
    await whatsappLoja.enviarTexto({ numero: req.body?.numero, texto: req.body?.texto });
    res.json({ ok: true });
  } catch (err) {
    res.json({ ok: false, error: err.message, code: err.code || 'EVOLUTION' });
  }
});

router.post('/whatsapp/conectar', async (req, res) => {
  try {
    const data = await whatsappLoja.conectar({ acao: req.body?.acao });
    res.json({ ok: true, whatsapp: data.whatsapp || {}, qrcode: data.qrcode || '' });
  } catch (err) {
    res.json({ ok: false, error: err.message, code: err.code || 'EVOLUTION', whatsapp: err.whatsapp || null });
  }
});

router.get('/condicionais/:id', VER_CONDICIONAL, async (req, res) => {
  try {
    const doc = await condicionais.detalhe(req.params.id);
    res.json({ ok: true, condicional: doc, whatsapp: condicionais.textoWhatsapp(doc) });
  } catch (err) {
    res.json({ ok: false, error: err.message });
  }
});

router.post('/condicionais', LANCAR_CONDICIONAL, async (req, res) => {
  try {
    const criado = await condicionais.criar({
      idCliente: req.body?.id_cliente,
      idFuncionario: req.body?.id_funcionario,
      obs: req.body?.obs,
      validade: req.body?.validade,
      itens: req.body?.itens,
      idStatus: req.body?.id_status,
      idParcela: req.body?.id_parcela,
      frete: req.body?.frete,
      desconto: req.body?.desconto,
      acrescimo: req.body?.acrescimo,
      usuario: req.usuario?.nome || '',
    });
    res.json({ ok: true, ...criado });
  } catch (err) {
    res.json({ ok: false, error: err.message });
  }
});

router.post('/condicionais/:id', LANCAR_CONDICIONAL, async (req, res) => {
  try {
    const salvo = await condicionais.atualizar(req.params.id, {
      idCliente: req.body?.id_cliente,
      idFuncionario: req.body?.id_funcionario,
      obs: req.body?.obs,
      validade: req.body?.validade,
      idStatus: req.body?.id_status,
      idParcela: req.body?.id_parcela,
      frete: req.body?.frete,
      desconto: req.body?.desconto,
      acrescimo: req.body?.acrescimo,
      itens: req.body?.itens,
    });
    try { await require('./os').espelharCondicionalNaOs(req.params.id); } catch (err) { console.warn('Espelhar O.S do condicional:', err.message); }
    await sincronizarReprovado(req.params.id, req.usuario?.nome);
    res.json({ ok: true, id: salvo.id });
  } catch (err) {
    res.json({ ok: false, error: err.message });
  }
});

/** Sincronizar O.S + Condicional: reprovado cancela a O.S; finalizado leva a O.S para Finalizada. */
async function sincronizarReprovado(idPedido, usuario) {
  try {
    const osMod = require('./os');
    const doc = await condicionais.detalhe(idPedido);
    if (doc.status_reprovado && String(doc.status) === String(doc.status_reprovado)) {
      await osMod.cancelarPeloCondicional(idPedido, usuario);
    }
    await osMod.finalizarPeloCondicional(idPedido, usuario);
  } catch (err) {
    console.warn('Sincronizar O.S + Condicional:', err.message);
  }
}

router.post('/condicionais/:id/status', LANCAR_CONDICIONAL, async (req, res) => {
  try {
    const atualizado = await condicionais.alterarStatus(req.params.id, req.body?.id_status, req.body?.id_parcela);
    await sincronizarReprovado(req.params.id, req.usuario?.nome);
    res.json({ ok: true, ...atualizado });
  } catch (err) {
    res.json({ ok: false, error: err.message });
  }
});

router.post('/condicionais/:id/reprovar', LANCAR_CONDICIONAL, async (req, res) => {
  try {
    const reprovado = await condicionais.reprovar(req.params.id);
    await sincronizarReprovado(req.params.id, req.usuario?.nome);
    res.json({ ok: true, ...reprovado });
  } catch (err) {
    res.json({ ok: false, error: err.message });
  }
});

const DIAS_ROTINA = [0, 1, 2, 3, 4, 5, 6];

function horaValida(v) {
  if (!/^\d{2}:\d{2}$/.test(String(v || ''))) return '';
  const [hh, mm] = String(v).split(':').map(Number);
  if (hh > 23 || mm > 59) return '';
  return String(v);
}

function normalizarRotinas(r) {
  const horas = {};
  const bruto = r?.horas && typeof r.horas === 'object' ? r.horas : null;
  if (bruto) {
    for (const [dia, hora] of Object.entries(bruto)) {
      const d = Number(dia);
      const h = horaValida(hora);
      if (DIAS_ROTINA.includes(d) && h) horas[String(d)] = h;
    }
  } else if (Array.isArray(r?.dias)) {
    const h = horaValida(r.hora) || '22:00';
    for (const dia of r.dias) {
      const d = Number(dia);
      if (DIAS_ROTINA.includes(d)) horas[String(d)] = h;
    }
  }
  return { ativo: r?.ativo === true, horas };
}

router.get('/rotinas', somenteServidorLocal, (_req, res) => {
  const cfg = loadAppConfig();
  res.json({ ok: true, rotinas: normalizarRotinas(cfg.rotinas || {}) });
});

router.post('/rotinas', somenteServidorLocal, (req, res) => {
  const body = req.body || {};
  const rotinas = normalizarRotinas({ ativo: body.ativo === true, horas: body.horas });
  if (rotinas.ativo && !Object.keys(rotinas.horas).length) {
    return res.json({ ok: false, error: 'Marque ao menos um dia e o horário dele.' });
  }
  const current = loadAppConfig();
  saveAppConfig({ ...current, rotinas });
  res.json({ ok: true, rotinas });
});

const contador = require('./contador');

function autorContador(req) {
  if (req.contador) return req.contador;
  if (req.usuario?.supervisor) return { email: '', nome: req.usuario.nome || 'Supervisor' };
  return null;
}

function exigeContador(req, res) {
  const autor = autorContador(req);
  if (autor) return autor;
  res.status(401).json({ ok: false, error: 'Entre como contador.' });
  return null;
}

router.post('/contador/login', (req, res) => contador.responderLogin(req, res));

router.post('/contador/logout', (req, res) => contador.logout(req, res));

router.get('/contador/sessao', (req, res) => {
  const c = contador.daRequisicao(req);
  if (!c) return res.json({ ok: false });
  res.json({ ok: true, contador: c });
});

router.get('/contador/contas', (req, res) => {
  if (!req.usuario?.supervisor) {
    return res.status(403).json({ ok: false, error: 'Só o supervisor cadastra o contador.' });
  }
  res.json({ ok: true, contas: contador.listarContas() });
});

router.post('/contador/contas', (req, res) => {
  res.status(410).json({ ok: false, error: 'O cadastro do contador é feito no painel de licenças.' });
});

router.delete('/contador/contas', (req, res) => {
  if (!req.usuario?.supervisor) {
    return res.status(403).json({ ok: false, error: 'Só o supervisor cadastra o contador.' });
  }
  res.json(contador.removerConta(req.body?.email || req.query.email));
});

router.get('/contador/clientes', async (req, res) => {
  if (!exigeContador(req, res)) return;
  try {
    res.json({ ok: true, clientes: await contador.listarClientes() });
  } catch (err) {
    res.json({ ok: false, error: err.message, clientes: [] });
  }
});

router.get('/contador/itens', async (req, res) => {
  if (!exigeContador(req, res)) return;
  try {
    res.json({ ok: true, itens: await contador.buscarItens(req.query.q) });
  } catch (err) {
    res.json({ ok: false, error: err.message, itens: [] });
  }
});

router.get('/contador/class-trib', async (req, res) => {
  if (!exigeContador(req, res)) return;
  try {
    res.json({ ok: true, itens: await contador.listarClassTrib(req.query.q) });
  } catch (err) {
    res.json({ ok: false, error: err.message, itens: [] });
  }
});

router.get('/contador/relacao', (req, res) => {
  if (!exigeContador(req, res)) return;
  res.json({ ok: true, itens: contador.relacao() });
});

router.post('/contador/desfazer', async (req, res) => {
  const autor = exigeContador(req, res);
  if (!autor) return;
  try {
    res.json(await contador.desfazer(req.body?.id, autor));
  } catch (err) {
    res.json({ ok: false, error: err.message });
  }
});

router.get('/contador/itens/:id', async (req, res) => {
  if (!exigeContador(req, res)) return;
  try {
    const item = await contador.obterItem(req.params.id);
    if (!item) return res.json({ ok: false, error: 'Produto não encontrado.' });
    res.json({ ok: true, item });
  } catch (err) {
    res.json({ ok: false, error: err.message });
  }
});

router.put('/contador/itens/:id', async (req, res) => {
  const autor = exigeContador(req, res);
  if (!autor) return;
  try {
    res.json(await contador.salvarItem(req.params.id, req.body || {}, autor));
  } catch (err) {
    res.json({ ok: false, error: err.message });
  }
});

const massa = require('./massa');
const classificacaoNcm = require('./classificacao-ncm');
const relatorios = require('./relatorios');

router.get('/relatorios', exigirModulo('relatorios'), (_req, res) => {
  res.json(relatorios.catalogo());
});

router.get('/relatorios/:id', exigirModulo('relatorios'), async (req, res) => {
  try {
    res.json(await relatorios.executar(req.params.id));
  } catch (err) {
    res.json({ ok: false, error: err.message });
  }
});

function podeClassificacao(req, res) {
  if (require('./licenca').situacao().classificacao_ncm !== true) {
    res.status(403).json({ ok: false, error: 'Classificação por NCM não está liberada para esta loja.' });
    return false;
  }
  if (req.usuario?.supervisor || req.usuario?.permissoes?.classificacao_ncm?.acesso === true) return true;
  res.status(403).json({ ok: false, error: 'Sem permissão para classificação por NCM.' });
  return false;
}

router.get('/classificacao-ncm/contexto', async (req, res) => {
  if (!podeClassificacao(req, res)) return;
  try {
    res.json(await classificacaoNcm.contexto());
  } catch (err) {
    res.json({ ok: false, error: err.message });
  }
});

router.post('/classificacao-ncm/buscar', async (req, res) => {
  if (!podeClassificacao(req, res)) return;
  try {
    res.json(await classificacaoNcm.buscar(req.body || {}));
  } catch (err) {
    res.json({ ok: false, error: err.message });
  }
});

router.get('/classificacao-ncm/replicador', async (req, res) => {
  if (!podeClassificacao(req, res)) return;
  try {
    res.json(await classificacaoNcm.replicador());
  } catch (err) {
    res.json({ ok: false, error: err.message });
  }
});

router.post('/classificacao-ncm/previa-alteracao', async (req, res) => {
  if (!podeClassificacao(req, res)) return;
  try {
    res.json(await classificacaoNcm.previaAlteracao(req.body || {}));
  } catch (err) {
    res.json({ ok: false, error: err.message });
  }
});

router.post('/classificacao-ncm/replicar', async (req, res) => {
  if (!podeClassificacao(req, res)) return;
  try {
    const autor = req.usuario?.supervisor
      ? { id: 0, nome: req.usuario?.nome || 'Supervisor' }
      : { id: req.usuario?.id || 0, nome: req.usuario?.nome || 'Painel' };
    res.json(await classificacaoNcm.replicar(req.body || {}, autor));
  } catch (err) {
    res.json({ ok: false, error: err.message });
  }
});

router.post('/classificacao-ncm/atribuir', async (req, res) => {
  if (!podeClassificacao(req, res)) return;
  try {
    const autor = req.usuario?.supervisor
      ? { id: 0, nome: req.usuario?.nome || 'Supervisor' }
      : { id: req.usuario?.id || 0, nome: req.usuario?.nome || 'Painel' };
    res.json(await classificacaoNcm.atribuir(req.body || {}, autor));
  } catch (err) {
    res.json({ ok: false, error: err.message });
  }
});

router.post('/classificacao-ncm/previa', async (req, res) => {
  if (!podeClassificacao(req, res)) return;
  try {
    res.json(await classificacaoNcm.previa(req.body || {}));
  } catch (err) {
    res.json({ ok: false, error: err.message });
  }
});

router.post('/classificacao-ncm/aplicar', async (req, res) => {
  if (!podeClassificacao(req, res)) return;
  try {
    const autor = req.usuario?.supervisor
      ? { id: 0, nome: req.usuario?.nome || 'Supervisor' }
      : { id: req.usuario?.id || 0, nome: req.usuario?.nome || 'Painel' };
    res.json(await classificacaoNcm.aplicar(req.body || {}, autor));
  } catch (err) {
    res.json({ ok: false, error: err.message });
  }
});

function modoMassa(req, res) {
  if (require('./licenca').situacao().alteracao_massa !== true) {
    res.status(403).json({ ok: false, error: 'Alteração em massa não está liberada para esta loja.' });
    return Promise.resolve(null);
  }
  if (req.contador) return Promise.resolve('contador');
  if (req.usuario?.supervisor) return Promise.resolve('loja');
  if (req.usuario?.permissoes?.massa?.acesso === true) {
    return conferirDocumentoContador(req).then((confere) => {
      if (!confere.ok) {
        res.status(403).json({ ok: false, error: confere.error });
        return null;
      }
      return 'loja';
    });
  }
  res.status(403).json({ ok: false, error: 'Sem permissão para alteração em massa.' });
  return Promise.resolve(null);
}

async function conferirDocumentoContador(req) {
  const doc = String(req.usuario?.documento || '').replace(/\D/g, '');
  if (doc.length !== 11 && doc.length !== 14) {
    return { ok: false, error: 'Cadastre o CPF/CNPJ deste usuário para comparar com o contador do painel.' };
  }
  try {
    const headers = await licenca.cabecalhosInstalacao();
    const res = await fetch(`${licenca.LICENCA_URL}/api/mt/contador-documento?documento=${encodeURIComponent(doc)}`, { headers });
    const data = await res.json().catch(() => ({}));
    if (!data.confere) {
      return { ok: false, error: data.motivo || 'O CPF/CNPJ do usuário não confere com o contador vinculado no painel.' };
    }
    return { ok: true, nome: data.nome || '' };
  } catch (err) {
    return { ok: false, error: 'Não foi possível comparar o CPF/CNPJ com o painel de licenças.' };
  }
}

function autorMassa(req) {
  if (req.contador) return { id: 0, nome: req.contador.nome || 'Contador' };
  return { id: req.usuario?.id || 0, nome: req.usuario?.nome || 'Painel' };
}

router.get('/massa/contexto', async (req, res) => {
  if (!(await modoMassa(req, res))) return;
  try {
    res.json(await massa.contexto());
  } catch (err) {
    res.json({ ok: false, error: err.message });
  }
});

router.get('/massa/itens', async (req, res) => {
  if (!(await modoMassa(req, res))) return;
  try {
    const itens = await massa.listar({
      q: req.query.q,
      ncm: req.query.ncm,
      cfop: req.query.cfop,
      cst: req.query.cst,
      grupo: req.query.grupo,
      incompleto: req.query.incompleto === '1',
    });
    res.json({ ok: true, itens });
  } catch (err) {
    res.json({ ok: false, error: err.message, itens: [] });
  }
});

router.post('/massa/previa', async (req, res) => {
  const modo = await modoMassa(req, res);
  if (!modo) return;
  try {
    res.json(await massa.previa(req.body || {}, modo));
  } catch (err) {
    res.json({ ok: false, error: err.message });
  }
});

router.post('/massa/aplicar', async (req, res) => {
  const modo = await modoMassa(req, res);
  if (!modo) return;
  try {
    if (modo === 'contador') {
      const { LICENCA_URL } = require('./licenca');
      const cnpj = String((await contador.listarClientes())[0]?.cnpj || '').replace(/\D/g, '');
      const token = contador.tokenPainel(req);
      const vinc = await fetch(`${LICENCA_URL}/api/admin/contador/vinculo?cnpj=${encodeURIComponent(cnpj)}`, {
        headers: { Authorization: `Bearer ${token}` },
      });
      const okVinc = await vinc.json().catch(() => ({}));
      if (!okVinc.ok) return res.status(403).json({ ok: false, error: okVinc.error || 'Este contador não atende esta loja.' });
    }
    const body = { ...(req.body || {}) };
    delete body.senha;
    res.json(await massa.aplicar(body, modo, autorMassa(req)));
  } catch (err) {
    res.json({ ok: false, error: err.message });
  }
});

require('./ofertas-auto').montar(router, {
  withDb,
  query,
  activeTargets,
  loadAppConfig,
  loadUsersConfig,
  auth,
});

require('./etiquetas').montar(router, {
  withDb,
  query,
  activeTargets,
  hasTable,
  refreshTables,
  nextGenId,
  loadAppConfig,
  saveAppConfig,
  auth,
});

module.exports = router;
