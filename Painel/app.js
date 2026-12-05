'use strict';

const state = {
  config: null,
  emitente: { nome_fanta: '', logo: null },
  usuario: null,
  funcionarios: [],
  usuarios: [],
  modulos: {},
  estoqueLista: [],
  selecionado: null,
  isNovo: false,
  buscaAplicada: '',
  buscaAnterior: '',
  estoqueStatus: 'A',
  filtroCondicional: false,
  buscaBarras: false,
  scanTarget: 'search',
  alteracoesLista: [],
  alteracoesTipo: 'todos',
  niveis: { nivel1: [], nivel2: [] },
  grupos: [],
  unidades: [],
};

let scanControls = null;
let toastTimer = null;

const $ = (sel, el = document) => el.querySelector(sel);
const $$ = (sel, el = document) => [...el.querySelectorAll(sel)];

const CAMERA_ICON_SVG = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M9 7.2 10.1 5.8A1.4 1.4 0 0 1 11.25 5.2h1.5a1.4 1.4 0 0 1 1.15.6L15 7.2h3.1A2.1 2.1 0 0 1 20.2 9.3v8.1A2.1 2.1 0 0 1 18.1 19.5H5.9A2.1 2.1 0 0 1 3.8 17.4V9.3A2.1 2.1 0 0 1 5.9 7.2H9z" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round"/><circle cx="12" cy="13.1" r="3.05" fill="none" stroke="currentColor" stroke-width="1.8"/></svg>';

window.setGestorScanTarget = (target) => {
  state.scanTarget = ['ficha', 'importacao', 'importacao-prod', 'importacao-ean', 'condicional'].includes(target) ? target : 'search';
};

/** APK Android (ponte nativa). Navegador/iPhone Safari = false. */
function isNativeApk() {
  try {
    if (window.__GESTOR_APP__) return true;
    if (window.GestorApp && typeof window.GestorApp.isNativeApp === 'function') {
      return !!window.GestorApp.isNativeApp();
    }
    return !!(window.GestorApp && typeof window.GestorApp.scanBarcode === 'function');
  } catch {
    return false;
  }
}

function isIOS() {
  const ua = navigator.userAgent || '';
  return /iPhone|iPad|iPod/i.test(ua) || (/Macintosh/i.test(ua) && navigator.maxTouchPoints > 1);
}

function isChaveScanTarget(target = state.scanTarget) {
  return target === 'importacao';
}

function canUseLiveCamera() {
  if (!(navigator.mediaDevices && navigator.mediaDevices.getUserMedia)) return false;
  if (window.isSecureContext || window.__GESTOR_APP__) return true;
  // Rede local (http://192.168…): Safari/iPhone às vezes permite câmera mesmo sem HTTPS
  const host = String(window.location.hostname || '');
  return host === 'localhost'
    || host === '127.0.0.1'
    || /^192\.168\.\d+\.\d+$/.test(host)
    || /^10\.\d+\.\d+\.\d+$/.test(host)
    || /^172\.(1[6-9]|2\d|3[0-1])\.\d+\.\d+$/.test(host);
}

function showToast(message) {
  const el = $('#app-toast');
  if (!el) return;
  el.textContent = message;
  el.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { el.hidden = true; }, 2800);
}

function showMsg(message) {
  const dlg = $('#dlg-msg');
  const text = $('#dlg-msg-text');
  const ok = $('#dlg-msg-ok');
  if (!dlg || !text) {
    window.console?.warn(message);
    return;
  }
  text.textContent = String(message || '');
  const close = () => {
    try { dlg.close(); } catch { /* ignore */ }
  };
  ok.onclick = close;
  dlg.onclose = close;
  if (!dlg.open) dlg.showModal();
}

/** Confirmação async — funciona no APK (window.confirm costuma falhar na WebView). */
function showConfirm(message, { okLabel = 'Confirmar', cancelLabel = 'Cancelar' } = {}) {
  return new Promise((resolve) => {
    const dlg = $('#dlg-confirm');
    const text = $('#dlg-confirm-text');
    const btnSim = $('#dlg-confirm-sim');
    const btnNao = $('#dlg-confirm-nao');
    if (!dlg || !text || !btnSim || !btnNao) {
      resolve(window.confirm(String(message || '')));
      return;
    }
    text.textContent = String(message || '');
    btnSim.textContent = okLabel;
    btnNao.textContent = cancelLabel;
    const finish = (value) => {
      btnSim.onclick = null;
      btnNao.onclick = null;
      dlg.onclose = null;
      try { if (dlg.open) dlg.close(); } catch { /* ignore */ }
      resolve(value);
    };
    btnSim.onclick = () => finish(true);
    btnNao.onclick = () => finish(false);
    // O "close" do diálogo anterior chega depois que o mesmo diálogo já foi reaberto para a pergunta
    // seguinte; sem esta checagem ele respondia "não" sozinho (ex.: manifestação de Ciência da nota).
    dlg.onclose = () => { if (!dlg.open) finish(false); };
    if (!dlg.open) dlg.showModal();
  });
}

async function confirmarAvisoWhatsapp() {
  if (state.config?.whatsappAviso === 'auto') return true;
  return showConfirm('Deseja notificar o cliente pelo WhatsApp?', { okLabel: 'Enviar', cancelLabel: 'Agora não' });
}
window.confirmarAvisoWhatsapp = confirmarAvisoWhatsapp;

function pedirAutorizacao() {
  return new Promise((resolve) => {
    const dlg = $('#dlg-autorizar');
    const tipo = $('#dlg-autorizar-tipo');
    const senha = $('#dlg-autorizar-senha');
    const btnOk = $('#dlg-autorizar-ok');
    const btnCancel = $('#dlg-autorizar-cancel');
    if (!dlg || !tipo || !senha || !btnOk || !btnCancel) {
      resolve(null);
      return;
    }
    tipo.value = 'supervisor';
    senha.value = '';
    mascararSenha(senha, true);
    const finish = (value) => {
      btnOk.onclick = null;
      btnCancel.onclick = null;
      dlg.onclose = null;
      senha.value = '';
      mascararSenha(senha, false);
      try { if (dlg.open) dlg.close(); } catch { /* ignore */ }
      resolve(value);
    };
    btnOk.onclick = () => {
      if (!String(senha.value || '').trim()) return;
      finish({ tipo: tipo.value === 'revenda' ? 'revenda' : 'supervisor', senha: senha.value });
    };
    btnCancel.onclick = () => finish(null);
    // O "close" do diálogo anterior chega depois que o mesmo diálogo já foi reaberto para a pergunta
    // seguinte; sem esta checagem ele respondia "não" sozinho (ex.: manifestação de Ciência da nota).
    dlg.onclose = () => { if (!dlg.open) finish(null); };
    if (!dlg.open) dlg.showModal();
    setTimeout(() => senha.focus(), 30);
  });
}

function showPrompt({ message, password = false, defaultValue = '' } = {}) {
  return new Promise((resolve) => {
    const dlg = $('#dlg-prompt');
    const text = $('#dlg-prompt-text');
    const input = $('#dlg-prompt-input');
    const btnOk = $('#dlg-prompt-ok');
    const btnCancel = $('#dlg-prompt-cancel');
    if (!dlg || !text || !input || !btnOk || !btnCancel) {
      resolve(password ? window.prompt(message) : window.prompt(message, defaultValue));
      return;
    }
    text.textContent = String(message || '');
    input.type = 'text';
    mascararSenha(input, !!password);
    input.setAttribute('autocomplete', 'off');
    input.value = password ? '' : String(defaultValue || '');
    const finish = (value) => {
      btnOk.onclick = null;
      btnCancel.onclick = null;
      dlg.onclose = null;
      try { if (dlg.open) dlg.close(); } catch { /* ignore */ }
      resolve(value);
    };
    btnOk.onclick = () => finish(input.value);
    btnCancel.onclick = () => finish(null);
    // O "close" do diálogo anterior chega depois que o mesmo diálogo já foi reaberto para a pergunta
    // seguinte; sem esta checagem ele respondia "não" sozinho (ex.: manifestação de Ciência da nota).
    dlg.onclose = () => { if (!dlg.open) finish(null); };
    if (!dlg.open) dlg.showModal();
    setTimeout(() => input.focus(), 30);
  });
}

window.alert = (message) => showMsg(message);

function novaChaveIdempotencia() {
  const b = new Uint8Array(16);
  crypto.getRandomValues(b);
  return Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('');
}

const esperar = (ms) => new Promise((r) => setTimeout(r, ms));

function deviceId() {
  const key = 'gestor-device-id';
  try {
    let id = localStorage.getItem(key);
    if (!id) {
      id = (crypto.randomUUID && crypto.randomUUID()) || novaChaveIdempotencia();
      localStorage.setItem(key, id);
    }
    return id;
  } catch {
    return 'navegador';
  }
}

function nomeDispositivoGuardado() {
  try {
    return String(localStorage.getItem('gestor-device-nome') || '').trim().slice(0, 60);
  } catch {
    return '';
  }
}

let stateCfgTab = 'tema';
let cfgMontada = false;

function pintarConexaoInstagram() {
  const ig = state.config?.instagram || {};
  const el = $('#cfg-ig-status');
  if (!el) return;
  if (!ig.conectada) {
    el.textContent = 'Nenhuma conta informada no cadastro do cliente, no painel.';
    return;
  }
  el.textContent = ig.expira ? `Conectada. Token válido até ${ig.expira}.` : 'Conectada.';
}

let wppTimer = 0;

function pararWhatsapp() {
  clearInterval(wppTimer);
  wppTimer = 0;
}

function pintarWhatsapp(w, qrcode) {
  const el = $('#cfg-wpp-status');
  const img = $('#cfg-wpp-qrcode');
  const btn = $('#cfg-wpp-qr');
  if (!el) return;
  const conectado = w?.conectado === true || w?.estado === 'open';
  if (conectado) {
    el.textContent = w?.numero
      ? `Conectado no número ${w.numero}. Este celular dispara as mensagens.`
      : 'Conectado. Este celular dispara as mensagens.';
    if (img) {
      img.hidden = true;
      img.removeAttribute('src');
    }
    if (btn) btn.textContent = 'Gerar novo QR Code';
    pararWhatsapp();
    return;
  }
  el.textContent = qrcode
    ? 'Leia o QR Code no celular que vai disparar as mensagens.'
    : 'Nenhum celular conectado. Gere o QR Code e leia no WhatsApp da loja.';
  if (img) {
    if (qrcode) {
      img.src = qrcode;
      img.hidden = false;
    } else if (!img.getAttribute('src')) {
      img.hidden = true;
    }
  }
  if (btn) btn.textContent = 'Gerar QR Code';
}

async function pedirWhatsapp(acao) {
  const btn = $('#cfg-wpp-qr');
  const el = $('#cfg-wpp-status');
  if (btn && acao !== 'estado') {
    btn.disabled = true;
    btn.textContent = 'Gerando QR Code…';
  }
  const res = await api('/whatsapp/conectar', { method: 'POST', body: { acao } });
  if (btn) btn.disabled = false;
  if (!res?.ok) {
    if (el && acao !== 'estado') el.textContent = res?.error || 'Não foi possível gerar o QR Code.';
    if (btn && acao !== 'estado') btn.textContent = 'Gerar QR Code';
    return;
  }
  pintarWhatsapp(res.whatsapp, res.qrcode);
  if (res.qrcode && res.whatsapp?.conectado !== true && !wppTimer) {
    wppTimer = setInterval(() => {
      if (stateCfgTab !== 'conexoes') {
        pararWhatsapp();
        return;
      }
      pedirWhatsapp('estado');
    }, 4000);
  }
}

function setCfgTab(tab) {
  if (tab === 'supervisor' && !state.usuario?.supervisor) tab = 'tema';
  if (tab === 'nfse' && !podeServicos()) tab = 'tema';
  if ((tab === 'pagamentos' || tab === 'comissoes') && !podeFinanceiro()) tab = 'tema';
  stateCfgTab = tab || 'tema';
  state.cfgTab = stateCfgTab;
  $$('#cfg-tabs .tab').forEach((b) => b.classList.toggle('active', b.dataset.cfgTab === stateCfgTab));
  ['tema', 'produtos', 'tributos', 'saida', 'clientes', 'servicos', 'nfse', 'etiquetas', 'conexoes', 'pagamentos', 'comissoes', 'importacao', 'supervisor'].forEach((id) => {
    const pane = $(`#cfg-tab-${id}`);
    if (pane) pane.hidden = id !== stateCfgTab;
  });
  if (stateCfgTab === 'pagamentos') window.Financeiro?.montarCfgPagamentos($('#cfg-fin-pagamentos'));
  if (stateCfgTab === 'comissoes') window.Financeiro?.montarCfgComissoes($('#cfg-fin-comissoes'));
  const salvar = $('#cfg-params-salvar');
  if (salvar) {
    salvar.hidden = ['tema', 'produtos', 'clientes', 'servicos', 'nfse', 'etiquetas', 'conexoes', 'importacao', 'supervisor', 'pagamentos', 'comissoes'].includes(stateCfgTab);
    const barra = salvar.closest('.toolbar');
    if (barra) barra.hidden = salvar.hidden;
  }
  const subCfg = {
    tema: 'Tema e tamanho da tela',
    produtos: 'Busca e ofertas',
    tributos: 'Conversão de tributos',
    saida: 'Saída',
    clientes: 'Mensagem padrão',
    servicos: 'Mensagens padrão dos serviços',
    nfse: 'NFS-e nacional',
    etiquetas: 'Etiquetas',
    conexoes: 'WhatsApp e Instagram',
    pagamentos: 'Formas de pagamento e parcelamento',
    comissoes: 'Comissões, metas e Rank de Vendedores',
    importacao: 'Importação automática',
    supervisor: 'Supervisor',
  };
  if ($('#page-preferencias') && !$('#page-preferencias').hidden && $('#page-sub')) {
    $('#page-sub').textContent = subCfg[stateCfgTab] || '';
  }
  if (stateCfgTab === 'servicos') window.Servicos?.montarMensagens?.($('#cfg-os-mensagens'));
  if (stateCfgTab === 'nfse') carregarNfseConfig();
  if (stateCfgTab === 'etiquetas') window.Gondola?.onEtiquetas();
  if (stateCfgTab === 'conexoes') {
    pintarConexaoInstagram();
    pedirWhatsapp('estado');
  } else {
    pararWhatsapp();
  }
  if (stateCfgTab === 'importacao') window.ImportacaoAuto?.montar();
  if (stateCfgTab === 'saida') window.Servicos?.montarConfigSaida();
  if (stateCfgTab === 'supervisor') carregarAbaSupervisor();
  if (stateCfgTab !== 'tema' && stateCfgTab !== 'etiquetas' && !cfgMontada) {
    cfgMontada = true;
    window.ImportacaoNfe?.mountConfig?.();
  }
}

function mostrarRegimeNfse() {
  const linha = $('#cfg-nfse-reg-linha');
  if (linha) linha.hidden = $('#cfg-nfse-simples')?.value !== '3';
}

async function carregarNfseConfig() {
  const aviso = $('#cfg-nfse-aviso');
  const simples = $('#cfg-nfse-simples');
  if (simples && !simples.dataset.ligado) {
    simples.dataset.ligado = '1';
    simples.addEventListener('change', mostrarRegimeNfse);
    $('#cfg-nfse-salvar')?.addEventListener('click', salvarNfseConfig);
  }
  const res = await api('/os/nfse/config');
  if (!res?.ok) {
    if (aviso) aviso.textContent = res?.error || 'Não foi possível ler a NFS-e.';
    return;
  }
  const set = (id, v) => { const el = $(id); if (el) el.value = v ?? ''; };
  set('#cfg-nfse-ambiente', res.ambiente || 'homologacao');
  set('#cfg-nfse-trib', res.cTribNac || '');
  set('#cfg-nfse-nbs', res.cNbs || '');
  set('#cfg-nfse-serie', res.serie || '1');
  set('#cfg-nfse-im', res.im || '');
  set('#cfg-nfse-simples', res.opSimpNac || '');
  set('#cfg-nfse-reg', res.regApTribSN || '1');
  set('#cfg-nfse-esp', res.regEspTrib || '0');
  mostrarRegimeNfse();
  const mun = $('#cfg-nfse-municipio');
  if (mun) {
    const m = res.municipio;
    mun.textContent = m?.cMun
      ? `Município do emitente: ${m.cidade || '—'} / ${m.uf || '—'} · código ${m.cMun} (TB_CIDADE_SIS).`
      : 'O emitente está sem município na TB_CIDADE_SIS. Grave a cidade do emitente no Clipp.';
  }
  if (aviso) aviso.textContent = '';
}

async function salvarNfseConfig() {
  const aviso = $('#cfg-nfse-aviso');
  const res = await api('/os/nfse/config', {
    method: 'POST',
    body: {
      ambiente: $('#cfg-nfse-ambiente')?.value,
      cTribNac: $('#cfg-nfse-trib')?.value,
      cNbs: $('#cfg-nfse-nbs')?.value,
      serie: $('#cfg-nfse-serie')?.value,
      im: $('#cfg-nfse-im')?.value,
      opSimpNac: $('#cfg-nfse-simples')?.value,
      regApTribSN: $('#cfg-nfse-reg')?.value,
      regEspTrib: $('#cfg-nfse-esp')?.value,
    },
  });
  if (!res?.ok) {
    if (aviso) aviso.textContent = res?.error || 'Não foi possível salvar.';
    return;
  }
  if (aviso) aviso.textContent = 'NFS-e salva.';
}

async function carregarAbaSupervisor() {
  const chk = $('#cfg-importar-auto');
  const aviso = $('#cfg-supervisor-aviso');
  if (aviso) {
    aviso.textContent = state.consultarCompras
      ? 'Ligado, a nota pendente só entra sozinha se o XML já estiver completo e cada produto da nota permitir importação automática na aba Importação. Produto novo ou resumo da SEFAZ fica em Consultar compras, com o aviso na nota. O relógio não envia ciência da operação.'
      : 'Consultar compras está desligado no painel. O parâmetro fica guardado, e a consulta só passa a valer quando o módulo estiver em Sim.';
  }
  const res = await api('/compras/parametro');
  if (chk && res?.ok) chk.checked = !!res.importarAutomatico;
}

async function loadEmpresas() {
  const box = $('#empresas-lista');
  if (!box) return;
  box.innerHTML = '<p class="empty">Carregando empresas…</p>';
  const res = await api('/mt/empresas');
  const itens = res.itens || [];
  if (!res.ok && res.error) {
    box.innerHTML = `<p class="empty">${escapeHtml(res.error)}</p>`;
    return;
  }
  if (!itens.length) {
    box.innerHTML = '<p class="empty">Nenhuma empresa online agora. A empresa aparece aqui quando o Gestor online dela está aberto e atualizado.</p>';
    return;
  }
  box.innerHTML = itens.map((e) => `
    <article class="imp-item-row">
      <div class="imp-item-main">
        <strong>${escapeHtml(e.nome || 'Empresa')}</strong>
        <span class="hint">NSE ${escapeHtml(e.nse || '—')} · CNPJ ${escapeHtml(e.cnpj || '—')}</span>
      </div>
      <span class="chip ${e.online ? 'ok' : 'pending'}">${e.online ? 'Online' : 'Off'}</span>
      <button type="button" class="btn small" data-empresa-url="${escapeAttr(e.url || '')}" data-empresa-nome="${escapeAttr(e.nome || '')}" ${e.url ? '' : 'disabled'}>Entrar</button>
    </article>
  `).join('');
  $$('[data-empresa-url]', box).forEach((btn) => {
    btn.addEventListener('click', async () => {
      const url = btn.dataset.empresaUrl;
      const nome = btn.dataset.empresaNome || 'esta empresa';
      if (!url) {
        showMsg('Esta empresa ainda não tem o endereço de acesso.');
        return;
      }
      const ok = await showConfirm(
        `Abrir o login de ${nome}? A senha salva não entra sozinha: é preciso clicar em Entrar.`,
        { okLabel: 'Abrir login', cancelLabel: 'Cancelar' }
      );
      if (!ok) return;
      await api('/logout', { method: 'POST', body: {} });
      location.href = urlLoginEmpresa(url);
    });
  });
  await carregarVinculosPainel();
}

function formatCnpj(v) {
  const d = String(v || '').replace(/\D/g, '');
  if (d.length === 14) return d.replace(/^(\d{2})(\d{3})(\d{3})(\d{4})(\d{2})$/, '$1.$2.$3/$4-$5');
  return d || '—';
}

function nomeLojaGrupo(e) {
  const nome = e?.nome || 'Empresa';
  if (e?.papel === 'matriz') return `${nome} - Matriz`;
  const apelido = String(e?.apelido || '').trim();
  return apelido ? `${nome} - ${apelido}` : nome;
}

function detalheLojaGrupo(e, marcaAtual) {
  const atual = e?.atual ? ` · ${marcaAtual}` : '';
  return `${formatCnpj(e?.cnpj)}${atual}`;
}

function urlLoginEmpresa(url) {
  try {
    const u = new URL(url, location.origin);
    u.searchParams.delete('mt');
    const path = u.pathname.endsWith('/') ? u.pathname : `${u.pathname}/`;
    return `${u.origin}${path}${u.search}`;
  } catch {
    return url;
  }
}

const ROTULO_VINCULO = {
  ativo: 'Ativo',
  aguardando: 'Aguardando as duas',
  aguardando_matriz: 'Aguardando a matriz',
  aguardando_filial: 'Aguardando a filial',
  recusado: 'Recusado',
};

async function carregarLojasLogin() {
  const box = $('#login-lojas');
  const lista = $('#login-lojas-lista');
  if (!box || !lista) return;
  const res = await api('/mt/grupo');
  const empresas = (res.empresas || []).filter((e) => e && e.cnpj);
  if (empresas.length < 2) {
    box.hidden = true;
    lista.innerHTML = '';
    return;
  }
  box.hidden = false;
  lista.innerHTML = empresas.map((e) => `
    <button type="button" class="login-loja${e.atual ? ' is-atual' : ''}" data-loja-url="${escapeAttr(e.url || '')}" data-loja-atual="${e.atual ? '1' : ''}" ${e.atual || e.url ? '' : 'disabled'}>
      <strong>${escapeHtml(nomeLojaGrupo(e))}</strong>
      <span>${escapeHtml(detalheLojaGrupo(e, 'esta loja'))}</span>
    </button>
  `).join('');
  $$('.login-loja', lista).forEach((btn) => {
    btn.addEventListener('click', async () => {
      if (btn.dataset.lojaAtual === '1') return;
      const url = btn.dataset.lojaUrl;
      if (!url) {
        showMsg('Esta loja ainda não tem o endereço de acesso. Abra o Gestor dela uma vez.');
        return;
      }
      await api('/logout', { method: 'POST', body: {} });
      location.href = urlLoginEmpresa(url);
    });
  });
}

async function carregarPedidoVinculo() {
  const bar = $('#vinculo-pedido');
  if (!bar) return;
  if (!(state.usuario?.supervisor || state.usuario?.mtEntradas)) {
    bar.hidden = true;
    return;
  }
  const res = await api('/mt/vinculos/pendentes');
  const item = (res.pendentes || [])[0];
  const espera = (res.aguardando || [])[0];
  const texto = $('#vinculo-pedido-texto');
  const aceitar = $('#vinculo-aceitar');
  const recusar = $('#vinculo-recusar');
  if (item) {
    bar.hidden = false;
    bar.dataset.id = String(item.id);
    if (texto) {
      texto.textContent = `${item.outra_nome || 'A outra loja'} pediu para aparecer junto no login. Esta loja entra como ${item.papel_outra === 'matriz' ? 'filial' : 'matriz'}. Aceite para liberar a escolha.`;
    }
    if (aceitar) aceitar.hidden = false;
    if (recusar) recusar.hidden = false;
    return;
  }
  if (espera) {
    bar.hidden = false;
    delete bar.dataset.id;
    if (texto) texto.textContent = `Vínculo com ${espera.outra_nome || 'a outra loja'} aguardando o aceite dela.`;
    if (aceitar) aceitar.hidden = true;
    if (recusar) recusar.hidden = true;
    return;
  }
  bar.hidden = true;
}

async function responderVinculo(aceite) {
  const bar = $('#vinculo-pedido');
  const id = Number(bar?.dataset.id);
  if (!id) return;
  const res = await api('/mt/vinculos/aceite', { method: 'POST', body: { id, aceite } });
  if (!res.ok) {
    showMsg(res.error || 'Não foi possível gravar o aceite.');
    return;
  }
  await carregarPedidoVinculo();
}

async function carregarVinculosPainel() {
  const lista = $('#vinculos-lista');
  const selM = $('#vinculo-matriz');
  const selF = $('#vinculo-filial');
  if (!lista || !selM || !selF) return;
  const cad = await api('/mt/empresas/cadastro');
  const empresas = cad.itens || [];
  const opt = (e) => `<option value="${escapeAttr(e.cnpj)}">${escapeHtml(e.nome || 'Empresa')} · ${escapeHtml(formatCnpj(e.cnpj))}</option>`;
  selM.innerHTML = `<option value="">Selecione</option>${empresas.map(opt).join('')}`;
  selF.innerHTML = selM.innerHTML;
  const res = await api('/mt/vinculos');
  const itens = res.itens || [];
  if (!res.ok && res.error) {
    lista.innerHTML = `<p class="empty">${escapeHtml(res.error)}</p>`;
    return;
  }
  if (!itens.length) {
    lista.innerHTML = '<p class="empty">Nenhum vínculo criado.</p>';
    return;
  }
  lista.innerHTML = itens.map((v) => `
    <article class="imp-item-row">
      <div class="imp-item-main">
        <strong>${escapeHtml(v.nome_matriz || 'Matriz')} → ${escapeHtml(v.nome_filial || 'Filial')}</strong>
        <span class="hint">${escapeHtml(formatCnpj(v.cnpj_matriz))} · ${escapeHtml(formatCnpj(v.cnpj_filial))}${v.apelido_filial ? ` · ${escapeHtml(v.apelido_filial)}` : ''}</span>
      </div>
      <span class="chip ${v.status === 'ativo' ? 'ok' : 'pending'}">${escapeHtml(ROTULO_VINCULO[v.status] || v.status || '')}</span>
      <button type="button" class="btn small" data-vinc-del="${v.id}">Remover</button>
    </article>
  `).join('');
}

function htmlTrocaLoja(e) {
  const podeRemover = !!(state.usuario?.supervisor || state.usuario?.mtEntradas) && e.vinculo_id && !e.atual;
  return `
    <div class="troca-loja-linha">
      <button type="button" class="troca-loja${e.atual ? ' is-atual' : ''}" data-loja-url="${escapeAttr(e.url || '')}" data-loja-atual="${e.atual ? '1' : ''}" ${e.atual || e.url ? '' : 'disabled'}>
        <strong>${escapeHtml(nomeLojaGrupo(e))}</strong>
        <span>${escapeHtml(detalheLojaGrupo(e, 'esta'))}</span>
      </button>
      ${podeRemover ? `<button type="button" class="troca-remover" data-vinc-del="${e.vinculo_id}">Remover</button>` : ''}
    </div>`;
}

function acessoPelaInternet() {
  return document.documentElement.dataset.acesso === 'online';
}

async function carregarTrocaEmpresa() {
  if (acessoPelaInternet()) {
    const troca = $('#trocar-empresa');
    const trocaMobile = $('#trocar-empresa-mobile');
    if (troca) troca.hidden = true;
    if (trocaMobile) trocaMobile.hidden = true;
    return;
  }
  const blocos = [
    [$('#trocar-empresa'), $('#trocar-empresa-lista')],
    [$('#trocar-empresa-mobile'), $('#trocar-empresa-lista-mobile')],
  ].filter(([box, lista]) => box && lista);
  if (!blocos.length) return;
  const res = await api('/mt/grupo');
  const empresas = (res.empresas || []).filter((e) => e && e.cnpj);
  const html = empresas.length >= 2 ? empresas.map(htmlTrocaLoja).join('') : '';
  blocos.forEach(([box, lista]) => {
    box.hidden = empresas.length < 2;
    lista.innerHTML = html;
  });
}

async function abrirOutraLoja(btn) {
  if (!btn || btn.dataset.lojaAtual === '1') return;
  const url = btn.dataset.lojaUrl;
  if (!url) {
    showMsg('Esta loja ainda não tem o endereço de acesso. Abra o Gestor dela uma vez.');
    return;
  }
  await api('/logout', { method: 'POST', body: {} });
  location.href = urlLoginEmpresa(url);
}

document.addEventListener('click', (e) => {
  const loja = e.target.closest('.troca-loja');
  if (loja) {
    abrirOutraLoja(loja);
    return;
  }
  const del = e.target.closest('[data-vinc-del]');
  if (!del || (!del.closest('#vinculos-lista') && !del.classList.contains('troca-remover'))) return;
  removerVinculoPainel(del.dataset.vincDel);
});

async function removerVinculoPainel(id) {
  const ok = await showConfirm('Remover este vínculo? As duas lojas deixam de aparecer juntas na escolha de empresa.', {
    okLabel: 'Remover',
    cancelLabel: 'Cancelar',
  });
  if (!ok) return;
  const res = await api(`/mt/vinculos/${id}`, { method: 'DELETE' });
  if (!res.ok) {
    showMsg(res.error || 'Não foi possível remover o vínculo.');
    return;
  }
  showMsg('Vínculo removido.');
  await carregarVinculosPainel();
  await carregarTrocaEmpresa();
}

$('#btn-vincular-empresas')?.addEventListener('click', async () => {
  const cnpjMatriz = $('#vinculo-matriz')?.value || '';
  const cnpjFilial = $('#vinculo-filial')?.value || '';
  if (!cnpjMatriz || !cnpjFilial) {
    showMsg('Selecione a matriz e a filial.');
    return;
  }
  if (cnpjMatriz === cnpjFilial) {
    showMsg('A matriz e a filial precisam ser empresas diferentes.');
    return;
  }
  const res = await api('/mt/vinculos', {
    method: 'POST',
    body: { cnpjMatriz, cnpjFilial, apelidoFilial: $('#vinculo-apelido')?.value || '' },
  });
  if (!res.ok) {
    showMsg(res.error || 'Não foi possível criar o vínculo.');
    return;
  }
  if ($('#vinculo-apelido')) $('#vinculo-apelido').value = '';
  showMsg(res.ativo ? 'Essas lojas já estão vinculadas.' : 'Vínculo criado. Cada loja precisa aceitar no próprio Gestor.');
  await carregarVinculosPainel();
});

$('#vinculo-aceitar')?.addEventListener('click', () => responderVinculo('aceito'));
$('#vinculo-recusar')?.addEventListener('click', () => responderVinculo('recusado'));

/**
 * No acesso online todas as lojas usam o mesmo endereço: ler o QR Code (ou "Entrar") de outra loja em outra aba
 * troca a loja do navegador inteiro. Cada resposta traz o identificador da loja; se mudar, nada desta tela continua.
 */
let lojaDoPainel = '';
function mesmaLoja(res) {
  const loja = res.headers.get('X-Gestor-Loja') || '';
  if (!loja) return true;
  if (!lojaDoPainel) lojaDoPainel = loja;
  if (loja === lojaDoPainel) return true;
  fecharTelaDeOutraLoja();
  return false;
}

function fecharTelaDeOutraLoja() {
  if (document.body.dataset.lojaTrocada) return;
  document.body.dataset.lojaTrocada = '1';
  document.body.innerHTML = `
    <main class="loja-trocada">
      <h1>Outra loja foi aberta neste navegador</h1>
      <p>Em outra aba foi lido o QR Code ou usado o "Entrar" de outra empresa. Para não misturar os dados, esta tela foi fechada.</p>
      <p>Para voltar a esta loja, leia de novo o QR Code dela. Para usar a loja aberta agora, recarregue.</p>
      <button type="button" class="btn primary" id="loja-trocada-recarregar">Recarregar</button>
    </main>`;
  document.getElementById('loja-trocada-recarregar').addEventListener('click', () => location.reload());
}

// Voltar pelo histórico restaura a tela antiga da memória, que pode ser de outra loja.
window.addEventListener('pageshow', (ev) => {
  if (ev.persisted) location.reload();
});

async function api(path, options = {}) {
  const method = String(options.method || 'GET').toUpperCase();
  const grava = method !== 'GET' && method !== 'HEAD';
  const headers = { 'Content-Type': 'application/json', 'X-Device-Id': deviceId(), ...(options.headers || {}) };
  const nomeDisp = nomeDispositivoGuardado();
  if (nomeDisp) headers['X-Device-Name'] = encodeURIComponent(nomeDisp);
  if (state.usuario) headers['X-Gestor-Usuario'] = String(state.usuario.id);
  if (lojaDoPainel) headers['X-Gestor-Loja'] = lojaDoPainel;
  // Mesma chave nas repetições: se a resposta se perdeu na rede, o servidor não grava duas vezes.
  if (grava) headers['Idempotency-Key'] = novaChaveIdempotencia();
  const init = {
    ...options,
    headers,
    credentials: 'same-origin',
    body: options.body != null ? JSON.stringify(options.body) : undefined,
  };
  let res;
  for (let tentativa = 0; ; tentativa += 1) {
    try {
      res = await fetch(`/api${path}`, init);
      break;
    } catch (err) {
      if (grava && tentativa < 2) {
        await esperar(1500);
        continue;
      }
      const error = 'Serviço do painel offline. Execute iniciar.bat ou npm start e abra http://127.0.0.1:5077';
      return { ok: false, offline: true, error };
    }
  }
  if (!mesmaLoja(res)) return { ok: false, code: 'LOJA_TROCADA', error: 'Este navegador passou a acessar outra loja.' };
  let data;
  try {
    data = await res.json();
  } catch {
    return { ok: false, error: `Resposta inválida da API (${res.status})` };
  }
  if (data && data.code === 'LICENCA_BLOQUEADA') mostrarBloqueioLicenca(data.licenca);
  if (res.status === 403 && data?.code === 'APARELHO') {
    window.location.reload();
    return data;
  }
  if (data && data.code === 'DISPOSITIVO') showMsg(data.error || 'Dispositivo fora do prazo.');
  const rotaDoContador = /^\/(contador|massa|dashboard)(\/|$)/.test(path);
  if (res.status === 401 && (data?.code === 'AUTH' || data?.code === 'SESSAO_TROCADA') && state.usuario
    && (!state.usuario.contador || rotaDoContador)) {
    sessaoEncerrada(data.error);
  }
  return data;
}

let licencaPoll = null;

function mostrarBloqueioLicenca(lic) {
  const l = lic || {};
  let el = $('#licenca-bloqueio');
  if (!el) {
    el = document.createElement('div');
    el.id = 'licenca-bloqueio';
    el.className = 'licenca-bloqueio';
    el.innerHTML = `
      <div class="licenca-card">
        <div class="licenca-ico" aria-hidden="true">🔒</div>
        <h2 id="lic-titulo"></h2>
        <p id="lic-msg"></p>
        <p class="hint" id="lic-info"></p>
        <button type="button" class="btn primary" id="lic-verificar">Verificar novamente</button>
        <p class="hint">MT Automações (34) 3674-1937</p>
      </div>`;
    document.body.appendChild(el);
    el.querySelector('#lic-verificar').addEventListener('click', async (ev) => {
      ev.target.disabled = true;
      ev.target.textContent = 'Verificando…';
      const r = await api('/licenca/verificar', { method: 'POST', body: {} });
      ev.target.disabled = false;
      ev.target.textContent = 'Verificar novamente';
      if (r.ok && r.licenca?.liberado) location.reload();
      else if (r.licenca) mostrarBloqueioLicenca(r.licenca);
    });
  }
  const titulos = {
    verificando: 'Verificando licença…',
    pendente: 'Cadastro solicitado',
    bloqueado: 'Acesso bloqueado',
    vencido: 'Licença vencida',
    expirado: 'Licença não validada',
    relogio: 'Data/hora incorreta',
    nao_solicitado: 'Registro necessário',
  };
  el.querySelector('#lic-titulo').textContent = titulos[l.status] || 'Licença não validada';
  el.querySelector('#lic-msg').textContent = l.mensagem || 'Não foi possível validar a licença deste computador.';
  const cnpj = String(l.cnpj || '').replace(/^(\d{2})(\d{3})(\d{3})(\d{4})(\d{2})$/, '$1.$2.$3/$4-$5');
  el.querySelector('#lic-info').textContent = cnpj ? `CNPJ ${cnpj}` : '';
  el.hidden = false;
  // Aguardando aprovação: o serviço reconsulta a cada minuto; a tela libera sozinha quando aprovar.
  const aguardando = l.status === 'verificando' || l.status === 'pendente' || l.status === 'nao_solicitado';
  if (aguardando && !licencaPoll) {
    const statusInicial = l.status;
    licencaPoll = setInterval(async () => {
      const r = await api('/licenca');
      if (r.licenca?.liberado) {
        clearInterval(licencaPoll);
        location.reload();
      } else if (r.licenca && r.licenca.status !== statusInicial) {
        clearInterval(licencaPoll);
        licencaPoll = null;
        mostrarBloqueioLicenca(r.licenca);
      }
    }, statusInicial === 'verificando' ? 3000 : 15000);
  }
}

function setServiceStatus(online, detail) {
  const el = $('#svc-status');
  if (!el) return;
  const texto = online
    ? (detail || 'Serviço online')
    : (detail || 'Serviço offline — inicie com iniciar.bat');
  el.textContent = texto;
  el.classList.toggle('erro', !online);
  el.classList.toggle('is-ok', online && /^Conectado/.test(texto));
}

/** Pacote de módulos da revenda (vem na licença): o que não está nele some para todos, inclusive o supervisor. */
const MODULOS_PACOTE = ['clientes', 'condicionais', 'servicos', 'venda_rapida', 'financeiro', 'rank_vendedores', 'relatorios',
  'alteracoes', 'importacao', 'compras', 'central_ofertas', 'massa', 'classificacao_ncm', 'dashboard_padrao', 'dashboard_contador',
  'dashboard_entradas', 'online'];
function noPacote(modulo) {
  if (!state.pacoteRevenda || !MODULOS_PACOTE.includes(modulo)) return true;
  return state.pacoteRevenda.has(modulo);
}

function can(modulo, acao) {
  const u = state.usuario;
  if (!u) return false;
  if (!noPacote(modulo)) return false;
  if (String(modulo || '').startsWith('dashboard_')) {
    return !!u.permissoes?.[modulo]?.acesso;
  }
  if (modulo === 'clientes') {
    const v = u.permissoes?.clientes?.acesso;
    if (v === false || v === 'false' || v === 0) return false;
    return true;
  }
  if (modulo === 'condicionais') {
    const v = u.permissoes?.condicionais?.acesso;
    if (v === false || v === 'false' || v === 0) return false;
    if (u.supervisor || u.mtEntradas) return true;
    return v === true || v === 'true' || v === 1;
  }
  if (u.supervisor) return true;
  const p = (u.permissoes && u.permissoes[modulo]) || {};
  if (acao === 'acesso') return !!p.acesso;
  const nivel = p[acao];
  if (!nivel || nivel === 'nenhum') return false;
  return true;
}

function precoNivel() {
  if (!state.usuario) return 'nenhum';
  if (state.usuario.supervisor) return 'total';
  return (state.usuario.permissoes?.estoque?.precos) || 'nenhum';
}

function podeVerCusto() {
  return precoNivel() === 'total';
}

function podeEditarPrecoVenda() {
  const n = precoNivel();
  return n === 'editar' || n === 'total';
}

function podeEditarCusto() {
  return precoNivel() === 'total';
}

const UI_SCALE_KEY = 'gestor.uiScale';

function applyUiScale(scale) {
  const allowed = ['compacto', 'padrao', 'padrao', 'confortavel', 'confortavel', 'grande'];
  const value = allowed.includes(scale) ? scale : 'padrao';
  document.documentElement.setAttribute('data-ui-scale', value);
  try { localStorage.setItem(UI_SCALE_KEY, value); } catch { /* ignore */ }
  const sel = $('#ui-scale');
  if (sel && sel.value !== value) sel.value = value;
}

function initUiScale() {
  let saved = 'padrao';
  try { saved = localStorage.getItem(UI_SCALE_KEY) || 'padrao'; } catch { /* ignore */ }
  applyUiScale(saved);
}

function applyTheme(tema, logoUrl) {
  const logo = logoUrl || state.emitente?.logo;
  document.documentElement.setAttribute('data-theme', tema || 'claro');
  let statusColor = '#1e3a5f';
  if (tema === 'empresa' && logo) {
    extractAccent(logo).then((color) => {
      if (!color) return;
      document.documentElement.style.setProperty('--empresa-accent', color);
      syncThemeColor(color);
    });
    statusColor = getComputedStyle(document.documentElement).getPropertyValue('--empresa-accent').trim() || statusColor;
  } else {
    document.documentElement.style.removeProperty('--empresa-accent');
    if (tema === 'escuro') statusColor = '#0f1724';
    else statusColor = '#1e3a5f';
  }
  syncThemeColor(statusColor);
}

function syncThemeColor(color) {
  const hex = String(color || '#1e3a5f').trim();
  if (!hex.startsWith('#')) return;
  let meta = document.querySelector('meta[name="theme-color"]');
  if (!meta) {
    meta = document.createElement('meta');
    meta.name = 'theme-color';
    document.head.appendChild(meta);
  }
  meta.setAttribute('content', hex);
  try {
    if (window.GestorApp && typeof window.GestorApp.setStatusBarColor === 'function') {
      window.GestorApp.setStatusBarColor(hex);
    }
  } catch { /* ignore */ }
}

function rgbToHex(r, g, b) {
  const h = (n) => Math.max(0, Math.min(255, Math.round(n))).toString(16).padStart(2, '0');
  return `#${h(r)}${h(g)}${h(b)}`;
}

function chromaOf(r, g, b) {
  return Math.max(r, g, b) - Math.min(r, g, b);
}

function boostAccent(r, g, b) {
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  if (max <= 0) return [r, g, b];
  const sat = (max - min) / max;
  const target = Math.min(1, sat * 1.35 + 0.12);
  const scale = max === min ? 1 : (target * max) / (max - min);
  return [
    max - (max - r) * scale,
    max - (max - g) * scale,
    max - (max - b) * scale,
  ];
}

/** Cor mais forte da logo (ignora branco/preto/cinza). */
function extractAccent(url) {
  return new Promise((resolve) => {
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.onload = () => {
      try {
        const size = 64;
        const c = document.createElement('canvas');
        c.width = size;
        c.height = size;
        const ctx = c.getContext('2d', { willReadFrequently: true });
        ctx.drawImage(img, 0, 0, size, size);
        const data = ctx.getImageData(0, 0, size, size).data;
        const buckets = new Map();
        let fallbackR = 0;
        let fallbackG = 0;
        let fallbackB = 0;
        let fallbackN = 0;
        for (let i = 0; i < data.length; i += 4) {
          const a = data[i + 3];
          if (a < 140) continue;
          const r = data[i];
          const g = data[i + 1];
          const b = data[i + 2];
          const mx = Math.max(r, g, b);
          const mn = Math.min(r, g, b);
          if (mx < 28) continue;
          if (mn > 232) continue;
          fallbackR += r;
          fallbackG += g;
          fallbackB += b;
          fallbackN++;
          const ch = mx - mn;
          if (ch < 36) continue;
          const key = `${r >> 4},${g >> 4},${b >> 4}`;
          let bucket = buckets.get(key);
          if (!bucket) {
            bucket = {
              n: 0, r: 0, g: 0, b: 0, chroma: 0,
            };
            buckets.set(key, bucket);
          }
          bucket.n += 1;
          bucket.r += r;
          bucket.g += g;
          bucket.b += b;
          bucket.chroma += ch;
        }
        let best = null;
        for (const bucket of buckets.values()) {
          const avgG = bucket.g / bucket.n;
          const avgR = bucket.r / bucket.n;
          const avgB = bucket.b / bucket.n;
          const greenBias = avgG >= avgR && avgG >= avgB ? 1.55 : 1;
          const score = bucket.n * (bucket.chroma / bucket.n) * greenBias;
          if (!best || score > best.score) best = { score, bucket };
        }
        let r;
        let g;
        let b;
        if (best) {
          r = best.bucket.r / best.bucket.n;
          g = best.bucket.g / best.bucket.n;
          b = best.bucket.b / best.bucket.n;
        } else if (fallbackN) {
          r = fallbackR / fallbackN;
          g = fallbackG / fallbackN;
          b = fallbackB / fallbackN;
        } else {
          return resolve('#b71c1c');
        }
        [r, g, b] = boostAccent(r, g, b);
        resolve(rgbToHex(r, g, b));
      } catch {
        resolve('#b71c1c');
      }
    };
    img.onerror = () => resolve('#b71c1c');
    img.src = url;
  });
}

function initialsFromName(name) {
  const raw = String(name || '').trim();
  const skip = /^(de|da|do|das|dos|e|the|and)$/i;
  const parts = raw.split(/\s+/).filter((w) => w && !skip.test(w));
  if (parts.length >= 2) return (parts[0][0] + parts[1][0]).toUpperCase();
  const letters = raw.replace(/[^A-Za-z0-9À-ÿ]/g, '');
  if (letters.length >= 2) return letters.slice(0, 2).toUpperCase();
  if (letters.length === 1) return (letters + letters).toUpperCase();
  return 'GE';
}

function setEmitenteUI(emitente) {
  state.emitente = emitente || { nome_fanta: '', logo: null };
  const nome = state.emitente.nome_fanta || 'Gestor Estoque';
  $('#login-empresa').textContent = nome;
  $('#side-empresa').textContent = nome;
  document.title = `${nome} — Gestor Estoque`;
  const ini = initialsFromName(nome);
  const loginPh = $('#login-logo-placeholder');
  const sidePh = $('#side-logo-placeholder');
  if (loginPh) loginPh.textContent = ini;
  if (sidePh) sidePh.textContent = ini;

  const hasLogo = !!state.emitente.logo;
  const pairs = [
    ['#login-logo', '#login-logo-placeholder', '#login-logo-wrap'],
    ['#side-logo', '#side-logo-placeholder', '#side-logo-wrap'],
  ];
  for (const [imgSel, phSel, wrapSel] of pairs) {
    const img = $(imgSel);
    const ph = $(phSel);
    const wrap = $(wrapSel);
    if (hasLogo) {
      img.src = state.emitente.logo;
      img.hidden = false;
      if (ph) ph.hidden = true;
      if (wrap) wrap.classList.add('has-logo');
    } else {
      img.removeAttribute('src');
      img.hidden = true;
      if (ph) ph.hidden = false;
      if (wrap) wrap.classList.remove('has-logo');
    }
  }
  try {
    if (window.GestorApp && typeof window.GestorApp.setEmitente === 'function') {
      window.GestorApp.setEmitente(nome, state.emitente.logo || '');
    }
  } catch {
    /* APK antigo ou logo grande demais para a ponte */
  }
  if (state.config?.tema === 'empresa') applyTheme('empresa', state.emitente.logo);
}

async function bootstrap() {
  $('#view-login').hidden = false;
  $('#view-app').hidden = true;
  aplicarLinkContador();

  const cfgRes = await api('/config');
  if (cfgRes.offline) {
    setServiceStatus(false, cfgRes.error);
    setEmitenteUI({ nome_fanta: 'Gestor Estoque', logo: null });
    state.config = { host: '127.0.0.1', port: 3050, database: '', user: 'SYSDBA', sistema: 'clipp', tema: 'claro' };
    return;
  }

  state.config = cfgRes.config;
  state.modulos = cfgRes.modulos || {};
  document.body.classList.toggle('gestor-demo', !!cfgRes.demo);
  applyTheme(state.config.tema);
  if ($('#tema-rapido')) $('#tema-rapido').value = state.config.tema || 'claro';
  const chkCartao = $('#cfg-ignorar-cartao');
  if (chkCartao) chkCartao.checked = Number(state.config.ignorarReceberCartao) === 1;
  const chkEstoque = $('#cfg-somente-estoque');
  if (chkEstoque) chkEstoque.checked = Number(state.config.somenteComEstoque) === 1;
  const chkSimilares = $('#cfg-produtos-similares');
  if (chkSimilares) chkSimilares.checked = Number(state.config.produtosSimilares) === 1;
  const chkQtdOfertas = $('#cfg-qtd-ofertas');
  if (chkQtdOfertas) chkQtdOfertas.checked = Number(state.config.considerarQtdOfertas) === 1;
  pintarConexaoInstagram();
  const msgAniv = $('#cfg-aniv-msg');
  if (msgAniv) msgAniv.value = state.config.mensagemAniversario || 'Olá {apelido}, feliz aniversário! A loja deseja um dia especial.';
  const avisoWa = $('#cfg-wpp-aviso');
  if (avisoWa) avisoWa.value = state.config.whatsappAviso === 'auto' ? 'auto' : 'perguntar';

  const lic = await api('/licenca');
  guardarVinculos(lic.ok ? lic.licenca : null);
  if (lic.ok && lic.licenca && !lic.licenca.liberado) mostrarBloqueioLicenca(lic.licenca);

  const conn = await api('/emitente');
  if (conn.ok) {
    state.config.tem_manage = !!conn.tem_manage;
    state.config.sincroniza_produto = !!conn.sincroniza_produto;
    const nomeConn = String(conn.emitente?.nome_fanta || '').trim();
    setServiceStatus(true, nomeConn ? `Conectado • ${nomeConn.toLocaleUpperCase('pt-BR')}` : 'Conectado');
    setEmitenteUI(conn.emitente);
    applyTheme(state.config.tema, conn.emitente?.logo);
    await loadFuncionarios();
    const recarregou = performance.getEntriesByType('navigation')[0]?.type === 'reload';
    if (recarregou) {
      const sess = await api('/sessao');
      if (sess.ok && sess.usuario) {
        state.usuario = sess.usuario;
        enterApp();
        return;
      }
      const sessCont = await api('/contador/sessao');
      if (sessCont.ok && sessCont.contador) {
        state.usuario = {
          id: 0,
          nome: sessCont.contador.nome || 'Contador',
          email: sessCont.contador.email || '',
          contador: true,
          supervisor: false,
          permissoes: {
            dashboard_contador: { acesso: true },
            massa: { acesso: true },
          },
        };
        enterApp();
        return;
      }
    }
    await api('/logout', { method: 'POST', body: {} });
    await api('/contador/logout', { method: 'POST', body: {} });
    await carregarLojasLogin();
  } else {
    setServiceStatus(true, `Painel online, base offline: ${conn.error || 'falha Firebird'}`);
    setEmitenteUI({ nome_fanta: 'Gestor Estoque', logo: null });
    $('#login-usuario').innerHTML = '<option value="">Selecione o usuário</option><option value="0">SUPERVISOR (Supervisor)</option>';
  }
}

async function loadUnidades() {
  const res = await api('/unidades');
  state.unidades = res.unidades || [];
}

function optionsUnidades(selected) {
  const cur = String(selected || '').trim();
  const opts = ['<option value="">—</option>'];
  for (const u of state.unidades) {
    const sel = u.unidade === cur ? 'selected' : '';
    opts.push(`<option value="${escapeAttr(u.unidade)}" ${sel}>${escapeHtml(u.unidade)} — ${escapeHtml(u.descricao)}</option>`);
  }
  if (cur && !state.unidades.some((u) => u.unidade === cur)) {
    opts.push(`<option value="${escapeAttr(cur)}" selected>${escapeHtml(cur)}</option>`);
  }
  return opts.join('');
}

async function loadFuncionarios() {
  vigiarBaseNoLogin();
  const res = await api('/funcionarios');
  state.funcionarios = res.funcionarios || [];
  const sel = $('#login-usuario');
  const erro = $('#login-erro');
  sel.innerHTML = '<option value="">Selecione o usuário</option>';
  for (const f of state.funcionarios) {
    const opt = document.createElement('option');
    opt.value = f.id;
    opt.textContent = f.nome + (f.supervisor ? ' (Supervisor)' : '');
    sel.appendChild(opt);
  }
  if (!state.funcionarios.length && erro) {
    erro.hidden = false;
    erro.textContent = res.error || 'Nenhum usuário encontrado.';
  }
}

function mascararSenha(input, mascarar = true) {
  if (!input) return;
  if (input.type === 'password') input.type = 'text';
  input.classList.toggle('senha-mascarada', mascarar);
  input.classList.toggle('senha-visivel', !mascarar);
  input.setAttribute('autocomplete', 'off');
}

$('#toggle-senha').addEventListener('click', () => {
  const input = $('#login-senha');
  mascararSenha(input, !input.classList.contains('senha-mascarada'));
});

let loginCliqueEm = 0;
$('#form-login button[type="submit"]')?.addEventListener('click', () => {
  loginCliqueEm = Date.now();
});
$('#login-senha')?.addEventListener('keydown', (e) => {
  if (e.key === 'Enter') loginCliqueEm = Date.now();
});
$('#login-usuario')?.addEventListener('keydown', (e) => {
  if (e.key === 'Enter') loginCliqueEm = Date.now();
});

let loginModoContador = false;
$('#login-modo-contador')?.addEventListener('click', () => definirModoContador(!loginModoContador));

function definirModoContador(ativo) {
  loginModoContador = !!ativo;
  const box = $('#login-contador');
  const campoUsuario = $('#login-usuario')?.closest('.login-field');
  if (box) box.hidden = !loginModoContador;
  if (campoUsuario) campoUsuario.hidden = loginModoContador;
  const sel = $('#login-usuario');
  if (sel) sel.required = !loginModoContador;
  const btn = $('#login-modo-contador');
  if (btn) btn.textContent = loginModoContador ? 'Entrar como funcionário' : 'Entrar como contador';
}

/** Link "Acessar loja" do painel de licenças: chega com ?contador=1 e já abre o login do contador. */
function aplicarLinkContador() {
  const params = new URLSearchParams(location.search);
  if (params.get('contador') !== '1') return;
  params.delete('contador');
  const resto = params.toString();
  history.replaceState(null, '', `${location.pathname}${resto ? `?${resto}` : ''}${location.hash}`);
  definirModoContador(true);
  setTimeout(() => $('#login-contador-doc')?.focus(), 30);
}

$('#form-login').addEventListener('submit', async (e) => {
  e.preventDefault();
  if (Date.now() - loginCliqueEm > 1500) return;
  loginCliqueEm = 0;
  $('#login-erro').hidden = true;
  const id = Number($('#login-usuario').value);
  const senhaEl = $('#login-senha');
  const senha = senhaEl.value;
  senhaEl.value = '';
  mascararSenha(senhaEl, true);
  state.usuario = null;
  if (loginModoContador) {
    const resCont = await api('/contador/login', {
      method: 'POST',
      body: { documento: $('#login-contador-doc')?.value || '', senha },
    });
    if (!resCont.ok) {
      senhaEl.value = senha;
      mascararSenha(senhaEl, true);
      $('#login-erro').hidden = false;
      $('#login-erro').textContent = resCont.error || 'Falha no login';
      return;
    }
    state.usuario = {
      id: 0,
      nome: resCont.contador?.nome || 'Contador',
      email: resCont.contador?.email || '',
      contador: true,
      supervisor: false,
      permissoes: {
        dashboard_contador: { acesso: true },
        massa: { acesso: true },
      },
    };
    enterApp();
    return;
  }
  const res = await api('/login', { method: 'POST', body: { id, senha } });
  if (!res.ok) {
    senhaEl.value = senha;
    mascararSenha(senhaEl, true);
    $('#login-erro').hidden = false;
    $('#login-erro').textContent = res.error || 'Falha no login';
    return;
  }
  state.usuario = res.usuario;
  // App desktop: guarda um hash da senha no computador para o login da contingência (servidor fora).
  try {
    const nat = window.pywebview?.api;
    if (nat && typeof nat.lembrar_login === 'function') nat.lembrar_login(res.usuario.id, res.usuario.nome || '', senha);
  } catch { /* o login no servidor já valeu */ }
  enterApp();
});

function isDesktopLayout() {
  return window.matchMedia('(min-width: 981px)').matches;
}

function setMaisOpen(open) {
  const sheet = $('#mais-sheet');
  if (!sheet) return;
  sheet.hidden = !open;
}

function fillUserChrome() {
  const nome = state.usuario?.nome || '—';
  if ($('#user-nome')) $('#user-nome').textContent = nome;
  if ($('#side-user-nome')) $('#side-user-nome').textContent = nome;
  if ($('#side-user-role')) {
    $('#side-user-role').textContent = state.usuario?.contador
      ? 'Contador'
      : (state.usuario?.mtEntradas
        ? 'MT Entradas'
        : (state.usuario?.supervisor ? 'Supervisor' : 'Usuário'));
  }
  if ($('#side-user-avatar')) $('#side-user-avatar').textContent = initialsFromName(nome);
}

let offlineDesde = 0;
/** Impressão da base aberta quando o painel carregou (vem do /api/health). */
let baseAberta = '';
let avisoDesconexao = false;
let conexaoTimer = null;

function pintarConexao(ligado) {
  const el = $('#app-conexao');
  if (!el) return;
  el.hidden = false;
  el.classList.toggle('is-off', !ligado);
  const txt = $('#app-conexao-txt');
  if (txt) txt.textContent = ligado ? 'Conectado ao servidor' : 'Sem conexão com o servidor';
}

async function pulsoConexao() {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 8000);
  try {
    const res = await fetch('/api/health', { cache: 'no-store', signal: ctrl.signal, credentials: 'same-origin' });
    if (!res.ok) throw new Error('offline');
    // Banco trocado no serviço: recarrega o painel inteiro para não sobrar nada da base anterior.
    const saude = await res.json().catch(() => ({}));
    if (saude.base) {
      if (baseAberta && saude.base !== baseAberta) {
        location.reload();
        return;
      }
      baseAberta = saude.base;
    }
    if (avisoDesconexao) window.dispatchEvent(new CustomEvent('gestor-conectado'));
    offlineDesde = 0;
    avisoDesconexao = false;
    pintarConexao(true);
  } catch {
    if (!offlineDesde) offlineDesde = Date.now();
    const passou = Date.now() - offlineDesde >= 30000;
    pintarConexao(!passou);
    if (passou && !avisoDesconexao) {
      avisoDesconexao = true;
      window.dispatchEvent(new CustomEvent('gestor-desconectado'));
    }
  } finally {
    clearTimeout(timer);
  }
}

/** Na tela de login o pulso não roda: confere só a base, para a lista de usuários não ficar da base anterior. */
let vigiaBaseTimer = null;
function vigiarBaseNoLogin() {
  if (vigiaBaseTimer) return;
  vigiaBaseTimer = setInterval(async () => {
    if ($('#view-login')?.hidden) return;
    try {
      const res = await fetch('/api/health', { cache: 'no-store', credentials: 'same-origin' });
      const saude = await res.json();
      if (!saude.base) return;
      if (baseAberta && saude.base !== baseAberta) {
        location.reload();
        return;
      }
      baseAberta = saude.base;
    } catch { /* servidor fora: tenta de novo */ }
  }, 10000);
}

function iniciarConexao() {
  pintarConexao(true);
  if (conexaoTimer) return;
  pulsoConexao();
  conexaoTimer = setInterval(pulsoConexao, 10000);
}

/** Serviços (O.S): liberado no painel (licença) e com a permissão do usuário no Gestor. */
function podeServicos() {
  return !!state.servicos && can('servicos', 'acesso');
}

/** Financeiro (contas, caixa, bancos e configurações de pagamento/comissão). Contador e MT Entradas não veem. */
/** Venda rápida: permissão própria; o contador e o acesso MT não vendem. */
function podeVendaRapida() {
  if (state.usuario?.contador || state.usuario?.mtEntradas) return false;
  if (!noPacote('venda_rapida')) return false;
  if (state.usuario?.supervisor) return true;
  const v = state.usuario?.permissoes?.venda_rapida?.acesso;
  return v === true || v === 'true' || v === 1;
}

function podeFinanceiro() {
  if (state.usuario?.contador || state.usuario?.mtEntradas) return false;
  return can('financeiro', 'acesso');
}

/** Rank de Vendedores: só com a permissão marcada, inclusive no supervisor. */
function podeRank() {
  const v = state.usuario?.permissoes?.rank_vendedores?.acesso;
  return v === true || v === 'true' || v === 1;
}

function mostrarNavFinanceiro() {
  const fin = podeFinanceiro();
  ['nav-secao-financeiro', 'nav-fin-resumo', 'nav-fin-receber', 'nav-fin-pagar', 'nav-fin-caixa', 'nav-fin-bancos',
    'nav-fin-resumo-mobile', 'nav-fin-receber-mobile', 'nav-fin-pagar-mobile', 'nav-fin-caixa-mobile', 'nav-fin-bancos-mobile',
    'cfg-tab-btn-pagamentos', 'cfg-tab-btn-comissoes'].forEach((id) => {
    const el = document.getElementById(id);
    if (el) el.hidden = !fin;
  });
  const rank = podeRank();
  ['nav-rank', 'nav-rank-mobile'].forEach((id) => {
    const el = document.getElementById(id);
    if (el) el.hidden = !rank;
  });
  const vr = podeVendaRapida();
  ['nav-venda-rapida', 'nav-venda-rapida-mobile'].forEach((id) => {
    const el = document.getElementById(id);
    if (el) el.hidden = !vr;
  });
  const com = can('relatorios', 'acesso') && !state.usuario?.contador;
  ['nav-comissoes', 'nav-comissoes-mobile'].forEach((id) => {
    const el = document.getElementById(id);
    if (el) el.hidden = !com;
  });
}

function mostrarNavServicos() {
  const mostrar = podeServicos();
  if ($('#nav-servicos')) $('#nav-servicos').hidden = !mostrar;
  if ($('#nav-servicos-mobile')) $('#nav-servicos-mobile').hidden = !mostrar;
  if ($('#nav-faturamento')) $('#nav-faturamento').hidden = !mostrar;
  if ($('#nav-faturamento-mobile')) $('#nav-faturamento-mobile').hidden = !mostrar;
  if ($('#cfg-tab-btn-nfse')) $('#cfg-tab-btn-nfse').hidden = !mostrar;
  ['nav-rel-servicos', 'nav-rel-servicos-mobile'].forEach((id) => {
    const el = document.getElementById(id);
    if (el) el.hidden = !mostrar;
  });
  if (!mostrar) {
    ['nav-ramo-servicos-rel', 'mais-ramo-servicos-rel'].forEach((id) => {
      const el = document.getElementById(id);
      if (el) el.hidden = true;
    });
  }
}

function guardarVinculos(licenca) {
  state.pacoteEntrada = licenca?.pacote_entrada === true;
  state.contadorVinculado = licenca?.contador_vinculado === true;
  state.centralOfertas = licenca?.central_ofertas === true;
  state.consultarCompras = licenca?.consultar_compras === true;
  state.alteracaoMassa = licenca?.alteracao_massa === true;
  state.classificacaoNcm = licenca?.classificacao_ncm === true;
  state.servicos = licenca?.servicos?.ativo === true;
  state.servicosPerfil = licenca?.servicos || null;
  state.pacoteRevenda = Array.isArray(licenca?.modulos_revenda) ? new Set(licenca.modulos_revenda) : null;
  state.revendaLic = licenca?.revenda || null;
  state.termoLic = licenca?.termo || null;
  const btn = $('#login-modo-contador');
  if (btn) btn.hidden = !state.contadorVinculado && !loginModoContador;
}

async function enterApp() {
  try {
    const lic = await api('/licenca');
    guardarVinculos(lic.ok ? lic.licenca : null);
  } catch { /* mantém o último vínculo conhecido */ }
  const senhaEl = $('#login-senha');
  if (senhaEl) {
    senhaEl.value = '';
    mascararSenha(senhaEl, false);
  }
  $('#view-login').hidden = true;
  $('#view-app').hidden = false;
  fillUserChrome();
  iniciarConexao();
  const canUsers = !!state.usuario?.supervisor;
  const canAlt = can('alteracoes', 'acesso');
  const canEst = can('estoque', 'acesso');
  $('#nav-usuarios').hidden = !canUsers;
  if ($('#nav-usuarios-mobile')) $('#nav-usuarios-mobile').hidden = !canUsers;
  $('#nav-alteracoes').hidden = !canAlt;
  if ($('#nav-alteracoes-mobile')) $('#nav-alteracoes-mobile').hidden = !canAlt;
  if ($('#dash-alteracoes')) $('#dash-alteracoes').hidden = !canAlt;
  $('#nav-estoque').hidden = !canEst;
  if ($('#nav-estoque-mobile')) $('#nav-estoque-mobile').hidden = !canEst;
  if ($('#dash-estoque')) $('#dash-estoque').hidden = !canEst;
  const showImp = noPacote('importacao') && (!!state.usuario?.supervisor || can('importacao', 'acesso'));
  if ($('#nav-importacao')) $('#nav-importacao').hidden = !showImp;
  if ($('#nav-importacao-mobile')) $('#nav-importacao-mobile').hidden = !showImp;
  if ($('#dash-importacao')) $('#dash-importacao').hidden = !showImp;
  const showCompras = !!state.consultarCompras && can('compras', 'acesso');
  if ($('#nav-compras')) $('#nav-compras').hidden = !showCompras;
  if ($('#nav-compras-mobile')) $('#nav-compras-mobile').hidden = !showCompras;
  if ($('#dash-compras')) $('#dash-compras').hidden = !showCompras;
  const showCli = can('clientes', 'acesso');
  if ($('#nav-clientes')) $('#nav-clientes').hidden = !showCli;
  if ($('#nav-clientes-mobile')) $('#nav-clientes-mobile').hidden = !showCli;
  if ($('#dash-clientes')) $('#dash-clientes').hidden = !showCli;
  const showCond = can('condicionais', 'acesso');
  if ($('#nav-condicionais')) $('#nav-condicionais').hidden = !showCond;
  if ($('#nav-condicionais-mobile')) $('#nav-condicionais-mobile').hidden = !showCond;
  const showCentral = !!state.centralOfertas && can('central_ofertas', 'acesso');
  if ($('#nav-central-ofertas')) $('#nav-central-ofertas').hidden = !showCentral;
  if ($('#nav-central-ofertas-mobile')) $('#nav-central-ofertas-mobile').hidden = !showCentral;
  if ($('#dash-central-ofertas')) $('#dash-central-ofertas').hidden = !showCentral;
  mostrarNavServicos();
  mostrarNavFinanceiro();
  // Termo de uso e LGPD do primeiro acesso (só abre se a versão atual ainda não foi aceita).
  window.TermoLgpd?.conferir({ termo: state.termoLic });
  const tabSup = $('#cfg-tab-btn-supervisor');
  if (tabSup) tabSup.hidden = !state.usuario?.supervisor;
  const tabImp = $('#cfg-tab-btn-importacao');
  if (tabImp) tabImp.hidden = false;
  const cfgSrv = $('#btn-config-servidor');
  if (cfgSrv) cfgSrv.hidden = !isNativeApk();
  const cfgMais = $('#btn-config-servidor-mais');
  if (cfgMais) cfgMais.hidden = !isNativeApk();
  const showContador = !!state.alteracaoMassa && (!!state.usuario?.contador || can('massa', 'acesso'));
  if ($('#nav-contador')) $('#nav-contador').hidden = !showContador;
  if ($('#nav-contador-mobile')) $('#nav-contador-mobile').hidden = !showContador;
  const showRel = can('relatorios', 'acesso');
  ['nav-relatorios', 'nav-relatorios-mobile'].forEach((id) => {
    const el = document.getElementById(id);
    if (el) el.hidden = !showRel;
  });
  // Alterações fica dentro de Relatórios: o título aparece se houver qualquer um dos dois.
  if ($('#nav-secao-relatorios')) $('#nav-secao-relatorios').hidden = !(showRel || canAlt);
  const showClassificacao = !!state.classificacaoNcm && can('classificacao_ncm', 'acesso');
  if ($('#nav-classificacao')) $('#nav-classificacao').hidden = !showClassificacao;
  if ($('#nav-classificacao-mobile')) $('#nav-classificacao-mobile').hidden = !showClassificacao;
  if ($('#dash-classificacao')) $('#dash-classificacao').hidden = !showClassificacao;
  if ($('#nav-empresas')) $('#nav-empresas').hidden = true;
  if ($('#nav-empresas-mobile')) $('#nav-empresas-mobile').hidden = true;
  if (window.Dashboard) Dashboard.mostrarMenuDash();
  const guardada = telaGuardada();
  if (guardada?.perfil) state.dashAbertura = { perfil: guardada.perfil, secao: guardada.secao || 'resumo' };
  if (state.usuario?.contador) {
    state.dashAbertura = { perfil: 'CONTADOR_ACESSA', secao: 'resumo' };
    document.querySelectorAll('.nav-btn, #mobile-nav [data-page], #mais-sheet [data-page]').forEach((btn) => {
      const pagina = btn.dataset.page;
      const perfil = btn.dataset.perfil;
      // O contador sempre tem o dashboard dele: o "Início" da lateral não volta (no celular é o botão de casa).
      const inicio = pagina === 'dashboard' && !perfil && btn.id !== 'nav-inicio';
      const dashContador = pagina === 'dashboard' && perfil === 'CONTADOR_ACESSA';
      btn.hidden = !(inicio || dashContador || (pagina === 'contador' && state.alteracaoMassa));
    });
    ['nav-secao-relatorios', 'nav-relatorios', 'nav-relatorios-mobile'].forEach((id) => {
      const el = document.getElementById(id);
      if (el) el.hidden = true;
    });
  }
  const paginaInicial = state.usuario?.contador && guardada?.page !== 'contador'
    ? 'dashboard'
    : (guardada?.page || 'dashboard');
  showPage(paginaInicial);
  // O contador só tem a sessão de /contador e /massa: as rotas do funcionário responderiam 401.
  if (state.usuario?.contador) return;
  loadUnidades();
  carregarPedidoVinculo();
  if (state.usuario?.mtEntradas || acessoPelaInternet()) {
    const troca = $('#trocar-empresa');
    const trocaMobile = $('#trocar-empresa-mobile');
    if (troca) troca.hidden = true;
    if (trocaMobile) trocaMobile.hidden = true;
  } else {
    carregarTrocaEmpresa();
  }
}

function trocarUsuario() {
  window.Clientes?.limparFiltrosVisiveis?.();
  api('/logout', { method: 'POST', body: {} });
  api('/contador/logout', { method: 'POST', body: {} });
  voltarAoLogin();
}

/** Sessão expirou, foi trocada em outra aba ou a senha mudou: volta ao login com o motivo. */
function sessaoEncerrada(motivo) {
  voltarAoLogin();
  if (motivo) {
    $('#login-erro').hidden = false;
    $('#login-erro').textContent = motivo;
  }
}

function telaGuardada() {
  try {
    const dados = JSON.parse(sessionStorage.getItem('ge-tela') || 'null');
    if (!dados || typeof dados.page !== 'string') return null;
    return dados;
  } catch {
    return null;
  }
}

function lembrarTela(page) {
  try {
    sessionStorage.setItem('ge-tela', JSON.stringify({
      page,
      perfil: state.dashAtual?.perfil || state.dashAbertura?.perfil || '',
      secao: state.dashAtual?.secao || state.dashAbertura?.secao || 'resumo',
    }));
  } catch { /* ignore */ }
}

function voltarAoLogin() {
  stopScanner();
  try { sessionStorage.removeItem('ge-tela'); } catch { /* ignore */ }
  state.usuario = null;
  state.selecionado = null;
  state.isNovo = false;
  $('#login-senha').value = '';
  mascararSenha($('#login-senha'), true);
  $('#view-app').hidden = true;
  $('#view-login').hidden = false;
  document.body.classList.remove('sidebar-open');
  const bd = $('#sidebar-backdrop');
  if (bd) bd.hidden = true;
  loadFuncionarios();
}

$('#btn-logout')?.addEventListener('click', trocarUsuario);
$('#btn-trocar-usuario')?.addEventListener('click', trocarUsuario);
$('#btn-trocar-mobile')?.addEventListener('click', () => {
  setMaisOpen(false);
  trocarUsuario();
});
$('#btn-mais-mobile')?.addEventListener('click', () => setMaisOpen(true));
$('#mais-sheet-back')?.addEventListener('click', () => setMaisOpen(false));
$('#mais-sheet')?.querySelectorAll('[data-page]').forEach((btn) => {
  btn.addEventListener('click', async () => {
    setMaisOpen(false);
    if (btn.dataset.fin) window.Financeiro?.definir(btn.dataset.fin);
    if (btn.dataset.perfil) state.dashAbertura = { perfil: btn.dataset.perfil, secao: btn.dataset.secao || 'resumo' };
    if (btn.dataset.relatorio) {
      window.Relatorios?.definir(btn.dataset.relatorio);
      revelarRelatorio();
    }
    await showPage(btn.dataset.page);
  });
});
document.querySelectorAll('[data-alvo]').forEach((btn) => {
  btn.addEventListener('click', () => {
    const box = document.getElementById(btn.dataset.alvo);
    if (!box) return;
    const abrir = box.hidden;
    box.hidden = !abrir;
    btn.setAttribute('aria-expanded', abrir ? 'true' : 'false');
  });
});
function revelarRelatorio() {
  const deServicos = String(window.Relatorios?.atual?.() || '').startsWith('os-');
  const ramos = deServicos
    ? ['nav-ramo-servicos-rel', 'mais-ramo-servicos-rel']
    : ['nav-ramo-produtos', 'nav-ramo-ncms', 'mais-ramo-produtos', 'mais-ramo-ncms'];
  ramos.forEach((id) => {
    const box = document.getElementById(id);
    if (box) box.hidden = false;
  });
  document.querySelectorAll('[data-alvo]').forEach((btn) => {
    const box = document.getElementById(btn.dataset.alvo);
    if (box && !box.hidden) btn.setAttribute('aria-expanded', 'true');
  });
}
$('#btn-config-servidor-mais')?.addEventListener('click', () => {
  setMaisOpen(false);
  $('#btn-config-servidor')?.click();
});

async function trocarServidor() {
  setSidebarOpen(false);
  const confirma = await showConfirm('Deseja realmente trocar de servidor?', { okLabel: 'Trocar', cancelLabel: 'Ficar' });
  if (!confirma) return;
  try {
    if (window.GestorApp && typeof window.GestorApp.changeServer === 'function') {
      window.GestorApp.changeServer();
      return;
    }
  } catch (err) {
    console.warn('changeServer', err);
  }
  const atual = localStorage.getItem('ge-servidor') || window.location.origin;
  const informado = await showPrompt({
    message: 'Endereço do servidor (exemplo: http://192.168.0.10:5078)',
    defaultValue: atual,
  });
  if (!informado) return;
  let url = String(informado).trim();
  if (!/^https?:\/\//i.test(url)) url = `http://${url}`;
  try {
    const destino = new URL(url);
    localStorage.setItem('ge-servidor', destino.origin);
    window.location.href = `${destino.origin}/`;
  } catch {
    const erro = $('#login-erro');
    if (erro) {
      erro.hidden = false;
      erro.textContent = 'Informe um endereço válido, como http://192.168.0.10:5078';
    }
  }
}

(function wireServerConfig() {
  const btn = $('#btn-config-servidor');
  if (btn) {
    btn.hidden = !isNativeApk();
    btn.addEventListener('click', () => { trocarServidor(); });
  }
  $('#login-trocar-servidor')?.addEventListener('click', () => { trocarServidor(); });
})();

function ajustarAlturaTela() {
  if (window.innerWidth > 980) return;
  const h = `${window.innerHeight}px`;
  const app = document.getElementById('app');
  const view = document.getElementById('view-app');
  const main = document.querySelector('#view-app .main');
  if (app) app.style.height = h;
  if (view && !view.hidden) view.style.height = h;
  if (main) {
    main.style.height = h;
    main.style.maxHeight = h;
  }
}
window.addEventListener('resize', ajustarAlturaTela);
window.addEventListener('orientationchange', () => setTimeout(ajustarAlturaTela, 200));
function setSidebarOpen(open) {
  document.body.classList.toggle('sidebar-open', open);
  const bd = $('#sidebar-backdrop');
  if (bd) bd.hidden = !open;
}

$('#btn-menu-mobile')?.addEventListener('click', () => {
  setSidebarOpen(!document.body.classList.contains('sidebar-open'));
});
$('#sidebar-backdrop')?.addEventListener('click', () => setSidebarOpen(false));

$('#cfg-wpp-aviso')?.addEventListener('change', async (e) => {
  const whatsappAviso = e.target.value === 'auto' ? 'auto' : 'perguntar';
  const res = await api('/preferencias/whatsapp-aviso', { method: 'POST', body: { whatsappAviso } });
  if (!res.ok) {
    e.target.value = state.config.whatsappAviso === 'auto' ? 'auto' : 'perguntar';
    return;
  }
  state.config.whatsappAviso = whatsappAviso;
});

$('#cfg-somente-estoque')?.addEventListener('change', async (e) => {
  const somenteComEstoque = e.target.checked ? 1 : 0;
  const res = await api('/preferencias/somente-estoque', { method: 'POST', body: { somenteComEstoque } });
  if (!res.ok) {
    e.target.checked = !e.target.checked;
    return;
  }
  state.config.somenteComEstoque = somenteComEstoque;
});

async function salvarPreferenciaProdutos(origem) {
  const produtosSimilares = $('#cfg-produtos-similares')?.checked ? 1 : 0;
  const considerarQtdOfertas = $('#cfg-qtd-ofertas')?.checked ? 1 : 0;
  const res = await api('/preferencias/produtos', { method: 'POST', body: { produtosSimilares, considerarQtdOfertas } });
  if (!res.ok) {
    if (origem) origem.checked = !origem.checked;
    return;
  }
  state.config.produtosSimilares = produtosSimilares;
  state.config.considerarQtdOfertas = considerarQtdOfertas;
}
$('#cfg-produtos-similares')?.addEventListener('change', (e) => salvarPreferenciaProdutos(e.target));
$('#cfg-qtd-ofertas')?.addEventListener('change', (e) => salvarPreferenciaProdutos(e.target));

$('#cfg-ignorar-cartao')?.addEventListener('change', async (e) => {
  const ignorarReceberCartao = e.target.checked ? 1 : 0;
  const res = await api('/dashboard/opcoes', { method: 'POST', body: { ignorarReceberCartao } });
  if (!res.ok) {
    e.target.checked = !e.target.checked;
    return;
  }
  state.config.ignorarReceberCartao = ignorarReceberCartao;
  window.Dashboard?.limparCacheDash?.();
});

$('#tema-rapido').addEventListener('change', async (e) => {
  const tema = e.target.value;
  await api('/tema', { method: 'POST', body: { tema } });
  state.config.tema = tema;
  applyTheme(tema, state.emitente.logo);
});

$('#ui-scale')?.addEventListener('change', (e) => {
  applyUiScale(e.target.value);
});
$$('#cfg-tabs .tab').forEach((btn) => {
  btn.addEventListener('click', () => setCfgTab(btn.dataset.cfgTab));
});
$('#cfg-wpp-qr')?.addEventListener('click', () => pedirWhatsapp('criar'));
$('#cfg-params-salvar')?.addEventListener('click', () => window.ImportacaoNfe?.saveConfig?.());
async function salvarImportarAutomatico(marcado) {
  const authz = await pedirAutorizacao();
  if (!authz) return false;
  const body = { importarAutomatico: !!marcado };
  if (authz.tipo === 'revenda') body.revendaSenha = authz.senha;
  else body.supervisorSenha = authz.senha;
  const res = await api('/compras/parametro', { method: 'POST', body });
  if (!res?.ok) {
    showMsg(res?.error || 'Não foi possível guardar o parâmetro.');
    return false;
  }
  const chk = $('#cfg-importar-auto');
  const geral = $('#cfg-auto-geral');
  if (chk) chk.checked = !!res.importarAutomatico;
  if (geral) geral.checked = !!res.importarAutomatico;
  showToast('Importação automática guardada.');
  return true;
}

$('#cfg-importar-auto-salvar')?.addEventListener('click', async () => {
  const ok = await salvarImportarAutomatico(!!$('#cfg-importar-auto')?.checked);
  if (!ok) carregarAbaSupervisor();
});
$('#cfg-aniv-salvar')?.addEventListener('click', async () => {
  const aviso = $('#cfg-aniv-aviso');
  const mensagem = $('#cfg-aniv-msg')?.value || '';
  const res = await api('/preferencias/aniversario', { method: 'POST', body: { mensagem } });
  if (!res.ok) {
    if (aviso) aviso.textContent = res.error || 'Não foi possível gravar a mensagem.';
    return;
  }
  state.config.mensagemAniversario = res.mensagemAniversario || mensagem;
  if ($('#cfg-aniv-msg') && res.mensagemAniversario) $('#cfg-aniv-msg').value = res.mensagemAniversario;
  if (aviso) aviso.textContent = 'Mensagem gravada.';
});
$('#btn-empresas-atualizar')?.addEventListener('click', () => loadEmpresas());
initUiScale();

function setNavActive(page) {
  const atual = state.dashAtual;
  const pagina = page === 'gondola' || page === 'ofertas' ? 'estoque' : page;
  $$('.nav-btn').forEach((b) => {
    let on = b.dataset.page === pagina && !b.dataset.relatorio && !b.dataset.fin;
    if (b.dataset.relatorio) on = pagina === 'relatorios' && b.dataset.relatorio === window.Relatorios?.atual?.();
    if (b.dataset.fin) on = pagina === 'financeiro' && b.dataset.fin === window.Financeiro?.atual?.();
    if (page === 'dashboard') {
      if (b.dataset.perfil) {
        on = !!atual && b.dataset.perfil === atual.perfil && (b.dataset.secao || 'resumo') === (atual.secao || 'resumo');
      } else if (b.dataset.page === 'dashboard') {
        on = !atual;
      } else {
        on = false;
      }
    }
    b.classList.toggle('active', on);
  });
  $$('#mobile-nav [data-page]').forEach((b) => b.classList.toggle('active', b.dataset.page === pagina && !atual));
  const mais = $('#btn-mais-mobile');
  if (mais) {
    mais.classList.toggle('active', ['clientes', 'compras', 'condicionais', 'servicos', 'faturamento', 'central-ofertas', 'alteracoes', 'relatorios', 'usuarios', 'preferencias', 'financeiro', 'comissoes', 'rank', 'venda-rapida'].includes(page));
  }
}

$$('.nav-btn').forEach((btn) => {
  btn.addEventListener('click', async () => {
    document.body.classList.remove('sidebar-open');
    if (btn.dataset.fin) window.Financeiro?.definir(btn.dataset.fin);
    if (btn.dataset.relatorio) {
      window.Relatorios?.definir(btn.dataset.relatorio);
      revelarRelatorio();
    }
    if (btn.dataset.perfil) state.dashAbertura = { perfil: btn.dataset.perfil, secao: btn.dataset.secao || 'resumo' };
    else if (btn.dataset.page === 'dashboard') {
      if (state.usuario?.contador) state.dashAbertura = { perfil: 'CONTADOR_ACESSA', secao: 'resumo' };
      else state.dashInicio = true;
    }
    await showPage(btn.dataset.page);
  });
});
$$('#mobile-nav [data-page]').forEach((btn) => {
  btn.addEventListener('click', async () => showPage(btn.dataset.page));
});
/** Texto de apoio de cada atalho do Início (o nome e o ícone vêm do próprio menu). */
const ATALHO_DESCRICAO = {
  estoque: 'Consultar e editar produtos',
  importacao: 'Conferir e cadastrar notas de compra',
  compras: 'Notas emitidas para a loja na SEFAZ',
  clientes: 'Consulta e cadastro de clientes',
  'central-ofertas': 'Etiquetas, gôndola e ofertas',
  condicionais: 'Mercadoria que saiu para o cliente provar',
  servicos: 'Ordens de serviço',
  alteracoes: 'Relatório de saldos editados',
  contador: 'Alteração em massa de produtos',
  classificacao: 'Classificação tributária por NCM',
  usuarios: 'Usuários do painel e permissões',
  preferencias: 'Configurações do painel',
  empresas: 'Trocar de empresa',
};

/**
 * Início (só para quem não tem dashboard liberado): um atalho para cada item do menu que o
 * usuário enxerga. Assim a grade segue sempre as permissões, sem lista própria para manter.
 */
function montarAtalhosInicio() {
  const box = $('#dash-atalhos');
  if (!box) return;
  const vistos = new Set();
  const cards = [];
  $$('.side-nav .nav-btn[data-page]').forEach((btn) => {
    const pagina = btn.dataset.page;
    if (pagina === 'dashboard' || btn.dataset.relatorio || vistos.has(pagina)) return;
    if (btn.hidden || btn.closest('[hidden]')) return;
    vistos.add(pagina);
    const ico = btn.querySelector('svg')?.outerHTML || '';
    const nome = [...btn.childNodes].filter((n) => n.nodeType === 3).map((n) => n.textContent).join(' ').trim();
    cards.push(`
      <button type="button" class="dash-card" data-atalho="${escapeAttr(pagina)}">
        <span class="dash-ico" aria-hidden="true">${ico}</span>
        <strong>${escapeHtml(nome)}</strong>
        <span>${escapeHtml(ATALHO_DESCRICAO[pagina] || '')}</span>
      </button>`);
  });
  box.innerHTML = cards.join('') || '<p class="hint">Nenhum módulo liberado para este usuário. Fale com o supervisor.</p>';
  $$('[data-atalho]', box).forEach((b) => b.addEventListener('click', () => showPage(b.dataset.atalho)));
}

$('#dash-estoque')?.addEventListener('click', () => showPage('estoque'));
$('#dash-importacao')?.addEventListener('click', () => showPage('importacao'));
$('#dash-clientes')?.addEventListener('click', () => showPage('clientes'));
$('#dash-compras')?.addEventListener('click', () => showPage('compras'));
$('#dash-alteracoes')?.addEventListener('click', () => showPage('alteracoes'));
$('#dash-classificacao')?.addEventListener('click', () => showPage('classificacao'));
$('#dash-central-ofertas')?.addEventListener('click', () => showPage('central-ofertas'));

function scrollAppTop() {
  window.scrollTo(0, 0);
  document.documentElement.scrollTop = 0;
  document.body.scrollTop = 0;
  const main = document.querySelector('.main');
  if (main) main.scrollTop = 0;
  $$('.page').forEach((p) => { p.scrollTop = 0; });
  const list = $('#estoque-lista');
  if (list) list.scrollTop = 0;
  const detail = $('#estoque-detalhe');
  if (detail) detail.scrollTop = 0;
  const alt = $('#alteracoes-lista');
  if (alt) alt.scrollTop = 0;
}

async function showPage(page) {
  const pageImp = $('#page-importacao');
  const saindoImportacao = pageImp && !pageImp.hidden && page !== 'importacao';
  if (saindoImportacao && window.ImportacaoNfe?.isDirtyConferencia?.()) {
    const ok = await showConfirm(
      'A conferência da NF-e está aberta. Sair sem salvar? Alterações deste item que ainda não foram gravadas serão perdidas. A nota permanece em “Em conferência”.',
      { okLabel: 'Sair', cancelLabel: 'Continuar na NF-e' }
    );
    if (!ok) return;
  }

  if (page === 'alteracoes' && !can('alteracoes', 'acesso')) {
    showMsg('Sem permissão para o relatório de alterações.');
    page = 'dashboard';
  }
  if (page === 'estoque' && !can('estoque', 'acesso')) {
    showMsg('Sem permissão de estoque.');
    page = 'dashboard';
  }
  if ((page === 'gondola' || page === 'ofertas') && !can('estoque', 'acesso')) {
    showMsg('Sem permissão de estoque.');
    page = 'dashboard';
  }
  if (page === 'importacao' && !(state.usuario?.supervisor || can('importacao', 'acesso'))) {
    showMsg('Sem permissão para notas de entrada.');
    page = 'dashboard';
  }
  if (page === 'compras' && !(state.consultarCompras && can('compras', 'acesso'))) {
    showMsg('Sem permissão para consultar compras.');
    page = 'dashboard';
  }
  if (page === 'clientes' && !can('clientes', 'acesso')) {
    showMsg('Sem permissão para clientes.');
    page = 'dashboard';
  }
  if (page === 'condicionais' && !can('condicionais', 'acesso')) {
    showMsg('Sem permissão para condicionais.');
    page = 'dashboard';
  }
  if (page === 'central-ofertas' && !(state.centralOfertas && can('central_ofertas', 'acesso'))) {
    showMsg('Sem permissão para a Central de Ofertas.');
    page = 'dashboard';
  }
  if (page === 'servicos' && !podeServicos()) {
    showMsg(state.servicos ? 'Sem permissão para Serviços.' : 'O módulo de Serviços não está liberado para esta loja.');
    page = 'dashboard';
  }
  if (page === 'faturamento' && !podeServicos()) {
    showMsg(state.servicos ? 'Sem permissão para Faturamento.' : 'O módulo de Serviços não está liberado para esta loja.');
    page = 'dashboard';
  }
  if (page === 'venda-rapida' && !podeVendaRapida()) {
    showMsg('Sem permissão para a venda rápida.');
    page = 'dashboard';
  }
  if (page === 'financeiro' && !podeFinanceiro()) {
    showMsg('Sem permissão para o Financeiro.');
    page = 'dashboard';
  }
  if (page === 'comissoes' && !(can('relatorios', 'acesso') && !state.usuario?.contador)) {
    showMsg('Sem permissão para relatórios.');
    page = 'dashboard';
  }
  // O Rank de Vendedores virou aba do Dashboard.
  if (page === 'rank') page = 'dashboard';
  window.Financeiro?.pararRank?.();
  if (page === 'empresas') page = 'dashboard';
  if (page === 'usuarios' && !state.usuario?.supervisor) {
    showMsg('Só o supervisor cadastra os usuários do painel.');
    page = 'dashboard';
  }
  if (page === 'contador' && !(state.alteracaoMassa && (state.usuario?.contador || can('massa', 'acesso')))) {
    showMsg('Sem permissão para alteração em massa.');
    page = 'dashboard';
  }
  if (page === 'relatorios' && String(window.Relatorios?.atual?.() || '').startsWith('os-') && !podeServicos()) {
    window.Relatorios?.definir('ncm-branco');
    showMsg('O módulo de Serviços não está liberado para este usuário.');
    page = 'dashboard';
  }
  if (page === 'relatorios' && !can('relatorios', 'acesso')) {
    showMsg('Sem permissão para relatórios.');
    page = 'dashboard';
  }
  if (page === 'classificacao' && !(state.classificacaoNcm && can('classificacao_ncm', 'acesso'))) {
    showMsg('Sem permissão para classificação por NCM.');
    page = 'dashboard';
  }
  if (state.usuario?.contador && page !== 'contador' && page !== 'dashboard') page = 'dashboard';

  if (page === 'dashboard' && state.dashInicio) {
    state.dashInicio = false;
    state.dashAtual = null;
    state.dashAbertura = null;
  } else if (page === 'dashboard' && window.Dashboard?.dashPerfis().length) {
    const lista = Dashboard.dashPerfis();
    const pedido = state.dashAbertura;
    const alvo = pedido && lista.includes(pedido.perfil)
      ? pedido
      : (state.dashAtual && lista.includes(state.dashAtual.perfil) ? state.dashAtual : { perfil: lista[0], secao: 'resumo' });
    state.dashAtual = { perfil: alvo.perfil, secao: alvo.secao || 'resumo' };
    state.dashAbertura = alvo;
  } else if (page === 'dashboard') {
    state.dashAtual = null;
    state.dashAbertura = null;
  }

  const saiaCompras = $('#page-compras') && !$('#page-compras').hidden && page !== 'compras';
  if (saiaCompras) window.Compras?.onPageLeave?.();
  const saiaOfertas = $('#page-central-ofertas') && !$('#page-central-ofertas').hidden && page !== 'central-ofertas';
  if (saiaOfertas) window.CentralOfertas?.onPageLeave?.();

  lembrarTela(page);
  setNavActive(page);
  if ($('#page-dashboard')) $('#page-dashboard').hidden = page !== 'dashboard';
  $('#page-estoque').hidden = page !== 'estoque';
  if ($('#page-importacao')) $('#page-importacao').hidden = page !== 'importacao';
  if ($('#page-compras')) $('#page-compras').hidden = page !== 'compras';
  if ($('#page-clientes')) $('#page-clientes').hidden = page !== 'clientes';
  if ($('#page-condicionais')) $('#page-condicionais').hidden = page !== 'condicionais';
  if ($('#page-servicos')) $('#page-servicos').hidden = page !== 'servicos';
  if ($('#page-faturamento')) $('#page-faturamento').hidden = page !== 'faturamento';
  if ($('#page-financeiro')) $('#page-financeiro').hidden = page !== 'financeiro';
  if ($('#page-comissoes')) $('#page-comissoes').hidden = page !== 'comissoes';
  if ($('#page-venda-rapida')) $('#page-venda-rapida').hidden = page !== 'venda-rapida';
  if ($('#page-rank')) $('#page-rank').hidden = page !== 'rank';
  if ($('#page-central-ofertas')) $('#page-central-ofertas').hidden = page !== 'central-ofertas';
  if ($('#page-alteracoes')) $('#page-alteracoes').hidden = page !== 'alteracoes';
  $('#page-usuarios').hidden = page !== 'usuarios';
  if ($('#page-contador')) $('#page-contador').hidden = page !== 'contador';
  if ($('#page-classificacao')) $('#page-classificacao').hidden = page !== 'classificacao';
  if ($('#page-relatorios')) $('#page-relatorios').hidden = page !== 'relatorios';
  if ($('#page-preferencias')) $('#page-preferencias').hidden = page !== 'preferencias';
  if ($('#page-empresas')) $('#page-empresas').hidden = page !== 'empresas';
  if ($('#page-gondola')) $('#page-gondola').hidden = page !== 'gondola';
  if ($('#page-ofertas')) $('#page-ofertas').hidden = page !== 'ofertas';
  const estActions = $('#topbar-estoque-actions');
  if (estActions) estActions.hidden = page !== 'estoque';

  if (page === 'dashboard') {
    if (state.dashAtual && window.Dashboard) {
      Dashboard.abrirDash(state.dashAtual);
      state.dashAbertura = null;
    } else {
      if (window.Dashboard) Dashboard.mostrarAtalhos(true);
      montarAtalhosInicio();
      $('#page-title').textContent = 'Início';
      $('#page-sub').textContent = 'Escolha um módulo';
    }
  } else if (page === 'contador') {
    $('#page-title').textContent = 'Alteração em massa';
    $('#page-sub').textContent = state.usuario?.contador
      ? 'Só a tributação de saída dos produtos desta loja'
      : 'Regra: se a condição for verdadeira, o campo preenchido muda';
    window.Contador?.onPageEnter();
  } else if (page === 'classificacao') {
    $('#page-title').textContent = 'Classificação por NCM';
    $('#page-sub').textContent = 'cClassTrib da NF-e e da NFC-e a partir do NCM do estoque';
    window.ClassificacaoNcm?.onPageEnter();
  } else if (page === 'relatorios') {
    $('#page-title').textContent = window.Relatorios?.titulo?.() || 'Relatórios';
    $('#page-sub').textContent = String(window.Relatorios?.atual?.() || '').startsWith('os-') ? 'Relatórios · Serviços' : 'Produtos · NCMs';
    window.Relatorios?.onPageEnter();
  } else if (page === 'usuarios') {
    $('#page-title').textContent = 'Usuários';
    $('#page-sub').textContent = 'Permissões por módulo';
    loadUsuarios();
  } else if (page === 'preferencias') {
    $('#page-title').textContent = 'Configurações';
    setCfgTab(state.cfgTab || 'tema');
  } else if (page === 'empresas') {
    $('#page-title').textContent = 'Empresas';
    $('#page-sub').textContent = 'Troca de empresa do usuário MT Entradas';
    loadEmpresas();
  } else if (page === 'alteracoes') {
    $('#page-title').textContent = 'Alterações';
    $('#page-sub').textContent = 'Histórico de saldos editados no painel';
    const escopoWrap = $('#alt-escopo-wrap');
    if (escopoWrap) escopoWrap.hidden = !state.usuario?.supervisor;
    loadAlteracoes();
  } else if (page === 'estoque') {
    showEstoqueLista();
    buscarEstoque(state.buscaAplicada, { keepHistory: true });
  } else if (page === 'importacao') {
    window.ImportacaoNfe?.onPageEnter();
  } else if (page === 'compras') {
    window.Compras?.onPageEnter();
  } else if (page === 'clientes') {
    $('#page-title').textContent = 'Clientes';
    $('#page-sub').textContent = 'Consulta e cadastro';
    window.Clientes?.onPageEnter();
  } else if (page === 'condicionais') {
    $('#page-title').textContent = 'Condicionais';
    $('#page-sub').textContent = 'Peças reservadas para o cliente';
    window.Condicionais?.onPageEnter();
  } else if (page === 'servicos') {
    $('#page-title').textContent = 'Serviços';
    $('#page-sub').textContent = state.servicosPerfil?.nome ? `Ordens de serviço · ${state.servicosPerfil.nome}` : 'Ordens de serviço';
    window.Servicos?.onPageEnter();
  } else if (page === 'faturamento') {
    $('#page-title').textContent = 'Faturamento';
    $('#page-sub').textContent = 'NFS-e';
    window.Faturamento?.onPageEnter();
  } else if (page === 'financeiro') {
    window.Financeiro?.onPageEnter();
  } else if (page === 'venda-rapida') {
    $('#page-title').textContent = 'Venda rápida';
    $('#page-sub').textContent = 'Venda gerencial sem abrir O.S';
    window.VendaRapida?.onPageEnter();
  } else if (page === 'comissoes') {
    window.Financeiro?.onComissoes();
  } else if (page === 'central-ofertas') {
    $('#page-title').textContent = 'Central de Ofertas';
    $('#page-sub').textContent = 'Configurações e produtos da loja';
    window.CentralOfertas?.onPageEnter();
  } else if (page === 'gondola') {
    $('#page-title').textContent = 'Gôndola';
    $('#page-sub').textContent = 'Etiquetas de preço';
    window.Gondola?.onGondola();
  } else if (page === 'ofertas') {
    $('#page-title').textContent = 'Ofertas';
    $('#page-sub').textContent = 'Preço promocional por período e dia da semana';
    window.Gondola?.onOfertas();
  }
  scrollAppTop();
}

function showEstoqueLista() {
  state.selecionado = null;
  state.isNovo = false;
  state.scanTarget = 'search';
  $('#page-estoque')?.classList.remove('has-ficha');
  $('#estoque-lista-view').hidden = false;
  $('#estoque-edit-view').hidden = true;
  $('#page-title').textContent = 'Estoque';
  $('#page-sub').textContent = '';
  renderEstoqueLista();
  scrollAppTop();
}

function showEstoqueEdicao() {
  const page = $('#page-estoque');
  page?.classList.add('has-ficha');
  $('#estoque-edit-view').hidden = false;
  if (isDesktopLayout()) {
    $('#estoque-lista-view').hidden = false;
    $('#page-title').textContent = 'Estoque';
    $('#page-sub').textContent = '';
    renderEstoqueLista();
  } else {
    $('#estoque-lista-view').hidden = true;
    $('#page-title').textContent = state.isNovo ? 'Novo produto' : (state.selecionado?.descricao || 'Produto');
    $('#page-sub').textContent = '';
  }
  scrollAppTop();
}

$('#btn-buscar-estoque').addEventListener('click', () => {
  buscarEstoque($('#estoque-busca').value);
});
$('#btn-icon-buscar')?.addEventListener('click', () => {
  buscarEstoque($('#estoque-busca').value);
});
$('#estoque-status-filtro')?.addEventListener('change', (e) => {
  state.estoqueStatus = String(e.target.value || 'A').toUpperCase();
  loadEstoque();
});
$$('#estoque-status-seg .seg-btn').forEach((btn) => {
  btn.addEventListener('click', () => {
    $$('#estoque-status-seg .seg-btn').forEach((b) => b.classList.toggle('active', b === btn));
    const status = String(btn.dataset.status || 'A');
    const sel = $('#estoque-status-filtro');
    if (sel) sel.value = status;
    state.estoqueStatus = status;
    loadEstoque();
  });
});
$('#estoque-grupo-filtro')?.addEventListener('change', () => renderEstoqueLista());
let timerFiltroEstoque = null;
function agendarFiltroEstoque() {
  const ate = $('#estoque-filtro-valor2');
  if (ate) ate.hidden = ($('#estoque-filtro-op')?.value || '') !== 'between';
  clearTimeout(timerFiltroEstoque);
  timerFiltroEstoque = setTimeout(() => loadEstoque(), 250);
}
$('#estoque-filtro-campo')?.addEventListener('change', agendarFiltroEstoque);
$('#estoque-filtro-op')?.addEventListener('change', agendarFiltroEstoque);
$('#estoque-filtro-valor')?.addEventListener('input', agendarFiltroEstoque);
$('#estoque-filtro-valor2')?.addEventListener('input', agendarFiltroEstoque);
$('#btn-filtro-condicional')?.addEventListener('click', () => {
  state.filtroCondicional = !state.filtroCondicional;
  $('#btn-filtro-condicional').classList.toggle('primary', state.filtroCondicional);
  loadEstoque();
});
$('#btn-filtro-minimo')?.addEventListener('click', () => {
  state.filtroMinimo = !state.filtroMinimo;
  $('#btn-filtro-minimo').classList.toggle('primary', state.filtroMinimo);
  $('#btn-filtro-minimo').setAttribute('aria-pressed', String(state.filtroMinimo));
  loadEstoque();
});
$('#btn-mais-filtros')?.addEventListener('click', () => {
  const linha = $('.estoque-filtro-cond');
  if (!linha) return;
  linha.classList.toggle('is-aberto');
  $('#btn-mais-filtros').setAttribute('aria-expanded', String(linha.classList.contains('is-aberto')));
});
$('#btn-exportar-estoque')?.addEventListener('click', () => exportarEstoqueCsv());

function exportarEstoqueCsv() {
  const list = estoqueFiltrado();
  const cols = ['codigo', 'produto', 'grupo', 'estoque', 'unidade', 'venda', ...(podeVerCusto() ? ['custo'] : [])];
  const lines = [cols.join(';')];
  for (const it of list) {
    const row = [
      it.id_estoque ?? it.id_identificador,
      `"${String(it.descricao || '').replace(/"/g, '""')}"`,
      `"${String(it.grupo || '').replace(/"/g, '""')}"`,
      String(it.qtd_atual ?? 0).replace('.', ','),
      it.uni_medida || 'UN',
      String(it.prc_venda ?? 0).replace('.', ','),
    ];
    if (podeVerCusto()) row.push(String(it.prc_custo ?? 0).replace('.', ','));
    lines.push(row.join(';'));
  }
  const blob = new Blob([`\uFEFF${lines.join('\n')}`], { type: 'text/csv;charset=utf-8' });
  if (window.ExportarTabela?.salvarArquivo) {
    window.ExportarTabela.salvarArquivo(blob, 'estoque.csv').then((ok) => {
      if (!ok) showMsg('Atualize o aplicativo para salvar arquivos pelo celular.');
    });
    return;
  }
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = 'estoque.csv';
  a.click();
  URL.revokeObjectURL(a.href);
}
$('#estoque-busca').addEventListener('keydown', (e) => {
  if (e.key === 'Enter' || e.key === 'Search') {
    e.preventDefault();
    buscarEstoque($('#estoque-busca').value);
    $('#estoque-busca').blur();
  }
});
$('#estoque-busca').addEventListener('search', (e) => {
  e.preventDefault();
  buscarEstoque($('#estoque-busca').value);
  $('#estoque-busca').blur();
});
$('#estoque-busca').addEventListener('input', syncLimparBuscaBtn);
$('#btn-limpar-busca')?.addEventListener('click', () => {
  const anterior = state.buscaAnterior;
  state.buscaAnterior = '';
  buscarEstoque(anterior, { fromClear: true });
  $('#estoque-busca')?.focus();
});

function syncLimparBuscaBtn() {
  const btn = $('#btn-limpar-busca');
  if (!btn) return;
  const hasText = !!String($('#estoque-busca')?.value || '').trim();
  const hasPrev = state.buscaAnterior !== '' || state.buscaAplicada !== '';
  btn.hidden = !(hasText || hasPrev);
}

function buscarEstoque(q, opts = {}) {
  const next = String(q || '').trim();
  if (!opts.keepHistory && !opts.fromClear && next !== state.buscaAplicada) {
    state.buscaAnterior = state.buscaAplicada;
  }
  state.buscaAplicada = next;
  state.buscaBarras = !!opts.barras || (next.length > 5 && /^\d+$/.test(next));
  if ($('#estoque-busca')) $('#estoque-busca').value = next;
  syncLimparBuscaBtn();
  return loadEstoque();
}

function queryFiltroEstoque() {
  const campo = $('#estoque-filtro-campo')?.value || '';
  const op = $('#estoque-filtro-op')?.value || 'gt';
  const valor = String($('#estoque-filtro-valor')?.value || '').trim();
  const valor2 = String($('#estoque-filtro-valor2')?.value || '').trim();
  if (!campo || !valor) return '';
  if (op === 'between' && !valor2) return '';
  const qs = new URLSearchParams({ campo, op, valor });
  if (op === 'between') qs.set('valor2', valor2);
  return `&${qs.toString()}`;
}

async function loadEstoque() {
  const q = state.buscaAplicada || $('#estoque-busca').value.trim();
  const status = state.estoqueStatus || 'A';
  const barras = state.buscaBarras && String(q).length > 5 ? '&barras=1' : '';
  const cond = `${state.filtroCondicional ? '&condicional=1' : ''}${state.filtroMinimo ? '&minimo=1' : ''}`;
  const res = await api(`/estoque?q=${encodeURIComponent(q)}&status=${encodeURIComponent(status)}${barras}${cond}${queryFiltroEstoque()}`);
  state.estoqueLista = res.itens || [];
  renderEstoqueLista();
}

function estoqueFiltrado() {
  const grupo = String($('#estoque-grupo-filtro')?.value || '');
  let list = state.estoqueLista || [];
  if (grupo) list = list.filter((it) => String(it.grupo || '') === grupo);
  const campo = $('#estoque-filtro-campo')?.value || '';
  const op = $('#estoque-filtro-op')?.value || 'gt';
  const ate = $('#estoque-filtro-valor2');
  if (ate) ate.hidden = op !== 'between';
  const lerNum = (el) => {
    const bruto = String(el?.value || '').trim().replace(/\./g, '').replace(',', '.');
    if (bruto === '') return null;
    const n = Number(bruto);
    return Number.isFinite(n) ? n : null;
  };
  const n = lerNum($('#estoque-filtro-valor'));
  const n2 = lerNum($('#estoque-filtro-valor2'));
  if (!campo || n == null) return list;
  if (op === 'between' && n2 == null) return list;
  return list.filter((it) => {
    const v = campo === 'quantidade' ? Number(it.qtd_atual || 0)
      : campo === 'preco' ? Number(it.prc_venda || 0)
        : campo === 'codigo' ? Number(it.id_estoque || 0)
          : Number(it.id_identificador || 0);
    if (op === 'between') return v >= Math.min(n, n2) && v <= Math.max(n, n2);
    if (op === 'lt') return v < n;
    if (op === 'eq') return Math.abs(v - n) < 0.0001;
    return v > n;
  });
}

function syncGrupoFiltro() {
  const sel = $('#estoque-grupo-filtro');
  if (!sel) return;
  const cur = sel.value;
  const grupos = [...new Set((state.estoqueLista || []).map((it) => String(it.grupo || '').trim()).filter(Boolean))].sort((a, b) => a.localeCompare(b, 'pt-BR'));
  sel.innerHTML = `<option value="">Grupo</option>${grupos.map((g) => `<option value="${escapeAttr(g)}" ${g === cur ? 'selected' : ''}>${escapeHtml(g)}</option>`).join('')}`;
}

function qtdClass(qtd, minimo) {
  const n = Number(qtd || 0);
  if (n <= 0) return 'is-neg';
  if (Number(minimo) > 0 && n < Number(minimo)) return 'is-low';
  if (!(Number(minimo) > 0) && n <= 5) return 'is-low';
  return '';
}

function codigoEstoque(it) {
  const cod = String(it.id_estoque ?? '').padStart(6, '0');
  const ident = it.id_identificador == null ? '' : String(it.id_identificador);
  return `<div class="prod-cod"><strong>${escapeHtml(ident)}</strong><span>${escapeHtml(cod)}</span></div>`;
}

function botaoCondicional(it) {
  if (!(Number(it.qtd_reserv) > 0)) return '';
  return `<button type="button" class="est-tag est-tag-roxo" data-cond-prod="${it.id_identificador}">Em condicional (${fmtNum(it.qtd_reserv)})</button>`;
}

/** Etiquetas com os filtros em uso na lista do estoque; cada uma tira o seu filtro. */
function renderFiltrosAtivos() {
  const box = $('#estoque-filtros-ativos');
  if (!box) return;
  const itens = [];
  const busca = String(state.buscaAplicada || '').trim();
  if (busca) itens.push(['busca', `Busca: “${busca}”`]);
  const status = state.estoqueStatus || 'A';
  if (status !== 'A') itens.push(['status', status === 'I' ? 'Somente inativos' : 'Ativos e inativos']);
  const grupoSel = $('#estoque-grupo-filtro');
  if (grupoSel?.value) itens.push(['grupo', `Grupo: ${grupoSel.selectedOptions[0]?.textContent || grupoSel.value}`]);
  if (state.filtroCondicional) itens.push(['condicional', 'Em condicional']);
  if (state.filtroMinimo) itens.push(['minimo', 'Abaixo do mínimo']);
  const campoSel = $('#estoque-filtro-campo');
  const valor = String($('#estoque-filtro-valor')?.value || '').trim();
  if (campoSel?.value && valor) {
    const op = $('#estoque-filtro-op')?.value || 'gt';
    const valor2 = String($('#estoque-filtro-valor2')?.value || '').trim();
    const nomeOp = { gt: 'maior que', lt: 'menor que', eq: 'igual a', between: 'entre' }[op] || op;
    const campo = campoSel.selectedOptions[0]?.textContent || campoSel.value;
    if (op !== 'between' || valor2) itens.push(['campo', `${campo} ${nomeOp} ${valor}${op === 'between' ? ` e ${valor2}` : ''}`]);
  }
  box.hidden = !itens.length;
  if (!itens.length) {
    box.innerHTML = '';
    return;
  }
  box.innerHTML = `<span class="est-filtros-rot">Filtros:</span>${itens.map(([k, txt]) => `
    <span class="est-filtro-chip">${escapeHtml(txt)}<button type="button" data-tirar-filtro="${k}" title="Tirar este filtro" aria-label="Tirar filtro ${escapeAttr(txt)}">×</button></span>`).join('')}
    ${itens.length > 1 ? '<button type="button" class="est-filtros-limpar" data-tirar-filtro="todos">Limpar filtros</button>' : ''}`;
  $$('[data-tirar-filtro]', box).forEach((b) => b.addEventListener('click', () => tirarFiltroEstoque(b.dataset.tirarFiltro)));
}

function tirarFiltroEstoque(qual) {
  const todos = qual === 'todos';
  let recarregar = false;
  if (todos || qual === 'busca') {
    state.buscaAnterior = '';
    state.buscaAplicada = '';
    if ($('#estoque-busca')) $('#estoque-busca').value = '';
    syncLimparBuscaBtn();
    recarregar = true;
  }
  if (todos || qual === 'status') {
    state.estoqueStatus = 'A';
    $$('#estoque-status-seg .seg-btn').forEach((b) => b.classList.toggle('active', b.dataset.status === 'A'));
    if ($('#estoque-status-filtro')) $('#estoque-status-filtro').value = 'A';
    recarregar = true;
  }
  if ((todos || qual === 'grupo') && $('#estoque-grupo-filtro')) $('#estoque-grupo-filtro').value = '';
  if (todos || qual === 'condicional') {
    if (state.filtroCondicional) recarregar = true;
    state.filtroCondicional = false;
    $('#btn-filtro-condicional')?.classList.remove('primary');
  }
  if (todos || qual === 'minimo') {
    if (state.filtroMinimo) recarregar = true;
    state.filtroMinimo = false;
    $('#btn-filtro-minimo')?.classList.remove('primary');
    $('#btn-filtro-minimo')?.setAttribute('aria-pressed', 'false');
  }
  if (todos || qual === 'campo') {
    if ($('#estoque-filtro-campo')) $('#estoque-filtro-campo').value = '';
    if ($('#estoque-filtro-valor')) $('#estoque-filtro-valor').value = '';
    if ($('#estoque-filtro-valor2')) $('#estoque-filtro-valor2').value = '';
    recarregar = true;
  }
  if (recarregar) loadEstoque();
  else renderEstoqueLista();
}

function renderEstoqueLista() {
  renderFiltrosAtivos();
  const box = $('#estoque-lista');
  if (!box) return;
  const list = estoqueFiltrado();
  const total = (state.estoqueLista || []).length;
  const foot = $('#estoque-foot');
  const sub = $('#page-sub');
  const pageEst = $('#page-estoque');
  if (sub && pageEst && !pageEst.hidden && (isDesktopLayout() || !pageEst.classList.contains('has-ficha'))) {
    sub.textContent = total ? `${total} produto${total === 1 ? '' : 's'}` : '';
  }
  if (foot) {
    foot.innerHTML = list.length
      ? `<span>Mostrando ${list.length} de ${total}</span><span>Ordenado por cadastro mais recente</span>`
      : '';
  }
  syncGrupoFiltro();

  if (!list.length) {
    box.innerHTML = '<p class="empty">Nenhum produto encontrado</p>';
    return;
  }

  const selectedId = state.selecionado?.id_identificador;
  const rows = list.map((it) => {
    const qtd = Number(it.qtd_atual || 0);
    const cls = qtdClass(qtd, it.qtd_minim);
    const active = `${Number(selectedId) === Number(it.id_identificador) ? 'is-active' : ''}${it.foco ? ' is-foco' : ''}`;
    const inativo = String(it.status || 'A').toUpperCase() === 'I';
    const uni = escapeHtml(it.uni_medida || 'UN');
    const barras = it.cod_barras || it.referencia || '';
    return { it, qtd, cls, active, inativo, uni, barras };
  });

  const table = `
    <div class="est-table-wrap">
      <table class="est-table">
        <thead>
          <tr>
            <th>Código</th>
            <th>Produto</th>
            <th>Grupo</th>
            <th>Estoque</th>
            <th>Venda</th>
            ${podeVerCusto() ? '<th>Custo</th>' : ''}
          </tr>
        </thead>
        <tbody>
          ${rows.map((row, i) => {
            const { it, qtd, cls, active, uni, barras } = row;
            const sep = it.similar && !rows[i - 1]?.it.similar
              ? `<tr class="est-grade"><td colspan="${podeVerCusto() ? 6 : 5}">Produtos Similares / Mesma Grade</td></tr>`
              : '';
            return `${sep}<tr class="${active}" data-id="${it.id_identificador}">
              <td>${codigoEstoque(it)}</td>
              <td>
                <div class="prod-name">${escapeHtml(it.descricao_exibicao || it.descricao)}</div>
                ${barras ? `<div class="prod-sub">${escapeHtml(barras)}</div>` : ''}
                ${botaoCondicional(it)}
              </td>
              <td>${escapeHtml(it.grupo || '—')}</td>
              <td class="est-qtd ${cls}">${fmtNum(qtd)} ${uni}</td>
              <td>${fmtMoney(it.prc_venda)}</td>
              ${podeVerCusto() ? `<td>${fmtMoney(it.prc_custo)}</td>` : ''}
            </tr>`;
          }).join('')}
        </tbody>
      </table>
    </div>`;

  const cards = `
    <div class="est-cards">
      ${rows.map((row, i) => {
        const { it, qtd, cls, active, uni, barras } = row;
        const sep = it.similar && !rows[i - 1]?.it.similar
          ? `<p class="est-grade">Produtos Similares / Mesma Grade</p>`
          : '';
        const etiquetas = [
          qtd <= 0 ? '<span class="est-tag est-tag-vermelho">Sem estoque</span>'
            : (Number(it.qtd_minim) > 0 && qtd < Number(it.qtd_minim) ? '<span class="est-tag est-tag-laranja">Abaixo do mínimo</span>' : ''),
          row.inativo ? '<span class="est-tag">Inativo</span>' : '',
        ].join('');
        return `${sep}<div class="est-card ${active}" data-id="${it.id_identificador}">
          <div class="est-card-ico" aria-hidden="true">
            <svg viewBox="0 0 24 24"><path d="M3 8.5 12 4l9 4.5v11L12 20 3 15.5z" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linejoin="round"/><path d="M3 8.5 12 13l9-4.5M12 13v7" fill="none" stroke="currentColor" stroke-width="1.75"/></svg>
          </div>
          <div class="est-card-txt">
            <strong>${escapeHtml(it.descricao_exibicao || it.descricao)}</strong>
            <div class="prod-sub">${escapeHtml(String(it.id_identificador ?? ''))}${barras ? ` · ${escapeHtml(barras)}` : ''}${it.prc_venda != null ? ` · ${fmtMoney(it.prc_venda)}` : ''}</div>
            ${botaoCondicional(it)}
          </div>
          <div class="est-card-fim">
            <span class="est-qtd ${cls}">${fmtNum(qtd)} ${uni}</span>
            ${etiquetas}
          </div>
        </div>`;
      }).join('')}
    </div>`;

  box.innerHTML = table + cards;
  box.querySelectorAll('[data-cond-prod]').forEach((btn) => {
    btn.addEventListener('click', (ev) => {
      ev.stopPropagation();
      window.Condicionais?.abrirDoProduto(Number(btn.dataset.condProd));
    });
  });
  box.querySelectorAll('[data-id]').forEach((row) => {
    row.addEventListener('click', () => openProduto(Number(row.dataset.id)));
  });
  box.querySelector('.is-foco')?.scrollIntoView({ block: 'nearest' });
}

async function openProduto(idIdentificador) {
  const [det, grupos, niveis] = await Promise.all([
    api(`/estoque/${idIdentificador}`),
    api('/grupos'),
    api('/niveis'),
  ]);
  if (!det.ok) {
    showMsg(det.error || 'Erro ao abrir produto');
    return;
  }
  if (!state.unidades.length) await loadUnidades();
  state.isNovo = false;
  state.selecionado = det.item;
  state.grupos = grupos.grupos || [];
  state.niveis = niveis;
  $('#edit-produto-nome').textContent = det.item.descricao || 'Produto';
  $('#edit-produto-meta').textContent = `#${det.item.id_estoque} · ID ${det.item.id_identificador}`;
  showEstoqueEdicao();
  renderDetalhe();
}

async function preencherSubgruposFicha(it) {
  const sel = $('#f-subgrupo');
  if (!sel) return;
  if (!state.subgrupos) {
    const res = await api('/estoque-subgrupos');
    state.subgrupos = res.ok ? (res.subgrupos || []) : [];
  }
  const grupo = Number(it?.id_grupo) || null;
  const atual = Number(it?.extras?.id_subgrupo) || null;
  const lista = state.subgrupos.filter((sg) => !grupo || sg.id_grupo == null || Number(sg.id_grupo) === grupo);
  sel.innerHTML = '<option value="">—</option>' + lista.map((sg) => `<option value="${sg.id}" ${sg.id === atual ? 'selected' : ''}>${escapeHtml(sg.descricao)}</option>`).join('');
}

async function carregarHistoricoFicha(it) {
  const host = $('#pf-hist-host');
  if (!host || host.dataset.carregado === String(it.id_identificador)) return;
  host.dataset.carregado = String(it.id_identificador);
  const res = await api(`/estoque/${it.id_identificador}/historico`);
  if (!res.ok) {
    host.innerHTML = `<p class="hint">${escapeHtml(res.error || 'Não foi possível carregar o histórico.')}</p>`;
    delete host.dataset.carregado;
    return;
  }
  const tabela = (titulo, linhas, papel) => `
    <div class="pf-card">
      <h4>${titulo}</h4>
      ${linhas.length ? `<div class="pf-tab-wrap"><table class="pf-tab">
        <thead><tr><th scope="col">Data</th><th scope="col">Documento</th><th scope="col">${papel}</th><th scope="col" class="num">Qtd</th><th scope="col" class="num">Valor</th></tr></thead>
        <tbody>${linhas.slice(0, 15).map((m) => `<tr><td>${escapeHtml(m.data || '')}</td><td>${escapeHtml(m.documento || '')}</td><td>${escapeHtml(m.pessoa || '—')}</td><td class="num">${fmtNum(m.qtd)}</td><td class="num">${fmtMoney(m.valor)}</td></tr>`).join('')}</tbody>
      </table></div>${linhas.length > 15 ? `<p class="pf-dica">Mostrando 15 de ${linhas.length}. Use o botão Histórico para ver tudo, em PDF ou WhatsApp.</p>` : ''}` : '<p class="pf-dica">Nenhum registro.</p>'}
    </div>`;
  host.innerHTML = `<div class="pf-g2">${tabela('Vendas', res.vendas || [], 'Cliente')}${tabela('Compras', res.compras || [], 'Fornecedor')}</div>`;
}

/** Só os campos novos que mudaram e que o usuário pode editar (campo desabilitado não vai). */
function coletarExtrasProduto(it) {
  const ex = it.extras || {};
  const body = {};
  const ativo = (id) => { const el = $(id); return el && !el.disabled ? el : null; };
  const txtCampo = (id, chave, antes) => {
    const el = ativo(id);
    if (!el) return;
    const v = String(el.value || '').trim();
    if (v !== String(antes || '').trim()) body[chave] = v;
  };
  const numCampo = (id, chave, antes) => {
    const el = ativo(id);
    if (!el) return;
    const v = String(el.value || '').trim() ? parseBrMoney(el.value) : 0;
    if (Math.abs(v - Number(antes || 0)) > 1e-6) body[chave] = v;
  };
  txtCampo('#f-obs', 'obs', ex.obs);
  txtCampo('#f-inf-nfe', 'inf_nfe', ex.inf_nfe);
  numCampo('#f-peso', 'peso', ex.peso);
  numCampo('#f-peso-liq', 'peso_liq', ex.peso_liq);
  numCampo('#p-atacado', 'prc_atacado', ex.prc_atacado);
  numCampo('#p-qtd-atacado', 'qtd_atacado', ex.qtd_atacado);
  numCampo('#p-comissao', 'por_comissao', ex.por_comissao);
  numCampo('#q-minimo', 'qtd_minim', ex.qtd_minim);
  const frac = ativo('#f-fracionado');
  if (frac && (frac.value === 'S') !== !!ex.fracionado) body.fracionado = frac.value === 'S';
  const sub = ativo('#f-subgrupo');
  if (sub && (Number(sub.value) || null) !== (Number(ex.id_subgrupo) || null)) body.id_subgrupo = Number(sub.value) || null;
  return body;
}

async function abrirNovoProduto() {
  if (!state.unidades.length) await loadUnidades();
  const [grupos, niveis, emitente] = await Promise.all([api('/grupos'), api('/niveis'), api('/emitente')]);
  if (emitente?.ok) {
    state.config.tem_manage = !!emitente.tem_manage;
    state.config.sincroniza_produto = !!emitente.sincroniza_produto;
  }
  state.grupos = grupos.grupos || [];
  state.niveis = niveis;
  state.isNovo = true;
  state.selecionado = {
    id_estoque: null,
    id_identificador: null,
    descricao: '',
    id_grupo: null,
    grupo: '',
    uni_medida: 'UN',
    prc_venda: 0.01,
    prc_custo: 0,
    qtd_atual: 0,
    qtd_manage: 0,
    sincroniza_produto: !!state.config?.sincroniza_produto,
    tem_manage: !!state.config?.tem_manage,
    cod_barras: '',
    referencia: '',
    desc_cmpl: '',
    grade_serie: 'N',
    controla_lote: false,
    status: 'A',
    id_nivel1: null,
    id_nivel2: null,
    lotes: [],
    seriais: [],
  };
  $('#edit-produto-nome').textContent = 'Novo produto';
  $('#edit-produto-meta').textContent = 'Preencha a ficha e salve';
  showEstoqueEdicao();
  renderDetalhe();
}

$('#btn-cancelar-produto').addEventListener('click', () => {
  showEstoqueLista();
  loadEstoque();
});

$('#btn-novo-produto')?.addEventListener('click', () => abrirNovoProduto());

const CAMPOS_COM_CONFERENCIA = [
  'descricao', 'id_grupo', 'uni_medida', 'cod_barras', 'referencia', 'desc_cmpl',
  'status', 'id_nivel1', 'id_nivel2', 'prc_venda', 'prc_custo',
];

function valorConflito(campo, v) {
  if (v == null || v === '') return '(vazio)';
  if (campo === 'prc_venda' || campo === 'prc_custo') return fmtMoney(v);
  if (campo === 'qtd_atual') return fmtNum(v);
  if (campo === 'status') return v === 'I' ? 'Inativo' : 'Ativo';
  if (campo === 'id_grupo') return state.grupos?.find((g) => g.id_grupo === Number(v))?.descricao || `#${v}`;
  return String(v);
}

/** Outra pessoa alterou o mesmo campo: mostra o que mudou e pergunta se grava o valor deste usuário. */
function confirmarConflito(res) {
  const linhas = (res.conflitos || []).map((c) => (
    `• ${c.rotulo}: estava ${valorConflito(c.campo, c.visto)} quando você abriu, agora está ${valorConflito(c.campo, c.atual)}. Você quer gravar ${valorConflito(c.campo, c.novo)}.`
  ));
  return showConfirm(
    `${res.error}\n\n${linhas.join('\n')}\n\nGravar mesmo assim (substitui a alteração da outra pessoa) ou recarregar o produto com os valores atuais?`,
    { okLabel: 'Gravar o meu', cancelLabel: 'Recarregar' }
  );
}

function modoComManage() {
  const s = String(state.config?.sistema || '').toLowerCase();
  return s === 'ambos' || s === 'clipp+managepro';
}

function exibeAbaManage(it) {
  if (it?.tem_manage === true || state.config?.tem_manage) return true;
  return modoComManage();
}

function sincronizaProdutoLigado() {
  if (state.selecionado && typeof state.selecionado.sincroniza_produto === 'boolean') {
    return state.selecionado.sincroniza_produto;
  }
  return !!state.config?.sincroniza_produto;
}

/** Sim envia a quantidade ao Manage. Não estorna. Fechar o aviso cancela o salvamento. */
function perguntarEnviarManage() {
  const dlg = $('#dlg-confirm');
  const text = $('#dlg-confirm-text');
  const btnSim = $('#dlg-confirm-sim');
  const btnNao = $('#dlg-confirm-nao');
  const mensagem = 'Enviar esta alteração de quantidade para o Manage?';
  if (!dlg || !text || !btnSim || !btnNao) return Promise.resolve(window.confirm(mensagem));
  text.textContent = mensagem;
  btnSim.textContent = 'Sim';
  btnNao.textContent = 'Não';
  return new Promise((resolve) => {
    let escolheu = false;
    const finish = (value) => {
      escolheu = true;
      btnSim.onclick = null;
      btnNao.onclick = null;
      dlg.onclose = null;
      try { if (dlg.open) dlg.close(); } catch { /* ignore */ }
      resolve(value);
    };
    btnSim.onclick = () => finish(true);
    btnNao.onclick = () => finish(false);
    // O "close" do diálogo anterior chega depois que o mesmo diálogo já foi reaberto para a pergunta
    // seguinte; sem esta checagem ele respondia "não" sozinho (ex.: manifestação de Ciência da nota).
    dlg.onclose = () => { if (!escolheu && !dlg.open) finish(null); };
    if (!dlg.open) dlg.showModal();
  });
}

$('#btn-salvar-produto').addEventListener('click', async () => {
  const it = state.selecionado;
  if (!it) return;
  const verCusto = podeVerCusto();
  const editarVenda = podeEditarPrecoVenda();
  const editarCusto = podeEditarCusto();
  const editarFicha = can('estoque', 'acesso') && (state.usuario.supervisor || ['editar', 'total'].includes(state.usuario.permissoes?.estoque?.ficha) || state.isNovo);
  const editarQtd = can('estoque', 'acesso') && (state.usuario.supervisor || ['editar', 'total'].includes(state.usuario.permissoes?.estoque?.quantidades) || state.isNovo);

  const body = {};

  if (editarFicha) {
    if ($('#f-descricao')) body.descricao = $('#f-descricao').value;
    if ($('#f-grupo')) body.id_grupo = $('#f-grupo').value === '' ? null : Number($('#f-grupo').value);
    if ($('#f-un')) body.uni_medida = $('#f-un').value;
    if ($('#f-barras')) body.cod_barras = $('#f-barras').value;
    if ($('#f-ref')) body.referencia = $('#f-ref').value;
    if ($('#f-cmpl')) body.desc_cmpl = $('#f-cmpl').value;
    if ($('#f-status')) body.status = $('#f-status').value === 'I' ? 'I' : 'A';
    if ($('#g-cor')) body.id_nivel1 = $('#g-cor').value === '' ? null : Number($('#g-cor').value);
    if ($('#g-tam')) body.id_nivel2 = $('#g-tam').value === '' ? null : Number($('#g-tam').value);
  }
  if ((editarVenda || state.isNovo) && $('#p-venda')) body.prc_venda = parseBrMoney($('#p-venda').value);
  if ((editarCusto || state.isNovo) && $('#p-custo') && (verCusto || state.isNovo)) body.prc_custo = parseBrMoney($('#p-custo').value);
  body.origem = isNativeApk() ? 'celular' : 'navegador';
  if (editarQtd && state.isNovo && $('#q-atual')) {
    body.qtd_atual = parseBrMoney($('#q-atual').value);
  } else if (editarQtd && $('#q-nova') && String($('#q-nova').value).trim()) {
    const nova = parseBrMoney($('#q-nova').value);
    const base = Number(it.qtd_atual || 0);
    if (Number.isFinite(nova) && Math.abs(nova - base) > 1e-9) {
      if (state.qtdModo === 'absoluto') {
        body.qtd_atual = nova;
        body.qtd_vista = base;
      } else body.qtd_delta = Number((nova - base).toFixed(6));
      const obsQtd = String($('#q-obs')?.value || '').trim();
      if (obsQtd) body.obs_qtd = obsQtd;
      if (modoComManage() && sincronizaProdutoLigado()) {
        const enviar = await perguntarEnviarManage();
        if (enviar == null) return;
        body.enviar_manage = enviar;
      }
    }
  }
  if (editarQtd && $('#q-manage') && !$('#q-manage').disabled) {
    const qtdManage = parseBrMoney($('#q-manage').value);
    if (state.isNovo) {
      if (state.manageQtdEditada && Number.isFinite(qtdManage)) body.qtd_manage = qtdManage;
    } else if (it.qtd_manage != null && Number.isFinite(qtdManage) && Math.abs(qtdManage - Number(it.qtd_manage)) > 1e-9) {
      body.qtd_manage = qtdManage;
    }
  }
  if (!sincronizaProdutoLigado()) {
    const vendaManage = $('#m-venda');
    if (vendaManage && !vendaManage.disabled && (state.managePrecoEditado || !state.isNovo)) {
      const venda = parseBrMoney(vendaManage.value);
      const baseVenda = state.isNovo ? Number(it.prc_venda || 0) : Number(it.prc_venda_manage);
      if (state.isNovo) {
        if (state.managePrecoEditado) body.prc_venda_manage = venda;
      } else if (it.prc_venda_manage != null && Math.abs(venda - baseVenda) > 0.0001) {
        body.prc_venda_manage = venda;
      }
    }
    const custoManage = $('#m-custo');
    if (custoManage && !custoManage.disabled && verCusto && (state.managePrecoEditado || !state.isNovo)) {
      const custo = parseBrMoney(custoManage.value);
      const baseCusto = state.isNovo ? Number(it.prc_custo || 0) : Number(it.prc_custo_manage);
      if (state.isNovo) {
        if (state.managePrecoEditado) body.prc_custo_manage = custo;
      } else if (it.prc_custo_manage != null && Math.abs(custo - baseCusto) > 0.0001) {
        body.prc_custo_manage = custo;
      }
    }
  }
  if ($('#t-cfop') && editarFicha) {
    body.cfop = $('#t-cfop').value;
    body.cfop_nf = $('#t-cfop-nf')?.value || '';
    body.csosn = $('#t-csosn')?.value || '';
    body.cst = $('#t-cst')?.value || '';
    body.csosn_cfe = $('#t-csosn-cfe')?.value || '';
    body.cst_cfe = $('#t-cst-cfe')?.value || '';
    body.cst_pis = $('#t-cst-pis')?.value || '';
    body.cst_cofins = $('#t-cst-cofins')?.value || '';
    if ($('#t-pis')) body.pis = Number($('#t-pis').value || 0);
    if ($('#t-cofins')) body.cofins = Number($('#t-cofins').value || 0);
    body.id_cti = $('#t-id-cti')?.value || '';
    body.id_cti_cfe = $('#t-id-cti-cfe')?.value || '';
    body.ncm = $('#t-ncm')?.value || '';
    body.cest = $('#t-cest')?.value || '';
  }
  if (($('#r-id-class-trib') || $('#r-id-class-trib-nfce')) && editarFicha) {
    body.trib_nfe = {
      id_class_trib: $('#r-id-class-trib')?.value || null,
      diferimento_cbs: Number($('#r-dif-cbs')?.value || 0),
      diferimento_ibs_uf: Number($('#r-dif-ibs-uf')?.value || 0),
      diferimento_ibs_mun: Number($('#r-dif-ibs-mun')?.value || 0),
      aliq_cbs: Number($('#r-aliq-cbs')?.value || 0),
      aliq_ibs_uf: Number($('#r-aliq-ibs-uf')?.value || 0),
    };
    body.trib_nfce = {
      id_class_trib: $('#r-id-class-trib-nfce')?.value || null,
      diferimento_cbs: Number($('#r-nfce-dif-cbs')?.value || 0),
      diferimento_ibs_uf: Number($('#r-nfce-dif-ibs-uf')?.value || 0),
      diferimento_ibs_mun: Number($('#r-nfce-dif-ibs-mun')?.value || 0),
      aliq_cbs: Number($('#r-nfce-aliq-cbs')?.value || 0),
      aliq_ibs_uf: Number($('#r-nfce-aliq-ibs-uf')?.value || 0),
    };
  }

  if (!String(body.descricao || it.descricao || '').trim() && state.isNovo) {
    return showMsg('Informe a descrição do produto.');
  }

  let res;
  if (state.isNovo) {
    res = await api('/estoque', { method: 'POST', body });
  } else {
    // Valores que estavam na tela ao abrir: o servidor recusa se outra pessoa mudou o mesmo campo nesse meio tempo.
    body.antes = {};
    for (const k of CAMPOS_COM_CONFERENCIA) {
      if (body[k] !== undefined && it[k] !== undefined && !(k === 'prc_custo' && it[k] == null)) body.antes[k] = it[k];
    }
    res = await api(`/estoque/${it.id_identificador}`, { method: 'PUT', body });
    if (!res.ok && res.code === 'CONFLITO') {
      if (!(await confirmarConflito(res))) {
        await openProduto(Number(it.id_identificador));
        return;
      }
      res = await api(`/estoque/${it.id_identificador}`, { method: 'PUT', body: { ...body, forcar: true } });
    }
  }
  if (!res.ok) return showMsg(res.error || 'Erro ao salvar');
  if (res.aviso) showMsg(res.aviso);
  const keepId = res.item?.id_identificador || it.id_identificador;
  const extras = coletarExtrasProduto(it);
  if (keepId && Object.keys(extras).length) {
    const resEx = await api(`/estoque/${keepId}/extras`, { method: 'PUT', body: extras });
    if (!resEx.ok) showMsg(`O produto foi gravado, mas ${String(resEx.error || 'os campos novos não foram gravados.').replace(/^./, (c) => c.toLowerCase())}`);
  }
  showToast(state.isNovo ? 'Produto cadastrado com sucesso.' : 'Dados alterados com sucesso.');
  await loadEstoque();
  if (isDesktopLayout() && keepId && !state.isNovo) {
    await openProduto(Number(keepId));
  } else {
    showEstoqueLista();
  }
});

function inp(id, val, dis) {
  return `<input id="${id}" value="${escapeAttr(val == null ? '' : val)}" ${dis ? 'disabled' : ''} />`;
}

async function loadTributosProduto(it, editar) {
  const host = $('#trib-host');
  if (!host || !it?.id_identificador) return;
  const res = await api(`/estoque/${it.id_identificador}/tributacao`);
  if (!res.ok) {
    host.innerHTML = `<p class="hint">${escapeHtml(res.error || 'Não foi possível carregar os tributos.')}</p>`;
    return;
  }
  const u = res.ultima_entrada;
  const s = res.sugestao && !res.sugestao.error ? res.sugestao : null;
  const a = res.atual || {};
  const val = (k) => (a[k] != null && a[k] !== '' ? a[k] : '');
  const dis = !editar;
  const ultimaHtml = u
    ? `<div class="trib-ultima">
        <strong>Última entrada</strong>
        <p>NF ${escapeHtml(u.nf_numero)} · ${escapeHtml(u.fornecedor_nome || '—')} · ${escapeHtml(fmtDate(u.dt_entrada))}</p>
        <p class="hint">CFOP nota ${escapeHtml(u.cfop || '—')} · CSOSN ${escapeHtml(u.csosn || '—')} · CST ICMS ${escapeHtml(u.cst_icms || '—')}
          ${u.vlr_st_ret ? ` · ST retido ${fmtMoney(u.vlr_st_ret)}` : ''}</p>
        ${s ? `<p class="hint">Sugestão com base nos parâmetros (${escapeHtml(s.origem || 'parâmetro')}). Confira e grave na ficha.</p>` : '<p class="hint">Sem parâmetro de CFOP para sugerir. Preencha manualmente.</p>'}
      </div>`
    : '<p class="hint">Este item ainda não tem entrada em TB_NFC_ITEM. Os campos abaixo são o cadastro atual.</p>';
  host.innerHTML = `
    ${ultimaHtml}
    ${s ? `<button type="button" class="btn small outline" id="btn-aplicar-sugestao-trib">Aplicar sugestão nos campos</button>` : ''}
    <div class="form-grid side-by-side">
      <label>CFOP saída (NFe)${inp('t-cfop', val('cfop'), dis)}</label>
      <label>CFOP NFCe/SAT${inp('t-cfop-nf', val('cfop_nf'), dis)}</label>
      <label>CSOSN${inp('t-csosn', val('csosn'), dis)}</label>
      <label>CST ICMS${inp('t-cst', val('cst'), dis)}</label>
      <label>CSOSN CFe${inp('t-csosn-cfe', val('csosn_cfe'), dis)}</label>
      <label>CST CFe${inp('t-cst-cfe', val('cst_cfe'), dis)}</label>
      <label>CST PIS${inp('t-cst-pis', val('cst_pis'), dis)}</label>
      <label>CST COFINS${inp('t-cst-cofins', val('cst_cofins'), dis)}</label>
      <label>Alíq. PIS${inp('t-pis', val('pis'), dis)}</label>
      <label>Alíq. COFINS${inp('t-cofins', val('cofins'), dis)}</label>
      <label>CTI (NFe)${inp('t-id-cti', val('id_cti'), dis)}</label>
      <label>CTI CFe${inp('t-id-cti-cfe', val('id_cti_cfe'), dis)}</label>
      <label>NCM${inp('t-ncm', a.ncm || it.ncm || '', dis)}</label>
      <label>CEST${inp('t-cest', a.cest || it.cest || '', dis)}</label>
    </div>
  `;
  $('#btn-aplicar-sugestao-trib')?.addEventListener('click', () => {
    if (!s) return;
    const set = (id, v) => { const el = $(id); if (el && v != null) el.value = v; };
    set('#t-cfop', s.cfop);
    set('#t-cfop-nf', s.cfop_nf);
    set('#t-csosn', s.csosn);
    set('#t-cst', s.cst);
    set('#t-csosn-cfe', s.csosn_cfe);
    set('#t-cst-cfe', s.cst_cfe);
    set('#t-cst-pis', s.cst_pis);
    set('#t-cst-cofins', s.cst_cofins);
    set('#t-pis', s.pis);
    set('#t-cofins', s.cofins);
    set('#t-id-cti', s.id_cti);
    set('#t-id-cti-cfe', s.id_cti_cfe);
    showToast('Sugestão aplicada. Grave o produto para atualizar o cadastro.');
  });
  const tn = a.trib_nfe || {};
  const tc = a.trib_nfce || {};
  const refHost = $('#ref-host');
  if (refHost) {
    const fmtAliq = (v) => (v == null || v === '' ? '' : v);
    refHost.innerHTML = `
      <h3 class="section-title">Reforma tributária</h3>
      <p class="hint">Classificação e alíquotas do cadastro (TB_EST_TRIBUTOS / TB_CLASS_TRIB). CBS 0,9% e IBS UF 0,1% são as alíquotas-padrão 2026 quando a classificação existe.</p>
      <h4 class="section-title">NF-e</h4>
      <p class="hint" id="r-class-label">${escapeHtml(tn._class_label || '')}</p>
      <div class="form-grid side-by-side">
        <label>ID classificação NFe${inp('r-id-class-trib', tn.id_class_trib || '', dis)}</label>
        <label>CST class. trib.${inp('r-cst-class', tn.cst_class_trib || '', true)}</label>
        <label>Alíq. CBS %${inp('r-aliq-cbs', fmtAliq(tn.aliq_cbs), dis)}</label>
        <label>Alíq. IBS UF %${inp('r-aliq-ibs-uf', fmtAliq(tn.aliq_ibs_uf), dis)}</label>
        <label>% red. alíq. CBS${inp('r-red-cbs', fmtAliq(tn.percent_red_aliq_cbs), true)}</label>
        <label>% red. alíq. IBS${inp('r-red-ibs', fmtAliq(tn.percent_red_aliq_ibs), true)}</label>
        <label>Alíq. efetiva CBS${inp('r-efet-cbs', fmtAliq(tn.aliq_efetiva_cbs), true)}</label>
        <label>Alíq. efetiva IBS UF${inp('r-efet-ibs-uf', fmtAliq(tn.aliq_efetiva_ibs_uf), true)}</label>
        <label>Diferimento CBS %${inp('r-dif-cbs', tn.diferimento_cbs ?? 0, dis)}</label>
        <label>Diferimento IBS UF %${inp('r-dif-ibs-uf', tn.diferimento_ibs_uf ?? 0, dis)}</label>
        <label>Diferimento IBS mun. %${inp('r-dif-ibs-mun', tn.diferimento_ibs_mun ?? 0, dis)}</label>
      </div>
      <h4 class="section-title">NFC-e</h4>
      <p class="hint" id="r-class-label-nfce">${escapeHtml(tc._class_label || '')}</p>
      <div class="form-grid side-by-side">
        <label>ID classificação NFC-e${inp('r-id-class-trib-nfce', tc.id_class_trib || '', dis)}</label>
        <label>Alíq. CBS %${inp('r-nfce-aliq-cbs', fmtAliq(tc.aliq_cbs), dis)}</label>
        <label>Alíq. IBS UF %${inp('r-nfce-aliq-ibs-uf', fmtAliq(tc.aliq_ibs_uf), dis)}</label>
        <label>% red. alíq. CBS${inp('r-nfce-red-cbs', fmtAliq(tc.percent_red_aliq_cbs), true)}</label>
        <label>% red. alíq. IBS${inp('r-nfce-red-ibs', fmtAliq(tc.percent_red_aliq_ibs), true)}</label>
        <label>Alíq. efetiva CBS${inp('r-nfce-efet-cbs', fmtAliq(tc.aliq_efetiva_cbs), true)}</label>
        <label>Alíq. efetiva IBS UF${inp('r-nfce-efet-ibs-uf', fmtAliq(tc.aliq_efetiva_ibs_uf), true)}</label>
        <label>Diferimento CBS %${inp('r-nfce-dif-cbs', tc.diferimento_cbs ?? 0, dis)}</label>
        <label>Diferimento IBS UF %${inp('r-nfce-dif-ibs-uf', tc.diferimento_ibs_uf ?? 0, dis)}</label>
        <label>Diferimento IBS mun. %${inp('r-nfce-dif-ibs-mun', tc.diferimento_ibs_mun ?? 0, dis)}</label>
      </div>
    `;
    const fillClassLabel = (idClass, elId) => {
      const n = Number(idClass);
      if (!n) return;
      api(`/importacao/class-trib?id=${n}`).then((r) => {
        const item = r.itens && r.itens[0];
        if (item && $(elId) && !$(elId).textContent) {
          $(elId).textContent = `${item.codigo || item.cod_class_trib || ''} — ${item.descricao || item.desc_class_trib || ''}`.trim();
        }
      }).catch(() => {});
    };
    fillClassLabel(tn.id_class_trib, '#r-class-label');
    fillClassLabel(tc.id_class_trib, '#r-class-label-nfce');
  }
}

function tabelaHistorico(titulo, itens, vazio, colunaQuem) {
  const linhas = (itens || []).map((it) => `<tr>
    <td>${escapeHtml(it.data || '')}</td>
    <td>${escapeHtml(it.pessoa || '—')}</td>
    <td>${escapeHtml(it.documento || '')}</td>
    <td class="num">${escapeHtml(fmtNum(it.qtd))}</td>
    <td class="num">R$ ${escapeHtml(fmtMoney2(it.valor))}</td>
    <td>${escapeHtml(it.operador || '—')}</td>
  </tr>`).join('');
  return `<h3 class="hist-bloco">${titulo}</h3>${linhas
    ? `<table class="hist-table"><thead><tr><th>Data</th><th>Nome</th><th>Nota</th><th class="num">Qtd</th><th class="num">Valor</th><th>${colunaQuem}</th></tr></thead><tbody>${linhas}</tbody></table>`
    : `<p class="hint">${vazio}</p>`}`;
}

function periodoHistorico() {
  const hoje = GestorHora.hoje();
  return { inicio: `${hoje.slice(0, 4)}-01-01`, fim: hoje };
}

function queryHistorico() {
  const inicio = $('#hist-inicio')?.value || '';
  const fim = $('#hist-fim')?.value || '';
  const qs = new URLSearchParams();
  if (inicio) qs.set('inicio', inicio);
  if (fim) qs.set('fim', fim);
  const texto = qs.toString();
  return texto ? `?${texto}` : '';
}

async function carregarHistoricoProduto(id) {
  const corpo = $('#hist-corpo');
  if (!corpo) return;
  corpo.innerHTML = '<p class="hint">Carregando…</p>';
  const res = await api(`/estoque/${encodeURIComponent(id)}/historico${queryHistorico()}`);
  if (!res.ok) {
    corpo.innerHTML = `<p class="hint">${escapeHtml(res.error || 'Não foi possível carregar o histórico.')}</p>`;
    return;
  }
  corpo.innerHTML = tabelaHistorico('Vendas', res.vendas, 'Nenhuma venda neste período.', 'Vendedor')
    + tabelaHistorico('Compras', res.compras, 'Nenhuma compra neste período.', 'Comprador');
}

async function abrirHistoricoProduto(it) {
  const dlg = $('#dlg-historico');
  const corpo = $('#hist-corpo');
  if (!dlg || !corpo || it?.id_identificador == null) return;
  const titulo = $('#hist-titulo');
  const sub = $('#hist-sub');
  if (titulo) titulo.textContent = it.descricao_exibicao || it.descricao || 'Histórico';
  if (sub) sub.textContent = `Identificador ${it.id_identificador}`;
  const padrao = periodoHistorico();
  const ini = $('#hist-inicio');
  const fim = $('#hist-fim');
  if (ini && !ini.value) ini.value = padrao.inicio;
  if (fim && !fim.value) fim.value = padrao.fim;
  if (!dlg.open && dlg.showModal) dlg.showModal();
  const id = it.id_identificador;
  const pdf = $('#hist-pdf');
  const wa = $('#hist-wa');
  const fechar = $('#hist-fechar');
  const buscar = $('#hist-buscar');
  if (fechar) fechar.onclick = () => dlg.close();
  if (buscar) buscar.onclick = () => carregarHistoricoProduto(id);
  if (pdf) {
    pdf.onclick = () => {
      const frame = $('#dlg-danfe-frame');
      const danfe = $('#dlg-danfe');
      const barra = danfe?.querySelector('.dlg-danfe-bar strong');
      const url = `/api/estoque/${encodeURIComponent(id)}/historico/pdf${queryHistorico()}`;
      if (frame && danfe?.showModal) {
        if (barra) barra.textContent = 'Histórico do produto';
        frame.src = url;
        if (!danfe.open) danfe.showModal();
        return;
      }
      window.open(url, '_blank', 'noopener');
    };
  }
  if (wa) {
    wa.onclick = async () => {
      const res = await api(`/estoque/${encodeURIComponent(id)}/historico${queryHistorico()}`);
      const texto = res.whatsapp || '';
      window.open(`https://wa.me/?text=${encodeURIComponent(texto)}`, '_blank', 'noopener');
    };
  }
  await carregarHistoricoProduto(id);
}

function renderDetalhe() {
  const it = state.selecionado;
  if (!it) return;
  const editarFicha = state.isNovo || (can('estoque', 'acesso') && (state.usuario.supervisor || ['editar', 'total'].includes(state.usuario.permissoes?.estoque?.ficha)));
  const editarQtd = state.isNovo || (can('estoque', 'acesso') && (state.usuario.supervisor || ['editar', 'total'].includes(state.usuario.permissoes?.estoque?.quantidades)));
  const editarVenda = state.isNovo || podeEditarPrecoVenda();
  const editarCusto = state.isNovo || podeEditarCusto();
  const verCusto = state.isNovo || podeVerCusto();
  const showGrade = it.grade_serie === 'G';
  const showSerial = it.grade_serie === 'S';
  const showLote = !!it.controla_lote;

  const qtd = Number(it.qtd_atual || 0);
  const uni = escapeHtml(it.uni_medida || 'UN');
  const inativo = String(it.status || 'A').toUpperCase() === 'I';
  const desktop = isDesktopLayout();

  const ex = it.extras || {};
  const colsEx = ex.colunas || {};
  const obsDestaque = ex.obs && !ex.obs_automatica ? ex.obs : '';
  const reserv = Number(it.qtd_reserv || 0);
  const qtdMin = Number(ex.qtd_minim ?? it.qtd_minim ?? 0);
  const fichaDis = editarFicha || state.isNovo ? '' : 'disabled';
  const precoDis = editarVenda ? '' : 'disabled';
  const grupoAtual = state.grupos.find((g) => Number(g.id_grupo) === Number(it.id_grupo));
  const caminhoGrupo = [grupoAtual?.descricao || it.grupo || '', ex.subgrupo || ''].filter(Boolean).join(' › ');
  const resumoCards = state.isNovo ? [] : [
    { rot: 'Em estoque', val: `${fmtNum(qtd)} ${uni}`, sub: qtdMin > 0 ? `mínimo ${fmtNum(qtdMin)} ${uni}` : 'sem mínimo', cls: qtd <= 0 ? 'is-alerta' : (qtdMin > 0 && qtd < qtdMin ? 'is-aviso' : '') },
    { rot: 'Em condicional', val: `${fmtNum(reserv)} ${uni}`, sub: `disponível ${fmtNum(qtd - reserv)} ${uni}` },
    { rot: 'Preço de venda', val: fmtMoney(it.prc_venda), sub: verCusto && it.prc_custo != null ? `margem ${fmtMargemVenda(it.prc_venda, it.prc_custo)}` : '' },
    ...(verCusto && it.prc_custo != null ? [{ rot: 'Custo', val: fmtMoney(it.prc_custo), sub: ex.prc_medio != null ? `médio ${fmtMoney(ex.prc_medio)}` : '' }] : []),
    { rot: 'Última venda', val: ex.ult_venda ? fmtDate(ex.ult_venda) : '—', sub: ex.ult_venda ? haQuantoTempo(ex.ult_venda) : 'nenhuma venda' },
    { rot: 'Vendido em 90 dias', val: `${fmtNum(ex.vendido_90?.qtd || 0)} ${uni}`, sub: ex.vendido_90?.valor ? fmtMoney(ex.vendido_90.valor) : '' },
  ];

  $('#estoque-detalhe').innerHTML = `
    <div class="pf-card pf-topo">
      <span class="pf-foto" aria-hidden="true"><svg viewBox="0 0 24 24"><path d="M3 8.5 12 4l9 4.5v11L12 20 3 15.5z" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linejoin="round"/><path d="M3 8.5 12 13l9-4.5M12 13v7" fill="none" stroke="currentColor" stroke-width="1.6"/></svg></span>
      <div class="pf-topo-txt">
        <div class="pf-topo-nome">
          <h2>${escapeHtml(it.descricao_exibicao || it.descricao || 'Novo produto')}</h2>
          ${state.isNovo ? '' : `<span class="pf-pill ${inativo ? '' : 'pf-pill-ok'}">${inativo ? 'Inativo' : 'Ativo'}</span>`}
        </div>
        <p>${state.isNovo ? 'Cadastro novo' : `Cód. ${escapeHtml(String(it.id_estoque ?? ''))} · Ident. ${escapeHtml(String(it.id_identificador ?? ''))}`}${caminhoGrupo ? ` · ${escapeHtml(caminhoGrupo)}` : ''} · ${uni}</p>
        ${it.cod_barras || it.referencia ? `<p class="pf-sub">${it.cod_barras ? `Barras ${escapeHtml(it.cod_barras)}` : ''}${it.cod_barras && it.referencia ? ' · ' : ''}${it.referencia ? `Ref. ${escapeHtml(it.referencia)}` : ''}</p>` : ''}
      </div>
      <div class="pf-topo-acoes">
        ${!state.isNovo ? '<button type="button" class="btn" id="btn-historico-prod">Histórico</button>' : ''}
        ${!state.isNovo && can('condicionais', 'acesso') ? `<button type="button" class="btn" id="btn-condicionais-prod" ${reserv > 0 ? '' : 'disabled'}>Condicionais${reserv > 0 ? ` (${fmtNum(reserv)})` : ''}</button>` : ''}
        ${desktop ? '<button type="button" class="btn" id="btn-cancelar-produto-aside">Fechar</button>' : ''}
      </div>
    </div>
    ${obsDestaque ? `<div class="pf-obs-aviso" role="note">
      <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 4h16v12l-4 4H4z"/><path d="M16 20v-4h4"/><path d="M8 9h8M8 13h5"/></svg>
      <div><strong>Observação:</strong> ${escapeHtml(obsDestaque)}</div>
      <button type="button" class="pf-link" id="pf-obs-editar">Ver</button>
    </div>` : ''}
    ${resumoCards.length ? `<div class="pf-resumo">${resumoCards.map((c) => `<div class="pf-card ${c.cls || ''}"><span>${escapeHtml(c.rot)}</span><strong>${escapeHtml(c.val)}</strong>${c.sub ? `<small>${escapeHtml(c.sub)}</small>` : ''}</div>`).join('')}</div>` : ''}
    <div class="pf-card pf-abas-card">
    <div class="tabs pf-abas">
      <button class="tab active" data-tab="ficha">Dados gerais</button>
      <button class="tab" data-tab="precos">Preços</button>
      <button class="tab" data-tab="quantidade">Estoque</button>
      ${!state.isNovo ? '<button class="tab" data-tab="fiscal">Fiscal</button>' : ''}
      ${!state.isNovo ? '<button class="tab" data-tab="historico">Histórico</button>' : ''}
      ${(exibeAbaManage(it)) ? '<button class="tab" data-tab="manage">Manage</button>' : ''}
      ${showGrade || showSerial || showLote ? '<button class="tab" data-tab="controle">Grade / Lote</button>' : ''}
    </div>
    <div class="pf-corpo">
    <div class="tab-pane" data-pane="ficha">
      <div class="pf-card">
        <h4>Identificação</h4>
        <div class="pf-g pf-g6">
          <label class="pf-f s4">Descrição *<input id="f-descricao" maxlength="120" value="${escapeAttr(it.descricao)}" ${fichaDis} /></label>
          <label class="pf-f s2">Desc. complementar<input id="f-cmpl" maxlength="30" value="${escapeAttr(it.desc_cmpl)}" ${editarFicha ? '' : 'disabled'} /></label>
          <label class="pf-f s2 grupo-field">Grupo
            <span class="pf-linha">
              <select id="f-grupo" ${fichaDis}>
                <option value="">Selecione o grupo</option>
                ${state.grupos.map((g) => `<option value="${g.id_grupo}" ${Number(g.id_grupo) === Number(it.id_grupo) ? 'selected' : ''}>${escapeHtml(g.descricao)}</option>`).join('')}
              </select>
              <button type="button" class="btn" id="btn-novo-grupo" title="Cadastrar grupo" aria-label="Cadastrar grupo" ${fichaDis}>+</button>
            </span>
          </label>
          ${colsEx.subgrupo || state.isNovo ? `<label class="pf-f s2">Subgrupo<select id="f-subgrupo" ${fichaDis}><option value="">—</option></select></label>` : ''}
          <label class="pf-f s1">Unidade
            <select id="f-un" ${fichaDis}>
              ${optionsUnidades(it.uni_medida)}
            </select>
          </label>
          <label class="pf-f s1">Status
            <select id="f-status" ${fichaDis}>
              <option value="A" ${String(it.status || 'A').toUpperCase() !== 'I' ? 'selected' : ''}>Ativo</option>
              <option value="I" ${String(it.status || 'A').toUpperCase() === 'I' ? 'selected' : ''}>Inativo</option>
            </select>
          </label>
          <div class="pf-f s3">Código de barras
            <span class="pf-linha">
              <input id="f-barras" maxlength="18" inputmode="numeric" autocomplete="off" aria-label="Código de barras" value="${escapeAttr(it.cod_barras)}" ${editarFicha ? '' : 'disabled'} />
              ${editarFicha ? `<button type="button" id="btn-scan-ficha-barras" class="btn icon-cam" title="Ler código de barras" aria-label="Ler código de barras">${CAMERA_ICON_SVG}</button>` : ''}
            </span>
          </div>
          <label class="pf-f s3">Referência<input id="f-ref" maxlength="18" value="${escapeAttr(it.referencia)}" ${editarFicha ? '' : 'disabled'} /></label>
        </div>
        ${state.isNovo ? '<p class="pf-dica">Escolha um grupo já cadastrado ou use + para cadastrar na hora.</p>' : ''}
      </div>
      <div class="pf-g2">
        ${!state.isNovo ? `<div class="pf-card">
          <h4>Fornecedores</h4>
          ${(ex.fornecedores || []).length ? `<ul class="pf-lista">${ex.fornecedores.map((f) => `<li><span><strong>${escapeHtml(f.nome)}</strong>${f.ultimo && ex.ult_compra ? `<small>Última compra ${escapeHtml(fmtDate(ex.ult_compra))}</small>` : ''}</span>${f.preferencial ? '<span class="pf-pill pf-pill-azul">Preferencial</span>' : (f.ultimo ? '<span class="pf-pill">Último</span>' : '')}</li>`).join('')}</ul>` : '<p class="pf-dica">Nenhum fornecedor registrado.</p>'}
        </div>` : ''}
        <div class="pf-card">
          <h4>Medidas e venda</h4>
          <div class="pf-g pf-g2c">
            ${colsEx.peso || state.isNovo ? `<label class="pf-f">Peso bruto (kg)<input id="f-peso" inputmode="decimal" value="${ex.peso ? escapeAttr(fmtNum3(ex.peso)) : ''}" ${editarFicha ? '' : 'disabled'} /></label>` : ''}
            ${colsEx.peso_liq || state.isNovo ? `<label class="pf-f">Peso líquido (kg)<input id="f-peso-liq" inputmode="decimal" value="${ex.peso_liq ? escapeAttr(fmtNum3(ex.peso_liq)) : ''}" ${editarFicha ? '' : 'disabled'} /></label>` : ''}
            ${colsEx.fracionado || state.isNovo ? `<label class="pf-f">Vende fracionado<select id="f-fracionado" ${editarFicha ? '' : 'disabled'}><option value="N">Não</option><option value="S" ${ex.fracionado ? 'selected' : ''}>Sim</option></select></label>` : ''}
            ${ex.tipo_item ? `<div class="pf-f">Tipo do item<span class="pf-valor">${escapeHtml(ex.tipo_item)}</span></div>` : ''}
          </div>
        </div>
      </div>
      <div class="pf-card">
        <h4>Observações</h4>
        <div class="pf-g pf-g2c">
          ${colsEx.obs || state.isNovo ? `<label class="pf-f s-all">Observação interna
            <textarea id="f-obs" rows="3" maxlength="4000" ${editarFicha ? '' : 'disabled'}>${escapeHtml(ex.obs || '')}</textarea>
            <span class="pf-dica">Escrita por alguém da loja, aparece em destaque no topo da ficha. A observação automática do cadastro pelo XML fica só aqui.</span>
          </label>` : ''}
          ${colsEx.inf_nfe || state.isNovo ? `<label class="pf-f s-all">Informação complementar da NF-e
            <input id="f-inf-nfe" maxlength="200" value="${escapeAttr(ex.inf_nfe || '')}" ${editarFicha ? '' : 'disabled'} />
            <span class="pf-dica">Sai na nota junto com este produto.</span>
          </label>` : ''}
        </div>
      </div>
      ${!state.isNovo && editarFicha ? `
      <div class="status-actions pf-status">
        <button type="button" class="btn ${String(it.status || 'A').toUpperCase() === 'I' ? 'ok' : 'outline'}" id="btn-toggle-status">
          ${String(it.status || 'A').toUpperCase() === 'I' ? 'Ativar produto' : 'Inativar produto'}
        </button>
        <span class="hint">Altera o campo STATUS na base (Clipp e ManagePro).</span>
      </div>` : ''}
    </div>
    <div class="tab-pane" data-pane="precos" hidden>
      <div class="pf-card">
        <h4>Varejo</h4>
        <div class="pf-g pf-g3c">
          <label class="pf-f">Preço de venda<input id="p-venda" inputmode="decimal" value="${escapeAttr(fmtMoney2(it.prc_venda))}" ${editarVenda ? '' : 'disabled'} /></label>
          <label class="pf-f">Preço de custo
            <input id="p-custo" inputmode="decimal"
              value="${verCusto ? escapeAttr(fmtMoney2(it.prc_custo)) : '****'}" ${editarCusto ? '' : 'disabled'} class="${verCusto ? '' : 'masked'}" />
          </label>
          <div class="pf-f">Margem sobre a venda<span class="pf-valor" id="p-margem">${verCusto ? fmtMargemVenda(it.prc_venda, it.prc_custo) : '—'}</span></div>
          ${verCusto && ex.prc_medio != null ? `<div class="pf-f">Custo médio<span class="pf-valor">${fmtMoney(ex.prc_medio)}</span></div>` : ''}
          ${verCusto ? `<div class="pf-f">Markup<span class="pf-valor" id="p-markup">${fmtMargem(it.prc_venda, it.prc_custo).replace('.', ',')}</span></div>` : ''}
          ${colsEx.comissao || state.isNovo ? `<label class="pf-f">Comissão do vendedor (%)<input id="p-comissao" inputmode="decimal" value="${ex.por_comissao ? escapeAttr(fmtMoney2(ex.por_comissao)) : ''}" ${precoDis} /></label>` : ''}
        </div>
        <p class="pf-dica">${verCusto ? 'A margem e o markup recalculam enquanto você digita.' : 'Custo oculto pela permissão do usuário.'}</p>
      </div>
      ${colsEx.atacado || state.isNovo ? `<div class="pf-card">
        <h4>Atacado</h4>
        <div class="pf-g pf-g3c">
          <label class="pf-f">Preço de atacado<input id="p-atacado" inputmode="decimal" value="${ex.prc_atacado ? escapeAttr(fmtMoney2(ex.prc_atacado)) : ''}" ${precoDis} /></label>
          <label class="pf-f">A partir de (${uni})<input id="p-qtd-atacado" inputmode="decimal" value="${ex.qtd_atacado ? escapeAttr(fmtNum(ex.qtd_atacado)) : ''}" ${precoDis} /></label>
          ${verCusto ? `<div class="pf-f">Margem no atacado<span class="pf-valor" id="p-margem-atacado">${ex.prc_atacado ? fmtMargemVenda(ex.prc_atacado, it.prc_custo) : '—'}</span></div>` : ''}
        </div>
      </div>` : ''}
    </div>
    <div class="tab-pane" data-pane="quantidade" hidden>
      <input id="q-atual" type="hidden" value="${escapeAttr(fmtMoney2(it.qtd_atual))}" ${editarQtd ? '' : 'disabled'} />
      <input id="q-add" type="hidden" value="${escapeAttr(fmtMoney2(0))}" />
      <input id="q-rem" type="hidden" value="${escapeAttr(fmtMoney2(0))}" />
      <div class="pf-card pf-trio">
        <div><span>Atual</span><strong id="q-hero">${fmtNum(qtd)} ${uni}</strong></div>
        <div><span>Em condicional</span><strong>${fmtNum(reserv)} ${uni}</strong></div>
        <div><span>Disponível</span><strong class="${qtd - reserv > 0 ? 'is-ok' : 'is-alerta'}">${fmtNum(qtd - reserv)} ${uni}</strong></div>
      </div>
      <div class="pf-card">
        <h4>Ajustar contagem</h4>
        <div class="qty-stepper">
          <button type="button" id="q-minus" aria-label="Tirar um" ${editarQtd ? '' : 'disabled'}>−</button>
          <div class="qty-delta" id="q-delta-lbl">0</div>
          <button type="button" id="q-plus" aria-label="Somar um" ${editarQtd ? '' : 'disabled'}>+</button>
        </div>
        <div class="qty-pair">
          <label>Nova quantidade
            <input id="q-nova" inputmode="decimal" value="${escapeAttr(fmtMoney2(it.qtd_atual))}" ${editarQtd ? '' : 'disabled'} />
          </label>
          <div id="q-diff" class="diff-box">Diferença: 0</div>
        </div>
        <div class="pf-g pf-g2c" style="margin-top:0.75rem">
          <label class="pf-f">Observação do ajuste (opcional)
            <input id="q-obs" maxlength="120" placeholder="Contagem de prateleira" ${editarQtd ? '' : 'disabled'} />
          </label>
          ${colsEx.minimo || state.isNovo ? `<label class="pf-f">Estoque mínimo (${uni})<input id="q-minimo" inputmode="decimal" value="${qtdMin ? escapeAttr(fmtNum(qtdMin)) : ''}" ${editarQtd ? '' : 'disabled'} /></label>` : ''}
        </div>
        ${!state.isNovo ? `<small class="qty-ultima" id="q-ultima">${escapeHtml(textoUltimaAlteracao(it.ultima_alteracao))}</small>` : ''}
      </div>
      ${!desktop ? `<div class="qty-sticky-save"><button type="button" class="btn primary" id="btn-salvar-contagem">Salvar contagem</button></div>` : ''}
    </div>
    ${(exibeAbaManage(it)) ? (() => {
      const sinc = !!it.sincroniza_produto;
      const semProduto = !state.isNovo && it.qtd_manage == null;
      const qtdOk = editarQtd && !semProduto;
      const vendaOk = !sinc && !semProduto && editarVenda;
      const custoOk = !sinc && !semProduto && editarCusto && verCusto;
      const qtdBase = state.isNovo ? Number(it.qtd_atual || 0) : Number(it.qtd_manage || 0);
      const vendaValor = state.isNovo ? it.prc_venda : it.prc_venda_manage;
      const custoValor = state.isNovo ? it.prc_custo : it.prc_custo_manage;
      return `
    <div class="tab-pane" data-pane="manage" hidden><div class="pf-card">
      <div class="qty-hero">
        <span>Quantidade no Manage</span>
        <strong id="q-manage-hero">${semProduto ? 'Sem cadastro no Manage' : `${fmtNum(qtdBase)} ${uni}`}</strong>
      </div>
      <p class="hint" style="margin:0 0 0.35rem;font-size:0.7rem;letter-spacing:.06em;text-transform:uppercase;font-weight:700">Ajustar</p>
      <div class="qty-stepper">
        <button type="button" id="q-manage-minus" ${qtdOk ? '' : 'disabled'}>−</button>
        <div class="qty-delta" id="q-manage-delta">0</div>
        <button type="button" id="q-manage-plus" ${qtdOk ? '' : 'disabled'}>+</button>
      </div>
      <div class="qty-pair">
        <label>Nova quantidade
          <input id="q-manage" inputmode="decimal" value="${escapeAttr(semProduto ? '' : fmtMoney2(qtdBase))}" ${qtdOk ? '' : 'disabled'} />
        </label>
        <div id="q-manage-diff" class="diff-box">0</div>
      </div>
      <div class="form-grid side-by-side" style="margin-top:0.8rem">
        <label>Preço de venda
          <input id="m-venda" inputmode="decimal" value="${escapeAttr(vendaValor == null ? '' : fmtMoney2(vendaValor))}" ${vendaOk ? '' : 'disabled'} />
        </label>
        <label>Preço de custo
          <input id="m-custo" inputmode="decimal" value="${verCusto ? escapeAttr(custoValor == null ? '' : fmtMoney2(custoValor)) : '****'}" ${custoOk ? '' : 'disabled'} class="${verCusto ? '' : 'masked'}" />
        </label>
      </div>
      <p class="hint">${sinc
        ? 'A sincronização está ligada. O preço muda na aba Preços e grava no Clipp e no Manage.'
        : 'A sincronização está desligada. Quantidade e preços desta aba alteram só o Manage.'}</p>
      ${semProduto ? '<p class="hint">Este produto ainda não está no Manage.</p>' : ''}
    </div></div>`;
    })() : ''}
    ${!state.isNovo ? `
    <div class="tab-pane" data-pane="fiscal" hidden>
      <div class="pf-card"><div id="trib-host" class="trib-host"><p class="hint">Carregando última entrada e parâmetros…</p></div></div>
      <div class="pf-card"><div id="ref-host" class="trib-host"></div></div>
    </div>
    <div class="tab-pane" data-pane="historico" hidden>
      <div id="pf-hist-host"><p class="hint">Carregando…</p></div>
    </div>` : ''}
    <div class="tab-pane" data-pane="controle" hidden><div class="pf-card">
      ${showGrade ? `
        <h3 class="section-title">Grade (cor / tamanho)</h3>
        <div class="form-grid">
          <label>Cor (nível 1)
            <select id="g-cor" ${editarFicha ? '' : 'disabled'}>
              <option value="">—</option>
              ${(state.niveis.nivel1 || []).map((n) => `<option value="${n.id}" ${Number(n.id) === Number(it.id_nivel1) ? 'selected' : ''}>${escapeHtml(n.descricao)}</option>`).join('')}
            </select>
          </label>
          <label>Tamanho (nível 2)
            <select id="g-tam" ${editarFicha ? '' : 'disabled'}>
              <option value="">—</option>
              ${(state.niveis.nivel2 || []).map((n) => `<option value="${n.id}" ${Number(n.id) === Number(it.id_nivel2) ? 'selected' : ''}>${escapeHtml(n.descricao)}</option>`).join('')}
            </select>
          </label>
        </div>
      ` : ''}
      ${showLote ? `
        <h3 class="section-title">Lotes</h3>
        <table class="table">
          <thead><tr><th>Lote</th><th>Validade</th><th>Qtd</th></tr></thead>
          <tbody>
            ${(it.lotes || []).map((l) => `<tr><td>${escapeHtml(l.num_lote)}</td><td>${fmtDate(l.dt_validade)}</td><td>${fmtNum(l.qtd_atual)}</td></tr>`).join('') || '<tr><td colspan="3">Sem lotes</td></tr>'}
          </tbody>
        </table>
      ` : ''}
      ${showSerial ? `
        <h3 class="section-title">Seriais</h3>
        <table class="table">
          <thead><tr><th>Serial</th><th>Status</th></tr></thead>
          <tbody>
            ${(it.seriais || []).map((s) => `<tr><td>${escapeHtml(s.num_serial)}</td><td>${escapeHtml(s.status)}</td></tr>`).join('') || '<tr><td colspan="2">Sem seriais</td></tr>'}
          </tbody>
        </table>
      ` : ''}
    </div></div>
    </div>
    </div>
    ${desktop ? `
    <div class="pf-card pf-rodape ficha-aside-actions">
      <span class="pf-rodape-info">${state.isNovo ? 'Cadastro novo' : (ex.dt_cadastro ? `Cadastrado em ${escapeHtml(fmtDate(ex.dt_cadastro))}` : '')}</span>
      <button type="button" class="btn" id="btn-cancelar-produto-rodape">Cancelar</button>
      <button type="button" class="btn primary" id="btn-salvar-produto-aside">${state.isNovo ? 'Cadastrar produto' : 'Salvar alterações'}</button>
    </div>` : ''}
  `;

  $$('.tab', $('#estoque-detalhe')).forEach((tab) => {
    tab.addEventListener('click', () => {
      $$('.tab', $('#estoque-detalhe')).forEach((t) => t.classList.remove('active'));
      tab.classList.add('active');
      $$('.tab-pane', $('#estoque-detalhe')).forEach((p) => {
        p.hidden = p.dataset.pane !== tab.dataset.tab;
      });
      if (tab.dataset.tab === 'fiscal' || tab.dataset.tab === 'tributos' || tab.dataset.tab === 'reforma') loadTributosProduto(it, editarFicha);
      if (tab.dataset.tab === 'historico') carregarHistoricoFicha(it);
    });
  });

  const qAtual = $('#q-atual');
  const qAdd = $('#q-add');
  const qRem = $('#q-rem');
  const qNova = $('#q-nova');
  const qDeltaLbl = $('#q-delta-lbl');
  const base = Number(it.qtd_atual || 0);
  const uniTxt = it.uni_medida || 'UN';
  let syncing = false;
  state.qtdModo = 'delta';
  state.manageQtdEditada = false;
  state.managePrecoEditado = false;

  function paintDiff(delta) {
    const box = $('#q-diff');
    const d = Number.isFinite(delta) ? delta : 0;
    if (box) {
      box.textContent = d === 0 ? '0' : `${d > 0 ? '+' : ''}${fmtNum(d)} ${uniTxt}`;
      box.className = `diff-box ${d > 0 ? 'pos' : d < 0 ? 'neg' : ''}`;
    }
    if (qDeltaLbl) {
      qDeltaLbl.textContent = d === 0 ? '0' : `${d > 0 ? '+' : ''}${fmtNum(d)}`;
      qDeltaLbl.classList.toggle('is-neg', d < 0);
    }
  }

  let deltaAtual = 0;
  function applyDelta(delta, { manterNova = false } = {}) {
    const d = Number.isFinite(delta) ? Number(delta.toFixed(6)) : 0;
    deltaAtual = d;
    syncing = true;
    if (qAdd) qAdd.value = fmtMoney2(d > 0 ? d : 0);
    if (qRem) qRem.value = fmtMoney2(d < 0 ? Math.abs(d) : 0);
    if (qAtual) qAtual.value = fmtMoney2(base + d);
    if (qNova && !manterNova) qNova.value = fmtMoney2(base + d);
    syncing = false;
    paintDiff(d);
    const qManage = $('#q-manage');
    if (state.isNovo && it.sincroniza_produto && qManage && !state.manageQtdEditada) {
      qManage.value = fmtMoney2(base + d);
    }
  }

  function updateDiffFromAddRem() {
    if (syncing) return;
    const add = parseBrMoney(qAdd?.value ?? 0);
    const rem = parseBrMoney(qRem?.value ?? 0);
    applyDelta(add - rem);
  }

  function updateAddRemFromAtual() {
    if (syncing || !qAtual) return;
    applyDelta(parseBrMoney(qAtual.value) - base);
  }

  qAdd?.addEventListener('input', () => { state.qtdModo = 'delta'; updateDiffFromAddRem(); });
  qRem?.addEventListener('input', () => { state.qtdModo = 'delta'; updateDiffFromAddRem(); });
  qAtual?.addEventListener('input', () => { state.qtdModo = 'absoluto'; updateAddRemFromAtual(); });
  // O campo é do usuário enquanto ele digita (pode ficar vazio); só formata ao sair.
  qNova?.addEventListener('focus', () => qNova.select());
  qNova?.addEventListener('input', () => {
    if (syncing) return;
    state.qtdModo = 'absoluto';
    const vazio = !String(qNova.value).trim();
    applyDelta(vazio ? 0 : parseBrMoney(qNova.value) - base, { manterNova: true });
  });
  qNova?.addEventListener('blur', () => {
    if (!String(qNova.value).trim()) state.qtdModo = 'delta';
    applyDelta(deltaAtual);
  });
  $('#q-plus')?.addEventListener('click', () => {
    state.qtdModo = 'delta';
    applyDelta(deltaAtual + 1);
  });
  $('#q-minus')?.addEventListener('click', () => {
    state.qtdModo = 'delta';
    applyDelta(deltaAtual - 1);
  });
  const manageBase = state.isNovo ? Number(it.qtd_atual || 0) : Number(it.qtd_manage || 0);
  let manageDelta = 0;
  function paintManage(delta, { manterCampo = false } = {}) {
    const d = Number.isFinite(delta) ? Number(delta.toFixed(6)) : 0;
    manageDelta = d;
    const lbl = $('#q-manage-delta');
    if (lbl) {
      lbl.textContent = d === 0 ? '0' : `${d > 0 ? '+' : ''}${fmtNum(d)}`;
      lbl.classList.toggle('is-neg', d < 0);
    }
    const campo = $('#q-manage');
    if (campo && !manterCampo) campo.value = fmtMoney2(manageBase + d);
    const diff = $('#q-manage-diff');
    if (diff) {
      diff.textContent = d === 0 ? '0' : `${d > 0 ? '+' : ''}${fmtNum(d)} ${it.uni_medida || 'UN'}`;
      diff.className = `diff-box ${d > 0 ? 'pos' : d < 0 ? 'neg' : ''}`;
    }
  }
  $('#q-manage-plus')?.addEventListener('click', () => {
    state.manageQtdEditada = true;
    paintManage(manageDelta + 1);
  });
  $('#q-manage-minus')?.addEventListener('click', () => {
    state.manageQtdEditada = true;
    paintManage(manageDelta - 1);
  });
  $('#q-manage')?.addEventListener('input', () => {
    state.manageQtdEditada = true;
    const vazio = !String($('#q-manage').value).trim();
    paintManage(vazio ? 0 : parseBrMoney($('#q-manage').value) - manageBase, { manterCampo: true });
  });
  $('#m-venda')?.addEventListener('input', () => { state.managePrecoEditado = true; });
  $('#m-custo')?.addEventListener('input', () => { state.managePrecoEditado = true; });
  $('#btn-salvar-contagem')?.addEventListener('click', () => $('#btn-salvar-produto')?.click());
  $('#btn-salvar-produto-aside')?.addEventListener('click', () => $('#btn-salvar-produto')?.click());
  $('#btn-cancelar-produto-aside')?.addEventListener('click', () => $('#btn-cancelar-produto')?.click());
  applyDelta(0);

  if (!desktop && !state.isNovo) {
    const qTab = $('#estoque-detalhe .tab[data-tab="quantidade"]');
    qTab?.click();
  }

  $('#btn-toggle-status')?.addEventListener('click', async () => {
    const atual = String(it.status || 'A').toUpperCase() === 'I' ? 'I' : 'A';
    const proximo = atual === 'I' ? 'A' : 'I';
    const ok = confirm(proximo === 'I'
      ? 'Inativar este produto na base (STATUS = I)?'
      : 'Ativar este produto na base (STATUS = A)?');
    if (!ok) return;
    const res = await api(`/estoque/${it.id_identificador}`, {
      method: 'PUT',
      body: { status: proximo },
    });
    if (!res.ok) return showMsg(res.error || 'Erro ao alterar status');
    it.status = proximo;
    if ($('#f-status')) $('#f-status').value = proximo;
    showToast(proximo === 'I' ? 'Produto inativado.' : 'Produto ativado.');
    renderDetalhe();
  });

  $('#btn-scan-ficha-barras')?.addEventListener('click', () => {
    if ($('#btn-scan-ficha-barras').disabled) return;
    startScanner('ficha');
  });

  $('#btn-condicionais-prod')?.addEventListener('click', () => {
    if (Number(it.qtd_reserv) > 0) window.Condicionais?.abrirDoProduto(it.id_identificador);
  });
  $('#btn-historico-prod')?.addEventListener('click', () => abrirHistoricoProduto(it));
  $('#btn-cancelar-produto-rodape')?.addEventListener('click', () => $('#btn-cancelar-produto')?.click());
  $('#pf-obs-editar')?.addEventListener('click', () => {
    $('#estoque-detalhe .tab[data-tab="ficha"]')?.click();
    const obs = $('#f-obs');
    obs?.scrollIntoView({ block: 'center', behavior: 'smooth' });
    obs?.focus();
  });
  const recalcularMargens = () => {
    const venda = parseBrMoney($('#p-venda')?.value);
    const custoEl = $('#p-custo');
    const custo = custoEl && !custoEl.classList.contains('masked') ? parseBrMoney(custoEl.value) : Number(it.prc_custo || 0);
    if ($('#p-margem')) $('#p-margem').textContent = verCusto ? fmtMargemVenda(venda, custo) : '—';
    if ($('#p-markup')) $('#p-markup').textContent = fmtMargem(venda, custo).replace('.', ',');
    const atac = parseBrMoney($('#p-atacado')?.value);
    if ($('#p-margem-atacado')) $('#p-margem-atacado').textContent = atac ? fmtMargemVenda(atac, custo) : '—';
  };
  ['#p-venda', '#p-custo', '#p-atacado'].forEach((sel) => $(sel)?.addEventListener('input', recalcularMargens));
  recalcularMargens();
  preencherSubgruposFicha(it);
  $('#f-grupo')?.addEventListener('change', () => preencherSubgruposFicha({ ...it, id_grupo: Number($('#f-grupo').value) || null, extras: { ...(it.extras || {}), id_subgrupo: Number($('#f-subgrupo')?.value) || null } }));
  $('#btn-novo-grupo')?.addEventListener('click', async () => {
    const nome = await showPrompt({ message: 'Nome do novo grupo:' });
    if (!nome) return;
    const res = await api('/grupos', { method: 'POST', body: { descricao: nome } });
    if (!res.ok) return showMsg(res.error || 'Erro ao criar grupo');
    const idNovo = Number(res.grupo?.id_grupo);
    if (!idNovo) return;
    if (!state.grupos.some((g) => Number(g.id_grupo) === idNovo)) state.grupos.push(res.grupo);
    const sel = $('#f-grupo');
    let opt = [...sel.options].find((o) => Number(o.value) === idNovo);
    if (!opt) {
      opt = document.createElement('option');
      opt.value = idNovo;
      opt.textContent = res.grupo.descricao;
      sel.appendChild(opt);
    }
    sel.value = String(idNovo);
    if (res.grupo.existente) showToast('Esse grupo já existia e foi selecionado');
  });
}

async function loadUsuarios() {
  const res = await api('/usuarios');
  state.usuarios = res.usuarios || [];
  state.modulos = res.modulos || state.modulos;
  renderUsuarios();
}

let usuarioEditando = null;
let usuarioSnapshot = '';

const USR_DESKTOP = () => window.matchMedia('(min-width: 900px)').matches;

function fecharUsuario() {
  usuarioEditando = null;
  usuarioSnapshot = '';
  const drawer = $('#user-drawer');
  const back = $('#user-drawer-back');
  if (drawer) drawer.hidden = true;
  if (back) back.hidden = true;
  if ($('#usr-vazio')) $('#usr-vazio').hidden = false;
  $$('.user-row').forEach((r) => r.classList.remove('on'));
}

/** Valor de uma permissão da ficha: interruptor vira 'true'/'false'; nível (Nenhum/Ver/Editar) vem do campo escondido. */
function permVal(card, chave) {
  const el = $(`[data-perm="${chave}"]`, card);
  if (!el) return undefined;
  return el.type === 'checkbox' ? String(el.checked) : el.value;
}

/** Módulos que o usuário tem liberados (para o resumo na lista). */
function contarModulos(u) {
  if (u.supervisor) return -1;
  const p = u.permissoes || {};
  return ['estoque', 'alteracoes', 'relatorios', 'usuarios', 'importacao', 'compras', 'clientes', 'condicionais', 'servicos',
    'venda_rapida', 'financeiro', 'rank_vendedores', 'central_ofertas', 'massa', 'classificacao_ncm', 'dashboard_padrao', 'dashboard_contador',
    'dashboard_entradas', 'online']
    .filter((k) => (k === 'relatorios' || k === 'clientes' || k === 'condicionais' ? p[k]?.acesso !== false : !!p[k]?.acesso)).length;
}

function iniciaisUsuario(nome) {
  const partes = String(nome || '?').trim().split(/\s+/).filter(Boolean);
  return ((partes[0]?.[0] || '?') + (partes.length > 1 ? partes[partes.length - 1][0] : (partes[0]?.[1] || ''))).toUpperCase();
}

function resumoUsuario(u) {
  if (u.supervisor) return 'Acesso a tudo · senha da MT Automações';
  if (u.mtEntradas) return '<span class="usr-tag roxo">MT Entradas</span> notas de entrada';
  if (u.revenda) return '<span class="usr-tag roxo">Revenda</span> acesso a tudo · senha da revenda';
  const n = contarModulos(u);
  const semSenha = u.temSenha === false ? '<span class="usr-tag aviso">sem senha</span> ' : '';
  return `${semSenha}${n ? `${n} ${n === 1 ? 'módulo liberado' : 'módulos liberados'}` : 'nada liberado'}`;
}

function htmlFormUsuario(u) {
  const p = u.permissoes || {};
  const travado = !!(u.supervisor || u.mtEntradas || u.revenda);
  const sw = (chave, titulo, desc, ligado, opts = {}) => {
    const dis = opts.dis ?? travado;
    return `<label class="usr-linha${dis ? ' travada' : ''}"><span class="usr-txt"><b>${titulo}</b>${desc ? `<small>${desc}</small>` : ''}</span>
      <input type="checkbox" class="usr-sw" data-perm="${chave}" ${ligado ? 'checked' : ''} ${dis ? 'disabled' : ''} aria-label="${escapeAttr(titulo)}" /></label>`;
  };
  const nivel = (chave, titulo, desc, lista, atual) => `<div class="usr-linha${travado ? ' travada' : ''}"><span class="usr-txt"><b>${titulo}</b>${desc ? `<small>${desc}</small>` : ''}</span>
      <span class="usr-seg" role="group" aria-label="${escapeAttr(titulo)}">${lista.map(([v, n]) => `<button type="button" data-nivel="${v}" class="${v === atual ? 'on' : ''}" ${travado ? 'disabled' : ''}>${n}</button>`).join('')}</span>
      <input type="hidden" data-perm="${chave}" value="${escapeAttr(atual)}" /></div>`;
  const NIV = [['nenhum', 'Nenhum'], ['visualizar', 'Ver'], ['editar', 'Editar']];
  const sup = !!u.supervisor;
  const grupo = (titulo, corpo, extra = '') => `<section class="usr-grupo"><header><h3>${titulo}</h3>${extra}</header>${corpo}</section>`;
  const estoqueOn = !!p.estoque?.acesso;
  const senhaPh = u.mtEntradas ? 'Conferida pela MT Automações' : sup ? 'Definida pela MT Automações' : (u.temSenha ? 'Deixe em branco para manter' : 'Definir senha');
  const sub = sup ? 'Supervisor · acesso a tudo' : u.mtEntradas ? 'Usuário de notas de entrada' : u.revenda ? 'Revenda · acesso a tudo' : `Funcionário ${escapeHtml(String(u.id))} no Clipp`;
  const selo = sup || u.mtEntradas || u.revenda ? '' : (u.temSenha ? '<span class="usr-tag ok">senha definida</span>' : '<span class="usr-tag aviso">sem senha</span>');
  return `
    <div class="usr-cab">
      <span class="usr-av grande">${escapeHtml(iniciaisUsuario(u.nome))}</span>
      <div class="usr-cab-nome"><h2>${escapeHtml(u.nome || '')}</h2><p>${sub} ${selo}</p></div>
      <label class="usr-senha">Nova senha<input type="text" class="senha-mascarada" data-field="senha" autocomplete="off" data-1p-ignore="true" data-lpignore="true" placeholder="${senhaPh}" ${travado ? 'disabled' : ''} /></label>
    </div>
    ${u.revenda ? '<p class="usr-aviso">Usuário da revenda: entra com a senha que a revenda definiu pelo link da MT Automações e tem acesso a tudo, menos trocar a senha do supervisor. Os módulos seguem o pacote da revenda.</p>' : ''}
    ${travado && !u.revenda ? `<p class="usr-aviso">${sup ? 'O supervisor tem acesso a tudo. Só o Rank de Vendedores, os dashboards do contador e de entradas, Clientes e Condicionais podem ser trocados.' : 'O usuário MT Entradas é fixo: entra só nas notas de entrada.'}</p>` : ''}
    ${grupo('Estoque', `
      ${nivel('estoque.ficha', 'Ficha do produto', 'Descrição, grupo, NCM, códigos', NIV, p.estoque?.ficha || 'nenhum')}
      ${nivel('estoque.precos', 'Preços', '“Total” também muda custo e margem', [...NIV, ['total', 'Total']], p.estoque?.precos || 'nenhum')}
      ${nivel('estoque.quantidades', 'Quantidades', 'Ajuste de saldo', NIV, p.estoque?.quantidades || 'nenhum')}`,
      `<input type="checkbox" class="usr-sw" data-perm="estoque.acesso" ${estoqueOn ? 'checked' : ''} ${travado ? 'disabled' : ''} aria-label="Acesso ao estoque" />`).replace('<section class="usr-grupo">', `<section class="usr-grupo usr-estoque${estoqueOn ? '' : ' desligado'}">`)}
    <div class="usr-colunas">
      ${grupo('Vendas e serviços', `
        ${sw('clientes.acesso', 'Clientes', 'Consulta e cadastro', p.clientes?.acesso !== false, { dis: false })}
        ${sw('condicionais.acesso', 'Condicionais', '', p.condicionais?.acesso !== false, { dis: false })}
        ${sw('servicos.acesso', 'Serviços (O.S)', 'Quadro e ordens de serviço', sup || !!p.servicos?.acesso)}
        ${sw('venda_rapida.acesso', 'Venda rápida', 'Vender sem abrir O.S, com caixa e forma de pagamento', sup || !!p.venda_rapida?.acesso)}
        ${sw('central_ofertas.acesso', 'Central de ofertas', '', sup || !!p.central_ofertas?.acesso)}
        ${sw('central_ofertas.preco', 'Alterar preço nas ofertas', '', sup || !!p.central_ofertas?.preco)}`)}
      ${grupo('Financeiro', `
        ${sw('financeiro.acesso', 'Financeiro', 'Contas a receber e a pagar, caixa, bancos, pagamentos e comissões', sup || !!p.financeiro?.acesso)}
        ${sw('rank_vendedores.acesso', 'Rank de Vendedores', 'Só aparece para quem estiver marcado, mesmo o supervisor', !!p.rank_vendedores?.acesso, { dis: !!u.mtEntradas })}`)}
      ${grupo('Compras e notas', `
        ${sw('importacao.acesso', 'Notas de entrada', 'Conferir e gravar notas de compra', sup || !!p.importacao?.acesso)}
        ${sw('compras.acesso', 'Consultar compras', 'Notas da SEFAZ', sup || !!p.compras?.acesso)}`)}
      ${grupo('Relatórios e dashboards', `
        ${sw('relatorios.acesso', 'Relatórios', 'Produtos, NCM, serviços, comissões', sup || p.relatorios?.acesso !== false)}
        ${sw('alteracoes.acesso', 'Alterações de saldo', '', sup || !!p.alteracoes?.acesso)}
        ${sw('dashboard_padrao.acesso', 'Dashboard', 'Tela inicial com os números da loja', sup || !!p.dashboard_padrao?.acesso, { dis: sup })}
        ${sw('dashboard_contador.acesso', 'Dashboard do contador', '', !!p.dashboard_contador?.acesso, { dis: false })}
        ${sw('dashboard_entradas.acesso', 'Dashboard de entradas', '', !!p.dashboard_entradas?.acesso, { dis: false })}
        <label class="usr-linha usr-doc${travado ? ' travada' : ''}"><span class="usr-txt"><b>CPF/CNPJ do contador</b><small>Comparado com o painel do contador</small></span>
          <input data-field="documento" value="${escapeAttr(u.documento || '')}" inputmode="numeric" placeholder="Só números" ${travado ? 'disabled' : ''} /></label>`)}
      ${grupo('Administração', `
        ${sw('usuarios.acesso', 'Usuários', 'Esta tela de permissões', sup || !!p.usuarios?.acesso)}
        ${sw('massa.acesso', 'Alteração em massa', '', sup || !!p.massa?.acesso)}
        ${sw('classificacao_ncm.acesso', 'Classificação por NCM', '', sup || !!p.classificacao_ncm?.acesso)}
        ${state.modulos?.online ? sw('online.acesso', 'Acesso pela internet', 'Entrar fora da loja, pelo link online', sup || !!p.online?.acesso, { dis: sup }) : ''}`)}
    </div>`;
}

function estadoFicha(card) {
  return JSON.stringify($$('[data-perm], [data-field]', card).map((el) => (el.type === 'checkbox' ? el.checked : el.value)));
}

function atualizarPendentes() {
  const card = $('#user-drawer-body .user-card');
  const el = $('#usr-pendente');
  if (!card || !el) return;
  const atual = JSON.parse(estadoFicha(card));
  const antes = JSON.parse(usuarioSnapshot || '[]');
  const n = atual.filter((v, i) => v !== antes[i]).length;
  el.innerHTML = n ? `<b>${n} ${n === 1 ? 'alteração' : 'alterações'}</b> ainda não ${n === 1 ? 'salva' : 'salvas'} neste usuário` : 'Nenhuma alteração pendente';
  el.classList.toggle('pendente', n > 0);
  if ($('#usr-descartar')) $('#usr-descartar').disabled = !n;
}

function fichaSuja() {
  const card = $('#user-drawer-body .user-card');
  return !!(card && usuarioSnapshot && estadoFicha(card) !== usuarioSnapshot);
}

function abrirUsuario(idx, { semPerguntar = false } = {}) {
  const u = state.usuarios[idx];
  if (!u) return;
  if (!semPerguntar && usuarioEditando !== idx && fichaSuja() && !confirm('Descartar as alterações não salvas deste usuário?')) return;
  usuarioEditando = idx;
  const titulo = $('#user-drawer-titulo');
  const corpo = $('#user-drawer-body');
  if (titulo) titulo.textContent = u.nome || 'Usuário';
  if (corpo) corpo.innerHTML = `<div class="user-card" data-idx="${idx}">${htmlFormUsuario(u)}</div>`;
  const card = $('.user-card', corpo);
  card.addEventListener('click', (e) => {
    const b = e.target.closest('[data-nivel]');
    if (!b || b.disabled) return;
    const linha = b.closest('.usr-linha');
    $$('[data-nivel]', linha).forEach((x) => x.classList.toggle('on', x === b));
    $('input[type="hidden"]', linha).value = b.dataset.nivel;
    atualizarPendentes();
  });
  card.addEventListener('change', (e) => {
    if (e.target.matches('[data-perm="estoque.acesso"]')) $('.usr-estoque', card)?.classList.toggle('desligado', !e.target.checked);
    atualizarPendentes();
  });
  card.addEventListener('input', atualizarPendentes);
  usuarioSnapshot = estadoFicha(card);
  atualizarPendentes();
  $$('.user-row').forEach((r) => r.classList.toggle('on', Number(r.dataset.idx) === idx));
  if ($('#usr-vazio')) $('#usr-vazio').hidden = true;
  const drawer = $('#user-drawer');
  const back = $('#user-drawer-back');
  if (drawer) drawer.hidden = false;
  if (back) back.hidden = USR_DESKTOP();
  if (drawer) drawer.scrollTop = 0;
}

function renderUsuarios() {
  const box = $('#usuarios-lista');
  const idAberto = usuarioEditando != null ? state.usuarios[usuarioEditando]?.id : null;
  box.innerHTML = state.usuarios.map((u, idx) => `
    <button type="button" class="user-row usr-item" data-idx="${idx}">
      <span class="usr-av${u.supervisor ? ' sup' : u.mtEntradas || u.revenda ? ' mt' : ''}">${escapeHtml(iniciaisUsuario(u.nome))}</span>
      <span class="usr-item-txt"><strong>${escapeHtml(u.nome || '')}</strong><small>${resumoUsuario(u)}</small></span>
    </button>`).join('') || '<p class="hint">Nenhum usuário.</p>';
  box.querySelectorAll('.user-row').forEach((btn) => {
    btn.addEventListener('click', () => abrirUsuario(Number(btn.dataset.idx)));
  });
  fecharUsuario();
  applyUsuariosFiltros();
  // No computador a ficha fica ao lado da lista: reabre o usuário que estava aberto, ou o primeiro.
  if (USR_DESKTOP() && state.usuarios.length) {
    const idx = Math.max(0, state.usuarios.findIndex((u) => idAberto != null && u.id === idAberto));
    abrirUsuario(idx, { semPerguntar: true });
  }
}

function applyUsuariosFiltros() {
  const qUser = String($('#busca-usuarios')?.value || '').trim().toLowerCase();
  $$('.user-row').forEach((row) => {
    const nome = row.querySelector('strong')?.textContent || '';
    row.hidden = !!(qUser && !nome.toLowerCase().includes(qUser));
  });
}

$('#busca-usuarios')?.addEventListener('input', applyUsuariosFiltros);
$('#busca-permissoes')?.addEventListener('input', applyUsuariosFiltros);

const PERM_LABELS = {
  nenhum: 'Nenhum',
  visualizar: 'Visualizar',
  editar: 'Editar',
  total: 'Total',
};

function permOptions(list, current) {
  return list.map((v) => {
    const label = PERM_LABELS[v] || (String(v).charAt(0).toUpperCase() + String(v).slice(1));
    return `<option value="${v}" ${v === current ? 'selected' : ''}>${label}</option>`;
  }).join('');
}

$('#btn-salvar-usuarios').addEventListener('click', async () => {
  const cardAberto = $('#user-drawer-body .user-card');
  const usuarios = state.usuarios.map((u, idx) => {
    const card = idx === usuarioEditando ? cardAberto : null;
    if (!card) {
      return {
        id: u.id,
        nome: u.nome,
        supervisor: !!u.supervisor,
        permissoes: u.permissoes,
        documento: String(u.documento || '').replace(/\D/g, ''),
      };
    }
    const next = {
      id: u.id,
      nome: u.nome,
      supervisor: !!u.supervisor,
      permissoes: {
        estoque: {
          acesso: permVal(card, 'estoque.acesso') === 'true',
          ficha: permVal(card, 'estoque.ficha'),
          precos: permVal(card, 'estoque.precos'),
          quantidades: permVal(card, 'estoque.quantidades'),
        },
        alteracoes: {
          acesso: permVal(card, 'alteracoes.acesso') === 'true',
        },
        relatorios: {
          acesso: permVal(card, 'relatorios.acesso') !== 'false',
        },
        usuarios: {
          acesso: permVal(card, 'usuarios.acesso') === 'true',
        },
        importacao: {
          acesso: permVal(card, 'importacao.acesso') === 'true',
        },
        compras: {
          acesso: permVal(card, 'compras.acesso') === 'true',
        },
        clientes: {
          acesso: permVal(card, 'clientes.acesso') !== 'false',
        },
        condicionais: {
          acesso: permVal(card, 'condicionais.acesso') === 'true',
        },
        central_ofertas: {
          acesso: permVal(card, 'central_ofertas.acesso') === 'true',
          preco: permVal(card, 'central_ofertas.preco') === 'true',
        },
        servicos: {
          acesso: permVal(card, 'servicos.acesso') === 'true',
        },
        financeiro: {
          acesso: permVal(card, 'financeiro.acesso') === 'true',
        },
        venda_rapida: {
          acesso: permVal(card, 'venda_rapida.acesso') === 'true',
        },
        rank_vendedores: {
          acesso: permVal(card, 'rank_vendedores.acesso') === 'true',
        },
        massa: {
          acesso: permVal(card, 'massa.acesso') === 'true',
        },
        classificacao_ncm: {
          acesso: permVal(card, 'classificacao_ncm.acesso') === 'true',
        },
        dashboard_padrao: {
          acesso: permVal(card, 'dashboard_padrao.acesso') === 'true',
        },
        dashboard_contador: {
          acesso: permVal(card, 'dashboard_contador.acesso') === 'true',
        },
        dashboard_entradas: {
          acesso: permVal(card, 'dashboard_entradas.acesso') === 'true',
        },
      },
      documento: String($('[data-field="documento"]', card)?.value || '').replace(/\D/g, ''),
    };
    if ($('[data-perm="online.acesso"]', card)) next.permissoes.online = { acesso: permVal(card, 'online.acesso') === 'true' };
    const senha = $('[data-field="senha"]', card)?.value;
    if (senha) next.senha = senha;
    return next;
  });
  const authz = await pedirAutorizacao();
  if (!authz) return;
  const corpo = { usuarios };
  if (authz.tipo === 'revenda') corpo.revendaSenha = authz.senha;
  else corpo.supervisorSenha = authz.senha;
  let res = await api('/usuarios', { method: 'POST', body: corpo });
  if (!res.ok && res.code === 'TROCAR_SENHA_REVENDA') {
    const nova = await showPrompt({ message: 'Primeiro acesso da revenda. Defina a senha nova (letras e números, 8 ou mais):', password: true });
    if (nova == null) return;
    const deNovo = await showPrompt({ message: 'Repita a senha nova da revenda:', password: true });
    if (deNovo == null) return;
    if (nova !== deNovo) return showMsg('As senhas não conferem.');
    if (nova.length < 8 || !/[A-Za-z]/.test(nova) || !/\d/.test(nova)) {
      return showMsg('A senha precisa ter pelo menos 8 caracteres, com letras e números.');
    }
    res = await api('/usuarios', { method: 'POST', body: { ...corpo, revendaNova: nova } });
  }
  if (!res.ok) return showMsg(res.error || 'Erro ao salvar');
  state.usuarios = res.usuarios;
  const eu = (res.usuarios || []).find((u) => Number(u.id) === Number(state.usuario?.id));
  if (eu?.permissoes && state.usuario) {
    state.usuario.permissoes = eu.permissoes;
    const showCond = can('condicionais', 'acesso');
    if ($('#nav-condicionais')) $('#nav-condicionais').hidden = !showCond;
    if ($('#nav-condicionais-mobile')) $('#nav-condicionais-mobile').hidden = !showCond;
    const showCentral = !!state.centralOfertas && can('central_ofertas', 'acesso');
    if ($('#nav-central-ofertas')) $('#nav-central-ofertas').hidden = !showCentral;
    if ($('#nav-central-ofertas-mobile')) $('#nav-central-ofertas-mobile').hidden = !showCentral;
    if ($('#dash-central-ofertas')) $('#dash-central-ofertas').hidden = !showCentral;
    mostrarNavServicos();
    mostrarNavFinanceiro();
    const showCompras = !!state.consultarCompras && can('compras', 'acesso');
    if ($('#nav-compras')) $('#nav-compras').hidden = !showCompras;
    if ($('#nav-compras-mobile')) $('#nav-compras-mobile').hidden = !showCompras;
    if ($('#dash-compras')) $('#dash-compras').hidden = !showCompras;
    const showMassa = !!state.alteracaoMassa && can('massa', 'acesso');
    if ($('#nav-contador')) $('#nav-contador').hidden = !showMassa;
    if ($('#nav-contador-mobile')) $('#nav-contador-mobile').hidden = !showMassa;
    const showRel = can('relatorios', 'acesso');
    ['nav-relatorios', 'nav-relatorios-mobile'].forEach((id) => {
      const el = document.getElementById(id);
      if (el) el.hidden = !showRel;
    });
    if ($('#nav-secao-relatorios')) $('#nav-secao-relatorios').hidden = !(showRel || can('alteracoes', 'acesso'));
    const showClassificacao = !!state.classificacaoNcm && can('classificacao_ncm', 'acesso');
    if ($('#nav-classificacao')) $('#nav-classificacao').hidden = !showClassificacao;
    if ($('#nav-classificacao-mobile')) $('#nav-classificacao-mobile').hidden = !showClassificacao;
    if ($('#dash-classificacao')) $('#dash-classificacao').hidden = !showClassificacao;
  }
  renderUsuarios();
  showToast('Usuários atualizados.');
});
$('#user-drawer-salvar')?.addEventListener('click', () => $('#btn-salvar-usuarios')?.click());
$('#user-drawer-fechar')?.addEventListener('click', fecharUsuario);
$('#user-drawer-back')?.addEventListener('click', fecharUsuario);
$('#usr-descartar')?.addEventListener('click', () => { if (usuarioEditando != null) abrirUsuario(usuarioEditando, { semPerguntar: true }); });

function fmtDataHora(data, hora, dataHoraPronta) {
  const ready = String(dataHoraPronta || '').trim();
  if (/^\d{2}\/\d{2}\/\d{4} \d{2}:\d{2}:\d{2}$/.test(ready)) return ready;
  if (/^\d{2}\/\d{2}\/\d{4}$/.test(ready)) return ready;

  const pad = (n) => String(Math.trunc(Number(n) || 0)).padStart(2, '0');

  let y; let mo; let d;
  if (data != null && data !== '') {
    const s = String(data);
    let m = s.match(/^(\d{4})-(\d{2})-(\d{2})/);
    if (m) { y = +m[1]; mo = +m[2]; d = +m[3]; }
    else {
      m = s.match(/^(\d{2})\/(\d{2})\/(\d{4})/);
      if (m) { d = +m[1]; mo = +m[2]; y = +m[3]; }
    }
  }
  if (!y) return ready || '—';

  let hh = 0; let mi = 0; let ss = 0; let hasTime = false;
  if (hora != null && hora !== '') {
    const s = String(hora).trim();
    let m = s.match(/T(\d{2}):(\d{2}):(\d{2})/i);
    if (!m) m = s.match(/^(\d{1,2}):(\d{2})(?::(\d{2}))?(?:\.\d+)?$/);
    if (!m) m = s.match(/\s(\d{1,2}):(\d{2})(?::(\d{2}))?/);
    if (m) {
      hasTime = true;
      hh = +m[1]; mi = +m[2]; ss = +(m[3] || 0);
    }
  }

  const datePart = `${pad(d)}/${pad(mo)}/${y}`;
  return hasTime ? `${datePart} ${pad(hh)}:${pad(mi)}:${pad(ss)}` : datePart;
}

async function loadAlteracoes() {
  const box = $('#alteracoes-lista');
  if (box) box.innerHTML = '<p class="empty">Carregando…</p>';
  const dias = Number($('#alt-dias')?.value || 30);
  const q = String($('#alt-busca')?.value || '').trim();
  const todos = state.usuario?.supervisor && $('#alt-escopo')?.value === 'todos';
  const tipo = state.alteracoesTipo || 'todos';
  const params = new URLSearchParams({
    todos: todos ? '1' : '0',
    dias: String(dias),
    tipo,
    q,
  });
  const res = await api(`/alteracoes?${params.toString()}`);
  if (!res.ok) {
    if (box) box.innerHTML = `<p class="empty">${escapeHtml(res.error || 'Erro ao carregar')}</p>`;
    return;
  }
  state.alteracoesLista = res.itens || [];
  renderAlteracoes();
}

function tipoAlteracaoLabel(tipo) {
  const map = {
    quantidade: 'Quantidade',
    precos: 'Preços',
    ficha: 'Ficha',
    cadastro: 'Cadastro',
    notas: 'Nota lançada',
  };
  return map[tipo] || tipo || 'Alteração';
}

async function abrirResumoNotaLancada(idNf) {
  const id = Number(idNf);
  if (!id) return;
  const res = await api(`/importacao/notas/${id}/resumo`);
  if (!res.ok || !res.nota) {
    showMsg(res.error || 'Não foi possível carregar o resumo da nota.');
    return;
  }
  const n = res.nota;
  const entrada = n.entrada === 'Gestor' ? 'Gestor' : 'Clipp';
  const qtdEstoque = n.qtd_estoque != null
    ? Number(n.qtd_estoque)
    : (n.itens || []).reduce((acc, it) => acc + Number(it.qtd || 0), 0);
  const linhas = (n.itens || []).map((it) => {
    const desc = it.descricao || `ID ${it.id_identificador || '—'}`;
    return `${it.num_item || '—'} · ${desc}  ${fmtNum(it.qtd)} ${it.uni_medida || ''}  ${fmtMoney(it.vlr_total)}`;
  });
  const fin = Array.isArray(n.financeiro) ? n.financeiro : [];
  const finLinhas = fin.length
    ? fin.map((p) => `${p.documento || 'Parcela'}  venc. ${fmtDate(p.dt_vencto)}  ${fmtMoney(p.valor)}`)
    : ['sem parcelas'];
  const texto = [
    `NF ${n.nf_numero}/${n.nf_serie || '1'}`,
    `Fornecedor: ${n.fornecedor_nome || '—'}`,
    n.fornecedor_cnpj ? `CNPJ: ${n.fornecedor_cnpj}` : '',
    `Entrada no ${entrada}  ·  ${fmtDate(n.dt_entrada)}  ·  Emissão: ${fmtDate(n.dt_emissao)}`,
    `Estoque: ${n.qtd_itens || (n.itens || []).length} itens · qtd ${fmtNum(qtdEstoque)} · ${fmtMoney(n.vlr_itens)}`,
    `Financeiro: ${fmtMoney(n.vlr_financeiro != null ? n.vlr_financeiro : fin.reduce((acc, p) => acc + Number(p.valor || 0), 0))}`,
    ...finLinhas,
    n.status ? `Status: ${n.status}` : '',
    '',
    linhas.length ? linhas.join('\n') : 'Sem itens de estoque.',
  ].filter((x, i, arr) => x !== '' || arr[i + 1] !== '').join('\n');
  showMsg(texto);
}

function renderAlteracoes() {
  const box = $('#alteracoes-lista');
  if (!box) return;
  const listPanel = box.closest('.list-panel') || box.parentElement;
  let head = listPanel.querySelector('.list-panel-head');
  if (!head) {
    head = document.createElement('div');
    head.className = 'list-panel-head';
    head.innerHTML = '<strong>Movimentações</strong><span data-count></span>';
    listPanel.insertBefore(head, box);
  }
  const n = state.alteracoesLista.length;
  const tipoLabel = tipoAlteracaoLabel(state.alteracoesTipo === 'todos' ? '' : state.alteracoesTipo);
  head.querySelector('strong').textContent = state.alteracoesTipo === 'todos' ? 'Todas as alterações' : tipoLabel;
  head.querySelector('[data-count]').textContent = `${n} registro${n === 1 ? '' : 's'}`;

  if (!n) {
    box.innerHTML = '<p class="empty">Nenhuma alteração encontrada neste filtro</p>';
    return;
  }

  box.innerHTML = state.alteracoesLista.map((it) => {
    const tipo = it.tipo || 'ficha';
    const isQty = tipo === 'quantidade';
    const diff = Number(it.diferenca || 0);
    const lados = isQty && it.clipp_dif != null && it.manage_dif != null
      ? `Clipp ${fmtDeltaQtd(it.clipp_dif)} Manage ${fmtDeltaQtd(it.manage_dif)}`
      : '';
    const side = lados
      ? `<span class="stock-badge ${Number(it.clipp_dif) < 0 || Number(it.manage_dif) < 0 ? 'zero' : (Number(it.clipp_dif) > 0 || Number(it.manage_dif) > 0 ? 'ok' : '')}">${escapeHtml(lados)}</span>`
      : isQty
      ? `<span class="stock-badge ${diff > 0 ? 'ok' : diff < 0 ? 'zero' : ''}">${diff > 0 ? '+' : ''}${fmtNum(diff)} ${escapeHtml(it.uni_medida || '')}</span>
         <span class="item-price">${fmtNum(it.saldo_antigo)} → ${fmtNum(it.saldo_novo)}</span>`
      : `<span class="chip-tipo ${escapeAttr(tipo)}">${escapeHtml(tipoAlteracaoLabel(tipo))}</span>
         <span class="item-price">${escapeHtml(it.resumo || '—')}</span>`;
    const detalhe = it.detalhe || (isQty ? '' : '');
    return `
      <div class="item-row alt-row ${tipo === 'notas' ? 'is-clickable' : ''}" ${tipo === 'notas' ? `data-nf="${escapeAttr(it.id_estoque)}"` : ''}>
        <div class="item-avatar alt-${escapeAttr(tipo)}" aria-hidden="true">${isQty ? 'Δ' : tipo === 'precos' ? 'R$' : tipo === 'cadastro' ? '+' : 'F'}</div>
        <div class="item-main">
          <strong title="${escapeAttr(it.descricao)}">${escapeHtml(it.descricao || 'Produto')}</strong>
          <div class="item-meta">
            <span class="chip">${escapeHtml(fmtDataHora(it.data, it.hora, it.data_hora))}</span>
            <span class="chip">#${it.id_estoque || '—'}</span>
            ${it.cod_barras ? `<span class="chip">${escapeHtml(it.cod_barras)}</span>` : ''}
            <span class="chip">${escapeHtml(it.funcionario || '—')}</span>
            ${tipo === 'notas' && it.entrada ? `<span class="chip">${escapeHtml(it.entrada)}</span>` : ''}
            ${state.alteracoesTipo === 'todos' ? `<span class="chip chip-tipo ${escapeAttr(tipo)}">${escapeHtml(tipoAlteracaoLabel(tipo))}</span>` : ''}
          </div>
          ${detalhe ? `<p class="alt-obs">${escapeHtml(detalhe)}</p>` : ''}
          ${it.observacao && it.observacao !== detalhe ? `<p class="alt-obs">${escapeHtml(it.observacao)}</p>` : ''}
        </div>
        <div class="item-side">${side}</div>
      </div>`;
  }).join('');

  $$('.alt-row[data-nf]', box).forEach((row) => {
    row.addEventListener('click', () => abrirResumoNotaLancada(row.dataset.nf));
  });
}

$('#btn-buscar-alt')?.addEventListener('click', () => loadAlteracoes());
$('#alt-dias')?.addEventListener('change', () => loadAlteracoes());
$('#alt-escopo')?.addEventListener('change', () => loadAlteracoes());
$('#alt-busca')?.addEventListener('keydown', (e) => {
  if (e.key === 'Enter') loadAlteracoes();
});
$('#alt-busca')?.addEventListener('input', () => {
  const btn = $('#btn-limpar-alt');
  if (btn) btn.hidden = !String($('#alt-busca').value || '').trim();
});
$('#btn-limpar-alt')?.addEventListener('click', () => {
  if ($('#alt-busca')) $('#alt-busca').value = '';
  const btn = $('#btn-limpar-alt');
  if (btn) btn.hidden = true;
  loadAlteracoes();
});
$$('#alt-tabs [data-alt-tipo]').forEach((btn) => {
  btn.addEventListener('click', () => {
    state.alteracoesTipo = btn.dataset.altTipo || 'todos';
    $$('#alt-tabs [data-alt-tipo]').forEach((b) => b.classList.toggle('active', b === btn));
    loadAlteracoes();
  });
});
$('#btn-exportar-alt')?.addEventListener('click', () => exportarAlteracoesPdf());

function exportarAlteracoesPdf() {
  const list = state.alteracoesLista || [];
  const titulo = `Alterações — ${tipoAlteracaoLabel(state.alteracoesTipo === 'todos' ? '' : state.alteracoesTipo) || 'Todas'}`;
  const rows = list.map((it) => `<tr>
      <td>${escapeHtml(fmtDataHora(it.data, it.hora, it.data_hora))}</td>
      <td>${escapeHtml(tipoAlteracaoLabel(it.tipo))}</td>
      <td>${escapeHtml(it.descricao || '')}</td>
      <td>${escapeHtml(it.detalhe || it.resumo || '')}</td>
      <td>${escapeHtml(it.funcionario || '')}</td>
    </tr>`).join('') || '<tr><td colspan="5">Nenhum registro</td></tr>';
  const html = `<!DOCTYPE html><html lang="pt-BR"><head><meta charset="utf-8"><title>${escapeHtml(titulo)}</title>
    <style>body{font-family:sans-serif;padding:16px;color:#222}h1{font-size:18px}table{width:100%;border-collapse:collapse;font-size:12px}
    th,td{border:1px solid #ccc;padding:6px;text-align:left}th{background:#eee}</style></head>
    <body><h1>${escapeHtml(titulo)}</h1><p>${list.length} registro(s)</p>
    <table><thead><tr><th>Data</th><th>Tipo</th><th>Produto / NF</th><th>Detalhe</th><th>Usuário</th></tr></thead>
    <tbody>${rows}</tbody></table></body></html>`;
  if (window.ExportarTabela?.abrirPdf) {
    window.ExportarTabela.abrirPdf({
      titulo,
      empresa: state.emitente?.nome_fanta || '',
      usuario: state.usuario?.nome || '',
      colunas: [
        { id: 'quando', titulo: 'Data', largura: '16%' },
        { id: 'tipo', titulo: 'Tipo', largura: '12%' },
        { id: 'descricao', titulo: 'Produto / NF', largura: '24%' },
        { id: 'detalhe', titulo: 'Detalhe', largura: '34%' },
        { id: 'usuario', titulo: 'Usuário', largura: '14%' },
      ],
      linhas: list.map((it) => ({
        quando: fmtDataHora(it.data, it.hora, it.data_hora),
        tipo: tipoAlteracaoLabel(it.tipo),
        descricao: it.descricao || '',
        detalhe: it.detalhe || it.resumo || '',
        usuario: it.funcionario || '',
      })),
    });
    return;
  }
  if (window.GestorApp && typeof window.GestorApp.printHtml === 'function') {
    window.GestorApp.printHtml(titulo, html);
    return;
  }
  showMsg('Não foi possível abrir a prévia do PDF.');
}

function stopScanner() {
  if (scanControls?.timer) clearInterval(scanControls.timer);
  if (scanControls?.hintTimer) clearTimeout(scanControls.hintTimer);
  if (scanControls?.zx?.stop) {
    try { scanControls.zx.stop(); } catch { /* ignore */ }
  }
  if (scanControls?.reader?.reset) {
    try { scanControls.reader.reset(); } catch { /* ignore */ }
  }
  if (scanControls?.stream) {
    scanControls.stream.getTracks().forEach((t) => t.stop());
  }
  scanControls = null;
  const video = $('#scan-video');
  if (video) video.srcObject = null;
  mostrarScanAoVivo(false);
}

function extractChaveNfe44(raw) {
  const text = String(raw || '').trim();
  if (!text) return '';

  // QR da DANFE / consulta SEFAZ: chNFe=, chave=, p=CHAVE|...
  const fromQuery = text.match(/(?:chNFe|chave|chAce|chaveAcesso)=(\d{44})/i)
    || text.match(/[?&]p=(\d{44})(?:\||&|$)/i)
    || text.match(/(?:NFe|NFCe)?(\d{44})/i);
  if (fromQuery) {
    const c = fromQuery[1] || fromQuery[0];
    const digitsOnly = String(c).replace(/\D/g, '');
    if (digitsOnly.length >= 44) return digitsOnly.slice(0, 44);
  }

  const digits = text.replace(/\D/g, '');
  if (digits.length === 44) return digits;
  if (digits.length > 44) {
    const run = digits.match(/\d{44}/);
    if (run) return run[0];
  }
  const compact = text.replace(/[\s\-._]/g, '');
  const run = compact.match(/\d{44}/);
  return run ? run[0].slice(0, 44) : '';
}

function normalizeBarcodeNumber(raw) {
  const chave = extractChaveNfe44(raw);
  if (chave) return chave;

  const text = String(raw || '').trim();
  if (!text) return '';

  const compact = text.replace(/[\s\-._]/g, '');

  if (/^\d{4,44}$/.test(compact)) return compact;

  const matches = compact.match(/\d{4,44}/g) || text.match(/\d{4,44}/g) || [];
  if (!matches.length) return '';
  matches.sort((a, b) => b.length - a.length);
  return matches[0];
}

function pickBestBarcode(candidates, target = state.scanTarget) {
  const uniq = [...new Set(candidates.filter(Boolean).map((c) => String(c)))];
  if (!uniq.length) return '';
  if (target === 'importacao') {
    const chaves = uniq.map(extractChaveNfe44).filter((c) => c.length === 44);
    if (chaves.length) return chaves[0];
    uniq.sort((a, b) => String(b).replace(/\D/g, '').length - String(a).replace(/\D/g, '').length);
    return extractChaveNfe44(uniq[0]) || uniq[0];
  }
  uniq.sort((a, b) => {
    if (a.length === 13 && b.length !== 13) return -1;
    if (b.length === 13 && a.length !== 13) return 1;
    if (a.length === 8 && b.length !== 8) return -1;
    if (b.length === 8 && a.length !== 8) return 1;
    if (a.length === 12 && b.length !== 12) return -1;
    if (b.length === 12 && a.length !== 12) return 1;
    return b.length - a.length;
  });
  return uniq[0];
}

async function applyScannedCode(value, { live = false } = {}) {
  if (state.scanTarget === 'importacao') {
    const digits = String(value || '').replace(/\D/g, '');
    const chave = extractChaveNfe44(value) || (digits.length >= 44 ? digits.slice(0, 44) : '');
    if (chave.length === 44 && window.ImportacaoNfe?.applyScannedChave?.(chave)) {
      stopScanner();
      $('#dlg-scan')?.close();
      state.scanTarget = 'search';
      return true;
    }
    if (value && !live) {
      stopScanner();
      $('#dlg-scan')?.close();
      showMsg('Não li os 44 dígitos da chave. Fotografe a faixa do código de barras da chave de acesso (DANFE), na horizontal e bem nítida.');
      state.scanTarget = 'search';
      return true;
    }
    return false;
  }
  const code = normalizeBarcodeNumber(value);
  if (!code) return false;
  stopScanner();
  $('#dlg-scan')?.close();
  if (state.scanTarget === 'ficha') {
    const exceptId = state.isNovo ? null : state.selecionado?.id_identificador;
    const found = await api(`/estoque/codigo-barras?code=${encodeURIComponent(code)}`);
    const dup = found?.item && Number(found.item.id_identificador) !== Number(exceptId || 0);
    if (dup) {
      showMsg(
        found.item.descricao
          ? `Este código de barras já está cadastrado no produto “${found.item.descricao}”.`
          : 'Este código de barras já está cadastrado.'
      );
      return true;
    }
    const inp = $('#f-barras');
    if (inp && !inp.disabled) {
      inp.value = String(code || '').slice(0, 18);
      inp.dispatchEvent(new Event('input', { bubbles: true }));
      inp.focus();
    }
    state.scanTarget = 'search';
    return true;
  }
  if (state.scanTarget === 'importacao-prod' || state.scanTarget === 'importacao-prod') {
    if (window.ImportacaoNfe?.applyScannedProduto?.(code) || window.ImportacaoNfe?.applyScannedProduto?.(code)) {
      state.scanTarget = 'search';
      return true;
    }
    state.scanTarget = 'search';
    return true;
  }
  if (state.scanTarget === 'importacao-ean' || state.scanTarget === 'importacao-ean') {
    if (window.ImportacaoNfe?.applyScannedEan?.(code) || window.ImportacaoNfe?.applyScannedEan?.(code)) {
      state.scanTarget = 'search';
      return true;
    }
    state.scanTarget = 'search';
    return true;
  }
  if (state.scanTarget === 'condicional') {
    state.scanTarget = 'search';
    if (window.Condicionais?.aplicarCodigoBarras) await window.Condicionais.aplicarCodigoBarras(code);
    return true;
  }
  scrollAppTop();
  buscarEstoque(code, { barras: String(code).length > 5 });
  return true;
}

/** Usado pelo APK Android (câmera nativa ao vivo). */
window.applyScannedCodeFromApp = (value) => {
  const digits = String(value || '').replace(/\D/g, '');
  const chave = extractChaveNfe44(value) || (digits.length >= 44 ? digits.slice(0, 44) : '');
  const pageImp = document.getElementById('page-importacao');
  const onImportacao = pageImp && !pageImp.hidden;
  if (chave.length === 44 && onImportacao) {
    state.scanTarget = 'importacao';
    if (window.ImportacaoNfe?.applyScannedChave?.(chave)) {
      state.scanTarget = 'search';
      return true;
    }
  }
  return applyScannedCode(value);
};

function getZxingHints(forChave = false) {
  const Z = window.ZXingBrowser || window.ZXing;
  const hints = new Map();
  const BF = Z?.BarcodeFormat;
  const formats = [];
  // Chave NF-e: CODE_128/ITF (DANFE). Também CODE_39 como fallback.
  const names = forChave
    ? ['CODE_128', 'ITF', 'CODE_39', 'QR_CODE', 'CODABAR', 'EAN_13']
    : ['EAN_13', 'EAN_8', 'UPC_A', 'UPC_E', 'CODE_128', 'CODE_39'];
  if (BF) {
    for (const name of names) {
      if (BF[name] != null) formats.push(BF[name]);
    }
  }
  const DHT = Z?.DecodeHintType;
  if (formats.length) hints.set(DHT?.POSSIBLE_FORMATS ?? 2, formats);
  if (forChave) {
    hints.set(DHT?.TRY_HARDER ?? 3, true);
  }
  return hints;
}

function getZxingReader(forChave = isChaveScanTarget(), unrestricted = false) {
  const ZXing = window.ZXingBrowser || window.ZXing;
  if (!ZXing?.BrowserMultiFormatReader) return null;
  try {
    if (unrestricted) return new ZXing.BrowserMultiFormatReader();
    return new ZXing.BrowserMultiFormatReader(getZxingHints(forChave));
  } catch {
    return new ZXing.BrowserMultiFormatReader();
  }
}

const BARCODE_FORMATS = ['ean_13', 'ean_8', 'upc_a', 'upc_e', 'code_128', 'code_39', 'itf', 'codabar', 'qr_code'];

async function loadImageElement(url) {
  const img = new Image();
  img.decoding = 'async';
  await new Promise((resolve, reject) => {
    img.onload = resolve;
    img.onerror = reject;
    img.src = url;
  });
  return img;
}

function drawSourceToCanvas(src, maxEdge = 1800) {
  const w = src.naturalWidth || src.width;
  const h = src.naturalHeight || src.height;
  if (!w || !h) return null;
  const scale = Math.min(1, maxEdge / Math.max(w, h));
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round(w * scale));
  canvas.height = Math.max(1, Math.round(h * scale));
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  if (!ctx) return null;
  ctx.drawImage(src, 0, 0, canvas.width, canvas.height);
  return canvas;
}

function applyMono(ctx, cw, ch, mode) {
  if (mode === 'raw' || !ctx) return;
  const data = ctx.getImageData(0, 0, cw, ch);
  const px = data.data;
  for (let i = 0; i < px.length; i += 4) {
    let y = 0.299 * px[i] + 0.587 * px[i + 1] + 0.114 * px[i + 2];
    if (mode === 'contrast') y = (y - 128) * 1.7 + 128;
    else if (mode === 'threshold') y = y > 145 ? 255 : 0;
    else if (mode === 'invert') y = 255 - y;
    y = Math.max(0, Math.min(255, y));
    px[i] = px[i + 1] = px[i + 2] = y;
  }
  ctx.putImageData(data, 0, 0);
}

function canvasVariantsFromImage(img, { heavy = false } = {}) {
  const maxEdge = heavy ? 2400 : 1400;
  const base = drawSourceToCanvas(img, maxEdge);
  if (!base) return [];
  let w = base.width;
  let h = base.height;
  const src = base;
  const variants = [base];

  const pushVariant = (sx, sy, sw, sh, scale, mode, vStretch = 1) => {
    const cw = Math.max(1, Math.round(sw * scale));
    const srcH = Math.max(1, Math.round(sh * scale));
    const ch = Math.max(1, Math.round(srcH * vStretch));
    const canvas = document.createElement('canvas');
    canvas.width = cw;
    canvas.height = ch;
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    if (!ctx) return;
    ctx.imageSmoothingEnabled = false;
    if (vStretch > 1) {
      const tmp = document.createElement('canvas');
      tmp.width = cw;
      tmp.height = srcH;
      const tctx = tmp.getContext('2d');
      if (!tctx) return;
      tctx.drawImage(src, sx, sy, sw, sh, 0, 0, cw, srcH);
      ctx.drawImage(tmp, 0, 0, cw, srcH, 0, 0, cw, ch);
    } else {
      ctx.drawImage(src, sx, sy, sw, sh, 0, 0, cw, ch);
    }
    applyMono(ctx, cw, ch, mode);
    variants.push(canvas);
  };

  // Caminho rápido (produto / APK nunca usa isto): poucas variantes
  pushVariant(0, 0, w, h, 1, 'contrast');
  const cx = Math.round(w * 0.06);
  const cy = Math.round(h * 0.2);
  pushVariant(cx, cy, Math.round(w * 0.88), Math.round(h * 0.58), 1.25, 'threshold');

  if (!heavy) return variants;

  // Caminho pesado só no navegador/iPhone para chave NF-e (44 dígitos)
  pushVariant(cx, cy, Math.round(w * 0.88), Math.round(h * 0.58), 1.5, 'threshold');

  const strips = [
    [0, 0, w, Math.max(40, Math.round(h * 0.18))],
    [0, Math.round(h * 0.02), w, Math.max(40, Math.round(h * 0.22))],
    [0, Math.round(h * 0.08), w, Math.max(40, Math.round(h * 0.2))],
    [0, Math.round(h * 0.32), w, Math.max(40, Math.round(h * 0.28))],
    [0, Math.round(h * 0.7), w, Math.max(40, Math.round(h * 0.28))],
  ];
  for (const [sx, sy, sw, sh] of strips) {
    pushVariant(sx, sy, sw, sh, 1.6, 'raw', 3);
    pushVariant(sx, sy, sw, sh, 1.8, 'contrast', 3);
    pushVariant(sx, sy, sw, sh, 2, 'threshold', 3);
  }

  const addRotated = (radians) => {
    const rot = document.createElement('canvas');
    const landscape = Math.abs(Math.cos(radians)) < 0.1;
    rot.width = landscape ? h : w;
    rot.height = landscape ? w : h;
    const rctx = rot.getContext('2d', { willReadFrequently: true });
    if (!rctx) return;
    rctx.translate(rot.width / 2, rot.height / 2);
    rctx.rotate(radians);
    rctx.drawImage(src, -w / 2, -h / 2);
    variants.push(rot);
  };
  addRotated(Math.PI / 2);
  addRotated(Math.PI);
  addRotated((3 * Math.PI) / 2);

  return variants;
}

async function detectWithBarcodeDetector(source, forChave = false) {
  if (!('BarcodeDetector' in window)) return [];
  const formatSets = forChave
    ? [
      ['code_128', 'qr_code'],
      ['code_128', 'qr_code', 'itf', 'code_39'],
      BARCODE_FORMATS,
    ]
    : [BARCODE_FORMATS];
  for (const formats of formatSets) {
    try {
      const detector = new BarcodeDetector({ formats });
      const codes = await detector.detect(source);
      const vals = codes.map((c) => c.rawValue).filter(Boolean);
      if (vals.length) return vals;
    } catch { /* formato não suportado neste Safari — tenta próximo */ }
  }
  return [];
}

async function detectWithZxingCanvas(canvas, forChave = isChaveScanTarget()) {
  const readers = [
    getZxingReader(forChave, false),
    forChave ? getZxingReader(false, true) : null,
  ].filter(Boolean);
  for (const reader of readers) {
    try {
      const result = await reader.decodeFromCanvas(canvas);
      const text = result?.getText?.() || result?.text || '';
      if (text) return [text, normalizeBarcodeNumber(text)].filter(Boolean);
    } catch { /* tenta próximo reader */ }
  }
  return [];
}

async function decodeBarcodeFromImageUrl(url, file) {
  const candidates = [];
  const heavy = isChaveScanTarget(); // só chave no navegador/iPhone usa variantes pesadas
  const pushTexts = (list) => {
    for (const t of list || []) {
      if (!t) continue;
      candidates.push(t);
      const digits = normalizeBarcodeNumber(t);
      if (digits) candidates.push(digits);
      const chave = extractChaveNfe44(t);
      if (chave) candidates.push(chave);
    }
  };
  const takeIfReady = () => {
    if (heavy) {
      for (const c of candidates) {
        const chave = extractChaveNfe44(c);
        if (chave.length === 44) return chave;
      }
      const joined = candidates.map((c) => String(c || '').replace(/\D/g, '')).join('');
      const chave = extractChaveNfe44(joined);
      return chave.length === 44 ? chave : '';
    }
    return pickBestBarcode(candidates) || '';
  };

  let oriented = null;
  if (file) {
    try {
      oriented = await createImageBitmap(file, { imageOrientation: 'from-image' });
    } catch {
      try { oriented = await createImageBitmap(file); } catch { oriented = null; }
    }
  }

  const img = oriented || await loadImageElement(url);

  pushTexts(await detectWithBarcodeDetector(img, heavy));
  try {
    const bitmap = oriented || await createImageBitmap(img);
    pushTexts(await detectWithBarcodeDetector(bitmap, heavy));
    if (!oriented) bitmap.close?.();
  } catch { /* ignore */ }

  for (const unrestricted of [false, true]) {
    try {
      const reader = getZxingReader(heavy, unrestricted);
      if (reader) {
        const result = await reader.decodeFromImageUrl(url);
        const text = result?.getText?.() || result?.text || '';
        if (text) pushTexts([text]);
      }
    } catch { /* ignore */ }
    try {
      const reader = getZxingReader(heavy, unrestricted);
      if (reader?.decodeFromImageElement && img instanceof HTMLImageElement) {
        const result = await reader.decodeFromImageElement(img);
        const text = result?.getText?.() || result?.text || '';
        if (text) pushTexts([text]);
      }
    } catch { /* ignore */ }
    if (takeIfReady()) break;
  }

  const early = takeIfReady();
  if (early) {
    oriented?.close?.();
    return early;
  }

  let variants = [];
  try {
    variants = canvasVariantsFromImage(img, { heavy });
  } catch (err) {
    console.warn('Variantes de leitura:', err);
  }
  for (const canvas of variants) {
    try {
      pushTexts(await detectWithBarcodeDetector(canvas, heavy));
      pushTexts(await detectWithZxingCanvas(canvas, heavy));
    } catch { /* ignore */ }
    const got = takeIfReady();
    if (got) {
      oriented?.close?.();
      return got;
    }
  }

  oriented?.close?.();
  if (heavy) {
    const joined = candidates.map((c) => String(c || '').replace(/\D/g, '')).join('');
    const chave = extractChaveNfe44(joined);
    if (chave.length === 44) return chave;
  }

  return pickBestBarcode(candidates);
}

async function startScanner(target = 'search') {
  state.scanTarget = ['ficha', 'importacao', 'importacao-prod', 'importacao-ean', 'condicional'].includes(target) ? target : 'search';
  // APK: câmera nativa (produto = ZXing; chave = ML Kit contínuo)
  try {
    if (isNativeApk() && window.GestorApp) {
      const tgt = state.scanTarget;
      if (typeof window.GestorApp.scanBarcodeFor === 'function') {
        window.GestorApp.scanBarcodeFor(tgt);
      } else if (typeof window.GestorApp.scanBarcode === 'function') {
        window.GestorApp.scanBarcode();
      }
      return;
    }
  } catch (err) {
    console.warn('GestorApp.scanBarcode falhou', err);
  }

  const dlg = $('#dlg-scan');
  const msg = $('#scan-msg');
  const preview = $('#scan-preview');
  const liveBtn = $('#btn-scan-live');
  if (!dlg) return;

  stopScanner();
  if (preview) {
    preview.hidden = true;
    preview.removeAttribute('src');
  }
  dlg.showModal();

  const canLive = canUseLiveCamera();
  if (liveBtn) liveBtn.hidden = !canLive;

  if (canLive && isIOS()) {
    if (liveBtn) liveBtn.hidden = true;
    startLiveScanner();
    return;
  }

  if (isChaveScanTarget()) {
    // iPhone: foto + decode no servidor Windows (Safari falha no CODE_128 longo)
    msg.textContent = 'Fotografe a faixa da chave (barra) ou o QR da DANFE, bem perto e nítida.';
    // click síncrono — iOS exige gesto do usuário para abrir a câmera
    try { $('#scan-file')?.click(); } catch { /* ignore */ }
    return;
  }

  msg.textContent = 'Toque em “Abrir câmera”, foque só no código de barras e confirme a foto.';
}

function fileToDataUrl(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result || ''));
    reader.onerror = () => reject(reader.error || new Error('Falha ao ler imagem'));
    reader.readAsDataURL(file);
  });
}

/** iPhone de 24/48 MP gera foto maior que o limite da API (10 MB em base64): envia no máximo 2400 px. */
async function fotoReduzidaDataUrl(file, maxLado = 2400) {
  const url = URL.createObjectURL(file);
  try {
    const img = await new Promise((resolve, reject) => {
      const el = new Image();
      el.onload = () => resolve(el);
      el.onerror = () => reject(new Error('Não abri a foto'));
      el.src = url;
    });
    const escala = Math.min(1, maxLado / Math.max(img.naturalWidth, img.naturalHeight));
    if (escala >= 1 && file.size < 4 * 1024 * 1024) return fileToDataUrl(file);
    const canvas = document.createElement('canvas');
    canvas.width = Math.round(img.naturalWidth * escala);
    canvas.height = Math.round(img.naturalHeight * escala);
    canvas.getContext('2d').drawImage(img, 0, 0, canvas.width, canvas.height);
    return canvas.toDataURL('image/jpeg', 0.92);
  } catch {
    return fileToDataUrl(file);
  } finally {
    URL.revokeObjectURL(url);
  }
}

async function decodeChaveViaServidor(file) {
  const dataUrl = await fotoReduzidaDataUrl(file);
  const res = await api('/importacao/decode-chave', {
    method: 'POST',
    body: { image: dataUrl },
  });
  if (res?.ok && res.chave) return res.chave;
  throw new Error(res?.error || 'Servidor não leu a chave');
}

async function startLiveScanner() {
  const video = $('#scan-video');
  const msg = $('#scan-msg');
  const preview = $('#scan-preview');
  if (!video || !msg) return;

  if (!canUseLiveCamera() && !window.isSecureContext && !window.__GESTOR_APP__) {
    msg.textContent = 'Leitura ao vivo indisponível neste endereço. Use “Abrir câmera / galeria”.';
    return;
  }

  const forChave = isChaveScanTarget();
  try {
    if (preview) preview.hidden = true;
    mostrarScanAoVivo(true, forChave);
    msg.textContent = 'Abrindo câmera ao vivo…';
    const stream = await navigator.mediaDevices.getUserMedia({
      video: {
        facingMode: { ideal: 'environment' },
        width: { ideal: 1920 },
        height: { ideal: 1080 },
      },
      audio: false,
    });
    video.srcObject = stream;
    await video.play();

    const reader = getZxingReader(forChave);
    const detector = criarBarcodeDetector(forChave);
    if (!reader?.decodeFromCanvas && !detector) {
      stream.getTracks().forEach((t) => t.stop());
      mostrarScanAoVivo(false);
      msg.textContent = 'Leitura ao vivo indisponível neste navegador. Use a foto do código.';
      return;
    }
    scanControls = { stream, reader, timer: null };
    msg.textContent = forChave
      ? 'Coloque a barra da chave (ou o QR) dentro da faixa, bem perto e sem reflexo.'
      : 'Coloque o código de barras dentro da faixa.';
    lerQuadrosAoVivo(video, { forChave, reader, detector });
    if (forChave) {
      scanControls.hintTimer = setTimeout(() => {
        if (scanControls) msg.textContent = 'Não leu ainda? Afaste/aproxime devagar até a barra ficar nítida, ou toque em “Abrir câmera / galeria” para fotografar.';
      }, 15000);
    }
  } catch (err) {
    mostrarScanAoVivo(false);
    msg.textContent = `Não foi possível abrir a câmera ao vivo: ${err.message}. Use “Abrir câmera / galeria”.`;
  }
}

function mostrarScanAoVivo(ativo, forChave = false) {
  const box = $('#scan-live');
  if (box) box.hidden = !ativo;
  $('#scan-guia')?.classList.toggle('chave', !!forChave);
  $('#dlg-scan')?.classList.toggle('scan-ao-vivo', !!ativo);
}

function criarBarcodeDetector(forChave) {
  if (!('BarcodeDetector' in window)) return null;
  const opcoes = forChave
    ? [['code_128', 'qr_code', 'itf', 'code_39'], ['code_128', 'qr_code']]
    : [['ean_13', 'ean_8', 'upc_a', 'upc_e', 'code_128', 'code_39'], ['ean_13', 'code_128']];
  for (const formats of opcoes) {
    try { return new BarcodeDetector({ formats }); } catch { /* tenta o próximo */ }
  }
  return null;
}

/** Retângulo da faixa de mira em pixels do vídeo (o vídeo é exibido com object-fit: cover). */
function regiaoDaMira(video) {
  const vw = video.videoWidth;
  const vh = video.videoHeight;
  const caixa = video.getBoundingClientRect();
  const mira = $('#scan-guia')?.getBoundingClientRect();
  if (!mira || !caixa.width || !caixa.height) {
    return { sx: 0, sy: Math.round(vh * 0.3), sw: vw, sh: Math.round(vh * 0.4) };
  }
  const escala = Math.max(caixa.width / vw, caixa.height / vh);
  const ox = (vw * escala - caixa.width) / 2;
  const oy = (vh * escala - caixa.height) / 2;
  let sx = (mira.left - caixa.left + ox) / escala;
  let sy = (mira.top - caixa.top + oy) / escala;
  let sw = mira.width / escala;
  let sh = mira.height / escala;
  // Folga em volta: a barra pode passar um pouco da faixa.
  sx -= sw * 0.06;
  sw *= 1.12;
  sy -= sh * 0.25;
  sh *= 1.5;
  sx = Math.max(0, sx);
  sy = Math.max(0, sy);
  sw = Math.min(vw - sx, sw);
  sh = Math.min(vh - sy, sh);
  return { sx: Math.round(sx), sy: Math.round(sy), sw: Math.round(sw), sh: Math.round(sh) };
}

/**
 * Lê só a faixa de mira, ampliada: a barra longa da chave (44 dígitos) ocupa pouco do quadro inteiro.
 * Alterna imagem normal e com contraste; na chave, manda um quadro ao servidor a cada 3 s.
 */
function lerQuadrosAoVivo(video, { forChave, reader, detector }) {
  const canvas = document.createElement('canvas');
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  let volta = 0;
  let ocupado = false;
  let servidorOcupado = false;
  let ultimoServidor = Date.now();
  const larguraAlvo = forChave ? 1800 : 1200;

  const recortar = (ampliar) => {
    const r = regiaoDaMira(video);
    if (r.sw < 16 || r.sh < 16) return false;
    const escala = ampliar ? Math.min(2.5, Math.max(1, larguraAlvo / r.sw)) : 1;
    canvas.width = Math.round(r.sw * escala);
    canvas.height = Math.round(r.sh * escala);
    ctx.imageSmoothingEnabled = true;
    ctx.drawImage(video, r.sx, r.sy, r.sw, r.sh, 0, 0, canvas.width, canvas.height);
    return true;
  };

  const tentarServidor = () => {
    if (!forChave || servidorOcupado || Date.now() - ultimoServidor < 3000) return;
    if (!recortar(false)) return;
    servidorOcupado = true;
    ultimoServidor = Date.now();
    const image = canvas.toDataURL('image/jpeg', 0.9);
    api('/importacao/decode-chave', { method: 'POST', body: { image } })
      .then((res) => {
        if (res?.ok && res.chave && scanControls) applyScannedCode(res.chave, { live: true });
      })
      .catch(() => {})
      .finally(() => { servidorOcupado = false; });
  };

  scanControls.timer = setInterval(async () => {
    if (ocupado || !scanControls || video.readyState < 2 || !video.videoWidth) return;
    ocupado = true;
    try {
      tentarServidor();
      if (!recortar(true)) return;
      if (volta % 2 === 1) applyMono(ctx, canvas.width, canvas.height, 'contrast');
      volta += 1;
      let texto = '';
      if (detector) {
        try {
          const codes = await detector.detect(canvas);
          texto = codes[0]?.rawValue || '';
        } catch { /* tenta o ZXing */ }
      }
      if (!texto && reader?.decodeFromCanvas) {
        try { texto = reader.decodeFromCanvas(canvas)?.getText() || ''; } catch { /* nada nesta volta */ }
      }
      if (texto && scanControls) await applyScannedCode(texto, { live: true });
    } finally {
      ocupado = false;
    }
  }, 200);
}

async function onScanFileSelected(file) {
  const msg = $('#scan-msg');
  const preview = $('#scan-preview');
  if (!file) return;
  msg.textContent = isChaveScanTarget()
    ? 'Lendo chave… (pode usar o PC se o iPhone não conseguir)'
    : 'Lendo número do código…';
  const url = URL.createObjectURL(file);
  if (preview) {
    preview.src = url;
    preview.hidden = false;
  }
  stopScanner();
  try {
    let code;
    if (isChaveScanTarget()) {
      // Chave: lê no servidor. A leitura local amplia a foto em dezenas de canvas e trava o Safari do iPhone.
      msg.textContent = 'Lendo a chave no servidor (barra ou os 44 números)…';
      try {
        code = await decodeChaveViaServidor(file);
      } catch (err) {
        msg.textContent = err.message || 'Não li a chave. Tire outra foto mais perto da barra ou do QR.';
        return;
      }
    } else {
      code = await decodeBarcodeFromImageUrl(url, file);
    }
    if (!await applyScannedCode(code)) {
      msg.textContent = isChaveScanTarget()
        ? 'Não encontrei os 44 dígitos. Fotografe só a faixa da chave ou o QR, bem perto.'
        : 'Não encontrei o número. Tire outra foto mais perto, com boa luz e só o código.';
    }
  } catch (err) {
    msg.textContent = `Não foi possível ler o número do código. Tire outra foto mais perto. (${err.message || 'erro'})`;
  } finally {
    setTimeout(() => URL.revokeObjectURL(url), 30000);
  }
}

$('#btn-scan-barras')?.addEventListener('click', () => startScanner('search'));
$('#btn-scan-cond-peca')?.addEventListener('click', () => startScanner('condicional'));
$('#btn-scan-fechar')?.addEventListener('click', () => {
  stopScanner();
  state.scanTarget = 'search';
  $('#dlg-scan')?.close();
});
$('#btn-scan-foto')?.addEventListener('click', () => {
  $('#scan-file')?.click();
});
$('#btn-scan-live')?.addEventListener('click', () => startLiveScanner());
$('#scan-file')?.addEventListener('change', (e) => {
  const file = e.target.files && e.target.files[0];
  onScanFileSelected(file);
  e.target.value = '';
});

function escapeHtml(s) {
  return String(s ?? '').replace(/[&<>"']/g, (c) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
  })[c]);
}
function escapeAttr(s) { return escapeHtml(s).replace(/\n/g, ' '); }
function parseBrMoney(v) {
  if (v == null) return 0;
  let s = String(v).trim();
  if (!s || s === '****') return 0;
  s = s.replace(/[R$\s]/g, '');
  if (s.includes(',')) s = s.replace(/\./g, '').replace(',', '.');
  const n = Number(s);
  return Number.isFinite(n) ? n : 0;
}
function fmtMoney2(n) {
  return Number(n || 0).toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}
function fmtNum(n) {
  return Number(n || 0).toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}
function fmtDeltaQtd(n) {
  const v = Number(n || 0);
  if (Math.abs(v) < 1e-6) return '-';
  const inteiro = Math.abs(v - Math.trunc(v)) < 1e-6;
  const abs = inteiro ? String(Math.abs(Math.trunc(v))) : fmtNum(Math.abs(v));
  return `${v > 0 ? '+' : '-'}${abs}`;
}
/** Ex.: "Alterado Celular 31/10/2026 13:25:25 · JOÃO" */
function textoUltimaAlteracao(u) {
  if (!u || !u.data_hora) return 'Sem alteração de quantidade registrada';
  const quem = u.usuario ? ` · ${u.usuario}` : '';
  return `Alterado ${u.origem || 'Clipp'} ${u.data_hora}${quem}`;
}
function fmtMoney(n) {
  return Number(n || 0).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });
}
/** Margem sobre a venda: (venda − custo) / venda. */
function fmtMargemVenda(venda, custo) {
  const v = Number(venda || 0);
  const c = Number(custo || 0);
  if (!v || !c) return '—';
  return `${(((v - c) / v) * 100).toFixed(1).replace('.', ',')}%`;
}
function fmtNum3(n) {
  return Number(n || 0).toLocaleString('pt-BR', { minimumFractionDigits: 3, maximumFractionDigits: 3 });
}
function haQuantoTempo(iso) {
  const m = String(iso || '').match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (!m) return '';
  const hoje = new Date();
  const dias = Math.round((Date.UTC(hoje.getFullYear(), hoje.getMonth(), hoje.getDate()) - Date.UTC(+m[1], +m[2] - 1, +m[3])) / 86400000);
  if (dias <= 0) return 'hoje';
  if (dias === 1) return 'ontem';
  if (dias < 60) return `há ${dias} dias`;
  if (dias < 730) return `há ${Math.floor(dias / 30.44)} meses`;
  return `há ${Math.floor(dias / 365.25)} anos`;
}

function fmtMargem(venda, custo) {
  const v = Number(venda || 0);
  const c = Number(custo || 0);
  if (!c) return '—';
  return `${(((v - c) / c) * 100).toFixed(2)}%`;
}
function fmtDate(d) {
  if (!d) return '—';
  const s = String(d);
  if (/^\d{4}-\d{2}-\d{2}$/.test(s.slice(0, 10)) && !/[T ]\d{2}:/.test(s)) {
    const [y, m, dia] = s.slice(0, 10).split('-');
    return `${dia}/${m}/${y}`;
  }
  const dt = new Date(d);
  if (Number.isNaN(dt.getTime())) return s.slice(0, 10);
  return GestorHora.data(dt);
}

window.Contador?.init({
  api,
  showMsg,
  showConfirm,
  showToast,
  usuario: () => state.usuario,
  supervisor: () => !!state.usuario?.supervisor,
  contador: () => !!state.usuario?.contador,
});

window.ClassificacaoNcm?.init({
  api,
  showMsg,
  showConfirm,
  showToast,
  usuario: () => state.usuario?.nome || '',
  empresa: () => state.emitente?.nome_fanta || '',
});

window.Relatorios?.init({
  api,
  showMsg,
  usuario: () => state.usuario?.nome || '',
});

window.ImportacaoNfe?.init({
  api,
  showMsg,
  showConfirm,
  showPrompt,
  showToast,
  escapeHtml,
  fmtMoney,
  fmtNum,
  scrollAppTop,
  startScanner,
  openConfig: (tab) => {
    showPage('preferencias');
    setCfgTab(tab || 'tributos');
    if (!cfgMontada) {
      cfgMontada = true;
      window.ImportacaoNfe?.mountConfig?.();
    }
  },
  isSupervisor: () => !!state.usuario?.supervisor,
  getUsuario: () => state.usuario,
});

window.ImportacaoAuto?.init({
  api,
  escapeHtml,
  isSupervisor: () => !!state.usuario?.supervisor,
  pedirAutorizacao,
  salvarGeral: salvarImportarAutomatico,
  showMsg,
});

window.Compras?.init({
  api,
  showMsg,
  showToast,
  escapeHtml,
  fmtMoney,
  openImportacao: () => showPage('importacao'),
});

window.Condicionais?.init({ api });
window.Clientes?.init({
  api,
  showMsg,
  escapeHtml,
  getUsuario: () => state.usuario,
  servicosAtivo: () => podeServicos(),
  novaOs: async (idCliente) => {
    if (!podeServicos()) return;
    window.Servicos?.novaParaCliente?.(idCliente);
    await showPage('servicos');
  },
});
window.CentralOfertas?.init({ api, showMsg, escapeHtml });
window.Servicos?.init({ api, showMsg, escapeHtml, getUsuario: () => state.usuario, servicosAtivo: () => podeServicos() });
window.Faturamento?.init();
window.Gondola?.init({
  api,
  showMsg,
  showConfirm,
  escapeHtml,
  fmtMoney,
  showPage,
  podeEditarPreco: podeEditarPrecoVenda,
  getEmitente: () => state.emitente,
});

(function ligarQuadroPdf() {
  const dlg = $('#dlg-danfe');
  const frame = $('#dlg-danfe-frame');
  if (!dlg || !frame || dlg.dataset.gestorPdf === '1') return;
  dlg.dataset.gestorPdf = '1';

  const fechar = () => {
    frame.removeAttribute('srcdoc');
    frame.src = 'about:blank';
    try { if (dlg.open) dlg.close(); } catch { /* ignore */ }
  };

  const htmlDaFolha = async () => {
    const srcdoc = frame.getAttribute('srcdoc') || '';
    if (srcdoc) return srcdoc;
    try {
      const docFolha = frame.contentDocument;
      const texto = docFolha?.body?.innerText?.trim() || '';
      if (texto && !/about:blank/i.test(frame.contentWindow?.location?.href || '')) {
        return `<!doctype html>${docFolha.documentElement.outerHTML}`;
      }
    } catch { /* o quadro ainda é de outra origem */ }
    const src = frame.getAttribute('src') || '';
    if (!src || src === 'about:blank') return '';
    try {
      const resp = await fetch(src, { credentials: 'same-origin' });
      return resp.ok ? await resp.text() : '';
    } catch {
      return '';
    }
  };

  const imprimir = async () => {
    if (dlg.dataset.imprimindo === '1') return;
    dlg.dataset.imprimindo = '1';
    const soltar = () => { delete dlg.dataset.imprimindo; };
    const titulo = dlg.querySelector('.dlg-danfe-bar strong')?.textContent || 'Impressão';
    const conteudo = await htmlDaFolha();
    // No APK o window.print() do WebView não faz nada: a impressão vai pelo Android.
    if (window.GestorApp && typeof window.GestorApp.printHtml === 'function') {
      soltar();
      if (conteudo) window.GestorApp.printHtml(titulo, conteudo);
      return;
    }
    if (!conteudo) {
      soltar();
      return;
    }
    document.getElementById('gestor-print-frame')?.remove();
    const tmp = document.createElement('iframe');
    tmp.id = 'gestor-print-frame';
    tmp.setAttribute('aria-hidden', 'true');
    // Quadro com tamanho real. Largura ou altura zero, e o diálogo modal aberto,
    // fazem o Chrome gravar a página do painel — que sai em branco.
    tmp.style.cssText = 'position:fixed;left:0;top:0;width:100vw;height:100vh;border:0;background:#fff;z-index:2147483000';
    document.body.appendChild(tmp);
    const doc = tmp.contentDocument || tmp.contentWindow.document;
    doc.open();
    doc.write(conteudo);
    doc.close();
    const aberto = !!dlg.open;
    if (aberto) {
      try { dlg.close(); } catch { /* ignore */ }
    }
    const imgs = [...(tmp.contentDocument?.images || [])].filter((img) => !img.complete);
    await Promise.race([
      Promise.all(imgs.map((img) => new Promise((r) => {
        img.addEventListener('load', r, { once: true });
        img.addEventListener('error', r, { once: true });
      }))),
      new Promise((r) => setTimeout(r, 700)),
    ]);
    await new Promise((r) => setTimeout(r, 40));
    let limpou = false;
    const restaurar = () => {
      if (limpou) return;
      const emPapel = tmp.contentWindow && tmp.contentWindow.matchMedia('print').matches;
      if (emPapel) return;
      limpou = true;
      tmp.remove();
      delete dlg.dataset.imprimindo;
      if (aberto) {
        try { if (!dlg.open) dlg.showModal(); } catch { /* ignore */ }
      }
    };
    tmp.contentWindow.addEventListener('afterprint', () => setTimeout(restaurar, 0), { once: true });
    const papel = tmp.contentWindow.matchMedia('print');
    papel.addEventListener('change', (ev) => { if (!ev.matches) setTimeout(restaurar, 0); });
    try {
      tmp.contentWindow.focus();
      tmp.contentWindow.print();
    } catch {
      limpou = true;
      tmp.remove();
      delete dlg.dataset.imprimindo;
      if (aberto) {
        try { if (!dlg.open) dlg.showModal(); } catch { /* ignore */ }
      }
    }
  };

  $('#dlg-danfe-fechar')?.addEventListener('click', (e) => {
    e.preventDefault();
    e.stopPropagation();
    fechar();
  });
  $('#dlg-danfe-print')?.addEventListener('click', (e) => {
    e.preventDefault();
    e.stopPropagation();
    imprimir();
  });
  window.addEventListener('message', (ev) => {
    if (ev.origin !== location.origin) return;
    if (ev.data?.tipo === 'gestor-imprimir') imprimir();
    if (ev.data?.tipo === 'gestor-fechar-pdf') fechar();
  });
})();

/** Botão Voltar do Android: uma tela atrás no app (não sair para conexão). */
window.gestorHardwareBack = () => {
  const dlgDanfe = $('#dlg-danfe');
  if (dlgDanfe?.open) {
    const frame = $('#dlg-danfe-frame');
    if (frame) frame.src = 'about:blank';
    try { dlgDanfe.close(); } catch { /* ignore */ }
    return true;
  }
  const dlgPrompt = $('#dlg-prompt');
  if (dlgPrompt?.open) {
    try { dlgPrompt.close(); } catch { /* ignore */ }
    return true;
  }
  const dlgConfirm = $('#dlg-confirm');
  if (dlgConfirm?.open) {
    try { dlgConfirm.close(); } catch { /* ignore */ }
    return true;
  }
  const dlg = $('#dlg-scan');
  if (dlg?.open) {
    stopScanner();
    dlg.close();
    return true;
  }
  if (window.ImportacaoNfe?.handleBack?.()) return true;
  if (window.Servicos?.handleBack?.()) return true;
  if (window.Clientes?.handleBack?.()) return true;
  for (const pagina of ['servicos', 'relatorios', 'condicionais', 'clientes', 'central-ofertas', 'preferencias']) {
    const el = $(`#page-${pagina}`);
    if (el && !el.hidden) {
      showPage('dashboard');
      return true;
    }
  }
  const pageCompras = $('#page-compras');
  if (pageCompras && !pageCompras.hidden) {
    showPage('dashboard');
    return true;
  }
  const pageImp = $('#page-importacao');
  if (pageImp && !pageImp.hidden) {
    showPage('dashboard');
    return true;
  }
  const pageEst = $('#page-estoque');
  if (pageEst && !pageEst.hidden) {
    showPage('dashboard');
    return true;
  }
  const pageAlt = $('#page-alteracoes');
  if (pageAlt && !pageAlt.hidden) {
    showPage('dashboard');
    return true;
  }
  const pageUsr = $('#page-usuarios');
  if (pageUsr && !pageUsr.hidden) {
    showPage('dashboard');
    return true;
  }
  return false;
};

bootstrap().catch((err) => {
  console.error(err);
  showMsg('Falha ao iniciar: ' + err.message);
});

/* Bloqueia pinch-zoom residual no iOS Safari / PWA */
document.addEventListener('gesturestart', (e) => { e.preventDefault(); }, { passive: false });
document.addEventListener('gesturechange', (e) => { e.preventDefault(); }, { passive: false });
