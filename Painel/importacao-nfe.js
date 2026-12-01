'use strict';
/**
 * Protótipo — Importação NF-e com conferência por item.
 * Módulo isolado (sessões JSON + API REST).
 */
const ImportacaoNfe = (() => {
  const state = {
    sessao: null,
    itemIndex: 0,
    itemTab: 'vinculo',
    view: 'inicio',
    buscaProduto: '',
    buscaFornecedor: '',
    tab: 'dados',
    filtroDe: '',
    filtroAte: '',
    filtroNnf: '',
    filtroForn: '',
    filtroDataCampo: 'entrada',
    unidades: [],
    unidadesPedidas: false,
    formasPagto: [],
    parcelamentos: [],
    emitenteSimples: null,
    xmlTextPendente: null,
    chaveConsulta: '',
    financeiroVisitado: false,
    saidaParams: null,
    itensFiltro: 'todos',
    itensBusca: '',
    periodo: 'mes',
    filtroBusca: '',
    grupos: null,
  };

  let deps = {};
  let buscaProdTimer = null;
  let buscaFornTimer = null;
  let buscaClassTimer = null;
  let buscaAnpTimer = null;
  let buscaCestTimer = null;
  let buscaCodeTimer = null;

  const ITEM_TABS = [
    { id: 'vinculo', label: 'Vínculo' },
    { id: 'entrada', label: 'Entrada' },
    { id: 'conversao', label: 'Conversão' },
    { id: 'saida', label: 'Preço de venda' },
    { id: 'trib_saida', label: 'Tributos de saída' },
    { id: 'lote', label: 'Lote / ANP' },
  ];
  const ITEM_TABS_ETAPA = ITEM_TABS;
  const RASCUNHO_NOTA = 'ge-rascunho-notas';

  const NATUREZAS_CFOP_TODOS = [
    'industrializa',
    'uso e consumo',
    'uso/consumo',
    'uso consumo',
    'ativo imobilizado',
    'imobilizado',
    'bonifica',
    'brinde',
  ];

  function isNaturezaCfopTodos(texto) {
    const t = String(texto || '')
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .toLowerCase();
    if (!t) return false;
    return NATUREZAS_CFOP_TODOS.some((k) => t.includes(k));
  }

  function labelNaturezaEspecial(texto) {
    const t = String(texto || '')
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .toLowerCase();
    if (t.includes('industrializa')) return 'compra para industrialização';
    if (t.includes('uso') && t.includes('consumo')) return 'uso e consumo';
    if (t.includes('imobilizado')) return 'ativo imobilizado';
    if (t.includes('bonifica')) return 'bonificação';
    if (t.includes('brinde')) return 'brinde';
    return 'natureza especial';
  }

  function calcVendaPorMargem(custo, margem) {
    const c = Number(custo || 0);
    const m = Number(margem || 0);
    if (!(c > 0) || !(m > 0)) return null;
    return Number((c * (1 + m / 100)).toFixed(4));
  }

  function cmpHint(a, b, label) {
    const left = String(a || '').trim();
    const right = String(b || '').trim();
    if (!left && !right) return '';
    if (left.toUpperCase() === right.toUpperCase()) {
      return `<span class="imp-cmp-chip ok">${esc(label)} iguais</span>`;
    }
    return `<span class="imp-cmp-chip diff">${esc(label)} diferem</span>`;
  }

  function $(sel, el = document) { return el.querySelector(sel); }
  function $$(sel, el = document) { return [...el.querySelectorAll(sel)]; }

  function api(path, options = {}) {
    return deps.api(path, options);
  }

  function esc(s) {
    return deps.escapeHtml ? deps.escapeHtml(s) : String(s ?? '');
  }
  function money(n) {
    return deps.fmtMoney ? deps.fmtMoney(n) : String(n ?? '');
  }
  function parseMoney(v) {
    if (v == null || v === '') return undefined;
    if (typeof v === 'number') return v;
    const s = String(v).trim().replace(/R\$\s?/gi, '');
    if (!s) return undefined;
    const normalized = s.includes(',')
      ? s.replace(/\./g, '').replace(',', '.')
      : s.replace(/[^\d.-]/g, '');
    const n = Number(normalized);
    return Number.isFinite(n) ? n : undefined;
  }
  function moneyInput(n) {
    const v = Number(n);
    if (!Number.isFinite(v)) return '';
    return v.toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  }
  function num(n) {
    return deps.fmtNum ? deps.fmtNum(n) : String(n ?? '');
  }

  function todayLocal() {
    return GestorHora.hoje();
  }

  function todayYmd() {
    return GestorHora.hoje();
  }

  function toInputDate(v) {
    if (!v) return todayYmd();
    const s = String(v);
    if (/^\d{4}-\d{2}-\d{2}/.test(s)) return s.slice(0, 10);
    const dt = new Date(v);
    if (Number.isNaN(dt.getTime())) return todayYmd();
    const y = dt.getFullYear();
    const m = String(dt.getMonth() + 1).padStart(2, '0');
    const day = String(dt.getDate()).padStart(2, '0');
    return `${y}-${m}-${day}`;
  }

  function fmtDateBr(v) {
    if (!v) return '—';
    const s = String(v);
    if (/^\d{4}-\d{2}-\d{2}/.test(s)) {
      const [y, m, d] = s.slice(0, 10).split('-');
      return `${d}/${m}/${y}`;
    }
    const dt = new Date(v);
    if (Number.isNaN(dt.getTime())) return s;
    return GestorHora.data(dt);
  }

  function fmtDateTimeBr(v) {
    if (!v) return '—';
    const dt = new Date(v);
    if (Number.isNaN(dt.getTime())) return fmtDateBr(v);
    return GestorHora.textoCompleto(dt);
  }

  function formatCnpjDisplay(v) {
    const d = String(v || '').replace(/\D/g, '');
    if (d.length === 14) {
      return `${d.slice(0, 2)}.${d.slice(2, 5)}.${d.slice(5, 8)}/${d.slice(8, 12)}-${d.slice(12)}`;
    }
    if (d.length === 11) {
      return `${d.slice(0, 3)}.${d.slice(3, 6)}.${d.slice(6, 9)}-${d.slice(9)}`;
    }
    return String(v || '');
  }

  function formatEndereco(end) {
    if (!end) return '—';
    const parts = [
      end.xLgr || end.end_lograd,
      end.nro || end.end_numero ? `nº ${end.nro || end.end_numero}` : '',
      end.xCpl || end.end_comple,
      end.xBairro || end.end_bairro,
      end.xMun || end.municipio,
      end.UF || end.uf,
      end.CEP || end.end_cep ? `CEP ${end.CEP || end.end_cep}` : '',
    ].filter(Boolean);
    return parts.join(' · ') || '—';
  }

  function modFreteLabel(mod) {
    const m = String(mod ?? '');
    const map = {
      0: '0 — Por conta do emitente',
      1: '1 — Por conta do destinatário',
      2: '2 — Por conta de terceiros',
      3: '3 — Próprio por conta do remetente',
      4: '4 — Próprio por conta do destinatário',
      9: '9 — Sem frete',
    };
    return map[m] || (m || '—');
  }

  function itemAt(idx) {
    return state.sessao?.itens?.[idx] || null;
  }

  function statusLabel(st) {
    if (st === 'conferido') return ['Verificado', 'ok'];
    if (st === 'vinculado') return ['Vinculado', 'warn'];
    return ['Pendente', 'pending'];
  }

  function showView(name) {
    state.view = name;
    const views = ['inicio', 'consultar', 'params', 'sessao', 'item'];
    const desktop = window.matchMedia('(min-width: 981px)').matches;
    views.forEach((v) => {
      const el = $(`#imp-view-${v}`);
      if (!el) return;
      if (desktop && name === 'item' && (v === 'sessao' || v === 'item')) {
        el.hidden = false;
        return;
      }
      el.hidden = v !== name;
    });
    const page = $('#page-importacao');
    page?.classList.toggle('imp-layout-item', name === 'item');
    page?.classList.toggle('imp-layout-sessao', name === 'sessao' || name === 'item');
    if (name === 'item' && desktop) {
      const tabItens = $('#imp-tab-itens');
      const tabDados = $('#imp-tab-dados');
      const tabFin = $('#imp-tab-financeiro');
      if (tabItens) tabItens.hidden = false;
      if (tabDados) tabDados.hidden = true;
      if (tabFin) tabFin.hidden = true;
      $$('#imp-tabs .imp-tab').forEach((t) => t.classList.toggle('active', t.dataset.tab === 'itens'));
    }
    const titulos = {
      inicio: ['Notas de entrada', 'Conferência e cadastro das notas de compra'],
      consultar: ['Nova nota', 'Traga a nota pela chave, pelo XML ou digite à mão'],
      params: ['Notas de entrada', 'Parâmetros da entrada de notas'],
      sessao: ['Notas de entrada', 'Conferência da nota'],
      item: ['Notas de entrada', 'Conferência do item'],
    };
    const [tit, sub] = titulos[name] || titulos.inicio;
    const elTit = $('#page-title');
    const elSub = $('#page-sub');
    if (elTit && !$('#page-importacao')?.hidden) elTit.textContent = tit;
    if (elSub && !$('#page-importacao')?.hidden) elSub.textContent = sub;
    renderNfChrome();
    if (name === 'consultar') syncChaveCount();
    deps.scrollAppTop?.();
  }

  function somarDias(ymd, dias) {
    const d = new Date(`${ymd}T12:00:00`);
    d.setDate(d.getDate() + dias);
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  }

  function datasDoPeriodo(periodo) {
    const hoje = todayLocal();
    if (periodo === 'hoje') return [hoje, hoje];
    if (periodo === '7d') return [somarDias(hoje, -6), hoje];
    return [`${hoje.slice(0, 8)}01`, hoje];
  }

  /** Volta a tela inicial para "Este mês", sem busca. */
  function setDateFiltersToday() {
    state.periodo = 'mes';
    state.filtroBusca = '';
    const [de, ate] = datasDoPeriodo('mes');
    state.filtroDe = de;
    state.filtroAte = ate;
    state.filtroNnf = '';
    state.filtroForn = '';
    const busca = $('#imp-filtro-busca');
    if (busca) busca.value = '';
    const inDe = $('#imp-filtro-de');
    const inAte = $('#imp-filtro-ate');
    if (inDe) inDe.value = de;
    if (inAte) inAte.value = ate;
    syncPeriodoBtns();
  }

  function syncPeriodoBtns() {
    $$('#imp-periodo [data-periodo]').forEach((b) => b.classList.toggle('active', b.dataset.periodo === state.periodo));
    const box = $('#imp-filtro-periodo');
    if (box) box.hidden = state.periodo !== 'periodo';
  }

  function readDateFilters() {
    if (state.periodo === 'periodo') {
      state.filtroDe = $('#imp-filtro-de')?.value || state.filtroDe || todayLocal();
      state.filtroAte = $('#imp-filtro-ate')?.value || state.filtroAte || state.filtroDe;
      state.filtroDataCampo = $('#imp-filtro-data-campo')?.value || state.filtroDataCampo || 'entrada';
    } else {
      [state.filtroDe, state.filtroAte] = datasDoPeriodo(state.periodo);
      state.filtroDataCampo = 'entrada';
    }
    const busca = String($('#imp-filtro-busca')?.value ?? state.filtroBusca ?? '').trim();
    state.filtroBusca = busca;
    // Só número procura pelo nº da nota; texto (ou CNPJ formatado) procura o fornecedor.
    const soNumero = /^\d{1,9}$/.test(busca.replace(/[.\s]/g, ''));
    state.filtroNnf = soNumero ? busca.replace(/\D/g, '') : '';
    state.filtroForn = soNumero ? '' : busca;
  }

  async function askPrompt(message, opts = {}) {
    if (deps.showPrompt) return deps.showPrompt({ message, ...opts });
    if (opts.password) return window.prompt(message);
    return window.prompt(message, opts.defaultValue || '');
  }

  async function askConfirm(message, opts) {
    if (deps.showConfirm) return deps.showConfirm(message, opts);
    return window.confirm(message);
  }

  const TABS_SESSAO = ['dados', 'fornecedor', 'itens', 'financeiro', 'conferir'];

  function setTab(tab) {
    state.tab = TABS_SESSAO.includes(tab) ? tab : 'dados';
    $$('#imp-tabs .imp-tab').forEach((btn) => {
      btn.classList.toggle('active', btn.dataset.tab === state.tab);
    });
    TABS_SESSAO.forEach((t) => {
      const el = $(`#imp-tab-${t}`);
      if (el) el.hidden = state.tab !== t;
    });
    if (state.tab === 'financeiro') {
      state.financeiroVisitado = true;
      renderFinanceiro();
    }
    if (state.tab === 'conferir') renderConferir();
    renderRodapeSessao();
  }

  /* ── HOME ───────────────────────────────────────────────────────────────── */

  async function loadHome() {
    readDateFilters();
    const de = state.filtroDe;
    const ate = state.filtroAte;
    const nf = String(state.filtroNnf || '').replace(/\D/g, '');
    const forn = String(state.filtroForn || '').trim();
    const dataCampo = state.filtroDataCampo === 'emissao' ? 'emissao' : 'entrada';
    const parts = [];
    if (nf) parts.push(`nf=${encodeURIComponent(nf)}`);
    else {
      parts.push(`de=${encodeURIComponent(de)}`);
      parts.push(`ate=${encodeURIComponent(ate)}`);
      parts.push(`data_campo=${encodeURIComponent(dataCampo)}`);
    }
    if (forn) parts.push(`fornecedor=${encodeURIComponent(forn)}`);
    parts.push('resumo=1');
    syncPeriodoBtns();
    const res = await api(`/importacao/notas?${parts.join('&')}`);
    renderKpis(res.resumo, res.sessoes || []);
    renderSessoesLista(res.sessoes || []);
    renderNotasLista(res.notas || []);
  }

  function renderKpis(resumo, sessoes) {
    const box = $('#imp-kpis');
    if (!box) return;
    const r = resumo || {};
    const pend = sessoes.reduce((acc, s) => acc + Number(s.resumo?.pendentes || 0), 0);
    const venc = r.proximo_vencimento ? `próximo vencimento ${esc(fmtDateBr(r.proximo_vencimento).slice(0, 5))}` : 'nenhum vencimento a seguir';
    const card = (rotulo, valor, sub, cls = '') => `
      <div class="imp-kpi ${cls}">
        <span class="imp-kpi-lbl">${rotulo}</span>
        <strong>${valor}</strong>
        <span class="hint">${sub}</span>
      </div>`;
    box.innerHTML = [
      card('Notas no mês', resumo ? num(r.notas) : '—', resumo ? `${money(r.valor)} em compras` : 'sem dados'),
      card('Em conferência', String(sessoes.length), `${pend} ${pend === 1 ? 'item pendente' : 'itens pendentes'}`, sessoes.length ? 'is-warn' : ''),
      card('Itens recebidos', resumo ? num(r.itens) : '—', 'neste mês, pelas notas'),
      card('Contas a pagar geradas', resumo ? money(r.contas_pagar) : '—', resumo ? venc : 'sem dados'),
    ].join('');
  }

  function fonteChip(s) {
    if (s.fonte === 'sefaz') return '<span class="imp-tag ok">SEFAZ</span>';
    if (s.fonte === 'xml') return '<span class="imp-tag">XML</span>';
    if (s.fonte === 'demo') return '<span class="imp-tag warn">Demo</span>';
    if (s.manual) return '<span class="imp-tag roxo">Manual</span>';
    return '';
  }

  const ICO_DOC = '<svg viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8z"/><path d="M14 3v5h5M9 13h6M9 17h4"/></svg>';

  const ICO_VER = '<svg viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M2.5 12s3.5-6.5 9.5-6.5S21.5 12 21.5 12 18 18.5 12 18.5 2.5 12 2.5 12z"/><circle cx="12" cy="12" r="2.6"/></svg>';
  const ICO_EDIT = '<svg viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M12.5 5.5 18.5 11.5"/><path d="M4 20l.7-4.2L14.8 5.7a2 2 0 0 1 2.8 0l.7.7a2 2 0 0 1 0 2.8L7.2 20.3 3 21z"/></svg>';
  const ICO_CANCEL = '<svg viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="8.2"/><path d="m9 9 6 6M15 9l-6 6"/></svg>';

  function renderSessoesLista(list) {
    const box = $('#imp-sessoes-lista');
    if (!box) return;
    if (!list.length) {
      box.innerHTML = '<p class="empty">Nenhuma nota em conferência</p>';
      return;
    }
    box.innerHTML = list.map((s) => {
      const emit = s.xml?.emit || {};
      const ide = s.xml?.ide || {};
      const total = s.xml?.total || {};
      const fornNome = emit.xFant || emit.xNome || s.fornecedor?.cadastro?.nome_fanta || s.fornecedor?.cadastro?.nome || '—';
      const cnpj = formatCnpjDisplay(emit.CNPJ || s.fornecedor?.cadastro?.cnpj || '');
      const qtd = s.resumo?.total ?? (s.itens?.length || 0);
      const conf = s.resumo?.conferidos || 0;
      const pct = qtd ? Math.round((conf / qtd) * 100) : 0;
      const dataEnt = fmtDateBr(s.dt_entrada || s.createdAt || ide.dhEmi);
      return `
        <div class="imp-conf-row">
          <span class="imp-conf-ico">${ICO_DOC}</span>
          <button type="button" class="imp-conf-main imp-sessao-row" data-id="${esc(s.id)}">
            <strong>NF ${esc(ide.nNF || '—')} · ${esc(fornNome)}</strong>
            <span class="hint">${cnpj ? `CNPJ ${esc(cnpj)} · ` : ''}${qtd} ${qtd === 1 ? 'item' : 'itens'} · entrada ${esc(dataEnt)}</span>
          </button>
          <div class="imp-conf-prog">
            <div class="imp-barra"><div style="width:${pct}%"></div></div>
            <span class="hint">${conf} de ${qtd} conferidos</span>
          </div>
          <strong class="imp-conf-val">${money(total.vNF)}</strong>
          <span class="imp-conf-fonte">${fonteChip(s)}</span>
          <div class="imp-conf-acoes">
            <button type="button" class="btn primary imp-btn-continuar" data-id="${esc(s.id)}">Continuar</button>
            <button type="button" class="btn small outline imp-btn-remover" data-id="${esc(s.id)}" title="Remover da conferência">Remover</button>
          </div>
        </div>
      `;
    }).join('');
    $$('.imp-sessao-row, .imp-btn-continuar', box).forEach((btn) => {
      btn.addEventListener('click', () => openSessao(btn.dataset.id));
    });
    $$('.imp-btn-remover', box).forEach((btn) => {
      btn.addEventListener('click', async (e) => {
        e.stopPropagation();
        if (!await askConfirm('Remover esta nota da conferência? O que já foi conferido nela se perde.')) return;
        const res = await api(`/importacao/sessoes/${btn.dataset.id}`, { method: 'DELETE' });
        if (!res.ok) deps.showMsg?.(res.error || 'Erro ao remover');
        else {
          deps.showToast?.('Removida');
          loadHome();
        }
      });
    });
  }

  function renderNotasLista(list) {
    const box = $('#imp-notas-lista');
    if (!box) return;
    if (!list.length) {
      box.innerHTML = '<p class="empty">Nenhuma nota cadastrada no período</p>';
      return;
    }
    const cab = `
      <div class="imp-notas-cab" aria-hidden="true">
        <span>Entrada</span><span>Nota</span><span>Fornecedor</span><span class="num">Itens</span><span class="num">Valor</span><span>Situação</span><span></span>
      </div>`;
    box.innerHTML = cab + list.map((n) => {
      const st = String(n.status || '').trim().toUpperCase();
      const cancelada = st === 'C';
      return `
      <div class="imp-nota-linha">
          <span class="imp-nl-data">${esc(fmtDateBr(n.dt_entrada))}</span>
          <strong class="imp-nl-nf">${esc(n.nf_numero || '—')} · ${esc(n.nf_serie || '—')}</strong>
          <span class="imp-nl-forn" title="${esc(formatCnpjDisplay(n.fornecedor_cnpj) || '')}">${esc(n.fornecedor_nome || '—')}</span>
          <span class="num imp-nl-itens">${num(n.qtd_itens)}</span>
          <span class="num imp-nl-val">${money(n.vlr_itens)}</span>
          <span><span class="imp-tag ${cancelada ? 'erro' : 'ok'}">${cancelada ? 'Cancelada' : 'Cadastrada'}</span></span>
            <div class="imp-nota-acoes">
              <button type="button" class="btn small outline imp-btn-ico imp-btn-ver-nf" data-id="${esc(n.id_nfcompra)}" title="Visualizar" aria-label="Visualizar">${ICO_VER}<span class="imp-btn-ico-label">Visualizar</span></button>
              ${!cancelada ? `
              <button type="button" class="btn small outline imp-btn-ico imp-btn-editar-nf" data-id="${esc(n.id_nfcompra)}" title="Editar" aria-label="Editar">${ICO_EDIT}<span class="imp-btn-ico-label">Editar</span></button>
              <button type="button" class="btn small outline imp-btn-ico imp-btn-cancelar-nf" data-id="${esc(n.id_nfcompra)}" title="Cancelar" aria-label="Cancelar">${ICO_CANCEL}<span class="imp-btn-ico-label">Cancelar</span></button>` : ''}
            </div>
      </div>`;
    }).join('');
    $$('.imp-btn-ver-nf', box).forEach((btn) => {
      btn.addEventListener('click', () => abrirDanfeNota(btn.dataset.id));
    });
    $$('.imp-btn-editar-nf', box).forEach((btn) => {
      btn.addEventListener('click', async () => {
        const res = await api(`/importacao/notas/${btn.dataset.id}/editar`, { method: 'POST', body: {} });
        if (!res.ok) {
          deps.showMsg?.(res.error || 'Não foi possível reabrir a nota');
          return;
        }
        const id = res.sessao?.id;
        if (id) openSessao(id);
        else if (res.sessao) {
          state.sessao = res.sessao;
          state.itemIndex = 0;
          state.tab = 'dados';
          renderSessao();
          setTab('dados');
          showView('sessao');
        }
      });
    });
    $$('.imp-btn-cancelar-nf', box).forEach((btn) => {
      btn.addEventListener('click', async () => {
        if (btn.disabled) return;
        if (!await askConfirm('Cancelar esta NF de compra? O estoque será estornado e as contas a pagar serão zeradas. A parametrização (TB_MT_REGRA_TRIBUTO) permanece.')) return;
        btn.disabled = true;
        const res = await api(`/importacao/notas/${btn.dataset.id}/cancelar`, {
          method: 'POST',
          body: {},
        });
        if (!res.ok) {
          btn.disabled = false;
          deps.showMsg?.(res.error || 'Erro ao cancelar');
        } else {
          deps.showMsg?.(res.message || 'Nota cancelada. Contas a pagar zeradas. Parametrização mantida.');
          loadHome();
        }
      });
    });
  }

  /* ── SESSÃO ─────────────────────────────────────────────────────────────── */

  async function openSessao(id) {
    const res = await api(`/importacao/sessoes/${id}`);
    if (!res.ok) {
      deps.showMsg?.(res.error || 'Erro ao abrir sessão');
      return;
    }
    state.sessao = res.sessao;
    state.itemIndex = 0;
    state.tab = 'dados';
    renderSessao();
    setTab('dados');
    showView('sessao');
    await maybeAskAplicarCfopNatureza(state.sessao);
  }

  async function aplicarCfopNaturezaTodos(natureza = {}) {
    const s = state.sessao;
    if (!s?.id) return false;
    const cfop = String(natureza.cfop || s.natureza?.cfop || '').replace(/\D/g, '').slice(0, 4);
    if (!cfop) {
      deps.showMsg?.('Esta natureza não tem CFOP cadastrado para aplicar nos itens.');
      return false;
    }
    const csosn = String(natureza.csosn_padrao || s.natureza?.csosn_padrao || '').replace(/\D/g, '').slice(0, 3);
    const geraEstoque = (natureza.gera_estoque || s.natureza?.gera_estoque || 'S') === 'N' ? 'N' : 'S';
    const geraFinanceiro = (natureza.gera_financeiro || s.natureza?.gera_financeiro || 'S') === 'N' ? 'N' : 'S';
    let okCount = 0;
    for (const it of s.itens || []) {
      const res = await api(`/importacao/sessoes/${encodeURIComponent(s.id)}/itens/${encodeURIComponent(it.nItem)}`, {
        method: 'PUT',
        body: {
          sistema: {
            cfop,
            ...(csosn ? { csosn_entrada: csosn, csosn } : {}),
            gera_estoque: geraEstoque,
            gera_financeiro: geraFinanceiro,
          },
        },
      });
      if (res.ok) {
        okCount += 1;
        if (res.sessao) state.sessao = res.sessao;
      }
    }
    if (state.sessao) {
      state.sessao.cfop_todos_perguntado = true;
      try {
        await api(`/importacao/sessoes/${encodeURIComponent(s.id)}/cabecalho`, {
          method: 'PUT',
          body: { cfop_todos_perguntado: true },
        });
      } catch { /* ignore */ }
    }
    deps.showToast?.(`CFOP ${cfop} aplicado a ${okCount} item(ns)`);
    renderSessao();
    return okCount > 0;
  }

  async function maybeAskAplicarCfopNatureza(sessao, { force = false } = {}) {
    const s = sessao || state.sessao;
    if (!s || s.status === 'confirmada') return;
    if (!force && s.cfop_todos_perguntado) return;
    const texto = s.natureza?.descricao || s.xml?.ide?.natOp || '';
    if (!isNaturezaCfopTodos(texto)) return;
    const cfop = String(s.natureza?.cfop || '').replace(/\D/g, '').slice(0, 4);
    const tipo = labelNaturezaEspecial(texto);
    const msg = cfop
      ? `A natureza indica ${tipo}.\n\nDeseja atribuir o CFOP de entrada ${cfop} a todos os itens?`
      : `A natureza indica ${tipo}.\n\nDeseja aplicar esta natureza (estoque/financeiro) a todos os itens?`;
    const ok = await askConfirm(msg, { okLabel: 'Aplicar a todos', cancelLabel: 'Não' });
    s.cfop_todos_perguntado = true;
    try {
      await api(`/importacao/sessoes/${encodeURIComponent(s.id)}/cabecalho`, {
        method: 'PUT',
        body: { cfop_todos_perguntado: true },
      });
    } catch { /* ignore */ }
    if (ok) await aplicarCfopNaturezaTodos(s.natureza || {});
  }

  function renderSessao() {
    renderSessaoHeader();
    renderManualCabecalho();
    renderFornecedor();
    renderItensLista();
    updateAddItemBtn();
    updateConfirmBtn();
    renderNfChrome();
    const badge = $('#imp-tab-itens-qtd');
    if (badge) badge.textContent = String(state.sessao?.itens?.length || 0);
    if (state.tab === 'financeiro') {
      state.financeiroVisitado = true;
      renderFinanceiro();
    }
    if (state.tab === 'conferir') renderConferir();
    renderRodapeSessao();
  }

  /** Barra de baixo da nota: volta/avança entre as abas, como nas telas aprovadas. */
  function renderRodapeSessao() {
    const el = $('#imp-sessao-rodape');
    if (!el) return;
    const s = state.sessao;
    if (!s) {
      el.innerHTML = '';
      return;
    }
    const nomes = { dados: 'Dados da nota', fornecedor: 'Fornecedor', itens: 'Itens', financeiro: 'Financeiro', conferir: 'Conferir e gravar' };
    const i = TABS_SESSAO.indexOf(state.tab);
    const ant = TABS_SESSAO[i - 1];
    const prox = TABS_SESSAO[i + 1];
    let dica = '';
    let principal = prox ? `<button type="button" class="btn primary" data-ir-tab="${prox}">${esc(nomes[prox])} →</button>` : '';
    if (state.tab === 'itens') {
      dica = 'Clique num item para conferir etapa por etapa.';
      const temPendente = (s.itens || []).some((it) => !(it.status === 'conferido' || it.conferido));
      if (temPendente) principal = '<button type="button" class="btn primary" id="imp-conferir-proximo">Conferir próximo pendente →</button>';
    } else if (state.tab === 'conferir') {
      dica = 'Gravando, a nota sai da lista "Em conferência".';
      principal = '<button type="button" class="btn imp-btn-gravar" id="imp-rodape-gravar">✓ Gravar nota</button>';
    }
    el.innerHTML = `
      <span class="hint">${esc(dica)}</span>
      <div class="imp-rodape-btns">
        ${ant ? `<button type="button" class="btn" data-ir-tab="${ant}">← ${esc(nomes[ant])}</button>` : ''}
        ${principal}
      </div>`;
    $$('[data-ir-tab]', el).forEach((b) => b.addEventListener('click', () => {
      setTab(b.dataset.irTab);
      deps.scrollAppTop?.();
    }));
    $('#imp-conferir-proximo')?.addEventListener('click', () => {
      const idx = (s.itens || []).findIndex((it) => !(it.status === 'conferido' || it.conferido));
      if (idx >= 0) openItem(idx);
    });
    $('#imp-rodape-gravar')?.addEventListener('click', () => $('#imp-btn-confirmar')?.click());
  }

  /** Aba "Conferir e gravar": o que falta e o que acontece quando gravar. */
  function renderConferir() {
    const host = $('#imp-conf-host');
    const s = state.sessao;
    if (!host || !s) return;
    const itens = s.itens || [];
    const total = itens.length;
    const conferidos = itens.filter((it) => it.status === 'conferido' || it.conferido).length;
    const novos = itens.filter((it) => it.sistema?.criar_novo);
    const semVinculo = itens.filter((it) => !it.sistema?.id_identificador && !it.sistema?.criar_novo).length;
    const fornOk = fornecedorPronto(s);
    const idForn = s.fornecedor?.id_fornec;
    const natOk = !!(s.id_natope || s.natureza?.descricao);
    const parcelas = s.financeiro?.parcelas || [];
    const somaParc = parcelas.reduce((acc, p) => acc + Number(p.vDup || 0), 0);
    const geraFin = itens.some((it) => (it.sistema?.gera_financeiro || 'S') !== 'N');
    const aPagar = valorAPagarNf(s);
    const erroParc = geraFin && parcelas.length ? erroParcelasNf(s, somaParc) : '';
    let finTxt;
    let finSt;
    if (!geraFin) {
      finTxt = 'Esta nota não gera contas a pagar';
      finSt = 'ok';
    } else if (!parcelas.length) {
      finTxt = 'Parcelas ainda não informadas (confira a aba Financeiro)';
      finSt = 'warn';
    } else if (erroParc) {
      finTxt = erroParc;
      finSt = 'erro';
    } else {
      finTxt = `${parcelas.length} ${parcelas.length === 1 ? 'parcela soma' : 'parcelas somam'} o total a pagar`;
      finSt = 'ok';
    }
    const linhas = [
      [natOk ? 'ok' : 'warn', natOk ? 'Dados da nota e natureza de operação' : 'Natureza de operação não escolhida'],
      [fornOk ? 'ok' : 'erro', idForn ? `Fornecedor vinculado (cód. ${esc(idForn)})` : (fornOk ? 'Fornecedor será cadastrado ao gravar' : 'Fornecedor sem vínculo')],
      [conferidos === total && total ? 'ok' : 'erro', `${conferidos} de ${total} itens conferidos`],
      ...(semVinculo ? [['erro', `${semVinculo} ${semVinculo === 1 ? 'item sem produto do estoque' : 'itens sem produto do estoque'}`]] : []),
      ...(novos.length ? [['ok', `${novos.length} ${novos.length === 1 ? 'produto novo será cadastrado' : 'produtos novos serão cadastrados'}`]] : []),
      [finSt, finTxt],
    ];
    const ico = (st) => (st === 'ok' ? '✓' : '!');
    const geraEstoque = itens.filter((it) => String(it.sistema?.gera_estoque || 'S').toUpperCase() !== 'N');
    const unidades = geraEstoque.reduce((acc, it) => acc + Number(qtdEntradaItem(it.sistema || {}, it.xml || {}).qtdEstoque || 0), 0);
    const nomesNovos = novos.map((it) => it.sistema?.descricao || it.xml?.xProd).filter(Boolean);
    const pronto = linhas.every(([st]) => st === 'ok');
    host.innerHTML = `
      <div class="imp-conf-grid">
        <section class="imp-section">
          <header class="imp-section-head"><h4>Lista de conferência</h4></header>
          <ul class="imp-checklist">
            ${linhas.map(([st, txt]) => `<li class="is-${st}"><span class="imp-check-ico">${ico(st)}</span><span>${txt}</span></li>`).join('')}
          </ul>
        </section>
        <section class="imp-section">
          <header class="imp-section-head"><h4>O que acontece ao gravar</h4></header>
          <dl class="imp-resumo-gravar">
            <div><dt>Estoque</dt><dd>${geraEstoque.length ? `+ ${num(unidades)} unidades em ${geraEstoque.length} ${geraEstoque.length === 1 ? 'produto' : 'produtos'}` : 'Não movimenta estoque'}</dd></div>
            <div><dt>Produtos novos</dt><dd>${nomesNovos.length ? esc(nomesNovos.slice(0, 3).join(', ')) + (nomesNovos.length > 3 ? ` e mais ${nomesNovos.length - 3}` : '') : 'Nenhum'}</dd></div>
            <div><dt>Contas a pagar</dt><dd>${geraFin ? (parcelas.length ? `${parcelas.length} ${parcelas.length === 1 ? 'parcela' : 'parcelas'} · ${money(somaParc)}` : `${money(aPagar.alvo ?? aPagar.vNf)} a definir`) : 'Não gera'}</dd></div>
            <div><dt>Total da nota</dt><dd>${money(s.xml?.total?.vNF)}</dd></div>
          </dl>
        </section>
      </div>
      <div class="imp-aviso ${pronto ? 'ok' : 'warn'}">
        <strong>${pronto ? 'Tudo pronto para gravar.' : 'Ainda falta resolver o que está marcado acima.'}</strong>
        ${pronto ? 'A nota vai para o Clipp como compra, com o estoque, os custos e as contas a pagar. Se precisar, dá para reabrir ou cancelar depois.' : 'Resolva os pontos com ! antes de gravar.'}
      </div>`;
  }

  function renderManualCabecalho() {
    const host = $('#imp-sessao-resumo');
    const s = state.sessao;
    if (!host || !s?.manual) return;
    const wrap = document.createElement('div');
    wrap.id = 'imp-manual-cab';
    wrap.innerHTML = `
      <section class="imp-section">
        <header class="imp-section-head"><h4>Lançamento manual</h4></header>
        <div class="imp-fields">
          ${field('Número NF', 'imp-man-nnf', s.xml?.ide?.nNF || '', { half: true })}
          ${field('Série', 'imp-man-serie', s.xml?.ide?.serie || '1', { half: true })}
        </div>
        <p class="hint">A natureza principal fica no bloco “Natureza de operação” acima.</p>
        <div class="imp-vinc-btns">
          <button type="button" class="btn small outline" id="imp-man-salvar-cab">Salvar cabeçalho</button>
        </div>
      </section>
    `;
    const old = host.querySelector('#imp-manual-cab');
    if (old) old.remove();
    host.appendChild(wrap);

    $('#imp-man-salvar-cab')?.addEventListener('click', async () => {
      const res = await api(`/importacao/sessoes/${s.id}/cabecalho`, {
        method: 'PUT',
        body: {
          nNF: $('#imp-man-nnf')?.value,
          serie: $('#imp-man-serie')?.value,
        },
      });
      if (res.ok) {
        state.sessao = res.sessao;
        deps.showToast?.('Cabeçalho salvo');
        renderSessao();
      } else deps.showMsg?.(res.error);
    });
  }

  function updateAddItemBtn() {
    const btn = $('#imp-btn-add-item');
    if (!btn) return;
    btn.hidden = !state.sessao?.manual;
  }

  function updateConfirmBtn() {
    const btn = $('#imp-btn-confirmar');
    if (!btn) return;
    const s = state.sessao;
    const itensOk = !!s
      && (s.resumo?.total || 0) > 0
      && s.resumo?.pendentes === 0
      && s.resumo?.conferidos === s.resumo?.total;
    const fornOk = fornecedorPronto(s);
    const ok = !!(itensOk && fornOk);
    // Evita disabled nativo: no APK o clique some e o usuário acha que “não funciona”.
    btn.disabled = false;
    btn.classList.toggle('is-disabled', !ok);
    btn.setAttribute('aria-disabled', ok ? 'false' : 'true');
    btn.title = ok
      ? 'Confirmar gravação da nota'
      : (!fornOk
        ? 'Vincule o fornecedor antes de gravar'
        : 'Confira todos os itens antes de gravar');
  }

  /** Vinculado, ou com CNPJ/CPF e nome para o servidor cadastrar ao gravar a nota. */
  function fornecedorPronto(s) {
    if (s?.fornecedor?.id_fornec) return true;
    const c = s?.fornecedor?.cadastro || {};
    const emit = s?.xml?.emit || {};
    const doc = String(c.cnpj || emit.CNPJ || emit.CPF || '').replace(/\D/g, '');
    return (doc.length === 14 || doc.length === 11) && !!String(c.nome || emit.xNome || '').trim();
  }

  function renderNfChrome() {
    const el = $('#imp-nf-chrome');
    const s = state.sessao;
    if (!el) return;
    if (!s || (state.view !== 'sessao' && state.view !== 'item')) {
      el.hidden = true;
      el.innerHTML = '';
      return;
    }
    const ide = s.xml?.ide || {};
    const emit = s.xml?.emit || {};
    const tot = s.xml?.total || {};
    const conferidos = s.resumo?.conferidos || 0;
    const total = s.resumo?.total || 0;
    const pct = total ? Math.round((conferidos / total) * 100) : 0;
    const fornNome = emit.xFant || emit.xNome || s.fornecedor?.cadastro?.nome_fanta || s.fornecedor?.cadastro?.nome || '';
    const cnpj = formatCnpjDisplay(emit.CNPJ || s.fornecedor?.cadastro?.cnpj || '');
    const chave = String(s.chave || '').replace(/\D/g, '').replace(/(\d{4})(?=\d)/g, '$1 ');
    const noItem = state.view === 'item';
    el.hidden = false;
    el.classList.toggle('is-compacto', noItem);
    el.innerHTML = `
      <button type="button" class="imp-chrome-back" id="imp-chrome-voltar" aria-label="Voltar">
        <svg viewBox="0 0 24 24"><path d="M15 5 8 12l7 7" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"/></svg>
      </button>
      <span class="imp-chrome-ico">${ICO_DOC}</span>
      <div class="imp-chrome-title">
        <strong>NF-e ${esc(ide.nNF || '—')} · Série ${esc(ide.serie || '—')}
          <span class="imp-tag warn">Em conferência</span>${fonteChip(s)}</strong>
        <span>${esc(fornNome || '—')}${cnpj && !noItem ? ` · CNPJ ${esc(cnpj)}` : ''}${ide.dhEmi ? ` · emitida em ${esc(fmtDateBr(ide.dhEmi))}` : ''}</span>
        ${chave && !noItem ? `<span class="mono imp-chrome-chave">${esc(chave)}</span>` : ''}
      </div>
      <div class="imp-chrome-tot">
        <div class="imp-chrome-tot-top"><span class="hint">Total da nota</span><strong class="imp-chrome-total">${money(tot.vNF)}</strong></div>
        ${noItem ? '' : `<div class="imp-chrome-progress" title="${conferidos} de ${total} itens"><div style="width:${pct}%"></div></div>
        <span class="imp-chrome-count">${conferidos} de ${total} itens conferidos</span>`}
      </div>
      <div class="imp-chrome-btns">
        ${noItem ? '<button type="button" class="btn" id="imp-chrome-dados">Dados da nota</button><button type="button" class="btn" id="imp-chrome-fin">Financeiro</button>' : ''}
        <button type="button" class="btn" id="imp-chrome-danfe">${ICO_DOC} DANFE</button>
        <button type="button" class="btn" id="imp-chrome-sair">Sair</button>
      </div>
    `;
    $('#imp-chrome-voltar')?.addEventListener('click', () => {
      if (state.view === 'item') {
        voltarParaListaItens();
      } else {
        $('#imp-voltar-inicio')?.click();
      }
    });
    $('#imp-chrome-danfe')?.addEventListener('click', () => $('#imp-btn-ver-pdf')?.click());
    const irPara = (tab) => {
      showView('sessao');
      renderSessao();
      setTab(tab);
    };
    $('#imp-chrome-fin')?.addEventListener('click', () => irPara('financeiro'));
    $('#imp-chrome-dados')?.addEventListener('click', () => irPara('dados'));
    $('#imp-chrome-sair')?.addEventListener('click', () => leaveSessaoToHome());
  }

  function rotuloNatureza(s) {
    const n = s?.natureza;
    if (!n?.descricao) return '';
    const cfop = String(n.cfop || '').trim();
    return `${n.descricao}${cfop ? ` · CFOP ${cfop}` : ''}`;
  }

  function kv(label, value) {
    return `
      <div class="imp-kv">
        <span class="hint">${esc(label)}</span>
        <strong>${value}</strong>
      </div>
    `;
  }

  function renderSessaoHeader() {
    const s = state.sessao;
    const el = $('#imp-sessao-resumo');
    if (!el || !s) return;
    const ide = s.xml?.ide || {};
    const emit = s.xml?.emit || {};
    const dest = s.xml?.dest || {};
    const tot = s.xml?.total || {};
    const transp = s.xml?.transp || {};
    const transporta = transp.transporta || {};
    const vols = Array.isArray(transp.vol) ? transp.vol : (transp.vol ? [transp.vol] : []);
    const inf = s.xml?.infAdic || {};
    const endEmit = emit.enderEmit || {};
    const endDest = dest.enderDest || {};
    const pct = s.resumo?.total
      ? Math.round((s.resumo.conferidos / s.resumo.total) * 100)
      : 0;

    const volsHtml = vols.length
      ? vols.map((v, i) => `
          <div class="imp-kv">
            <span class="hint">Volume ${i + 1}</span>
            <strong>${esc([
              v.qVol != null ? `${v.qVol} vol` : '',
              v.esp || '',
              v.marca || '',
              v.nVol ? `nº ${v.nVol}` : '',
              v.pesoL != null ? `P.L ${num(v.pesoL)}` : '',
              v.pesoB != null ? `P.B ${num(v.pesoB)}` : '',
            ].filter(Boolean).join(' · ') || '—')}</strong>
          </div>
        `).join('')
      : kv('Volumes', '—');

    el.innerHTML = `
      <div class="imp-nf-card">
        <div class="imp-nf-head">
          <div>
            <h3>NF-e ${esc(ide.nNF || '—')} · Série ${esc(ide.serie || '—')} · Modelo ${esc(ide.modelo || '55')}</h3>
            <p class="hint">${esc(rotuloNatureza(s) || ide.natOp || '')}</p>
            <p class="hint mono">${esc(s.chave || '')}</p>
            ${s.fonte === 'demo' ? '<p class="hint" style="color:#b45309">Demonstração — anexe o XML real ou configure o certificado SEFAZ.</p>' : ''}
            ${s.fonte === 'sefaz' ? `<p class="hint">Consultada na SEFAZ · ${esc(String(s.resumo?.total || s.itens?.length || 0))} itens</p>` : ''}
            ${s.fonte === 'xml' ? `<p class="hint">XML · ${esc(String(s.resumo?.total || s.itens?.length || 0))} itens</p>` : ''}
          </div>
          <div class="imp-nf-totais">
            <strong>${money(tot.vNF)}</strong>
            <span class="hint">${s.resumo?.conferidos || 0} de ${s.resumo?.total || 0} itens conferidos</span>
            <button type="button" class="btn small outline" id="imp-btn-ver-pdf-info">Ver PDF da nota</button>
          </div>
        </div>
        <div class="imp-progress">
          <div class="imp-progress-bar" style="width:${pct}%"></div>
        </div>
      </div>

      <div class="imp-nf-grid">
        <section class="imp-section">
          <header class="imp-section-head"><h4>Identificação</h4></header>
          <div class="imp-kv-grid">
            ${kv('Chave', `<span class="mono">${esc(s.chave || '—')}</span>`)}
            ${kv('Número', esc(ide.nNF || '—'))}
            ${kv('Série', esc(ide.serie || '—'))}
            ${kv('Modelo', esc(ide.modelo || '55'))}
            ${kv('Emissão (XML)', esc(fmtDateTimeBr(ide.dhEmi)))}
            <label class="imp-field">
              <span>Data de entrada</span>
              <input type="date" id="imp-dt-entrada" value="${esc(toInputDate(s.dt_entrada || todayYmd()))}" />
            </label>
          </div>
        </section>

        <section class="imp-section" style="grid-column:1/-1">
          <header class="imp-section-head">
            <h4>Natureza de operação</h4>
            <span class="hint">Natureza principal da nota no Clipp — pode alterar</span>
          </header>
          <div class="imp-fields">
            ${comboField('Natureza (TB_NAT_OPERACAO)', 'imp-natope', 'imp-natope-list', s.id_natope || '', {
    full: true,
    displayLabel: rotuloNatureza(s),
    placeholder: 'Pesquisar natureza por descrição ou CFOP…',
  })}
          </div>
          <p class="hint">Texto na NF-e (XML): <strong>${esc(ide.natOp || '—')}</strong>${s.id_natope ? ` · Cód. sistema ${esc(s.id_natope)}` : ''}</p>
        </section>

        <section class="imp-section">
          <header class="imp-section-head"><h4>Emitente</h4></header>
          <div class="imp-kv-grid">
            ${kv('CNPJ', esc(formatCnpjDisplay(emit.CNPJ) || '—'))}
            ${kv('Razão social', esc(emit.xNome || '—'))}
            ${kv('Fantasia', esc(emit.xFant || '—'))}
            ${kv('IE', esc(emit.IE || '—'))}
            ${kv('Endereço', esc(formatEndereco(endEmit)))}
            ${kv('Fone', esc(endEmit.fone || emit.fone || '—'))}
          </div>
        </section>

        <section class="imp-section">
          <header class="imp-section-head"><h4>Destinatário</h4></header>
          <div class="imp-kv-grid">
            ${kv('CNPJ/CPF', esc(formatCnpjDisplay(dest.CNPJ || dest.CPF) || '—'))}
            ${kv('Nome', esc(dest.xNome || '—'))}
            ${kv('IE', esc(dest.IE || '—'))}
            ${kv('Endereço', esc(formatEndereco(endDest)))}
          </div>
        </section>

        <section class="imp-section">
          <header class="imp-section-head"><h4>Totais</h4></header>
          <div class="imp-kv-grid">
            ${kv('Valor NF (vNF)', money(tot.vNF))}
            ${kv('Produtos (vProd)', money(tot.vProd))}
            ${kv('Desconto (vDesc)', money(tot.vDesc))}
            ${kv('Frete (vFrete)', money(tot.vFrete))}
            ${kv('Seguro (vSeg)', money(tot.vSeg))}
            ${kv('Outras (vOutro)', money(tot.vOutro))}
            ${kv('Base ICMS (vBC)', money(tot.vBC))}
            ${kv('ICMS (vICMS)', money(tot.vICMS))}
            ${kv('ST (vST)', money(tot.vST))}
            ${kv('IPI (vIPI)', money(tot.vIPI))}
            ${kv('PIS (vPIS)', money(tot.vPIS))}
            ${kv('COFINS (vCOFINS)', money(tot.vCOFINS))}
          </div>
        </section>

        <section class="imp-section">
          <header class="imp-section-head"><h4>Transporte / Frete</h4></header>
          <div class="imp-kv-grid">
            ${kv('Modalidade frete', esc(modFreteLabel(transp.modFrete)))}
            ${kv('Transportadora', esc(transporta.xNome || '—'))}
            ${kv('CNPJ transp.', esc(formatCnpjDisplay(transporta.CNPJ) || '—'))}
            ${kv('IE transp.', esc(transporta.IE || '—'))}
            ${kv('Endereço transp.', esc(transporta.xEnder || '—'))}
            ${kv('Município/UF', esc([transporta.xMun, transporta.UF].filter(Boolean).join('/') || '—'))}
          </div>
        </section>

        <section class="imp-section">
          <header class="imp-section-head"><h4>Volumes</h4></header>
          <div class="imp-kv-grid">${volsHtml}</div>
        </section>

        <section class="imp-section" style="grid-column:1/-1">
          <header class="imp-section-head"><h4>Informações complementares</h4></header>
          <p class="hint" style="white-space:pre-wrap;margin:0">${esc(inf.infCpl || '—')}</p>
        </section>
      </div>
    `;
    $('#imp-btn-ver-pdf-info')?.addEventListener('click', () => abrirDanfePdf());
    wireCodeSearch({
      valueSel: '#imp-natope',
      listSel: '#imp-natope-list',
      endpoint: '/importacao/naturezas',
      codeKey: 'id_natope',
      labelPreferDesc: true,
      onSelect: async (code, desc, extra) => {
        const sess = state.sessao;
        if (!sess?.id) return;
        const label = desc || extra?.descricao || '';
        const natureza = {
          id_natope: Number(code) || null,
          descricao: label,
          cfop: extra?.cfop || '',
          csosn_padrao: extra?.csosn_padrao || '',
          gera_estoque: extra?.gera_estoque || 'S',
          gera_financeiro: extra?.gera_financeiro || 'S',
        };
        const res = await api(`/importacao/sessoes/${sess.id}/cabecalho`, {
          method: 'PUT',
          body: {
            id_natope: Number(code) || null,
            natureza,
            natOp: label || sess.xml?.ide?.natOp || '',
            cfop_todos_perguntado: false,
          },
        });
        if (res.ok) {
          state.sessao = res.sessao;
          deps.showToast?.('Natureza atualizada');
          renderSessao();
          await maybeAskAplicarCfopNatureza(state.sessao, { force: true });
        } else {
          deps.showMsg?.(res.error || 'Erro ao salvar natureza');
        }
      },
    });
    $('#imp-dt-entrada')?.addEventListener('change', async (e) => {
      const sess = state.sessao;
      if (!sess?.id) return;
      const dt = String(e.target.value || '').slice(0, 10);
      const res = await api(`/importacao/sessoes/${sess.id}/cabecalho`, {
        method: 'PUT',
        body: { dt_entrada: dt || todayYmd() },
      });
      if (res.ok) {
        state.sessao = res.sessao;
        deps.showToast?.('Data de entrada atualizada');
      } else {
        deps.showMsg?.(res.error || 'Erro ao salvar data de entrada');
      }
    });
  }

  let danfeDlgBound = false;

  function bindDanfeDialog() {
    if (danfeDlgBound) return;
    const dlg = $('#dlg-danfe');
    const frame = $('#dlg-danfe-frame');
    if (!dlg || !frame || dlg.dataset.gestorPdf === '1') {
      danfeDlgBound = true;
      return;
    }
    danfeDlgBound = true;
    const fechar = () => {
      try {
        frame.src = 'about:blank';
        if (dlg.open) dlg.close();
      } catch { /* ignore */ }
    };
    $('#dlg-danfe-fechar')?.addEventListener('click', (e) => {
      e.preventDefault();
      fechar();
    });
    $('#dlg-danfe-print')?.addEventListener('click', () => {
      try { frame.contentWindow?.print(); } catch { /* ignore */ }
    });
    dlg.addEventListener('close', () => {
      try { frame.src = 'about:blank'; } catch { /* ignore */ }
    });
  }

  function abrirDanfePdf() {
    const id = state.sessao?.id;
    if (!id) {
      deps.showMsg?.('Nenhuma nota aberta para visualizar.');
      return;
    }
    const url = `/api/importacao/sessoes/${encodeURIComponent(id)}/danfe`;
    state.relatorioTexto = '';
    syncBotaoWhatsapp(false);
    bindDanfeDialog();
    const dlg = $('#dlg-danfe');
    const frame = $('#dlg-danfe-frame');
    if (dlg && frame) {
      const barra = dlg.querySelector('.dlg-danfe-bar strong');
      if (barra) barra.textContent = 'Visualizar nota';
      frame.removeAttribute('srcdoc');
      frame.src = url;
      if (!dlg.open) dlg.showModal();
      return;
    }
    const win = window.open(url, '_blank');
    if (!win) deps.showMsg?.('Permita pop-ups para visualizar o PDF da nota.');
  }

  function textoQtdRelatorio(r) {
    const ant = Number(r.qtd_anterior || 0);
    const ent = r.qtd_entrada != null && r.qtd_entrada !== ''
      ? Number(r.qtd_entrada || 0)
      : Number(r.qtd_atual || 0) - ant;
    const fmt = (n) => Number(n || 0).toLocaleString('pt-BR', { maximumFractionDigits: 4 });
    return `QTD.ANTERIOR ${fmt(ant)} ENTRADA ${fmt(ent)} QTD ATUAL ${fmt(ant + ent)}`;
  }

  function appNativo() {
    try {
      return !!(window.__GESTOR_APP__ || window.GestorApp?.isNativeApp?.());
    } catch (_) {
      return false;
    }
  }

  function pdfEscape(texto) {
    const mapa = {
      á: '\\341', à: '\\340', ã: '\\343', â: '\\342', ä: '\\344',
      é: '\\351', è: '\\350', ê: '\\352', í: '\\355',
      ó: '\\363', ò: '\\362', õ: '\\365', ô: '\\364', ú: '\\372', ç: '\\347',
      Á: '\\301', À: '\\300', Ã: '\\303', Â: '\\302', É: '\\311', Í: '\\315',
      Ó: '\\323', Õ: '\\325', Ô: '\\324', Ú: '\\332', Ç: '\\307',
      º: '\\272', ª: '\\252', '°': '\\260',
    };
    return String(texto || '')
      .replace(/[\\()]/g, (c) => `\\${c}`)
      .replace(/[^\x20-\x7E]/g, (ch) => mapa[ch] || ' ');
  }

  function quebrarLinhaPdf(texto, max) {
    const s = String(texto || '').replace(/\s+/g, ' ').trim();
    if (!s) return [''];
    const out = [];
    let rest = s;
    while (rest.length > max) {
      let corte = rest.lastIndexOf(' ', max);
      if (corte < 12) corte = max;
      out.push(rest.slice(0, corte));
      rest = rest.slice(corte).trim();
    }
    if (rest) out.push(rest);
    return out;
  }

  function montarPdf(paginas) {
    const objs = [];
    objs.push('<< /Type /Catalog /Pages 2 0 R >>');
    const kids = paginas.map((_, i) => `${4 + i * 2} 0 R`).join(' ');
    objs.push(`<< /Type /Pages /Count ${paginas.length} /Kids [${kids}] >>`);
    objs.push('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>');
    paginas.forEach((linhas, i) => {
      const cmds = ['BT', '/F1 9 Tf', '40 800 Td', '13 TL'];
      linhas.forEach((linha, li) => {
        cmds.push(`(${pdfEscape(linha)}) Tj`);
        if (li < linhas.length - 1) cmds.push('T*');
      });
      cmds.push('ET');
      const stream = cmds.join('\n');
      const contentNum = 5 + i * 2;
      objs.push(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Contents ${contentNum} 0 R /Resources << /Font << /F1 3 0 R >> >> >>`);
      objs.push(`<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`);
    });
    let out = '%PDF-1.4\n';
    const offsets = [0];
    objs.forEach((body, i) => {
      offsets.push(out.length);
      out += `${i + 1} 0 obj\n${body}\nendobj\n`;
    });
    const xref = out.length;
    out += `xref\n0 ${objs.length + 1}\n`;
    out += '0000000000 65535 f \n';
    for (let i = 1; i <= objs.length; i += 1) {
      out += `${String(offsets[i]).padStart(10, '0')} 00000 n \n`;
    }
    out += `trailer\n<< /Size ${objs.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF`;
    return out;
  }

  function pdfRelatorioEntrada(gravacao) {
    const linhas = gravacao?.relatorio || [];
    if (!linhas.length) return '';
    const moneyBr = (v) => (v == null || v === '' ? '-' : Number(v).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' }));
    const fmt = (n) => Number(n || 0).toLocaleString('pt-BR', { maximumFractionDigits: 4 });
    const corpo = [
      `Entrada NF ${gravacao.nf_numero || '-'} / ${gravacao.nf_serie || '-'}`,
      `Codigo ${gravacao.id_nfcompra || '-'}    ${linhas.length} produto(s)`,
      '',
    ];
    linhas.forEach((r, i) => {
      const ant = Number(r.qtd_anterior || 0);
      const ent = r.qtd_entrada != null && r.qtd_entrada !== ''
        ? Number(r.qtd_entrada || 0)
        : Number(r.qtd_atual || 0) - ant;
      corpo.push(...quebrarLinhaPdf(`${i + 1}. ${r.descricao || 'Item'}`, 92));
      corpo.push(`   ${r.status || ''}   ID ${r.id_identificador ?? '-'}`);
      corpo.push(`   Anterior ${fmt(ant)}    Entrada ${fmt(ent)}    Atual ${fmt(ant + ent)}`);
      corpo.push(`   Venda ${moneyBr(r.venda_anterior)} -> ${moneyBr(r.venda_atual)}`);
      corpo.push(`   Custo ${moneyBr(r.custo_anterior)} -> ${moneyBr(r.custo_atual)}    Medio ${moneyBr(r.custo_medio)}`);
      corpo.push('');
    });
    const paginas = [];
    for (let i = 0; i < corpo.length; i += 46) paginas.push(corpo.slice(i, i + 46));
    return montarPdf(paginas.length ? paginas : [['Relatorio vazio']]);
  }

  function enviarPdfRelatorio(gravacao) {
    const pdf = pdfRelatorioEntrada(gravacao);
    if (!pdf) {
      deps.showMsg?.('Não há relatório para enviar.');
      return;
    }
    const nome = `entrada-nf-${String(gravacao?.nf_numero || 'nota').replace(/\D/g, '') || 'nota'}.pdf`;
    if (appNativo() && typeof window.GestorApp?.sharePdf === 'function') {
      window.GestorApp.sharePdf(nome, btoa(pdf));
      return;
    }
    if (appNativo()) {
      deps.showMsg?.('Atualize o aplicativo para enviar o PDF direto no WhatsApp.');
      return;
    }
    const blob = new Blob([pdf], { type: 'application/pdf' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = nome;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 4000);
  }

  function syncBotaoWhatsapp(visivel) {
    const barra = document.querySelector('#dlg-danfe .dlg-danfe-actions');
    let btn = $('#dlg-danfe-wa');
    if (btn && btn.dataset.pdf !== '1') {
      btn.remove();
      btn = null;
    }
    if (!btn && barra) {
      btn = document.createElement('button');
      btn.type = 'button';
      btn.id = 'dlg-danfe-wa';
      btn.className = 'btn small';
      btn.dataset.pdf = '1';
      barra.prepend(btn);
      btn.addEventListener('click', () => enviarPdfRelatorio(state.relatorioGravacao));
    }
    if (btn) {
      btn.textContent = appNativo() ? 'Enviar PDF no WhatsApp' : 'Baixar PDF';
      btn.hidden = !visivel;
    }
  }

  function situacaoCusto(ant, atual) {
    if (ant == null || ant === '' || atual == null || atual === '') return 'igual';
    const a = Number(ant);
    const b = Number(atual);
    if (!Number.isFinite(a) || !Number.isFinite(b)) return 'igual';
    const diff = b - a;
    if (Math.abs(diff) < 0.005) return 'igual';
    return diff > 0 ? 'subiu' : 'desceu';
  }

  function fmtQtdReaj(n) {
    const v = Number(n);
    if (!Number.isFinite(v)) return '—';
    return v.toLocaleString('pt-BR', { maximumFractionDigits: 3 });
  }

  function fmtVariacaoReaj(ant, atual) {
    const a = Number(ant);
    const b = Number(atual);
    if (!(a > 0) || !Number.isFinite(b)) return '—';
    const pct = ((b - a) / a) * 100;
    if (Math.abs(pct) < 0.05) return '0%';
    const abs = Math.abs(pct);
    const num = abs >= 10 ? String(Math.round(abs)) : abs.toFixed(1).replace('.', ',');
    return `${pct > 0 ? '+' : '-'}${num}%`;
  }

  function arredondarReajuste(valor, modo, centavos) {
    if (!Number.isFinite(valor)) return valor;
    if (modo === 'decimal') return Math.round(valor * 10) / 10;
    if (modo === 'centavos') {
      const cents = Math.min(99, Math.max(0, Math.round(Number(centavos) || 0)));
      const alvo = cents / 100;
      const inteiro = Math.floor(valor + 1e-9);
      let candidato = inteiro + alvo;
      if (candidato + 1e-9 < valor) candidato = inteiro + 1 + alvo;
      return Math.round(candidato * 100) / 100;
    }
    return Math.round(valor * 100) / 100;
  }

  function reajErro(msg) {
    const el = $('#reaj-erro');
    if (!el) return;
    const texto = String(msg || '').trim();
    el.hidden = !texto;
    el.textContent = texto;
  }

  function syncReajForma() {
    const porValor = $('#reaj-forma-valor')?.checked;
    const lab = $('#reaj-ajuste-label');
    if (lab) lab.textContent = porValor ? 'Valor (R$)' : '% de reajuste';
  }

  function syncReajCentavos() {
    const on = !!$('#reaj-arred-centavos')?.checked;
    const inp = $('#reaj-centavos');
    if (inp) inp.disabled = !on;
  }

  function syncReajSelecionarTodos() {
    const boxes = $$('#reaj-corpo .reaj-check');
    const marcados = boxes.filter((b) => b.checked).length;
    const on = boxes.length > 0 && marcados === boxes.length;
    const mid = marcados > 0 && marcados < boxes.length;
    for (const el of [$('#reaj-todos'), $('#reaj-todos-head')]) {
      if (!el) continue;
      el.checked = on;
      el.indeterminate = mid;
    }
  }

  function renderReajusteTabela(gravacao) {
    const corpo = $('#reaj-corpo');
    if (!corpo) return;
    const linhas = gravacao?.relatorio || [];
    corpo.innerHTML = linhas.map((r) => {
      const sit = situacaoCusto(r.custo_anterior, r.custo_atual);
      const venda = Number(r.venda_atual || 0);
      const custo = Number(r.custo_atual || 0);
      const ant = r.custo_anterior == null || r.custo_anterior === '' ? '' : Number(r.custo_anterior);
      return `<tr class="${sit === 'igual' ? '' : `reaj-${sit}`}" data-id="${esc(r.id_identificador)}" data-venda="${esc(venda)}" data-custo="${esc(custo)}" data-custo-ant="${esc(ant)}">
        <td><input type="checkbox" class="reaj-check" ${sit === 'igual' ? '' : 'checked'} /></td>
        <td class="num">${esc(r.id_identificador ?? '')}</td>
        <td>${esc(r.descricao || '')}</td>
        <td>${esc(r.uni_medida || '—')}</td>
        <td class="num">${esc(fmtQtdReaj(r.qtd_entrada))}</td>
        <td class="num">${ant === '' ? '—' : esc(moneyInput(ant))}</td>
        <td class="num reaj-destaque">${esc(moneyInput(custo))}</td>
        <td class="num reaj-destaque">${esc(fmtVariacaoReaj(r.custo_anterior, r.custo_atual))}</td>
        <td class="num">${esc(moneyInput(venda))}</td>
        <td><input class="reaj-novo" inputmode="decimal" value="${esc(moneyInput(venda))}" autocomplete="off" /></td>
      </tr>`;
    }).join('') || '<tr><td colspan="10">Nenhum item nesta nota.</td></tr>';
  }

  function calcularReajuste() {
    const baseCusto = $('#reaj-base-custo')?.checked;
    const porValor = $('#reaj-forma-valor')?.checked;
    const ajuste = parseMoney($('#reaj-ajuste')?.value);
    if (ajuste == null) {
      reajErro(porValor ? 'Informe o valor do reajuste.' : 'Informe o percentual do reajuste.');
      return;
    }
    const modo = $('#reaj-arred-decimal')?.checked
      ? 'decimal'
      : ($('#reaj-arred-centavos')?.checked ? 'centavos' : 'nenhum');
    let centavos = 0;
    if (modo === 'centavos') {
      const digits = String($('#reaj-centavos')?.value || '').replace(/\D/g, '').slice(0, 2);
      if (!digits) {
        reajErro('Informe em quantos centavos o preço deve terminar.');
        return;
      }
      centavos = Number(digits);
    }
    const marcados = $$('#reaj-corpo tr').filter((tr) => tr.querySelector('.reaj-check')?.checked);
    if (!marcados.length) {
      reajErro('Marque os produtos que entram no reajuste.');
      return;
    }
    let aplicados = 0;
    let pulados = 0;
    for (const tr of marcados) {
      const base = Number(baseCusto ? tr.dataset.custo : tr.dataset.venda);
      if (!(base > 0)) { pulados += 1; continue; }
      const novo = arredondarReajuste(porValor ? base + ajuste : base * (1 + ajuste / 100), modo, centavos);
      const inp = tr.querySelector('.reaj-novo');
      if (!(novo > 0) || !inp) { pulados += 1; continue; }
      inp.value = moneyInput(novo);
      aplicados += 1;
    }
    if (!aplicados) {
      reajErro('Nenhum preço foi calculado. Confira a base e o valor do reajuste.');
      return;
    }
    reajErro(pulados ? `${pulados} produto(s) ficaram de fora porque a base ou o resultado não é válido.` : '');
  }

  function coletarReajuste() {
    const porId = new Map();
    for (const tr of $$('#reaj-corpo tr')) {
      if (!tr.querySelector('.reaj-check')?.checked) continue;
      const id = Number(tr.dataset.id);
      if (!id) continue;
      const bruto = parseMoney(tr.querySelector('.reaj-novo')?.value);
      if (bruto == null) return { erro: 'Preencha o preço novo dos produtos marcados.', itens: [] };
      const preco = Math.round(bruto * 100) / 100;
      if (!(preco > 0)) return { erro: 'O preço novo precisa ser maior que zero.', itens: [] };
      const atual = Number(tr.dataset.venda || 0);
      if (Math.abs(atual - preco) < 0.005) continue;
      if (porId.has(id) && Math.abs(porId.get(id) - preco) >= 0.005) {
        return { erro: 'O mesmo produto está marcado com preços diferentes. Deixe só uma linha.', itens: [] };
      }
      porId.set(id, preco);
    }
    return {
      itens: [...porId.entries()].map(([id_identificador, prc_venda]) => ({ id_identificador, prc_venda })),
    };
  }

  function abrirReajustePrecos(gravacao) {
    const dlg = $('#dlg-reajuste');
    if (!dlg || typeof dlg.showModal !== 'function') {
      return Promise.reject(new Error('A tela de reajuste não está nesta versão do painel. Atualize a página.'));
    }
    if (dlg.parentElement !== document.body) document.body.appendChild(dlg);
    return new Promise((resolve, reject) => {
      let settled = false;
      let salvando = false;
      const finish = () => {
        if (settled) return;
        settled = true;
        dlg.oncancel = null;
        try { if (dlg.open) dlg.close(); } catch { /* ignore */ }
        resolve();
      };
      try {
        renderReajusteTabela(gravacao);
      } catch (err) {
        reject(err);
        return;
      }
      const sub = $('#reaj-sub');
      if (sub) {
        const nf = gravacao?.nf_numero ? `Nota ${gravacao.nf_numero}` : 'Nota gravada';
        sub.textContent = `${nf} · após gravar a nota de compra`;
      }
      reajErro('');
      const baseVenda = $('#reaj-base-venda');
      const formaPct = $('#reaj-forma-pct');
      const arredNenhum = $('#reaj-arred-nenhum');
      if (baseVenda) baseVenda.checked = true;
      if (formaPct) formaPct.checked = true;
      if (arredNenhum) arredNenhum.checked = true;
      const ajuste = $('#reaj-ajuste');
      if (ajuste) ajuste.value = '';
      const cents = $('#reaj-centavos');
      if (cents) cents.value = '';
      syncReajForma();
      syncReajCentavos();
      syncReajSelecionarTodos();

      const calcular = $('#reaj-calcular');
      const desmarcar = $('#reaj-desmarcar');
      const limpar = $('#reaj-limpar');
      const todos = $('#reaj-todos');
      const todosHead = $('#reaj-todos-head');
      const corpo = $('#reaj-corpo');
      const agora = $('#reaj-agora');
      const gravar = $('#reaj-gravar');
      if (calcular) calcular.onclick = () => calcularReajuste();
      if (desmarcar) desmarcar.onclick = () => {
        $$('#reaj-corpo .reaj-check').forEach((b) => { b.checked = false; });
        syncReajSelecionarTodos();
      };
      if (limpar) limpar.onclick = () => {
        $$('#reaj-corpo tr').forEach((tr) => {
          const inp = tr.querySelector('.reaj-novo');
          if (inp) inp.value = moneyInput(Number(tr.dataset.venda || 0));
        });
        reajErro('');
      };
      if (todos) todos.onclick = () => {
        const on = todos.checked;
        $$('#reaj-corpo .reaj-check').forEach((b) => { b.checked = on; });
        if (todosHead) todosHead.checked = on;
        syncReajSelecionarTodos();
      };
      if (todosHead) todosHead.onclick = () => {
        const on = todosHead.checked;
        if (todos) todos.checked = on;
        $$('#reaj-corpo .reaj-check').forEach((b) => { b.checked = on; });
        syncReajSelecionarTodos();
      };
      if (corpo) corpo.onclick = (e) => {
        if (e.target?.classList?.contains('reaj-check')) syncReajSelecionarTodos();
      };
      $$('#dlg-reajuste input[name="reaj-forma"]').forEach((el) => {
        el.onchange = () => syncReajForma();
      });
      $$('#dlg-reajuste input[name="reaj-arred"]').forEach((el) => {
        el.onchange = () => syncReajCentavos();
      });
      if (agora) agora.onclick = () => { if (!salvando) finish(); };
      if (gravar) gravar.onclick = async () => {
        if (salvando) return;
        const payload = coletarReajuste();
        if (payload.erro) {
          reajErro(payload.erro);
          return;
        }
        if (!payload.itens.length) {
          deps.showToast?.('Nenhum preço de venda foi alterado.');
          finish();
          return;
        }
        salvando = true;
        gravar.disabled = true;
        reajErro('');
        try {
          const res = await api('/importacao/reajuste-precos', {
            method: 'POST',
            body: {
              itens: payload.itens,
              nf_numero: gravacao?.nf_numero || '',
            },
          });
          if (!res.ok) {
            reajErro(res.error || 'Não foi possível gravar os preços.');
            return;
          }
          const mapa = new Map((res.alterados || []).map((a) => [Number(a.id_identificador), Number(a.venda_atual)]));
          for (const linha of gravacao.relatorio || []) {
            const novo = mapa.get(Number(linha.id_identificador));
            if (novo != null && Number.isFinite(novo)) linha.venda_atual = novo;
          }
          const n = res.alterados?.length || 0;
          let msg = n === 1 ? '1 preço de venda atualizado.' : `${n} preços de venda atualizados.`;
          if (res.nao_encontrados?.length) msg += ` ${res.nao_encontrados.length} não encontrado(s).`;
          deps.showToast?.(msg);
          finish();
        } catch (err) {
          reajErro(err.message || 'Não foi possível gravar os preços.');
        } finally {
          salvando = false;
          gravar.disabled = false;
        }
      };
      dlg.oncancel = (e) => {
        e.preventDefault();
        if (!salvando) finish();
      };
      document.querySelectorAll('dialog[open]').forEach((outro) => {
        if (outro !== dlg) {
          try { outro.close(); } catch { /* ignore */ }
        }
      });
      try {
        if (!dlg.open) dlg.showModal();
      } catch (err) {
        if (!settled) {
          settled = true;
          reject(err);
        }
      }
    });
  }

  function abrirRelatorioEntrada(gravacao) {
    const linhas = gravacao?.relatorio || [];
    if (!linhas.length) return;
    state.relatorioGravacao = gravacao;
    const moneyBr = (v) => (v == null || v === '' ? '—' : Number(v).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' }));
    const rows = linhas.map((r) => `
      <tr>
        <td>${esc(r.status || '')}</td>
        <td>${esc(r.id_identificador ?? '')}</td>
        <td>${esc(r.descricao || '')}</td>
        <td>${esc(textoQtdRelatorio(r))}</td>
        <td class="num">${moneyBr(r.venda_anterior)}</td>
        <td class="num">${moneyBr(r.venda_atual)}</td>
        <td class="num">${moneyBr(r.custo_anterior)}</td>
        <td class="num">${moneyBr(r.custo_atual)}</td>
        <td class="num">${moneyBr(r.custo_medio)}</td>
      </tr>`).join('');
    const html = `<!doctype html><html lang="pt-BR"><head><meta charset="utf-8"><title>Entrada NF ${esc(gravacao.nf_numero || '')}</title>
      <style>
        @page { size: A4 portrait; margin: 12mm; }
        body { font-family: Segoe UI, sans-serif; color: #1c2430; margin: 16px; }
        h1 { font-size: 18px; margin: 0 0 4px; }
        p { margin: 0 0 16px; color: #5c6b80; }
        table { width: 100%; border-collapse: collapse; font-size: 11px; }
        th, td { border-bottom: 1px solid #d7dee8; padding: 6px 8px; text-align: left; vertical-align: top; }
        th { background: #f4f7fb; }
        td.num, th.num { text-align: right; white-space: nowrap; }
        button, a { margin-bottom: 12px; }
        @media print { button, a { display: none; } body { margin: 0; } }
      </style></head><body>
      <button onclick="window.print()">Imprimir</button>
      <h1>Entrada NF ${esc(gravacao.nf_numero || '—')}/${esc(gravacao.nf_serie || '—')}</h1>
      <p>Código ${esc(gravacao.id_nfcompra || '—')} · ${linhas.length} produto(s)</p>
      <table>
        <thead><tr>
          <th>Status</th><th>ID</th><th>Descrição</th>
          <th>Quantidade</th>
          <th class="num">Venda anterior</th><th class="num">Venda atual</th>
          <th class="num">Custo anterior</th><th class="num">Custo atual</th>
          <th class="num">Custo médio</th>
        </tr></thead>
        <tbody>${rows}</tbody>
      </table>
      </body></html>`;
    bindDanfeDialog();
    const dlg = $('#dlg-danfe');
    const frame = $('#dlg-danfe-frame');
    const barra = dlg?.querySelector('.dlg-danfe-bar strong');
    if (dlg && frame && typeof dlg.showModal === 'function') {
      if (barra) barra.textContent = 'Relatório da entrada';
      syncBotaoWhatsapp(true);
      frame.removeAttribute('src');
      frame.srcdoc = html;
      if (!dlg.open) dlg.showModal();
      return;
    }
    const win = window.open('', '_blank');
    if (!win) {
      deps.showMsg?.('Permita pop-ups para abrir o relatório da entrada.');
      return;
    }
    win.document.open();
    win.document.write(html);
    win.document.close();
  }

  function abrirDanfeNota(idNf) {
    if (!idNf) {
      deps.showMsg?.('Nota inválida.');
      return;
    }
    const url = `/api/importacao/notas/${encodeURIComponent(idNf)}/danfe`;
    bindDanfeDialog();
    const dlg = $('#dlg-danfe');
    const frame = $('#dlg-danfe-frame');
    if (dlg && frame) {
      const barra = dlg.querySelector('.dlg-danfe-bar strong');
      if (barra) barra.textContent = 'Visualizar nota';
      frame.removeAttribute('srcdoc');
      frame.src = url;
      if (!dlg.open) dlg.showModal();
      return;
    }
    const win = window.open(url, '_blank');
    if (!win) deps.showMsg?.('Permita pop-ups para visualizar o PDF da nota.');
  }

  function setFiltroItens(filtro) {
    state.itensFiltro = filtro;
    ['todos', 'pendentes', 'sem-vinculo', 'verificados', 'novos'].forEach((id) => {
      const btn = $(`#imp-itens-${id}`);
      if (btn) btn.classList.toggle('active', id === filtro);
    });
    renderItensLista();
  }

  /** Situação de um item na lista: rótulo e cor. */
  function situacaoItem(it) {
    const sys = it.sistema || {};
    const done = it.status === 'conferido' || !!it.conferido;
    if (done) return ['Conferido', 'ok'];
    if (!sys.id_identificador && !sys.criar_novo) return ['Sem vínculo', 'erro'];
    if (sys.criar_novo) return ['Produto novo', 'azul'];
    return ['Pendente', 'cinza'];
  }

  function renderItensLista() {
    if (!state.unidades.length && !state.unidadesPedidas) {
      state.unidadesPedidas = true;
      ensureUnidades().then(() => renderItensLista()).catch(() => {});
    }
    const s = state.sessao;
    const box = $('#imp-itens-lista');
    if (!box || !s) return;
    const itens = s.itens || [];
    const feito = (it) => it.status === 'conferido' || !!it.conferido;
    const temVinculo = (it) => !!(it.sistema?.id_identificador || it.sistema?.criar_novo);
    const cont = {
      todos: itens.length,
      pendentes: itens.filter((it) => !feito(it)).length,
      verificados: itens.filter(feito).length,
      'sem-vinculo': itens.filter((it) => !temVinculo(it)).length,
      novos: itens.filter((it) => it.sistema?.criar_novo).length,
    };
    const rotulos = { todos: 'Todos', pendentes: 'Pendentes', verificados: 'Conferidos', 'sem-vinculo': 'Sem vínculo', novos: 'Produtos novos' };
    Object.keys(rotulos).forEach((k) => {
      const b = $(`#imp-itens-${k}`);
      if (b) b.textContent = `${rotulos[k]} ${cont[k]}`;
    });
    const prog = $('#imp-itens-progresso');
    if (prog) prog.textContent = `${cont.verificados} de ${cont.todos} conferidos`;
    const barra = $('#imp-itens-progress-bar');
    if (barra) barra.style.width = `${cont.todos ? Math.round((cont.verificados / cont.todos) * 100) : 0}%`;
    const atencao = $('#imp-itens-atencao');
    if (!itens.length) {
      box.innerHTML = '<p class="empty">Nenhum item na nota</p>';
      if (atencao) atencao.innerHTML = '';
      return;
    }
    const filtro = state.itensFiltro || 'todos';
    const q = String(state.itensBusca || '').trim().toLowerCase();
    const visiveis = itens.map((it, idx) => ({ it, idx })).filter(({ it }) => {
      if (filtro === 'pendentes' && feito(it)) return false;
      if (filtro === 'verificados' && !feito(it)) return false;
      if (filtro === 'sem-vinculo' && temVinculo(it)) return false;
      if (filtro === 'novos' && !it.sistema?.criar_novo) return false;
      if (q) {
        const blob = `${it.xml?.xProd || ''} ${it.xml?.cProd || ''} ${it.xml?.cEAN || ''} ${it.sistema?.descricao || ''}`.toLowerCase();
        if (!blob.includes(q)) return false;
      }
      return true;
    });
    if (!visiveis.length) {
      box.innerHTML = `<p class="empty">${q ? 'Nenhum item com essa busca' : `Nenhum item em “${rotulos[filtro]}”`}</p>`;
    } else {
      box.innerHTML = visiveis.map(({ it, idx }) => {
        const xml = it.xml || {};
        const sys = it.sistema || {};
        const vinculado = temVinculo(it);
        const done = feito(it);
        const [stLbl, stCls] = situacaoItem(it);
        const qtdNota = qtdDaNota(sys, xml);
        const notaTxt = qtdNota > 0 ? `${num(qtdNota)} ${esc(uniDaNota(sys, xml))}` : '—';
        const estoqueTxt = vinculado
          ? `${esc(sys.descricao || xml.xProd || '')}${sys.criar_novo ? ' <span class="hint">(será cadastrado)</span>' : ''}`
          : '<span class="imp-sem-prod">— escolher produto —</span>';
        const qtdLbl = htmlQtdItem(sys, xml);
        const atual = Number(state.itemIndex) === Number(idx) && state.view === 'item';
        return `
          <button type="button" class="imp-item-row is-${stCls}${atual ? ' is-current' : ''}" data-idx="${idx}">
            <span class="imp-item-num ${done ? 'is-ok' : `is-${stCls}`}">${done ? '✓' : esc(it.nItem)}</span>
            <span class="imp-item-main">
              <strong>${esc(xml.xProd || '—')}</strong>
              <span class="mono hint">${xml.cProd ? `cód. forn. ${esc(xml.cProd)}` : ''}</span>
            </span>
            <span class="imp-item-estoque">${estoqueTxt}${qtdLbl}</span>
            <span class="num imp-item-qnota">${notaTxt}</span>
            <span class="num imp-item-qentra">${vinculado ? htmlEntraEstoque(sys, xml) : '—'}</span>
            <span class="num imp-item-val">${money(xml.vProd || xml.vUnCom)}</span>
            <span class="imp-item-sit"><span class="imp-tag ${stCls}">${stLbl}</span></span>
            <span class="imp-item-mini hint">${notaTxt} · ${money(xml.vProd || xml.vUnCom)}</span>
          </button>
        `;
      }).join('');
      $$('.imp-item-row', box).forEach((btn) => {
        btn.addEventListener('click', () => openItem(Number(btn.dataset.idx)));
      });
    }
    if (atencao) {
      const falta = cont.pendentes;
      const semV = itens.map((it) => (!temVinculo(it) ? it.nItem : null)).filter(Boolean);
      atencao.innerHTML = falta
        ? `<div class="imp-aviso warn"><strong>${falta} ${falta === 1 ? 'item ainda precisa' : 'itens ainda precisam'} de atenção.</strong>
            ${semV.length ? `${semV.length === 1 ? 'O item' : 'Os itens'} ${esc(semV.join(', '))} não ${semV.length === 1 ? 'tem' : 'têm'} produto no estoque: vincule a um existente ou cadastre como novo.` : 'Abra cada item pendente e confirme as etapas.'}</div>`
        : '';
    }
  }

  /* ── FORNECEDOR ─────────────────────────────────────────────────────────── */

  function field(label, id, value, opts = {}) {
    const type = opts.type || 'text';
    const ro = opts.readonly ? 'readonly' : '';
    const dis = opts.disabled ? 'disabled' : '';
    const step = opts.step ? ` step="${opts.step}"` : '';
    const ph = opts.placeholder ? ` placeholder="${esc(opts.placeholder)}"` : '';
    const cls = opts.full
      ? 'imp-field full'
      : opts.half
        ? 'imp-field half'
        : opts.third
          ? 'imp-field third'
          : 'imp-field';
    const input = `<input id="${id}" type="${type}" value="${esc(value ?? '')}" autocomplete="off" data-1p-ignore="true" data-lpignore="true" ${ro} ${dis}${step}${ph} />`;
    const control = opts.money
      ? `<div class="imp-input-affix"><span>R$</span>${input}</div>`
      : input;
    return `
      <label class="${cls}">
        <span>${esc(label)}</span>
        ${control}
      </label>
    `;
  }

  function searchableCodeField(label, valueId, buscaId, listId, value, opts = {}) {
    return comboField(label, valueId, listId, value, {
      ...opts,
      placeholder: opts.placeholder || 'Pesquisar código ou descrição…',
    });
  }

  function comboField(label, valueId, listId, value, opts = {}) {
    const cls = opts.full
      ? 'imp-field full imp-combo'
      : opts.half
        ? 'imp-field half imp-combo'
        : opts.third
          ? 'imp-field third imp-combo'
          : 'imp-field imp-combo';
    const displayId = opts.displayId || `${valueId}-disp`;
    const code = String(value ?? '').trim();
    const disp = opts.displayLabel || code;
    return `
      <div class="${cls}" data-combo-root>
        <span>${esc(label)}</span>
        <input type="hidden" id="${valueId}" value="${esc(code)}" />
        <input id="${displayId}" type="search" class="imp-combo-input"
          value="${esc(disp)}"
          placeholder="${esc(opts.placeholder || 'Pesquisar…')}"
          autocomplete="off" enterkeyhint="search" />
        <div id="${listId}" class="imp-combo-list" hidden></div>
      </div>
    `;
  }

  function renderFornecedor() {
    const s = state.sessao;
    const host = $('#imp-fornecedor-host');
    if (!host || !s) return;
    const f = s.fornecedor || {};
    const c = f.cadastro || {};
    const emit = s.xml?.emit || {};
    const end = emit.enderEmit || {};
    const vinculado = !!f.id_fornec;

    if (vinculado) {
      host.innerHTML = `
        <section class="imp-section imp-fornec-section">
          <header class="imp-section-head">
            <h4>Fornecedor</h4>
            <span class="chip ok">Vinculado · Cód. ${esc(f.id_fornec)}</span>
          </header>
          <div class="imp-fornec-vinculado">
            <div><span class="hint">Razão social</span><strong>${esc(c.nome)}</strong></div>
            <div><span class="hint">Nome fantasia</span><strong>${esc(c.nome_fanta || '—')}</strong></div>
            <div><span class="hint">CNPJ</span><strong>${esc(c.cnpj || '—')}</strong></div>
            <div><span class="hint">IE</span><strong>${esc(c.insc_estad || '—')}</strong></div>
            <div class="full"><span class="hint">Endereço</span><strong>${esc([c.end_lograd, c.end_numero, c.end_bairro, c.municipio, c.uf].filter(Boolean).join(' · ') || '—')}</strong></div>
          </div>
          <div class="imp-vinc-btns">
            <button type="button" class="btn small outline" id="imp-forn-trocar">Buscar outro fornecedor</button>
            <button type="button" class="btn small outline" id="imp-forn-limpar">Desvincular</button>
          </div>
        </section>
      `;
      bindFornecedorEvents();
      return;
    }

    const notaEnd = formatEndereco(end);
    host.innerHTML = `
      <section class="imp-section imp-fornec-section">
        <header class="imp-section-head">
          <h4>Fornecedor</h4>
          <span class="chip pending">${fornecedorPronto(s) ? 'Novo · será cadastrado ao gravar a nota' : 'Não vinculado'}</span>
        </header>
        <div class="imp-vinc-pair imp-fornec-pair">
          <div class="imp-vinc-nota">
            <label class="imp-field">
              <span>Emitente na nota</span>
              <input type="text" readonly value="${esc(emit.xNome || '')}" />
            </label>
            <div class="imp-nota-meta">
              <span>CNPJ <strong>${esc(emit.CNPJ ? formatCnpjDisplay(emit.CNPJ) : '—')}</strong></span>
              <span>Fantasia <strong>${esc(emit.xFant || '—')}</strong></span>
              <span>IE <strong>${esc(emit.IE || '—')}</strong></span>
              <span class="full">Endereço <strong>${esc(notaEnd)}</strong></span>
            </div>
          </div>
          <div class="imp-vinc-estoque">
            <label class="imp-field">
              <span>Buscar fornecedor cadastrado</span>
              <div class="search-field imp-busca-prod">
                <input id="imp-busca-forn" type="search" placeholder="CNPJ, razão social ou fantasia…" value="${esc(state.buscaFornecedor)}" />
              </div>
            </label>
            <div id="imp-forn-resultados" class="imp-prod-list"></div>
          </div>
        </div>
        <h5 class="imp-sub">Dados para cadastro / vínculo</h5>
        <div class="imp-fields imp-fornec-fields">
          ${field('CNPJ', 'imp-forn-cnpj', c.cnpj || formatCnpjDisplay(emit.CNPJ), { half: true, readonly: true })}
          ${field('Inscrição estadual', 'imp-forn-ie', c.insc_estad ?? emit.IE, { half: true })}
          ${field('Razão social', 'imp-forn-nome', c.nome ?? emit.xNome, { full: true })}
          ${field('Nome fantasia', 'imp-forn-fanta', c.nome_fanta ?? emit.xFant, { full: true })}
          ${field('Inscrição municipal', 'imp-forn-im', c.insc_munic ?? emit.IM, { half: true })}
          ${field('CEP', 'imp-forn-cep', c.end_cep ?? end.CEP, { half: true })}
          ${field('Logradouro', 'imp-forn-lograd', c.end_lograd ?? end.xLgr, { full: true })}
          ${field('Número', 'imp-forn-num', c.end_numero ?? end.nro, { half: true })}
          ${field('Complemento', 'imp-forn-comp', c.end_comple ?? end.xCpl, { half: true })}
          ${field('Bairro', 'imp-forn-bairro', c.end_bairro ?? end.xBairro, { half: true })}
          ${field('Município', 'imp-forn-mun', c.municipio ?? end.xMun, { half: true })}
          ${field('UF', 'imp-forn-uf', c.uf ?? end.UF, { half: true })}
          ${field('DDD comercial', 'imp-forn-ddd', c.ddd_comer, { half: true })}
          ${field('Fone comercial', 'imp-forn-fone', c.fone_comer ?? end.fone, { half: true })}
          ${field('e-mail', 'imp-forn-email', c.email_cont ?? emit.email, { half: true })}
          ${field('e-mail p/ NFe', 'imp-forn-email-nfe', c.email_nfe, { half: true })}
          ${field('Site', 'imp-forn-site', c.site, { half: true })}
          <label class="imp-field full">
            <span>Observação</span>
            <textarea id="imp-forn-obs" rows="2">${esc(c.observacao || '')}</textarea>
          </label>
          <label class="imp-check imp-field full">
            <input type="checkbox" id="imp-forn-prod-rural" ${c.produtor_rural ? 'checked' : ''} />
            Produtor rural
          </label>
        </div>
        <div class="imp-vinc-btns">
          <button type="button" class="btn small primary" id="imp-forn-cadastrar">Cadastrar fornecedor</button>
          <button type="button" class="btn small outline" id="imp-forn-salvar-campos">Salvar dados na sessão</button>
        </div>
      </section>
    `;
    bindFornecedorEvents();
    loadFornecedoresBusca(state.buscaFornecedor);
  }

  function collectFornecedorCadastro() {
    const g = (id) => $(id)?.value;
    return {
      cnpj: g('#imp-forn-cnpj'),
      insc_estad: g('#imp-forn-ie'),
      nome: g('#imp-forn-nome'),
      nome_fanta: g('#imp-forn-fanta'),
      insc_munic: g('#imp-forn-im'),
      end_cep: g('#imp-forn-cep'),
      end_lograd: g('#imp-forn-lograd'),
      end_numero: g('#imp-forn-num'),
      end_comple: g('#imp-forn-comp'),
      end_bairro: g('#imp-forn-bairro'),
      municipio: g('#imp-forn-mun'),
      uf: g('#imp-forn-uf'),
      ddd_comer: g('#imp-forn-ddd'),
      fone_comer: g('#imp-forn-fone'),
      email_cont: g('#imp-forn-email'),
      email_nfe: g('#imp-forn-email-nfe'),
      site: g('#imp-forn-site'),
      observacao: g('#imp-forn-obs'),
      produtor_rural: !!$('#imp-forn-prod-rural')?.checked,
    };
  }

  async function loadFornecedoresBusca(q) {
    const box = $('#imp-forn-resultados');
    if (!box) return;
    if (!String(q || '').trim()) {
      box.innerHTML = '<p class="hint">Digite CNPJ ou nome para buscar fornecedor</p>';
      return;
    }
    const res = await api(`/importacao/fornecedores?q=${encodeURIComponent(q)}`);
    const list = res.itens || [];
    if (!list.length) {
      box.innerHTML = '<p class="hint">Nenhum fornecedor encontrado — use o formulário abaixo para cadastrar</p>';
      return;
    }
    box.innerHTML = list.map((p) => `
      <button type="button" class="imp-prod-opt imp-forn-opt" data-id="${p.id_fornec}">
        <strong>Cód. ${p.id_fornec} · ${esc(p.cnpj || '—')}</strong>
        <span>${esc(p.nome)}</span>
        <span class="hint">${esc(p.nome_fanta || '')}${p.municipio ? ` · ${esc(p.municipio)}/${esc(p.uf || '')}` : ''}</span>
      </button>
    `).join('');
    $$('.imp-forn-opt', box).forEach((btn) => {
      btn.addEventListener('click', () => vincularFornecedorId(Number(btn.dataset.id)));
    });
  }

  async function vincularFornecedorId(idFornec) {
    const s = state.sessao;
    if (!s) return;
    const res = await api(`/importacao/sessoes/${s.id}/fornecedor`, {
      method: 'PUT',
      body: { id_fornec: idFornec },
    });
    if (!res.ok) {
      deps.showMsg?.(res.error || 'Erro ao vincular fornecedor');
      return;
    }
    state.sessao = res.sessao;
    deps.showToast?.('Fornecedor vinculado');
    renderSessao();
  }

  async function salvarFornecedorCampos() {
    const s = state.sessao;
    if (!s) return;
    const res = await api(`/importacao/sessoes/${s.id}/fornecedor`, {
      method: 'PUT',
      body: { cadastro: collectFornecedorCadastro(), criar_novo: true },
    });
    if (res.ok) {
      state.sessao = res.sessao;
      deps.showToast?.('Dados do fornecedor salvos');
    } else {
      deps.showMsg?.(res.error);
    }
  }

  async function cadastrarFornecedor() {
    const s = state.sessao;
    if (!s) return;
    const cadastro = collectFornecedorCadastro();
    const res = await api(`/importacao/sessoes/${s.id}/fornecedor/cadastrar`, {
      method: 'POST',
      body: { cadastro },
    });
    if (!res.ok) {
      deps.showMsg?.(res.error || 'Erro ao cadastrar fornecedor');
      return;
    }
    state.sessao = res.sessao;
    deps.showMsg?.(res.message || 'Fornecedor cadastrado');
    renderSessao();
  }

  function bindFornecedorEvents() {
    $('#imp-forn-cadastrar')?.addEventListener('click', cadastrarFornecedor);
    $('#imp-forn-salvar-campos')?.addEventListener('click', salvarFornecedorCampos);
    $('#imp-forn-limpar')?.addEventListener('click', async () => {
      const s = state.sessao;
      if (!s) return;
      const res = await api(`/importacao/sessoes/${s.id}/fornecedor`, {
        method: 'PUT',
        body: { id_fornec: null, criar_novo: true },
      });
      if (res.ok) {
        state.sessao = res.sessao;
        state.buscaFornecedor = '';
        renderSessao();
      }
    });
    $('#imp-forn-trocar')?.addEventListener('click', async () => {
      const s = state.sessao;
      if (!s) return;
      const res = await api(`/importacao/sessoes/${s.id}/fornecedor`, {
        method: 'PUT',
        body: { id_fornec: null, criar_novo: true },
      });
      if (res.ok) {
        state.sessao = res.sessao;
        state.buscaFornecedor = s.fornecedor?.cadastro?.cnpj || '';
        renderSessao();
      }
    });
    $('#imp-busca-forn')?.addEventListener('input', (e) => {
      state.buscaFornecedor = e.target.value;
      clearTimeout(buscaFornTimer);
      buscaFornTimer = setTimeout(() => loadFornecedoresBusca(state.buscaFornecedor), 280);
    });
  }

  /* ── FINANCEIRO ─────────────────────────────────────────────────────────── */

  async function ensureFormasPagto() {
    if (state.formasPagto?.length) return state.formasPagto;
    const res = await api('/importacao/formas-pagto');
    state.formasPagto = res.itens || [];
    return state.formasPagto;
  }

  async function loadParcelamentos(idFmapgto) {
    const qs = idFmapgto != null && idFmapgto !== ''
      ? `?id_fmapgto=${encodeURIComponent(idFmapgto)}`
      : '';
    const res = await api(`/importacao/parcelamentos${qs}`);
    state.parcelamentos = res.itens || [];
    return state.parcelamentos;
  }

  async function renderFinanceiro() {
    const s = state.sessao;
    const host = $('#imp-fin-host');
    if (!s || !host) return;

    let fin = s.financeiro || {};
    if (fin.id_fmapgto == null || Number(fin.id_fmapgto) === 1 || fin.id_parcela == null || Number(fin.id_parcela) === 1) {
      const sug = await api(`/importacao/sessoes/${s.id}/financeiro/sugerir`, { method: 'POST', body: {} });
      if (sug.ok && sug.sessao) {
        state.sessao = sug.sessao;
        fin = state.sessao.financeiro || fin;
      }
    }

    const parc = fin.parcelas || [];
    await ensureFormasPagto();
    const idFm = fin.id_fmapgto != null ? Number(fin.id_fmapgto) : '';
    await loadParcelamentos(idFm || '');
    const formasOpts = [
      '<option value="">Selecione…</option>',
      ...state.formasPagto
        .filter((f) => Number(f.id_fmapgto) !== 1 || Number(idFm) === 1)
        .map((f) =>
          `<option value="${f.id_fmapgto}" ${Number(idFm) === f.id_fmapgto ? 'selected' : ''}>${esc(f.descricao)}</option>`
        ),
    ].join('');
    const idParcela = fin.id_parcela != null ? Number(fin.id_parcela) : '';
    const parcOpts = [
      '<option value="">Selecione…</option>',
      ...state.parcelamentos
        .filter((p) => Number(p.id_parcela) !== 1 || Number(idParcela) === 1)
        .map((p) =>
          `<option value="${p.id_parcela}" ${Number(idParcela) === p.id_parcela ? 'selected' : ''}>${esc(p.descricao)}${p.n_parcelas ? ` (${p.n_parcelas}x)` : ''}</option>`
        ),
    ].join('');
    const tPagLbl = fin.tPag
      ? `tPag ${esc(fin.tPag)}${fin.sugestao_label ? ` · ${esc(fin.sugestao_label)}` : ''}`
      : (fin.sugestao_label ? esc(fin.sugestao_label) : 'Sem &lt;pag&gt; no XML — inferido pela fatura/duplicatas');
    const aPagar = valorAPagarNf(s);
    host.innerHTML = `
      <div class="imp-section">
        <p class="hint">Faturamento sugerido pelo XML: <strong>${tPagLbl}</strong></p>
        ${aPagar.semFin > 0.009 ? `<p class="hint">Valor a pagar: <strong>${money(aPagar.alvo)}</strong> (total da NF ${money(aPagar.vNf)} − ${money(aPagar.semFin)} de itens que não geram financeiro, como bonificação).</p>` : ''}
        <div class="imp-fields">
          ${field('Valor total NF', 'imp-vnf', s.xml?.total?.vNF, { type: 'number', step: '0.01', third: true, readonly: true })}
          ${field('Valor produtos', 'imp-vprod', s.xml?.total?.vProd, { type: 'number', step: '0.01', third: true, readonly: true })}
          ${field('Frete', 'imp-vfrete-tot', s.xml?.total?.vFrete, { type: 'number', step: '0.01', third: true, readonly: true })}
          <label class="imp-field third">
            <span>Forma de pagamento (faturamento)</span>
            <select id="imp-fmpag">${formasOpts}</select>
          </label>
          <label class="imp-field third">
            <span>Parcelamento</span>
            <select id="imp-parcelamento">${parcOpts}</select>
          </label>
          ${field('Fatura (nFat)', 'imp-nfat', fin.nFat || '', { third: true })}
          ${field('tPag XML', 'imp-tpag', fin.tPag || '', { third: true, readonly: true })}
        </div>
        <h4 class="imp-sub">Parcelas (valor e vencimento editáveis)</h4>
        <div id="imp-parcelas" class="imp-parc-box">${parc.length ? parc.map((p, i) => `
          <div class="imp-parc-row" data-i="${i}">
            ${field(`Parcela ${p.nDup || i + 1}`, `imp-parc-v-${i}`, p.vDup, { type: 'number', step: '0.01' })}
            ${field('Vencimento', `imp-parc-d-${i}`, String(p.dVenc || '').slice(0, 10), { type: 'date' })}
          </div>
        `).join('') : '<p class="hint">Nenhuma parcela informada no XML</p>'}</div>
        <div class="imp-item-footer">
          <button type="button" class="btn primary" id="imp-fin-salvar">Salvar financeiro</button>
        </div>
      </div>
    `;
    if (s.financeiro_bloqueado) {
      const warn = document.createElement('p');
      warn.className = 'hint erro';
      warn.textContent = s.financeiro_bloqueado_motivo
        || 'Há parcela recebida. Estorne no financeiro do Clipp antes de alterar o financeiro desta nota.';
      host.prepend(warn);
      host.querySelectorAll('input, select, button').forEach((el) => {
        el.disabled = true;
      });
    }
    $('#imp-fmpag')?.addEventListener('change', async (e) => {
      const id = e.target.value;
      await loadParcelamentos(id);
      const sel = $('#imp-parcelamento');
      if (!sel) return;
      sel.innerHTML = [
        '<option value="">Selecione…</option>',
        ...state.parcelamentos
          .filter((p) => Number(p.id_parcela) !== 1)
          .map((p) =>
            `<option value="${p.id_parcela}">${esc(p.descricao)}${p.n_parcelas ? ` (${p.n_parcelas}x)` : ''}</option>`
          ),
      ].join('');
    });
    function addDaysIso(iso, days) {
      const d = new Date(`${String(iso).slice(0, 10)}T12:00:00`);
      if (Number.isNaN(d.getTime())) return String(iso || '').slice(0, 10);
      d.setDate(d.getDate() + Number(days || 0));
      return d.toISOString().slice(0, 10);
    }
    function writeParcelasDom(list) {
      const boxParc = $('#imp-parcelas');
      if (!boxParc) return;
      if (!list.length) {
        boxParc.innerHTML = '<p class="hint">Nenhuma parcela. Escolha um parcelamento para gerar.</p>';
        return;
      }
      boxParc.innerHTML = list.map((p, i) => `
          <div class="imp-parc-row" data-i="${i}">
            ${field(`Parcela ${p.nDup || i + 1}`, `imp-parc-v-${i}`, p.vDup, { type: 'number', step: '0.01' })}
            ${field('Vencimento', `imp-parc-d-${i}`, String(p.dVenc || '').slice(0, 10), { type: 'date' })}
          </div>`).join('');
    }
    function parcelamentoEhVista(p) {
      if (!p) return false;
      return Number(p.n_parcelas || 0) < 1 || /vista/i.test(String(p.descricao || ''));
    }
    function rebuildParcelasFromParcelamento() {
      const p = state.parcelamentos.find((x) => String(x.id_parcela) === String($('#imp-parcelamento')?.value));
      const vista = parcelamentoEhVista(p);
      const n = vista ? 1 : Number(p?.n_parcelas || 0);
      if (n < 1) return;
      const total = valorAPagarNf(s).alvo;
      const first = String((vista ? todayLocal() : ($('#imp-parc-d-0')?.value || parc[0]?.dVenc || todayLocal()))).slice(0, 10);
      const interval = vista ? 0 : (Number(p.intervalo || 30) || 30);
      const each = Number((total / n).toFixed(2));
      const rows = [];
      let acc = 0;
      for (let i = 0; i < n; i++) {
        const v = i === n - 1 ? Number((total - acc).toFixed(2)) : each;
        acc += v;
        rows.push({ nDup: String(i + 1).padStart(3, '0'), vDup: v, dVenc: addDaysIso(first, i * interval) });
      }
      writeParcelasDom(rows);
    }
    $('#imp-parcelamento')?.addEventListener('change', rebuildParcelasFromParcelamento);
    const pSel = state.parcelamentos.find((x) => String(x.id_parcela) === String(idParcela));
    if (!parc.length && parcelamentoEhVista(pSel)) rebuildParcelasFromParcelamento();
    else if (Number(pSel?.n_parcelas) > 1 && parc.length <= 1) rebuildParcelasFromParcelamento();
    $('#imp-fin-salvar')?.addEventListener('click', async () => {
      const parcelas = $$('#imp-parcelas .imp-parc-row').map((row, i) => ({
        nDup: String(i + 1).padStart(3, '0'),
        vDup: Number($(`#imp-parc-v-${i}`)?.value || 0),
        dVenc: $(`#imp-parc-d-${i}`)?.value || '',
      }));
      const somaParc = parcelas.reduce((acc, p) => acc + Number(p.vDup || 0), 0);
      const erroParc = parcelas.length ? erroParcelasNf(s, somaParc) : '';
      if (erroParc) {
        deps.showMsg?.(`${erroParc} Ajuste os valores antes de salvar.`);
        return;
      }
      const idFmapgto = $('#imp-fmpag')?.value || null;
      const idParcelaSel = $('#imp-parcelamento')?.value || null;
      const formaDesc = state.formasPagto.find((f) => String(f.id_fmapgto) === String(idFmapgto))?.descricao || '';
      const parcDesc = state.parcelamentos.find((p) => String(p.id_parcela) === String(idParcelaSel))?.descricao || '';
      const res = await api(`/importacao/sessoes/${s.id}/financeiro`, {
        method: 'PUT',
        body: {
          id_fmapgto: idFmapgto ? Number(idFmapgto) : null,
          id_parcela: idParcelaSel ? Number(idParcelaSel) : null,
          id_fmanfce: fin.id_fmanfce || null,
          forma_pagto: formaDesc,
          parcelamento: parcDesc,
          nFat: $('#imp-nfat')?.value,
          tPag: fin.tPag || '',
          parcelas,
        },
      });
      if (res.ok) {
        state.sessao = res.sessao;
        deps.showToast?.('Financeiro salvo');
        renderFinanceiro();
      } else {
        deps.showMsg?.(res.error);
      }
    });
  }

  /* ── ITEM ───────────────────────────────────────────────────────────────── */

  function openItem(idx) {
    state.itemIndex = idx;
    state.itemTab = 'vinculo';
    const it = itemAt(idx);
    if (it && !it.etapas_ok) it.etapas_ok = {};
    const semVinculo = !it?.sistema?.id_identificador && !it?.sistema?.criar_novo;
    state.buscaProduto = semVinculo ? (it?.xml?.xProd || '') : '';
    ensureSaidaParams().finally(() => {
      renderItemScreen();
      showView('item');
    });
  }

  async function ensureSaidaParams() {
    if (state.saidaParams) return state.saidaParams;
    try {
      const res = await api('/importacao/params/cfop');
      if (res?.saida) state.saidaParams = res.saida;
    } catch { /* tenta de novo na próxima leitura */ }
    return state.saidaParams || {};
  }

  function linhasParaReajuste(gravacao, sessao) {
    const rel = Array.isArray(gravacao?.relatorio)
      ? gravacao.relatorio.filter((r) => Number(r?.id_identificador) > 0)
      : [];
    if (rel.length) return rel;
    const porId = new Map();
    for (const it of sessao?.itens || []) {
      const id = Number(it?.sistema?.id_identificador);
      if (!id || porId.has(id)) continue;
      const custo = Number(it.sistema?.prc_custo);
      const venda = Number(it.sistema?.prc_venda);
      porId.set(id, {
        status: it.sistema?.criar_novo ? 'Novo' : 'Reposição',
        id_identificador: id,
        descricao: String(it.sistema?.descricao || it.xml?.xProd || '').trim(),
        uni_medida: String(it.sistema?.uni_medida || 'UN').trim(),
        qtd_entrada: Number(it.sistema?.qtd || it.xml?.qCom || 0),
        custo_anterior: null,
        custo_atual: Number.isFinite(custo) ? custo : 0,
        venda_atual: Number.isFinite(venda) ? venda : 0,
      });
    }
    return [...porId.values()];
  }

  async function aplicarCclassSeNovo(sys) {
    if (!sys) return;
    const saida = await ensureSaidaParams();
    if (String(saida.cclass_trib_novos || 'N').toUpperCase() !== 'S') return;
    if (sys.trib_nfe?.id_class_trib && sys.trib_nfce?.id_class_trib) return;
    try {
      const res = await api('/importacao/class-trib?q=000001');
      const c = (res.itens || []).find((x) => String(x.cod_class_trib || '').replace(/\D/g, '').padStart(6, '0').slice(-6) === '000001');
      if (!c?.id_class_trib) return;
      const base = {
        id_class_trib: c.id_class_trib,
        _class_cod: c.cod_class_trib,
        _class_label: `${c.cod_class_trib || '000001'} — ${c.desc_class_trib || c.descricao || ''}`.trim(),
        cst_class_trib: c.cst_class_trib || '',
      };
      if (!sys.trib_nfe?.id_class_trib) sys.trib_nfe = { ...(sys.trib_nfe || {}), ...base };
      if (!sys.trib_nfce?.id_class_trib) sys.trib_nfce = { ...(sys.trib_nfce || {}), ...base };
    } catch (_) { /* a gravação ainda tenta aplicar */ }
  }

  function conferirEtapasAtivo() {
    return String(state.saidaParams?.conferir_etapas || 'N').toUpperCase() === 'S';
  }

  function etapasOkOf(it) {
    return (it && it.etapas_ok && typeof it.etapas_ok === 'object') ? it.etapas_ok : {};
  }

  function maxEtapaLiberada(it) {
    if (!conferirEtapasAtivo()) return ITEM_TABS_ETAPA.length - 1;
    const ok = etapasOkOf(it);
    let max = 0;
    for (let i = 0; i < ITEM_TABS_ETAPA.length; i += 1) {
      if (ok[ITEM_TABS_ETAPA[i].id]) max = Math.min(ITEM_TABS_ETAPA.length - 1, i + 1);
      else break;
    }
    return max;
  }

  function canOpenEtapa(tabId, it) {
    if (!conferirEtapasAtivo()) return true;
    if (it?.conferido || it?.status === 'conferido') return true;
    const idx = ITEM_TABS_ETAPA.findIndex((t) => t.id === tabId);
    if (idx < 0) return false;
    return idx <= maxEtapaLiberada(it);
  }

  function confirmEtapaAtual() {
    const it = itemAt(state.itemIndex);
    if (!it) return;
    const tab = state.itemTab || 'vinculo';
    it.etapas_ok = { ...etapasOkOf(it), [tab]: true };
    // Persiste patch local; gravação completa ao salvar item
    const patch = collectItemPatch();
    if (patch) {
      it.etapas_ok = { ...etapasOkOf(it), ...(patch.etapas_ok || {}), [tab]: true };
    }
  }

  function tribRow(label, xmlVal, sysId, sysVal, opts = {}) {
    const xmlTxt = xmlVal == null || xmlVal === '' ? '—' : xmlVal;
    const same = String(xmlTxt).trim() !== '—'
      && String(sysVal ?? '').trim() !== ''
      && String(xmlTxt).trim().toUpperCase() === String(sysVal).trim().toUpperCase();
    return `
      <div class="imp-trib-row ${same ? 'is-match' : ''}">
        <span class="imp-trib-lbl">${esc(label)}</span>
        <input class="imp-trib-xml" type="text" value="${esc(xmlTxt)}" readonly tabindex="-1" title="Valor na NF-e" />
        <input class="imp-trib-sys" id="${sysId}" type="${opts.type || 'text'}" value="${esc(sysVal ?? '')}" ${opts.readonly ? 'readonly' : ''} ${opts.disabled ? 'disabled' : ''} />
      </div>
    `;
  }

  function tribSearchRow(label, xmlVal, valueId, buscaId, listId, sysVal) {
    const xmlTxt = xmlVal == null || xmlVal === '' ? '—' : xmlVal;
    const same = String(xmlTxt).trim() !== '—'
      && String(sysVal ?? '').trim() !== ''
      && String(xmlTxt).trim().toUpperCase() === String(sysVal).trim().toUpperCase();
    const displayId = `${valueId}-disp`;
    return `
      <div class="imp-trib-row imp-trib-search-row ${same ? 'is-match' : ''}" data-combo-root>
        <span class="imp-trib-lbl">${esc(label)}</span>
        <input class="imp-trib-xml" type="text" value="${esc(xmlTxt)}" readonly tabindex="-1" title="Valor na NF-e" />
        <div class="imp-trib-search">
          <input type="hidden" id="${valueId}" value="${esc(sysVal ?? '')}" />
          <input id="${displayId}" class="imp-trib-sys imp-combo-input" type="search"
            value="${esc(sysVal ?? '')}" placeholder="Pesquisar…" autocomplete="off" enterkeyhint="search" />
          <div id="${listId}" class="imp-combo-list" hidden></div>
        </div>
      </div>
    `;
  }

  function ynChecked(v) {
    return String(v || '').toUpperCase() === 'S' || v === true || v === 1 || v === '1';
  }

  async function ensureGrupos() {
    if (state.grupos) return state.grupos;
    const res = await api('/grupos');
    state.grupos = res.grupos || [];
    return state.grupos;
  }

  /** Nota conferida antes do grupo vir no vínculo: busca o grupo atual do produto uma vez. */
  async function lerGrupoDoCadastro(it) {
    const sys = it?.sistema;
    if (!sys?.id_identificador || sys.criar_novo || Number(sys.id_grupo) > 0 || sys._grupo_lido) return;
    if (state.itemTab !== 'saida') return;
    sys._grupo_lido = true;
    const res = await api(`/importacao/produto-fiscal/${sys.id_identificador}`);
    if (res.ok && Number(res.item?.id_grupo) > 0) sys.id_grupo = Number(res.item.id_grupo);
  }

  async function ensureUnidades() {
    if (state.unidades.length) return state.unidades;
    const res = await api('/importacao/unidades');
    state.unidades = res.itens || [];
    return state.unidades;
  }

  async function ensureEmitenteFiscal() {
    if (state.emitenteSimples != null) return state.emitenteSimples;
    const res = await api('/importacao/emitente-fiscal');
    state.emitenteSimples = !!res.simples;
    return state.emitenteSimples;
  }

  function unidadeOptions(selected) {
    const sel = String(selected || '').trim().toUpperCase();
    const labelOf = (u) => {
      const uni = String(u.unidade || '').trim();
      const desc = String(u.descricao || '').trim();
      if (!desc) return uni;
      if (desc.toUpperCase().startsWith(uni.toUpperCase())) return desc;
      return `${uni} — ${desc}`;
    };
    const opts = state.unidades.map((u) => {
      const uni = String(u.unidade || '').trim();
      const selectedAttr = uni.toUpperCase() === sel ? 'selected' : '';
      return `<option value="${esc(uni)}" data-conversor="${u.conversor ?? 1}" ${selectedAttr}>${esc(labelOf(u))}</option>`;
    }).join('');
    if (sel && !state.unidades.some((u) => String(u.unidade || '').toUpperCase() === sel)) {
      return `<option value="${esc(sel)}" selected>${esc(sel)}</option>${opts}`;
    }
    return opts;
  }

  function itemTabNav() {
    const it = itemAt(state.itemIndex);
    const lock = conferirEtapasAtivo();
    const maxLib = maxEtapaLiberada(it);
    const ok = etapasOkOf(it);
    const curIdx = ITEM_TABS.findIndex((t) => t.id === state.itemTab);
    return `
      <nav class="imp-stepper" role="tablist">
        ${ITEM_TABS.map((t, i) => {
          const active = state.itemTab === t.id;
          const done = !!ok[t.id] || i < curIdx;
          const locked = lock && i > maxLib;
          const cls = [
            'imp-step',
            active ? 'is-active' : '',
            done ? 'is-done' : '',
            locked ? 'is-locked' : '',
          ].filter(Boolean).join(' ');
          return `
          <button type="button" class="${cls}" data-item-tab="${t.id}" role="tab"
            aria-selected="${active}" ${locked ? 'aria-disabled="true"' : ''}
            title="${esc(t.label)}">
            <span class="imp-step-num">${done && !active ? '✓' : (i + 1)}</span>
            <span class="imp-step-lbl">${esc(t.label)}</span>
          </button>
          ${i < ITEM_TABS.length - 1 ? '<span class="imp-step-line"></span>' : ''}`;
        }).join('')}
      </nav>
    `;
  }

  function renderSugestoesVinculo(it, sys) {
    const list = it?.sugestoes_vinculo || [];
    if (!list.length || sys.id_identificador) return '';
    return `
      <div class="imp-sugestoes">
        <span class="hint">Sugestões (mesmo EAN ou descrição ≥ 70%)</span>
        ${list.map((p) => `
          <button type="button" class="imp-prod-opt imp-sugestao-opt"
            data-id="${p.id_identificador}"
            data-estoque="${p.id_estoque ?? ''}"
            data-desc="${esc(p.descricao)}"
            data-ean="${esc(p.cod_barras || '')}"
            data-uni="${esc(p.uni_medida || '')}"
            data-custo="${p.prc_custo ?? ''}"
            data-venda="${p.prc_venda ?? ''}">
            <strong>${esc(p.motivo === 'ean' ? 'EAN igual' : `${p.score}% descrição`)} · ID ${p.id_identificador}</strong>
            <span>${esc(p.descricao)}</span>
          </button>
        `).join('')}
      </div>
    `;
  }

  function itemVinculado(it) {
    return !!(it?.sistema?.id_identificador || it?.sistema?.criar_novo);
  }

  function panelVinculo(it, sys, xml) {
    const temProduto = itemVinculado(it);
    const chips = temProduto ? [
      cmpHint(xml.cEAN, sys.cod_barras, 'EAN'),
      cmpHint(xml.NCM, sys.ncm, 'NCM'),
      cmpHint(xml.uCom, sys.uni_medida_xml || sys.uni_medida, 'Unid.'),
      cmpHint(xml.cProd, sys.cod_fornecedor, 'Cód.'),
    ].filter(Boolean).join('') : '';
    const cardEstoque = temProduto
      ? `
            <p class="imp-cmp-title">${esc(sys.descricao || (sys.criar_novo ? '(novo produto)' : ''))}</p>
            <dl class="imp-cmp-dl">
              <div><dt>ID ident.</dt><dd>${sys.id_identificador != null ? esc(sys.id_identificador) : 'novo'}</dd></div>
              <div><dt>EAN</dt><dd>${esc(sys.cod_barras || '—')}</dd></div>
              <div><dt>NCM</dt><dd>${esc(sys.ncm || '—')}</dd></div>
              <div><dt>Unid. estoque</dt><dd>${esc(sys.uni_medida || '—')}</dd></div>
              <div><dt>Conversão</dt><dd>${esc(textoConversao(sys, xml))}</dd></div>
              <div class="imp-cmp-entra"><dt>Entra no estoque</dt><dd>${htmlEntraEstoque(sys, xml)}</dd></div>
              <div><dt>Custo / venda</dt><dd>${money(sys.prc_custo)} / ${Number(sys.prc_venda) > 0 ? money(sys.prc_venda) : '—'}</dd></div>
              <div><dt>Cód. no fornec.</dt><dd>${esc(sys.cod_fornecedor || xml.cProd || '—')}</dd></div>
            </dl>`
      : `
            <p class="imp-cmp-vazio">Tente localizar o produto e, caso não encontre, cadastre como novo.</p>`;
    return `
      <section class="imp-panel" data-panel="vinculo">
        <header class="imp-section-head">
          <h4>Comparar item da nota × estoque</h4>
          <span class="hint">Confira código, EAN e descrição antes de vincular</span>
        </header>
        <div class="imp-cmp-grid">
          <article class="imp-cmp-card nota">
            <header><span class="imp-cmp-tag">Na NF-e</span><strong>Entrada / fornecedor</strong></header>
            <p class="imp-cmp-title">${esc(xml.xProd || '—')}</p>
            <dl class="imp-cmp-dl">
              <div><dt>Cód. fornecedor</dt><dd>${esc(xml.cProd || '—')}</dd></div>
              <div><dt>EAN</dt><dd>${esc(xml.cEAN || '—')}</dd></div>
              <div><dt>NCM</dt><dd>${esc(xml.NCM || '—')}</dd></div>
              <div><dt>Qtd / unid.</dt><dd>${num(qtdDaNota(sys, xml))} ${esc(uniDaNota(sys, xml))}</dd></div>
              <div><dt>Vlr unit.</dt><dd>${money(xml.vUnCom)}</dd></div>
              <div><dt>CFOP nota</dt><dd>${esc(xml.CFOP || '—')}</dd></div>
            </dl>
          </article>
          <article class="imp-cmp-card estoque ${temProduto ? 'ok' : 'pending'}">
            <header><span class="imp-cmp-tag">No estoque</span><strong>Cadastro local</strong></header>${cardEstoque}
          </article>
        </div>
        ${chips ? `<div class="imp-cmp-chips">${chips}</div>` : ''}
        ${renderSugestoesVinculo(it, sys)}
        <div class="imp-field">
          <span>Buscar no estoque</span>
          <div class="imp-busca-row">
            <div class="search-field imp-busca-prod">
              <input id="imp-busca-prod" type="search" placeholder="ID, EAN ou descrição…" value="${esc(state.buscaProduto)}" autocomplete="off" />
              <button type="button" id="imp-limpar-busca-prod" class="btn-clear-search" ${state.buscaProduto ? '' : 'hidden'} title="Limpar busca" aria-label="Limpar busca">×</button>
            </div>
            <button type="button" id="imp-btn-scan-prod" class="btn icon-cam" title="Ler código de barras" aria-label="Ler código de barras">
              <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M9 7.2 10.1 5.8A1.4 1.4 0 0 1 11.25 5.2h1.5a1.4 1.4 0 0 1 1.15.6L15 7.2h3.1A2.1 2.1 0 0 1 20.2 9.3v8.1A2.1 2.1 0 0 1 18.1 19.5H5.9A2.1 2.1 0 0 1 3.8 17.4V9.3A2.1 2.1 0 0 1 5.9 7.2H9z" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round"/><circle cx="12" cy="13.1" r="3.05" fill="none" stroke="currentColor" stroke-width="1.8"/></svg>
            </button>
          </div>
        </div>
        <div id="imp-prod-resultados" class="imp-prod-list"></div>
        <div class="imp-vinc-atual" id="imp-vinc-atual">
          ${sys.id_identificador
    ? `<span class="chip ok">Vinculado: ID ${esc(sys.id_identificador)} · ${esc(sys.descricao)}</span>`
    : sys.criar_novo
      ? `<span class="chip warn">Será criado: ${esc(sys.descricao || xml.xProd)}</span>`
      : '<span class="chip pending">Nenhum produto vinculado — busque acima</span>'}
        </div>
        ${sys.criar_novo ? field('Descrição do novo produto', 'imp-desc-novo', sys.descricao || xml.xProd, { full: true }) : ''}
        <div class="imp-vinc-btns">
          <button type="button" class="btn small outline" id="imp-criar-novo">Criar como novo produto</button>
          ${sys.id_identificador
    ? '<button type="button" class="btn small danger outline" id="imp-limpar-vinc">Desvincular produto</button>'
    : '<button type="button" class="btn small outline" id="imp-limpar-vinc">Limpar vínculo</button>'}
        </div>
      </section>
    `;
  }

  function panelEntrada(sys, xml, trib, imp, simples) {
    const csosnEnt = sys.csosn_entrada || sys.csosn || trib.csosn || imp.CSOSN || '';
    const cstIcmsSys = trib.cst_icms || sys.cst_icms || imp.CST || '';
    const cstIpiSys = trib.cst_ipi_informado && trib.cst_ipi ? trib.cst_ipi : '49';
    const cstPisSys = trib.cst_pis || imp.CST_PIS || '';
    const cstCofSys = trib.cst_cofins || imp.CST_COFINS || '';
    const custoInfo = calcCustoNotaUnitario(sys, xml);
    const custoNota = sys.prc_custo_nota != null
      ? sys.prc_custo_nota
      : (custoInfo.custoXml || xml.vUnCom || 0);
    return `
      <section class="imp-panel" data-panel="entrada">
        <header class="imp-section-head">
          <h4>Tributos e custos de entrada</h4>
          <span class="hint">Custo unitário = valor da nota (sem conversão). CST/CSOSN: XML × sistema</span>
        </header>
        <div class="imp-flags-row">
          <label class="imp-check">
            <input type="checkbox" id="imp-gera-estoque" ${ynChecked(sys.gera_estoque !== 'N') ? 'checked' : ''} />
            Gera estoque neste item
          </label>
          <label class="imp-check">
            <input type="checkbox" id="imp-gera-financeiro" ${ynChecked(sys.gera_financeiro !== 'N') ? 'checked' : ''} />
            Considera no financeiro da nota
          </label>
        </div>
        <div class="imp-fields">
          ${field('CFOP origem (nota)', 'imp-cfop-origem', sys.cfop_origem || xml.CFOP, { third: true, readonly: true })}
          ${searchableCodeField('CFOP entrada', 'imp-cfop', 'imp-busca-cfop', 'imp-cfop-list', sys.cfop, { half: true, placeholder: 'Buscar CFOP…' })}
          ${simples
    ? searchableCodeField('CSOSN entrada', 'imp-csosn-entrada', 'imp-busca-csosn-entrada', 'imp-csosn-entrada-list', csosnEnt, { third: true, placeholder: 'Pesquisar CSOSN…' })
    : field('CST (nota)', 'imp-cst-nota', sys.cst_icms || trib.cst_icms || imp.CST, { third: true, readonly: true })}
          ${field('Custo unitário', 'imp-custo', custoNota, { type: 'number', step: '0.0001', third: true })}
          ${field('Frete rateado', 'imp-frete', sys.v_frete, { type: 'number', step: '0.01', third: true })}
          ${field('Desconto', 'imp-desc-val', sys.v_desc, { type: 'number', step: '0.01', third: true })}
          ${field('Seguro', 'imp-seguro', sys.v_seguro, { type: 'number', step: '0.01', third: true })}
          ${field('Outras despesas', 'imp-outro', sys.v_outro, { type: 'number', step: '0.01', third: true })}
        </div>
        <p class="hint">Uso/consumo, imobilizado e similares costumam não movimentar estoque. Flags também vêm dos parâmetros de CFOP / TB_NAT_OPERACAO.</p>
        <div class="imp-trib-head"><span>Código</span><span>XML (nota)</span><span>Sistema</span></div>
        <div class="imp-trib-codes">
          ${tribRow('CST ICMS', imp.CST, 'imp-cst', cstIcmsSys, { readonly: true })}
          ${simples
    ? tribSearchRow('CSOSN', imp.CSOSN, 'imp-csosn-trib', 'imp-busca-csosn-trib', 'imp-csosn-trib-list', csosnEnt)
    : '<div class="imp-trib-row imp-trib-spacer"></div>'}
          ${tribSearchRow('CST IPI', imp.CST_IPI, 'imp-cst-ipi', 'imp-busca-cst-ipi', 'imp-cst-ipi-list', cstIpiSys)}
          <div class="imp-trib-row imp-trib-spacer"></div>
          ${tribSearchRow('CST PIS', imp.CST_PIS, 'imp-cst-pis', 'imp-busca-cst-pis', 'imp-cst-pis-list', cstPisSys)}
          ${tribSearchRow('CST COFINS', imp.CST_COFINS, 'imp-cst-cof', 'imp-busca-cst-cof', 'imp-cst-cof-list', cstCofSys)}
        </div>
        <p class="hint">Bases e valores de ICMS/ST/IPI/PIS/COFINS seguem o XML na gravação; aqui só os códigos.</p>
      </section>
    `;
  }

  function convFatorFmt(n) {
    const x = Number(n);
    if (!Number.isFinite(x)) return '0';
    if (Math.abs(x - Math.round(x)) < 1e-9) return String(Math.round(x));
    return num(x);
  }

  function convFatorHint(qtdXml, conversor) {
    return `${convFatorFmt(qtdXml)} × ${convFatorFmt(conversor)}`;
  }

  function pacoteHint(pacotes) {
    return Number(pacotes) > 0 ? `${convFatorFmt(pacotes)} pacote(s)` : 'Informe a quantidade de pacotes';
  }

  function panelConversao(sys, xml, qtdXml, conversor, qtdConv) {
    const custoInfo = calcCustoNotaUnitario({ ...sys, conversor, qtd_xml: qtdXml, qtd: qtdConv }, xml);
    const uniXml = sys.uni_medida_xml || xml.uCom || '';
    const uniEst = sys.uni_medida || 'UN';
    const qtdAtual = Number(sys.qtd_atual || 0);
    const qtdDepois = qtdAtual + Number(qtdConv || 0);
    const pacote = !!sys.vender_pacote;
    return `
      <section class="imp-panel" data-panel="conversao">
        <label class="imp-check">
          <input type="checkbox" id="imp-pacote" ${pacote ? 'checked' : ''} />
          Vender por pacote: informar quantos pacotes saem deste item da nota
        </label>
        <div class="imp-cmp-pair">
          <article class="imp-cmp-mini">
            <span>Na nota</span>
            <strong>${num(qtdXml)} ${esc(uniXml)}</strong>
            <p class="hint">${esc(uniXml)} · ${money(xml.vUnCom)} un. · ${money(xml.vProd || xml.vUnCom * qtdXml)} total</p>
          </article>
          <span class="imp-cmp-arrow" aria-hidden="true">›</span>
          <article class="imp-cmp-mini">
            <span>No estoque</span>
            <strong id="imp-qtd-preview">${num(qtdConv)}</strong>
            <p class="imp-conv-fator-hint">${esc(pacote ? pacoteHint(qtdConv) : convFatorHint(qtdXml, conversor))}</p>
            <input type="hidden" id="imp-uni" value="${esc(uniEst)}" />
            <div class="imp-fields" id="imp-conv-fator-wrap" style="margin:0.15rem 0 0" ${pacote ? 'hidden' : ''}>
              ${field('Converter em:', 'imp-conversor', conversor, { type: 'number', step: '0.0001', full: true })}
            </div>
            <div class="imp-fields" id="imp-pacote-wrap" style="margin:0.15rem 0 0" ${pacote ? '' : 'hidden'}>
              ${field('Quantidade de pacotes', 'imp-qtd-pacotes', qtdPacotes(sys) || '', { type: 'number', step: 'any', full: true, placeholder: 'Ex.: 20' })}
            </div>
          </article>
        </div>
        <div class="imp-result-banner">
          Entram no estoque <strong id="imp-result-qtd">${num(qtdConv)} ${esc(uniEst)}</strong>
          <span> · custo unitário <span id="imp-result-custo">${money(custoInfo.custoEstoque)}</span>${Number.isFinite(qtdAtual) ? ` · estoque atual ${num(qtdAtual)} → ${num(qtdDepois)}` : ''}</span>
        </div>
        <label class="imp-check">
          <input type="checkbox" id="imp-lembrar-conv" ${sys.lembrar_conversao === false ? '' : 'checked'} />
          Lembrar. Esta conversão será usada automaticamente nas próximas notas deste fornecedor.
        </label>
        <div class="imp-fields" hidden>
          ${field('Qtd XML', 'imp-qtd-xml', qtdXml, { type: 'number', step: '0.0001', readonly: true })}
          ${field('Unidade XML', 'imp-uni-xml', uniXml, { readonly: true })}
          ${field('Entrada Estoque', 'imp-qtd', qtdConv, { type: 'number', step: '0.0001' })}
          ${field('Custo Convertido', 'imp-custo-conv', custoInfo.custoEstoque, { type: 'number', step: '0.0001' })}
        </div>
        <p class="hint">Custo convertido = total líquido do item ÷ quantidade de estoque.${pacote ? ' Ex.: caixa de 12 kg vendida em pacotes de 600 g = 20 pacotes.' : ''}</p>
        <div class="imp-vinc-btns">
          <button type="button" class="btn small" id="imp-cad-unidade">Cadastrar unidade</button>
        </div>
      </section>
    `;
  }

  /**
   * Mesma conta de server/importacao-rateio.js qtdEntradaEstoque.
   * Pacote informado vence. Quantidade digitada só vale com conversor manual.
   */
  function fatorNumero(valor) {
    const n = Number(valor);
    if (!Number.isFinite(n) || !(n > 0)) return null;
    return Math.round(n * 10000) / 10000;
  }

  function decidirConversao({ clipp, gestor } = {}) {
    const convClipp = clipp && clipp.uni ? fatorNumero(clipp.conversor) : null;
    const temClipp = convClipp != null;
    const convGestor = gestor ? fatorNumero(gestor.conversor) : null;
    const temGestor = !!(gestor && (gestor.uni || convGestor != null));
    const igual = temClipp && temGestor && Math.abs(convGestor - convClipp) < 0.00005;
    if (temGestor && gestor.pacote) {
      return { origem: 'gestor', uni: gestor.uni || clipp?.uni || '', conversor: convGestor || 1, pacote: true };
    }
    if (temGestor && (!temClipp || !igual)) {
      return { origem: 'gestor', uni: gestor.uni || clipp?.uni || '', conversor: convGestor || 1, pacote: false };
    }
    if (temClipp) return { origem: 'clipp', uni: clipp.uni, conversor: convClipp, pacote: false };
    return null;
  }

  /** Sem linha gravada para a unidade da nota, 1 da unidade "12" vira 12. A linha editada vence. */
  function aplicarFatorDaUnidadeNota(sys, xml, gest) {
    if (!sys || sys.conversor_manual) return false;
    const uniXml = String(xml?.uCom || sys.uni_medida_xml || '').trim().toUpperCase();
    const exato = gest && String(gest.uni_xml || '').trim().toUpperCase() === uniXml ? gest : null;
    if (exato) return false;
    const um = (state.unidades || []).find((u) => String(u.unidade || '').trim().toUpperCase() === uniXml);
    const fatorUni = Number(um?.conversor);
    if (!(fatorUni > 1)) return false;
    const uniEst = String(sys.uni_medida_saida || sys.uni_medida_cadastro || 'UN').trim().toUpperCase() || 'UN';
    sys.uni_medida = uniEst;
    sys.conversor = fatorUni;
    sys.conversor_origem = 'unidade';
    sys.vender_pacote = false;
    sys.qtd_pacotes = null;
    const qtdXml = Number(sys.qtd_xml ?? xml?.qCom ?? 0);
    sys.qtd = Number((qtdXml * fatorUni).toFixed(6));
    return true;
  }

  function qtdDaNota(sys = {}, xml = {}) {
    const qCom = Number(xml.qCom);
    if (qCom > 0) return qCom;
    const qTrib = Number(xml.qTrib);
    if (qTrib > 0) return qTrib;
    const gravada = Number(sys.qtd_xml);
    return gravada > 0 ? gravada : 0;
  }

  function uniDaNota(sys = {}, xml = {}) {
    if (Number(xml.qCom) > 0) return sys.uni_medida_xml || xml.uCom || '';
    if (Number(xml.qTrib) > 0) return xml.uTrib || sys.uni_medida_xml || xml.uCom || '';
    return sys.uni_medida_xml || xml.uCom || xml.uTrib || '';
  }

  function qtdEntradaItem(sys = {}, xml = {}) {
    const qtdXml = Number(sys.qtd_xml) > 0 ? Number(sys.qtd_xml) : qtdDaNota(sys, xml);
    const conversor = Number(sys.conversor ?? 1) || 1;
    const pacotes = qtdPacotes(sys);
    let qtdEstoque = 0;
    if (pacotes > 0) qtdEstoque = pacotes;
    else if (sys.conversor_manual && Number(sys.qtd) > 0) qtdEstoque = Number(sys.qtd);
    else qtdEstoque = Number((qtdXml * conversor).toFixed(6));
    if (!(qtdEstoque > 0)) qtdEstoque = qtdXml;
    return { qtdXml, conversor, qtdEstoque };
  }

  function textoConversao(sys, xml) {
    const q = qtdEntradaItem(sys, xml);
    const uniXml = sys.uni_medida_xml || xml.uCom || '';
    if (qtdPacotes(sys) > 0) return `${convFatorFmt(q.qtdEstoque)} pacote(s)`;
    return `${convFatorFmt(q.qtdXml)} ${uniXml} × ${convFatorFmt(q.conversor)}`.replace(/\s+/g, ' ').trim();
  }

  function nomeUnidade(codigo, qtd) {
    const code = String(codigo || 'UN').trim().toUpperCase();
    const um = (state.unidades || []).find((u) => String(u.unidade || '').trim().toUpperCase() === code);
    const desc = String(um?.descricao || '').trim().toUpperCase();
    const plural = Math.abs(Number(qtd) || 0) > 1;
    const escolher = (um, varios) => (plural ? varios : um);
    const texto = `${code} ${desc}`;
    if (/QUILO/.test(texto)) return escolher('quilo', 'quilos');
    if (/GRAMA/.test(texto)) return escolher('grama', 'gramas');
    if (/METRO/.test(texto) && !/MILIM|CENTIM/.test(texto)) return escolher('metro', 'metros');
    if (/CENTIM/.test(texto)) return escolher('centímetro', 'centímetros');
    if (/MILIM/.test(texto)) return escolher('milímetro', 'milímetros');
    if (/LITRO/.test(texto) && !/MILI/.test(texto)) return escolher('litro', 'litros');
    if (/MILIL/.test(texto)) return escolher('mililitro', 'mililitros');
    if (/UNID/.test(texto) || /^(UN|UND|UNID|UNI)$/.test(code)) return escolher('unidade', 'unidades');
    if (/CAIXA/.test(texto) || code === 'CX') return escolher('caixa', 'caixas');
    if (/PACOTE/.test(texto) || code === 'PCT') return escolher('pacote', 'pacotes');
    if (/PE[CÇ]A/.test(texto)) return escolher('peça', 'peças');
    if (/D[UÚ]ZIA/.test(texto) || code === 'DZ') return escolher('dúzia', 'dúzias');
    if (/FARDO/.test(texto)) return escolher('fardo', 'fardos');
    if (/SACO/.test(texto)) return escolher('saco', 'sacos');
    if (/GAL[AÃ]O/.test(texto)) return escolher('galão', 'galões');
    if (/PAR\b/.test(texto) || code === 'PAR') return escolher('par', 'pares');
    const mapa = {
      KG: ['quilo', 'quilos'],
      G: ['grama', 'gramas'],
      GR: ['grama', 'gramas'],
      MT: ['metro', 'metros'],
      M: ['metro', 'metros'],
      MTS: ['metro', 'metros'],
      CM: ['centímetro', 'centímetros'],
      LT: ['litro', 'litros'],
      L: ['litro', 'litros'],
      ML: ['mililitro', 'mililitros'],
    };
    if (mapa[code]) return escolher(mapa[code][0], mapa[code][1]);
    const base = (String(um?.descricao || '').trim() || code).toLocaleLowerCase('pt-BR');
    if (plural && base && !base.endsWith('s')) return `${base}s`;
    return base || 'unidades';
  }

  function htmlEntraEstoque(sys, xml) {
    if (String(sys.gera_estoque || 'S').toUpperCase() === 'N') return 'Não entra';
    const q = qtdEntradaItem(sys, xml);
    const uni = sys.uni_medida_saida || sys.uni_medida || 'UN';
    return `${num(q.qtdEstoque)} ${esc(nomeUnidade(uni, q.qtdEstoque))}`;
  }

  function htmlQtdItem(sys, xml) {
    const qtdNota = qtdDaNota(sys, xml);
    const uniNota = uniDaNota(sys, xml);
    const nota = qtdNota > 0 ? `${num(qtdNota)} ${esc(uniNota)}`.trim() : '—';
    const vinculado = !!(sys.id_identificador || sys.criar_novo);
    const uniCad = String(sys.uni_medida_saida || sys.uni_medida_cadastro || sys.uni_medida || '').trim();
    if (!vinculado) {
      return `<span class="imp-item-qtds"><span class="hint">Sem vínculo · nota ${nota}</span></span>`;
    }
    const frase = htmlEntraEstoque(sys, xml);
    const entra = frase === 'Não entra'
      ? 'Não entra no estoque'
      : `Entra no estoque ${frase}`;
    const cadastro = uniCad ? ` · cadastro ${esc(uniCad)}` : ' · sem unidade parametrizada';
    return `<span class="imp-item-qtds"><span class="entra">${entra}</span><span class="hint">Nota ${nota}${cadastro}</span></span>`;
  }

  /** "Vender por pacote": quantidade de pacotes digitada (0 quando o item não usa). */
  function qtdPacotes(sys = {}) {
    const n = Number(sys?.qtd_pacotes);
    return sys?.vender_pacote && n > 0 ? n : 0;
  }

  function calcCustoNotaUnitario(sys = {}, xml = {}) {
    const trib = sys.tributos || {};
    const imp = xml.imposto || {};
    const qtdXml = Number(sys.qtd_xml ?? xml.qCom ?? 0) || 0;
    const conversor = Number(sys.conversor ?? 1) || 1;
    const qtdEstoque = qtdPacotes(sys) || Number((qtdXml * conversor).toFixed(6)) || 0;

    const vProd = Number(xml.vProd != null ? xml.vProd : (Number(xml.vUnCom || 0) * qtdXml)) || 0;
    const vDesc = Number(sys.v_desc ?? xml.vDesc ?? 0) || 0;
    const vFrete = Number(sys.v_frete ?? xml.vFrete ?? 0) || 0;
    const vSeg = Number(sys.v_seguro ?? xml.vSeg ?? 0) || 0;
    const vOutro = Number(sys.v_outro ?? xml.vOutro ?? 0) || 0;
    const vIpi = Number(trib.v_ipi ?? imp.vIPI ?? 0) || 0;
    const vSt = Number(trib.v_icms_st ?? imp.vICMSST ?? 0) || 0;

    const totalItem = vProd - vDesc + vFrete + vSeg + vOutro + vIpi + vSt;
    const custoXml = qtdXml > 0 ? totalItem / qtdXml : totalItem;
    const custoEstoque = qtdEstoque > 0 ? totalItem / qtdEstoque : (conversor > 0 ? custoXml / conversor : custoXml);

    return {
      totalItem: Number(totalItem.toFixed(4)),
      custoXml: Number(custoXml.toFixed(6)),
      custoEstoque: Number(custoEstoque.toFixed(6)),
      qtdXml,
      qtdEstoque,
      conversor,
      vProd,
      vDesc,
      vFrete,
      vSeg,
      vOutro,
      vIpi,
      vSt,
    };
  }

  /** Total da NF sem os itens que não geram financeiro (bonificação, brinde…). */
  function valorAPagarNf(s) {
    const vNf = Number(s?.xml?.total?.vNF || 0);
    const semFin = (s?.itens || [])
      .filter((it) => String(it?.sistema?.gera_financeiro || 'S').toUpperCase() === 'N')
      .reduce((acc, it) => {
        const sys = it.sistema || {};
        const xml = it.xml || {};
        const trib = sys.tributos || {};
        const imp = xml.imposto || {};
        const deson = Number(trib.v_icms_deson ?? imp.vICMSDeson ?? 0) || 0;
        const indDeson = String(trib.ind_deduz_deson ?? imp.indDeduzDeson ?? '').trim();
        const desonDeduz = indDeson === '1' ? deson : 0;
        return acc + calcCustoNotaUnitario(sys, xml).totalItem
          + Number(trib.v_fcp ?? imp.vFCP ?? 0)
          + Number(trib.v_fcp_st ?? imp.vFCPST ?? 0)
          - desonDeduz;
      }, 0);
    const sem = Number(semFin.toFixed(2));
    return { vNf, semFin: sem, alvo: sem > 0.009 ? Number((vNf - sem).toFixed(2)) : vNf };
  }

  /** Mensagem de erro quando a soma das parcelas não fecha com o valor a pagar; '' se ok. */
  function erroParcelasNf(s, somaParc) {
    const { vNf, semFin, alvo } = valorAPagarNf(s);
    if (vNf <= 0.009) return '';
    if (Math.abs(alvo - somaParc) <= 0.03 || Math.abs(vNf - somaParc) <= 0.03) return '';
    const ref = semFin > 0.009
      ? `do valor a pagar (${alvo.toFixed(2)} = NF ${vNf.toFixed(2)} − ${semFin.toFixed(2)} de itens sem financeiro)`
      : `do total da NF (${vNf.toFixed(2)})`;
    return `Soma das parcelas (${somaParc.toFixed(2)}) difere ${ref}.`;
  }

  function grupoField(sys) {
    const grupos = state.grupos || [];
    const atual = Number(sys.id_grupo) || 0;
    const opts = grupos.map((g) => {
      const id = Number(g.id_grupo);
      return `<option value="${id}" ${id === atual ? 'selected' : ''}>${esc(g.descricao)}</option>`;
    }).join('');
    return `
      <label class="imp-field full imp-grupo-field">
        <span>Grupo</span>
        <div class="imp-grupo-row">
          <select id="imp-grupo">
            <option value="">Sem grupo</option>
            ${opts}
          </select>
          <button type="button" class="btn small" id="imp-novo-grupo" title="Cadastrar grupo" aria-label="Cadastrar grupo">+</button>
        </div>
      </label>`;
  }

  function panelSaida(sys, xml, vinculado, descEditable) {
    const custoInfo = calcCustoNotaUnitario(sys, xml);
    return `
      <section class="imp-panel" data-panel="saida">
        <header class="imp-section-head">
          <h4>Dados de saída (cadastro)</h4>
          <span class="hint">Margem LB calcula o preço de venda a partir do custo</span>
        </header>
        <div class="imp-custo-nota" id="imp-custo-nota">
          <span class="imp-custo-nota-tag">Custo da nota (líquido)</span>
          <strong>${money(custoInfo.custoEstoque)}</strong>
          <span class="hint">por unid. estoque · conversor ${esc(custoInfo.conversor)} · total item ${money(custoInfo.totalItem)}</span>
          <span class="hint">Base: prod ${money(custoInfo.vProd)} − desc ${money(custoInfo.vDesc)} + frete ${money(custoInfo.vFrete)} + seg ${money(custoInfo.vSeg)} + out ${money(custoInfo.vOutro)} + IPI ${money(custoInfo.vIpi)} + ST ${money(custoInfo.vSt)}</span>
        </div>
        <div class="imp-fields">
          ${field('ID identificador', 'imp-id-ident', sys.id_identificador ?? '', { third: true, readonly: true, disabled: true })}
          ${field('ID estoque', 'imp-id-estoque', sys.id_estoque ?? '', { third: true, readonly: true, disabled: true })}
          ${field('Descrição', 'imp-desc', sys.descricao || (vinculado ? xml.xProd : ''), { full: true, readonly: !descEditable })}
          ${descEditable ? grupoField(sys) : ''}
          ${field('Descrição complementar', 'imp-desc-cmpl', sys.desc_cmpl, { full: true })}
          ${field('Referência', 'imp-ref', sys.referencia, { half: true })}
          <label class="imp-field half imp-ean-field">
            <span>Código de barras</span>
            <div class="search-field imp-ean-scan">
              <input id="imp-ean" type="text" value="${esc(sys.cod_barras || '')}" autocomplete="off" inputmode="numeric" />
              <button type="button" id="imp-btn-scan-ean" class="btn icon-cam" title="Ler código de barras" aria-label="Ler código de barras">
                <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M9 7.2 10.1 5.8A1.4 1.4 0 0 1 11.25 5.2h1.5a1.4 1.4 0 0 1 1.15.6L15 7.2h3.1A2.1 2.1 0 0 1 20.2 9.3v8.1A2.1 2.1 0 0 1 18.1 19.5H5.9A2.1 2.1 0 0 1 3.8 17.4V9.3A2.1 2.1 0 0 1 5.9 7.2H9z" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round"/><circle cx="12" cy="13.1" r="3.05" fill="none" stroke="currentColor" stroke-width="1.8"/></svg>
              </button>
            </div>
          </label>
        </div>
        <div class="imp-block-title">Preço</div>
        <div class="imp-fields">
          ${field('Preço custo', 'imp-custo-ficha', moneyInput(sys.prc_custo ?? custoInfo.custoEstoque), { third: true, money: true })}
          ${field('Margem LB %', 'imp-margem', Number(sys.margem_lb) > 0 ? sys.margem_lb : '', { type: 'number', step: '0.01', third: true, placeholder: 'Vazio = sem margem' })}
          ${field('Preço venda', 'imp-venda', Number(sys.prc_venda) > 0 ? moneyInput(sys.prc_venda) : '', { third: true, money: true, placeholder: 'Vazio = 0,01' })}
          ${field('Status', 'imp-status-prod', sys.status || 'A', { third: true })}
          ${comboField('Unidade', 'imp-uni-ficha', 'imp-uni-ficha-list', sys.uni_medida_saida || sys.uni_medida || '', { third: true, placeholder: 'Pesquisar unidade (TB_UNI_MEDIDA)…' })}
        </div>
        <p class="hint" id="imp-margem-hint">Use o custo líquido da nota acima para definir a margem. Com margem &gt; 0: venda = custo × (1 + margem/100)</p>
        <div class="imp-vinc-btns">
          <button type="button" class="btn small outline" id="imp-usar-custo-nota">Usar custo da nota</button>
        </div>
      </section>
    `;
  }

  function calcCbsIbs(tn = {}, base = 0) {
    const hasClass = tn.id_class_trib != null && tn.id_class_trib !== '';
    const aliqCbs = Number(tn.aliq_cbs) > 0 ? Number(tn.aliq_cbs) : (hasClass ? 0.9 : 0);
    const aliqIbsUf = Number(tn.aliq_ibs_uf) > 0 ? Number(tn.aliq_ibs_uf) : (hasClass ? 0.1 : 0);
    const aliqIbsMun = Number(tn.aliq_ibs_mun != null ? tn.aliq_ibs_mun : 0);
    const redCbs = Number(tn.percent_red_aliq_cbs || 0);
    const redIbs = Number(tn.percent_red_aliq_ibs || 0);
    const efetCbs = aliqCbs * (1 - Math.min(100, Math.max(0, redCbs)) / 100);
    const efetIbsUf = aliqIbsUf * (1 - Math.min(100, Math.max(0, redIbs)) / 100);
    const efetIbsMun = aliqIbsMun * (1 - Math.min(100, Math.max(0, redIbs)) / 100);
    const bc = Number(base || 0);
    return {
      vlr_bc_cbs: Number(bc.toFixed(2)),
      vlr_bc_ibs: Number(bc.toFixed(2)),
      aliq_cbs: aliqCbs,
      aliq_ibs_uf: aliqIbsUf,
      aliq_ibs_mun: aliqIbsMun,
      percent_red_aliq_cbs: redCbs,
      percent_red_aliq_ibs: redIbs,
      aliq_efetiva_cbs: Number(efetCbs.toFixed(4)),
      aliq_efetiva_ibs_uf: Number(efetIbsUf.toFixed(4)),
      aliq_efetiva_ibs_mun: Number(efetIbsMun.toFixed(4)),
      vlr_cbs: Number((bc * efetCbs / 100).toFixed(2)),
      vlr_ibs_uf: Number((bc * efetIbsUf / 100).toFixed(2)),
      vlr_ibs_mun: Number((bc * efetIbsMun / 100).toFixed(2)),
      vlr_ibs_tot: Number((bc * (efetIbsUf + efetIbsMun) / 100).toFixed(2)),
    };
  }

  function applySimplesPisCofinsRates(trib = {}, simples) {
    if (!simples) return trib;
    const cst = String(trib.cst_pis_saida || trib.cst_pis || '').replace(/\D/g, '').padStart(2, '0').slice(-2);
    if (cst === '01' || cst === '05') {
      return { ...trib, p_pis: 0.65, p_cofins: 3 };
    }
    return trib;
  }

  function panelTribSaida(sys, trib, tn, tc, simples, xml = {}) {
    const aplicar = ynChecked(sys.aplicar_saida !== undefined ? sys.aplicar_saida : 'S');
    const tribOut = applySimplesPisCofinsRates(trib, simples);
    const custoInfo = calcCustoNotaUnitario(sys, xml);
    const cbsBase = tn.vlr_bc_cbs != null && tn.vlr_bc_cbs !== ''
      ? tn.vlr_bc_cbs
      : (Number(sys.prc_venda) > 0 ? Number(sys.prc_venda) : custoInfo.totalItem);
    const cbs = calcCbsIbs(tn, cbsBase);
    const nfceBase = tc.vlr_bc_cbs != null && Number(tc.vlr_bc_cbs) > 0
      ? tc.vlr_bc_cbs
      : cbsBase;
    const nfceCbs = calcCbsIbs(tc, nfceBase);
    return `
      <section class="imp-panel" data-panel="trib_saida">
        <header class="imp-section-head">
          <h4>Tributos de saída</h4>
          <span class="hint">Opcional — desmarque se o contador definir a saída</span>
        </header>
        <label class="imp-check imp-aplicar-saida">
          <input type="checkbox" id="imp-aplicar-saida" ${aplicar ? 'checked' : ''} />
          Aplicar tributação de saída neste item (se desmarcado, grava só a entrada)
        </label>
        <div class="imp-saida-block ${aplicar ? '' : 'is-off'}" id="imp-saida-block">
          <div class="imp-fields">
            ${field('NCM', 'imp-ncm', sys.ncm || xml.NCM || '', { third: true })}
            ${comboField('CEST', 'imp-cest', 'imp-cest-list', sys.cest || '', { third: true, placeholder: 'Pesquisar CEST (filtrado pelo NCM)…' })}
            ${searchableCodeField('CFOP saída NF-e', 'imp-cfop-saida', 'imp-busca-cfop-saida', 'imp-cfop-saida-list', sys.cfop_saida || '', { third: true, placeholder: 'Pesquisar CFOP…' })}
            ${searchableCodeField('CFOP CF-e', 'imp-cfop-nf', 'imp-busca-cfop-nf', 'imp-cfop-nf-list', sys.cfop_nf || '', { third: true, placeholder: 'Pesquisar CFOP…' })}
            ${searchableCodeField('CST saída NF-e', 'imp-cst-saida', 'imp-busca-cst-saida', 'imp-cst-saida-list', sys.cst_saida || trib.cst_icms || sys.cst_icms || '', { third: true, placeholder: 'Pesquisar CST…' })}
            ${searchableCodeField('CST CF-e', 'imp-cst-cfe', 'imp-busca-cst-cfe', 'imp-cst-cfe-list', sys.cst_cfe || '', { third: true, placeholder: 'Pesquisar CST…' })}
            ${simples
    ? searchableCodeField('CSOSN saída NF-e', 'imp-csosn-saida', 'imp-busca-csosn-saida', 'imp-csosn-saida-list', sys.csosn_saida || '', { third: true, placeholder: 'Pesquisar CSOSN…' })
    : ''}
            ${simples
    ? searchableCodeField('CSOSN CF-e', 'imp-csosn-cfe', 'imp-busca-csosn-cfe', 'imp-csosn-cfe-list', sys.csosn_cfe || '', { third: true, placeholder: 'Pesquisar CSOSN…' })
    : ''}
            ${searchableCodeField('CST PIS saída', 'imp-cst-pis-saida', 'imp-busca-cst-pis-saida', 'imp-cst-pis-saida-list', tribOut.cst_pis_saida || tribOut.cst_pis || '', { third: true, placeholder: 'Pesquisar CST PIS…' })}
            ${field('% PIS', 'imp-ppis-saida', tribOut.p_pis ?? 0, { type: 'number', step: '0.0001', third: true })}
            ${searchableCodeField('CST COFINS saída', 'imp-cst-cof-saida', 'imp-busca-cst-cof-saida', 'imp-cst-cof-saida-list', tribOut.cst_cofins_saida || tribOut.cst_cofins || '', { third: true, placeholder: 'Pesquisar CST COFINS…' })}
            ${field('% COFINS', 'imp-pcof-saida', tribOut.p_cofins ?? 0, { type: 'number', step: '0.0001', third: true })}
            ${comboField('Taxa ICMS', 'imp-cti', 'imp-cti-list', sys.id_cti || '', { half: true, displayLabel: sys._cti_label || sys.id_cti || '', placeholder: 'Pesquisar pela descrição da taxa…' })}
            ${comboField('Taxa CFE', 'imp-cti-cfe', 'imp-cti-cfe-list', sys.id_cti_cfe || '', { half: true, displayLabel: sys._cti_cfe_label || sys.id_cti_cfe || '', placeholder: 'Pesquisar pela descrição…' })}
          </div>
          <div class="imp-block-title">Reforma Tributária — CBS / IBS</div>
          <div class="imp-fields">
            ${comboField('Classificação tributária CBS/IBS — NF-e', 'imp-nfe-class', 'imp-class-nfe-list', tn.id_class_trib ?? '', {
    full: true,
    displayId: 'imp-busca-class-nfe',
    displayLabel: tn._class_label || (tn.id_class_trib != null ? String(tn.id_class_trib) : ''),
    placeholder: 'Pesquisar classificação…',
  })}
            ${field('Base CBS/IBS', 'imp-nfe-bc-cbs', cbs.vlr_bc_cbs, { type: 'number', step: '0.01', third: true })}
            ${field('Alíq. CBS %', 'imp-nfe-aliq-cbs-pad', cbs.aliq_cbs, { type: 'number', step: '0.0001', third: true })}
            ${field('Alíq. IBS UF %', 'imp-nfe-aliq-ibs-uf', cbs.aliq_ibs_uf, { type: 'number', step: '0.0001', third: true })}
            ${field('% red. alíq. CBS', 'imp-nfe-red-cbs', cbs.percent_red_aliq_cbs, { type: 'number', step: '0.0001', third: true, readonly: true })}
            ${field('% red. alíq. IBS', 'imp-nfe-red-ibs', cbs.percent_red_aliq_ibs, { type: 'number', step: '0.0001', third: true, readonly: true })}
            ${field('CST class. trib.', 'imp-nfe-cst-class', tn.cst_class_trib || '', { third: true, readonly: true })}
            ${field('Alíq. efetiva CBS', 'imp-nfe-efet-cbs', cbs.aliq_efetiva_cbs, { type: 'number', step: '0.0001', third: true, readonly: true })}
            ${field('Alíq. efetiva IBS UF', 'imp-nfe-efet-ibs-uf', cbs.aliq_efetiva_ibs_uf, { type: 'number', step: '0.0001', third: true, readonly: true })}
            ${field('Vlr CBS', 'imp-nfe-vlr-cbs', cbs.vlr_cbs, { type: 'number', step: '0.01', third: true, readonly: true })}
            ${field('Vlr IBS UF', 'imp-nfe-vlr-ibs-uf', cbs.vlr_ibs_uf, { type: 'number', step: '0.01', third: true, readonly: true })}
            ${field('Vlr IBS total', 'imp-nfe-vlr-ibs-tot', cbs.vlr_ibs_tot, { type: 'number', step: '0.01', third: true, readonly: true })}
            ${field('Diferimento CBS', 'imp-nfe-dif-cbs', tn.diferimento_cbs ?? 0, { type: 'number', step: '0.0001', third: true })}
            ${field('Cód. créd. pres. CBS', 'imp-nfe-cod-cbs', tn.cod_cred_presu_cbs || '', { third: true })}
            ${field('Alíq. créd. pres. CBS', 'imp-nfe-aliq-cbs', tn.aliq_cred_presu_cbs ?? 0, { type: 'number', step: '0.0001', third: true })}
            ${field('Diferimento IBS UF', 'imp-nfe-dif-ibs-uf', tn.diferimento_ibs_uf ?? 0, { type: 'number', step: '0.0001', third: true })}
            ${field('Diferimento IBS Mun', 'imp-nfe-dif-ibs-mun', tn.diferimento_ibs_mun ?? 0, { type: 'number', step: '0.0001', third: true })}
            ${field('Cód. créd. pres. IBS', 'imp-nfe-cod-ibs', tn.cod_cred_presu_ibs || '', { third: true })}
            ${field('Alíq. créd. pres. IBS', 'imp-nfe-aliq-ibs', tn.aliq_cred_presu_ibs ?? 0, { type: 'number', step: '0.0001', third: true })}
            ${field('Class. trib. regular', 'imp-nfe-class-reg', tn.id_class_trib_regular ?? '', { third: true })}
            <div class="imp-flags-row">
              <label class="imp-check">
                <input type="checkbox" id="imp-nfe-deduz-cbs" ${ynChecked(tn.deduz_cred_presu_cbs) ? 'checked' : ''} />
                Deduz créd. pres. CBS
              </label>
              <label class="imp-check">
                <input type="checkbox" id="imp-nfe-deduz-ibs" ${ynChecked(tn.deduz_cred_presu_ibs) ? 'checked' : ''} />
                Deduz créd. pres. IBS
              </label>
              <label class="imp-check">
                <input type="checkbox" id="imp-nfe-bem-usado" ${ynChecked(tn.ind_bem_movel_usado) ? 'checked' : ''} />
                Bem móvel usado
              </label>
            </div>
          </div>
          <div class="imp-block-title">Reforma Tributária NFC-e — CBS / IBS</div>
          <div class="imp-fields">
            ${comboField('Classificação tributária NFC-e', 'imp-nfce-class', 'imp-class-nfce-list', tc.id_class_trib ?? '', {
    full: true,
    displayId: 'imp-busca-class-nfce',
    displayLabel: tc._class_label || (tc.id_class_trib != null ? String(tc.id_class_trib) : ''),
    placeholder: 'Pesquisar classificação…',
  })}
            ${field('Base CBS/IBS', 'imp-nfce-bc-cbs', nfceCbs.vlr_bc_cbs, { type: 'number', step: '0.01', third: true })}
            ${field('Alíq. CBS %', 'imp-nfce-aliq-cbs-pad', nfceCbs.aliq_cbs, { type: 'number', step: '0.0001', third: true })}
            ${field('Alíq. IBS UF %', 'imp-nfce-aliq-ibs-uf', nfceCbs.aliq_ibs_uf, { type: 'number', step: '0.0001', third: true })}
            ${field('% red. alíq. CBS', 'imp-nfce-red-cbs', nfceCbs.percent_red_aliq_cbs, { type: 'number', step: '0.0001', third: true, readonly: true })}
            ${field('% red. alíq. IBS', 'imp-nfce-red-ibs', nfceCbs.percent_red_aliq_ibs, { type: 'number', step: '0.0001', third: true, readonly: true })}
            ${field('Alíq. efetiva CBS', 'imp-nfce-efet-cbs', nfceCbs.aliq_efetiva_cbs, { type: 'number', step: '0.0001', third: true, readonly: true })}
            ${field('Alíq. efetiva IBS UF', 'imp-nfce-efet-ibs-uf', nfceCbs.aliq_efetiva_ibs_uf, { type: 'number', step: '0.0001', third: true, readonly: true })}
            ${field('Vlr CBS', 'imp-nfce-vlr-cbs', nfceCbs.vlr_cbs, { type: 'number', step: '0.01', third: true, readonly: true })}
            ${field('Vlr IBS UF', 'imp-nfce-vlr-ibs-uf', nfceCbs.vlr_ibs_uf, { type: 'number', step: '0.01', third: true, readonly: true })}
            ${field('Vlr IBS total', 'imp-nfce-vlr-ibs-tot', nfceCbs.vlr_ibs_tot, { type: 'number', step: '0.01', third: true, readonly: true })}
            ${field('Diferimento CBS', 'imp-nfce-dif-cbs', tc.diferimento_cbs ?? 0, { type: 'number', step: '0.0001', third: true })}
            ${field('Diferimento IBS UF', 'imp-nfce-dif-ibs-uf', tc.diferimento_ibs_uf ?? 0, { type: 'number', step: '0.0001', third: true })}
            ${field('Diferimento IBS Mun', 'imp-nfce-dif-ibs-mun', tc.diferimento_ibs_mun ?? 0, { type: 'number', step: '0.0001', third: true })}
          </div>
        </div>
      </section>
    `;
  }

  function panelAnp(sys) {
    return `
      <section class="imp-panel" data-panel="anp">
        <header class="imp-section-head">
          <h4>Código ANP</h4>
          <span class="hint">Obrigatório para combustíveis — TB_COD_PROD_ANP</span>
        </header>
        <div class="imp-fields">
          ${field('Código ANP', 'imp-anp', sys.anp || '', { half: true })}
          <label class="imp-field full">
            <span>Buscar produto ANP</span>
            <input id="imp-busca-anp" type="search" placeholder="Código ou descrição…" value="" />
          </label>
        </div>
        <div id="imp-anp-list" class="imp-prod-list"></div>
        <label class="imp-field full">
          <span>Observação do item</span>
          <input id="imp-obs" type="text" value="${esc(itemAt(state.itemIndex)?.observacao || '')}" placeholder="Opcional" />
        </label>
      </section>
    `;
  }

  function usaLoteAtivo(sys = {}, xml = {}) {
    const flag = String(sys.trabalha_lote ?? '').trim().toUpperCase();
    if (flag === 'S') return true;
    if (flag === 'N') return false;
    if (sys.controla_lote) return true;
    const rastros = xml.rastros || [];
    return Array.isArray(rastros) && rastros.length > 0;
  }

  function lotesOf(it) {
    const sys = it?.sistema || {};
    if (Array.isArray(sys.lotes) && sys.lotes.length) return sys.lotes;
    const rastros = it?.xml?.rastros || [];
    if (rastros.length) {
      return rastros.map((r) => ({
        num_lote: r.nLote || '',
        qtd_entrada: r.qLote || '',
        dt_validade: r.dVal || '',
        dt_fabricacao: r.dFab || '',
      }));
    }
    return [{ num_lote: '', qtd_entrada: '', dt_validade: '', dt_fabricacao: '' }];
  }

  function panelLote(it, sys, xml) {
    const lotes = lotesOf(it);
    const l0 = lotes[0] || {};
    const qtdPadrao = Number(sys.qtd ?? xml.qCom ?? 0);
    const usaLote = usaLoteAtivo(sys, xml);
    return `
      <section class="imp-panel" data-panel="lote">
        <header class="imp-section-head">
          <h4>Lote (opcional)</h4>
          <span class="hint">Só preencha se o produto controla lote. Desmarque para não exigir.</span>
        </header>
        <label class="imp-check">
          <input type="checkbox" id="imp-trabalha-lote" ${usaLote ? 'checked' : ''} />
          Trabalha com lote
        </label>
        <div class="imp-lote-block ${usaLote ? '' : 'is-off'}" id="imp-lote-block">
          <p class="hint">Preencha como no Clipp: número do lote, validade e quantidade de entrada. O XML já sugere os dados de &lt;rastro&gt; quando existirem.</p>
          <div class="imp-fields">
            ${field('Número do lote', 'imp-lote-num', l0.num_lote || '', { half: true })}
            ${field('Qtd entrada', 'imp-lote-qtd', l0.qtd_entrada || qtdPadrao || '', { type: 'number', step: '0.0001', half: true })}
            ${field('Fabricação', 'imp-lote-fab', String(l0.dt_fabricacao || '').slice(0, 10), { type: 'date', half: true })}
            ${field('Validade', 'imp-lote-val', String(l0.dt_validade || '').slice(0, 10), { type: 'date', half: true })}
          </div>
        </div>
      </section>
    `;
  }

  async function hydrateClassTribRates(sys) {
    if (!sys) return;
    for (const key of ['trib_nfe', 'trib_nfce']) {
      const t = sys[key];
      if (!t?.id_class_trib) continue;
      const hasAliq = Number(t.aliq_cbs) > 0 && t.percent_red_aliq_cbs != null;
      if (t._class_hydrated && hasAliq) continue;
      try {
        const res = await api(`/importacao/class-trib?id=${encodeURIComponent(t.id_class_trib)}`);
        const c = (res.itens || [])[0];
        if (!c) {
          sys[key] = { ...t, ...calcCbsIbs(t), _class_hydrated: true };
          continue;
        }
        const next = {
          ...t,
          _class_label: `${c.cod_class_trib || c.codigo || ''} — ${c.desc_class_trib || c.descricao || ''}`.trim(),
          _class_cod: c.cod_class_trib || c.codigo || t._class_cod,
          percent_red_aliq_cbs: c.percent_red_aliq_cbs,
          percent_red_aliq_ibs: c.percent_red_aliq_ibs,
          cst_class_trib: c.cst_class_trib || t.cst_class_trib || '',
          aliq_cbs: Number(t.aliq_cbs) > 0 ? Number(t.aliq_cbs) : (Number(c.aliq_cbs) || 0.9),
          aliq_ibs_uf: Number(t.aliq_ibs_uf) > 0 ? Number(t.aliq_ibs_uf) : (Number(c.aliq_ibs_uf) || 0.1),
          aliq_ibs_mun: Number(t.aliq_ibs_mun != null ? t.aliq_ibs_mun : (c.aliq_ibs_mun || 0)),
          _class_hydrated: true,
        };
        Object.assign(next, calcCbsIbs(next, cbsBaseFromScreen(sys)));
        sys[key] = next;
      } catch (_) { /* ignore */ }
    }
  }

  async function hydrateTaxaLabels(sys) {
    if (!sys) return;
    const loadOne = async (id, labelKey) => {
      if (!id || sys[labelKey]) return;
      try {
        const res = await api(`/importacao/taxa-uf?q=${encodeURIComponent(id)}`);
        const hit = (res.itens || []).find((x) => String(x.id_cti) === String(id))
          || (res.itens || [])[0];
        if (hit) sys[labelKey] = hit.descricao || hit.id_cti;
      } catch (_) { /* ignore */ }
    };
    await loadOne(sys.id_cti, '_cti_label');
    await loadOne(sys.id_cti_cfe, '_cti_cfe_label');
  }

  async function renderItemScreen() {
    const it = itemAt(state.itemIndex);
    const host = $('#imp-item-host');
    if (!it || !host) return;
    await ensureUnidades();
    if ((it.sistema || {}).criar_novo || (it.sistema || {}).id_identificador) await ensureGrupos();
    await lerGrupoDoCadastro(it);
    const simples = await ensureEmitenteFiscal();
    await hydrateClassTribRates(it.sistema || {});
    await hydrateTaxaLabels(it.sistema || {});

    const s = state.sessao;
    const sys = it.sistema || {};
    const xml = it.xml || {};
    const imp = xml.imposto || {};
    const trib = sys.tributos || {};
    const tn = sys.trib_nfe || {};
    const tc = sys.trib_nfce || {};
    const total = s?.itens?.length || 0;
    const [stLbl, stCls] = statusLabel(it.status);
    const vinculado = !!sys.id_identificador || !!sys.criar_novo;
    const descEditable = !!sys.criar_novo || !!sys.id_identificador;
    const qtdXml = Number(sys.qtd_xml ?? xml.qCom ?? 0);
    const conversor = Number(sys.conversor ?? 1) || 1;
    const qtdConv = qtdPacotes(sys) || Number((qtdXml * conversor).toFixed(6));
    const tab = state.itemTab || 'vinculo';
    const isLastTab = tab === 'lote';
    const etapaIdx = ITEM_TABS_ETAPA.findIndex((t) => t.id === tab);

    let panelHtml = '';
    if (tab === 'ficha') {
      panelHtml = `
        <p class="hint">Cadastre os dados do produto novo. A unidade inicial é UN (1 unidade). Ao salvar, a tela volta para o vínculo.</p>
        ${panelSaida({ ...sys, uni_medida_saida: sys.uni_medida_saida || 'UN', uni_medida: sys.uni_medida || 'UN' }, xml, true, true)}`;
    } else if (tab === 'vinculo') panelHtml = panelVinculo(it, sys, xml);
    else if (tab === 'entrada') panelHtml = panelEntrada(sys, xml, trib, imp, simples);
    else if (tab === 'conversao') panelHtml = panelConversao(sys, xml, qtdXml, conversor, qtdConv);
    else if (tab === 'saida') panelHtml = panelSaida(sys, xml, vinculado, descEditable);
    else if (tab === 'trib_saida') panelHtml = panelTribSaida(sys, trib, tn, tc, simples, xml);
    else if (tab === 'lote') panelHtml = `${panelLote(it, sys, xml)}${panelAnp(sys)}`;
    else panelHtml = panelAnp(sys);

    const proxEtapa = ITEM_TABS_ETAPA[etapaIdx + 1];
    const footerHtml = tab === 'ficha'
      ? `<span class="hint">Ficha do produto novo</span><div class="imp-item-footer-btns"><button type="button" class="btn primary" id="imp-salvar-ficha">Salvar ficha</button></div>`
      : `
        <span class="hint">Etapa ${etapaIdx + 1} de ${ITEM_TABS_ETAPA.length} · ${esc(ITEM_TABS_ETAPA[etapaIdx]?.label || '')}</span>
        <div class="imp-item-footer-btns">
          <button type="button" class="btn" id="imp-voltar-itens">Voltar aos itens</button>
          <button type="button" class="btn" id="imp-verificar-item" title="Confere o item inteiro de uma vez">Conferir item</button>
          <button type="button" class="btn outline" id="imp-etapa-anterior" ${etapaIdx <= 0 ? 'disabled' : ''}>← Etapa anterior</button>
          <button type="button" class="btn primary" id="${isLastTab ? 'imp-salvar-proximo' : 'imp-proxima-etapa'}">${isLastTab ? 'Concluir e ir ao próximo →' : `Confirmar e seguir: ${esc(proxEtapa?.label || '')} →`}</button>
        </div>`;

    host.innerHTML = `
      <div class="imp-item-toolbar">
        <button type="button" class="btn imp-item-voltar-btn" id="imp-item-voltar">Itens</button>
        <div class="imp-item-heading">
          <h3>Item ${esc(it.nItem)} de ${total} · ${esc(xml.xProd || sys.descricao || '')} <span class="imp-tag ${situacaoItem(it)[1]}">${esc(situacaoItem(it)[0])}</span></h3>
          <p class="hint">${vinculado ? `${sys.criar_novo ? 'Produto novo' : `Ident. ${esc(sys.id_identificador)}`}` : 'Sem vínculo'}${xml.CFOP ? ` · CFOP ${esc(xml.CFOP)}` : ''}${xml.NCM ? ` · NCM ${esc(xml.NCM)}` : ''}</p>
        </div>
        <div class="imp-item-nav">
          <button type="button" class="btn" id="imp-item-prev" ${state.itemIndex <= 0 ? 'disabled' : ''}>← Anterior</button>
          <button type="button" class="btn" id="imp-item-next" ${state.itemIndex >= total - 1 ? 'disabled' : ''}>Próximo →</button>
        </div>
        <span class="imp-status ${stCls}" hidden>${stLbl}</span>
      </div>
      ${tab === 'ficha' ? '' : itemTabNav()}
      <div class="imp-item-scroll">
        ${panelHtml}
        <div class="imp-item-footer">${footerHtml}</div>
      </div>
    `;

    bindItemEvents(it);
    if (tab === 'vinculo') loadProdutosBusca(state.buscaProduto);
    renderItensLista();
    if (state.rolarTopo) {
      state.rolarTopo = false;
      requestAnimationFrame(() => scrollConferenciaTopo());
    }
  }

  function scrollConferenciaTopo() {
    const topo = () => {
      document.querySelectorAll('#imp-view-item .imp-item-scroll, #page-importacao').forEach((el) => { el.scrollTop = 0; });
      for (let el = document.getElementById('imp-item-host'); el; el = el.parentElement) {
        if (el.scrollTop > 0) el.scrollTop = 0;
      }
      if (window.scrollY > 0) window.scrollTo(0, 0);
    };
    topo();
    setTimeout(topo, 80);
  }

  async function loadProdutosBusca(q) {
    const box = $('#imp-prod-resultados');
    if (!box) return;
    if (!String(q || '').trim()) {
      box.innerHTML = '<p class="hint">Digite para buscar produtos do estoque</p>';
      return;
    }
    const res = await deps.api(`/estoque?q=${encodeURIComponent(q)}`);
    const list = res.itens || [];
    if (!list.length) {
      box.innerHTML = '<p class="hint">Nenhum produto encontrado no estoque</p>';
      return;
    }
    box.innerHTML = list.slice(0, 20).map((p) => `
      <button type="button" class="imp-prod-opt"
        data-id="${p.id_identificador}"
        data-estoque="${p.id_estoque ?? ''}"
        data-desc="${esc(p.descricao)}"
        data-ean="${esc(p.cod_barras || '')}"
        data-uni="${esc(p.uni_medida || '')}"
        data-ref="${esc(p.referencia || '')}"
        data-custo="${p.prc_custo ?? ''}"
        data-venda="${p.prc_venda ?? ''}">
        <strong>ID ${p.id_identificador}${p.id_estoque != null ? ` · Est. ${p.id_estoque}` : ''}</strong>
        <span>${esc(p.descricao)}</span>
        <span class="hint">EAN ${esc(p.cod_barras || '—')}${p.referencia ? ` · Ref. ${esc(p.referencia)}` : ''}</span>
      </button>
    `).join('');
    $$('.imp-prod-opt', box).forEach((btn) => {
      btn.addEventListener('click', () => {
        applyVinculo({
          id_identificador: Number(btn.dataset.id),
          id_estoque: btn.dataset.estoque !== '' ? Number(btn.dataset.estoque) : null,
          descricao: btn.dataset.desc,
          cod_barras: btn.dataset.ean,
          referencia: btn.dataset.ref || undefined,
          uni_medida_saida: btn.dataset.uni || undefined,
          prc_custo: btn.dataset.custo !== '' ? Number(btn.dataset.custo) : undefined,
          prc_venda: btn.dataset.venda !== '' ? Number(btn.dataset.venda) : undefined,
          criar_novo: false,
        });
      });
    });
  }

  async function loadClassTrib(q, target) {
    const listId = target === 'nfce' ? '#imp-class-nfce-list' : '#imp-class-nfe-list';
    const hiddenId = target === 'nfce' ? '#imp-nfce-class' : '#imp-nfe-class';
    const box = $(listId);
    if (!box) return;
    const term = String(q || '').trim();
    if (!term) {
      box.innerHTML = '<p class="hint">Digite código ou descrição (TB_CLASS_TRIB)</p>';
      return;
    }
    const res = await api(`/importacao/class-trib?q=${encodeURIComponent(term)}`);
    const list = res.itens || [];
    if (!list.length) {
      box.innerHTML = '<p class="hint">Nenhuma classificação encontrada em TB_CLASS_TRIB</p>';
      return;
    }
    box.innerHTML = list.map((c) => `
      <button type="button" class="imp-prod-opt imp-class-opt"
        data-id="${c.id_class_trib}"
        data-label="${esc(c.cod_class_trib)} — ${esc(c.desc_class_trib)}"
        data-red-cbs="${c.percent_red_aliq_cbs ?? 0}"
        data-red-ibs="${c.percent_red_aliq_ibs ?? 0}"
        data-cst="${esc(c.cst_class_trib || '')}">
        <strong>${esc(c.cod_class_trib)}</strong>
        <span>${esc(c.desc_class_trib)}</span>
        <span class="hint">Red. CBS ${num(c.percent_red_aliq_cbs)}% · IBS ${num(c.percent_red_aliq_ibs)}%${c.cst_class_trib ? ` · CST ${esc(c.cst_class_trib)}` : ''}</span>
      </button>
    `).join('');
    $$('.imp-class-opt', box).forEach((btn) => {
      btn.addEventListener('click', () => {
        const hid = $(hiddenId);
        const inp = $(target === 'nfce' ? '#imp-busca-class-nfce' : '#imp-busca-class-nfe');
        if (hid) hid.value = btn.dataset.id;
        if (inp) inp.value = btn.dataset.label;
        const redCbs = btn.dataset.redCbs;
        const redIbs = btn.dataset.redIbs;
        const cst = btn.dataset.cst || '';
        const extra = {
          percent_red_aliq_cbs: Number(redCbs || 0),
          percent_red_aliq_ibs: Number(redIbs || 0),
          cst_class_trib: cst,
          _class_label: btn.dataset.label,
        };
        applyClassTribSelection(target, btn.dataset.id, extra);
        box.innerHTML = `<p class="hint">Selecionado: ${esc(btn.dataset.label)} (CBS/IBS de TB_CLASS_TRIB)</p>`;
      });
    });
  }

  async function loadAnpBusca(q) {
    const box = $('#imp-anp-list');
    if (!box) return;
    const term = String(q || '').trim();
    if (!term) {
      box.innerHTML = '<p class="hint">Digite código ou nome do produto ANP</p>';
      return;
    }
    const res = await api(`/importacao/anp?q=${encodeURIComponent(term)}`);
    const list = res.itens || [];
    if (!list.length) {
      box.innerHTML = '<p class="hint">Nenhum código ANP encontrado</p>';
      return;
    }
    box.innerHTML = list.map((a) => `
      <button type="button" class="imp-prod-opt" data-cod="${esc(a.codigo)}" data-nome="${esc(a.produto)}">
        <strong>${esc(a.codigo)}</strong>
        <span>${esc(a.produto)}</span>
      </button>
    `).join('');
    $$('.imp-prod-opt', box).forEach((btn) => {
      btn.addEventListener('click', () => {
        if ($('#imp-anp')) $('#imp-anp').value = btn.dataset.cod;
        box.innerHTML = `<p class="hint">Selecionado: ${esc(btn.dataset.cod)} — ${esc(btn.dataset.nome)}</p>`;
      });
    });
  }

  async function loadCestBusca(q) {
    const box = $('#imp-cest-list');
    if (!box) return;
    const term = String(q || '').trim();
    const ncm = String($('#imp-ncm')?.value || itemAt(state.itemIndex)?.sistema?.ncm
      || itemAt(state.itemIndex)?.xml?.NCM || '').replace(/\D/g, '');
    if (!term && !ncm) {
      box.innerHTML = '';
      return;
    }
    const qs = new URLSearchParams();
    if (term) qs.set('q', term);
    if (ncm) qs.set('ncm', ncm);
    const res = await api(`/importacao/cest?${qs.toString()}`);
    const list = res.itens || [];
    if (!list.length) {
      box.innerHTML = ncm
        ? `<p class="hint">Nenhum CEST compatível com NCM ${esc(ncm)}</p>`
        : '<p class="hint">Nenhum CEST encontrado</p>';
      return;
    }
    box.innerHTML = list.map((c) => `
      <button type="button" class="imp-prod-opt" data-cest="${esc(c.cest)}" data-ncm="${esc(c.ncm)}">
        <strong>${esc(c.cest)}</strong>
        <span>NCM ${esc(c.ncm)} · ${esc(c.descricao)}</span>
      </button>
    `).join('');
    $$('.imp-prod-opt', box).forEach((btn) => {
      btn.addEventListener('click', () => {
        if ($('#imp-cest')) $('#imp-cest').value = btn.dataset.cest;
        if ($('#imp-ncm') && btn.dataset.ncm && !$('#imp-ncm').value) {
          $('#imp-ncm').value = btn.dataset.ncm;
        }
        box.innerHTML = `<p class="hint">CEST ${esc(btn.dataset.cest)} selecionado</p>`;
      });
    });
  }

  function syncQtdConvertida(opts = {}) {
    const qtdXml = Number($('#imp-qtd-xml')?.value || 0);
    const sysAtual = itemAt(state.itemIndex)?.sistema || {};
    const pacoteEl = $('#imp-pacote');
    const pacote = pacoteEl ? pacoteEl.checked : !!sysAtual.vender_pacote;
    const pacotes = pacote ? (Number($('#imp-qtd-pacotes')?.value ?? sysAtual.qtd_pacotes ?? 0) || 0) : 0;
    if (pacote && pacotes > 0 && qtdXml > 0 && $('#imp-conversor')) {
      // O conversor guardado passa a ser pacotes por unidade da nota (lembrado para o fornecedor).
      $('#imp-conversor').value = String(Number((pacotes / qtdXml).toFixed(6)));
    }
    const conv = Number($('#imp-conversor')?.value || 1) || 1;
    const qtdConv = pacotes > 0 ? pacotes : Number((qtdXml * conv).toFixed(6));
    const out = $('#imp-qtd');
    if (out && (!opts.fromQtdField || pacotes > 0)) out.value = String(qtdConv);
    const prevConv = $('#imp-conv-preview');
    const prevQtd = $('#imp-qtd-preview');
    if (prevConv) prevConv.textContent = String(conv);
    if (prevQtd) {
      const uni = $('#imp-uni')?.value || '';
      const qtdShow = opts.fromQtdField && out ? Number(out.value || 0) : qtdConv;
      prevQtd.textContent = String(num(qtdShow));
      const hint = document.querySelector('.imp-conv-fator-hint');
      if (hint) hint.textContent = pacote ? pacoteHint(pacotes) : convFatorHint(qtdXml, conv);
      const banner = $('#imp-result-qtd');
      if (banner) banner.textContent = `${num(qtdShow)} ${uni}`.trim();
    }
    const it = itemAt(state.itemIndex);
    if (it) {
      const qtdFinal = opts.fromQtdField && out ? Number(out.value || 0) : qtdConv;
      const custoInfo = calcCustoNotaUnitario({
        ...(it.sistema || {}),
        vender_pacote: pacote,
        qtd_pacotes: pacotes || null,
        conversor: conv,
        qtd_xml: qtdXml,
        qtd: qtdFinal > 0 ? qtdFinal : qtdConv,
        v_desc: Number($('#imp-desc-val')?.value ?? it.sistema?.v_desc ?? 0),
        v_frete: Number($('#imp-frete')?.value ?? it.sistema?.v_frete ?? 0),
        v_seguro: Number($('#imp-seguro')?.value ?? it.sistema?.v_seguro ?? 0),
        v_outro: Number($('#imp-outro')?.value ?? it.sistema?.v_outro ?? 0),
      }, it.xml || {});
      const custoEl = $('#imp-custo-conv');
      if (custoEl) custoEl.value = String(custoInfo.custoEstoque);
      // Aba Entrada mantém o unitário da nota (sem conversão)
      const custoEntrada = $('#imp-custo');
      if (custoEntrada && !(Number(custoEntrada.value) > 0)) {
        custoEntrada.value = String(custoInfo.custoXml);
      }
      const custoFicha = $('#imp-custo-ficha');
      if (custoFicha) custoFicha.value = String(custoInfo.custoEstoque);
      // Sempre atualiza o custo de estoque no item (evita gravar vUnCom × qtd convertida)
      const custoBanner = $('#imp-result-custo');
      if (custoBanner) custoBanner.textContent = money(custoInfo.custoEstoque);
      if (it.sistema) {
        it.sistema.conversor = conv;
        it.sistema.qtd = qtdFinal > 0 ? qtdFinal : qtdConv;
        it.sistema.prc_custo = custoInfo.custoEstoque;
        it.sistema.vender_pacote = pacote;
        it.sistema.qtd_pacotes = pacotes || null;
      }
    }
  }

  function filled(v) {
    return v != null && String(v).trim() !== '';
  }

  /** Aplica unidade de estoque + conversor a partir de TB_UNI_MEDIDA (ou valor já conhecido). */
  function applyConversaoUnidade(sys, uniCode, conversorHint, xmlItem = {}) {
    if (!sys || !uniCode) return;
    const uni = String(uniCode || '').trim().toUpperCase();
    if (!uni) return;
    sys.uni_medida = uni;
    let conv = Number(conversorHint);
    if (!(conv > 0)) {
      const u = (state.unidades || []).find(
        (x) => String(x.unidade || '').trim().toUpperCase() === uni
      );
      conv = Number(u?.conversor || 1) || 1;
    }
    if (!sys.conversor_manual) {
      sys.conversor = conv;
    }
    const qtdXml = Number(sys.qtd_xml ?? xmlItem.qCom ?? 0) || 0;
    sys.qtd_xml = qtdXml;
    sys.qtd = qtdPacotes(sys) || Number((qtdXml * Number(sys.conversor || 1)).toFixed(6));
    const custoInfo = calcCustoNotaUnitario(sys, xmlItem);
    if (custoInfo.custoEstoque > 0) sys.prc_custo = custoInfo.custoEstoque;
  }

  function applySugestoesRegra(sys, regra, estFornec, xmlItem = {}) {
    if (!sys) return;
    if (regra) {
      if (regra.id_regra) sys.id_regra = regra.id_regra;
      if (regra.cfop_entrada && !filled(sys.cfop)) sys.cfop = regra.cfop_entrada;
      if (regra.cfop_saida && !filled(sys.cfop_saida)) sys.cfop_saida = regra.cfop_saida;
      if (regra.cfop_nf && !filled(sys.cfop_nf)) sys.cfop_nf = regra.cfop_nf;
      if (regra.cst_entrada || regra.cst) {
        const cstE = regra.cst_entrada || regra.cst;
        if (!filled(sys.cst_icms)) {
          sys.cst_icms = cstE;
          sys.tributos = { ...(sys.tributos || {}), cst_icms: cstE };
        }
      }
      if (regra.cst_saida && !filled(sys.cst_saida)) sys.cst_saida = regra.cst_saida;
      if (regra.cst_cfe && !filled(sys.cst_cfe)) sys.cst_cfe = regra.cst_cfe;
      if (regra.csosn_entrada && !filled(sys.csosn_entrada)) sys.csosn_entrada = regra.csosn_entrada;
      if ((regra.csosn_saida || regra.csosn) && !filled(sys.csosn_saida)) {
        sys.csosn_saida = regra.csosn_saida || regra.csosn;
      }
      if (regra.csosn_cfe && !filled(sys.csosn_cfe)) sys.csosn_cfe = regra.csosn_cfe;
      if ((regra.cst_pis_entrada || regra.cst_pis) && !filled(sys.tributos?.cst_pis)) {
        sys.tributos = { ...(sys.tributos || {}), cst_pis: regra.cst_pis_entrada || regra.cst_pis };
      }
      if (regra.cst_pis_saida && !filled(sys.tributos?.cst_pis_saida)) {
        sys.tributos = { ...(sys.tributos || {}), cst_pis_saida: regra.cst_pis_saida };
      }
      if ((regra.cst_cofins_entrada || regra.cst_cofins) && !filled(sys.tributos?.cst_cofins)) {
        sys.tributos = { ...(sys.tributos || {}), cst_cofins: regra.cst_cofins_entrada || regra.cst_cofins };
      }
      if (regra.cst_cofins_saida && !filled(sys.tributos?.cst_cofins_saida)) {
        sys.tributos = { ...(sys.tributos || {}), cst_cofins_saida: regra.cst_cofins_saida };
      }
      if (regra.pis != null && sys.tributos?.p_pis == null) {
        sys.tributos = { ...(sys.tributos || {}), p_pis: regra.pis };
      }
      if (regra.cofins != null && sys.tributos?.p_cofins == null) {
        sys.tributos = { ...(sys.tributos || {}), p_cofins: regra.cofins };
      }
      if (regra.id_cti && !filled(sys.id_cti)) sys.id_cti = regra.id_cti;
      if (regra.id_cti_cfe && !filled(sys.id_cti_cfe)) sys.id_cti_cfe = regra.id_cti_cfe;
      if (regra.aplicar_saida !== undefined && regra.aplicar_saida !== null && sys.aplicar_saida == null) {
        sys.aplicar_saida = (regra.aplicar_saida === true || regra.aplicar_saida === 'S') ? 'S' : 'N';
      }
      if (regra.id_class_trib && !sys.trib_nfe?.id_class_trib) {
        sys.trib_nfe = { ...(sys.trib_nfe || {}), id_class_trib: regra.id_class_trib };
      }
      if (regra.id_class_trib_nfce && !sys.trib_nfce?.id_class_trib) {
        sys.trib_nfce = { ...(sys.trib_nfce || {}), id_class_trib: regra.id_class_trib_nfce };
      }
    }
    if (estFornec) {
      if (estFornec.cod_no_fornecedor) sys.cod_fornecedor = estFornec.cod_no_fornecedor;
      if (estFornec.cfop && !filled(sys.cfop)) sys.cfop = estFornec.cfop;
      if (estFornec.cst && !filled(sys.cst_icms)) {
        sys.cst_icms = estFornec.cst;
        sys.tributos = { ...(sys.tributos || {}), cst_icms: estFornec.cst };
      }
      if (estFornec.csosn && !filled(sys.csosn_saida)) sys.csosn_saida = estFornec.csosn;
      if (estFornec.cst_pis && !filled(sys.tributos?.cst_pis)) {
        sys.tributos = { ...(sys.tributos || {}), cst_pis: estFornec.cst_pis };
      }
      if (estFornec.cst_cofins && !filled(sys.tributos?.cst_cofins)) {
        sys.tributos = { ...(sys.tributos || {}), cst_cofins: estFornec.cst_cofins };
      }
      if (estFornec.pis != null && sys.tributos?.p_pis == null) {
        sys.tributos = { ...(sys.tributos || {}), p_pis: estFornec.pis };
      }
      if (estFornec.cofins != null && sys.tributos?.p_cofins == null) {
        sys.tributos = { ...(sys.tributos || {}), p_cofins: estFornec.cofins };
      }
      if (estFornec.uni_medida && !filled(sys.uni_medida)) sys.uni_medida = estFornec.uni_medida;
      if (estFornec.cod_barras && !filled(sys.cod_barras)) sys.cod_barras = estFornec.cod_barras;
    }
  }

  async function startCriarNovoProduto(it) {
    const ean = String(it?.xml?.cEAN || it?.xml?.cEANTrib || '').replace(/\D/g, '');
    const baseNovo = {
      id_identificador: null,
      id_estoque: null,
      criar_novo: true,
      descricao: it?.xml?.xProd || '',
      cod_fornecedor: it?.xml?.cProd || '',
      ncm: it?.xml?.NCM || '',
      uni_medida_xml: it?.xml?.uCom || it?.sistema?.uni_medida_xml || '',
      uni_medida: it?.sistema?.uni_medida || it?.xml?.uCom || '',
      qtd_xml: Number(it?.sistema?.qtd_xml ?? it?.xml?.qCom ?? 0) || Number(it?.xml?.qCom || 0) || 0,
      conversor: Number(it?.sistema?.conversor ?? 1) || 1,
    };
    baseNovo.qtd = Number((baseNovo.qtd_xml * baseNovo.conversor).toFixed(6));
    baseNovo.prc_venda = 0;
    baseNovo.margem_lb = null;
    const conflitos = await conflitosCodigoBarras(ean);
    if (!(await confirmarCodigoBarrasNovo(ean, conflitos))) return;
    if (conflitos.barras) {
      await applyVinculo({
        ...baseNovo,
        cod_barras: '',
        referencia: ean,
        ean_em_referencia: true,
      });
      deps.showMsg?.(
        `O código de barras da nota (${ean}) será gravado em Referência, não no código de barras, para evitar duplicidade com o produto ${conflitos.barras.descricao}.`
      );
      return;
    }
    await applyVinculo({
      ...baseNovo,
      cod_barras: it?.xml?.cEAN || '',
    });
  }

  /** Procura o código no código de barras e na referência dos produtos já cadastrados. */
  async function conflitosCodigoBarras(code) {
    const vazio = { barras: null, referencia: null };
    const cod = String(code || '').trim();
    if (!cod || /^SEM\s*GTIN$/i.test(cod) || cod.length < 8) return vazio;
    try {
      const res = await api(`/estoque/codigo-barras?code=${encodeURIComponent(cod)}&ref=1`);
      return {
        barras: res.item?.id_identificador ? res.item : null,
        referencia: res.referencia?.id_identificador ? res.referencia : null,
      };
    } catch (_) {
      return vazio;
    }
  }

  async function confirmarCodigoBarrasNovo(code, conflitos) {
    const opts = { okLabel: 'Continuar cadastro', cancelLabel: 'Cancelar' };
    if (conflitos.referencia) {
      const p = conflitos.referencia;
      const ok = await askConfirm(
        `Código de barras ${code} na referência do produto ${p.descricao} (ID ${p.id_identificador}). Deseja continuar com o cadastro?`,
        opts
      );
      if (!ok) return false;
    }
    if (conflitos.barras) {
      const p = conflitos.barras;
      const ok = await askConfirm(
        `Código de barras ${code} no código de barras do produto ${p.descricao} (ID ${p.id_identificador}). Deseja continuar com o cadastro?`,
        opts
      );
      if (!ok) return false;
    }
    return true;
  }

  /** Código de barras digitado/lido na ficha de um produto novo: mesma conferência do cadastro. */
  async function conferirEanProdutoNovo(inp, anterior) {
    const it = itemAt(state.itemIndex);
    if (!inp || !it?.sistema?.criar_novo) return;
    const cod = String(inp.value || '').trim();
    if (!cod || cod === String(anterior || '').trim()) return;
    const conflitos = await conflitosCodigoBarras(cod);
    if (await confirmarCodigoBarrasNovo(cod, conflitos)) {
      it.sistema.cod_barras = cod;
      inp.dataset.anterior = cod;
      return;
    }
    inp.value = anterior || '';
    it.sistema.cod_barras = anterior || '';
  }

  async function applyVinculo(patch) {
    const it = itemAt(state.itemIndex);
    if (!it) return;
    const keepSaida = {
      cfop_saida: it.sistema.cfop_saida,
      cfop_nf: it.sistema.cfop_nf,
      csosn_saida: it.sistema.csosn_saida,
      csosn_cfe: it.sistema.csosn_cfe,
      cst_saida: it.sistema.cst_saida,
      cst_cfe: it.sistema.cst_cfe,
      id_cti: it.sistema.id_cti,
      id_cti_cfe: it.sistema.id_cti_cfe,
      uni_medida: it.sistema.uni_medida,
    };
    const merged = { ...patch };
    if (merged.prc_custo === undefined) delete merged.prc_custo;
    if (merged.prc_venda === undefined) delete merged.prc_venda;
    if (merged.uni_medida === undefined) delete merged.uni_medida;
    if (merged.referencia === undefined) delete merged.referencia;
    it.sistema = { ...it.sistema, ...merged };
    if (patch.id_identificador) {
      it.match = {
        id_identificador: patch.id_identificador,
        id_estoque: patch.id_estoque ?? null,
        descricao: patch.descricao,
        cod_barras: patch.cod_barras,
        origem_match: 'manual',
        confianca: 100,
      };
      it.sistema.criar_novo = false;
      it.sistema.desvinculado = false;

      try {
        const fiscal = await api(`/importacao/produto-fiscal/${patch.id_identificador}`);
        if (fiscal.ok && fiscal.item) {
          const f = fiscal.item;
          Object.assign(it.sistema, {
            id_estoque: f.id_estoque ?? it.sistema.id_estoque,
            descricao: f.descricao || it.sistema.descricao,
            desc_cmpl: f.desc_cmpl || it.sistema.desc_cmpl || '',
            referencia: f.referencia || it.sistema.referencia || '',
            cod_barras: f.cod_barras || it.sistema.cod_barras || '',
            uni_medida_saida: f.uni_medida || it.sistema.uni_medida_saida || '',
            uni_medida: keepSaida.uni_medida || f.uni_medida || it.sistema.uni_medida,
            prc_custo: it.sistema.prc_custo ?? f.prc_custo,
            prc_venda: f.prc_venda ?? it.sistema.prc_venda,
            margem_lb: f.margem_lb || 0,
            ncm: f.ncm || it.sistema.ncm,
            cest: f.cest || it.sistema.cest || '',
            anp: f.anp || it.sistema.anp || '',
            controla_lote: !!f.controla_lote,
            cfop_saida: f.cfop || keepSaida.cfop_saida || '',
            cfop_nf: f.cfop_nf || keepSaida.cfop_nf || '',
            csosn_saida: f.csosn || keepSaida.csosn_saida || '',
            csosn_cfe: f.csosn_cfe || keepSaida.csosn_cfe || '',
            cst_saida: f.cst || keepSaida.cst_saida || '',
            cst_cfe: f.cst_cfe || keepSaida.cst_cfe || '',
            id_cti: f.id_cti || keepSaida.id_cti || '',
            id_cti_cfe: f.id_cti_cfe || keepSaida.id_cti_cfe || '',
            _cti_label: '',
            _cti_cfe_label: '',
            status: f.status || 'A',
            id_grupo: f.id_grupo,
          });
          if (f.margem_lb > 0 && it.sistema.prc_custo > 0) {
            const calc = calcVendaPorMargem(it.sistema.prc_custo, f.margem_lb);
            if (calc != null) it.sistema.prc_venda = calc;
          }
          it.sistema.tributos = {
            ...(it.sistema.tributos || {}),
            cst_icms: f.cst || it.sistema.tributos?.cst_icms,
            cst_pis: f.cst_pis || it.sistema.tributos?.cst_pis,
            cst_cofins: f.cst_cofins || it.sistema.tributos?.cst_cofins,
            p_pis: f.pis ?? it.sistema.tributos?.p_pis,
            p_cofins: f.cofins ?? it.sistema.tributos?.p_cofins,
          };
          it.sistema.uni_medida_cadastro = f.uni_medida || it.sistema.uni_medida_cadastro;
          if (fiscal.conversao && !it.sistema.conversor_manual && it.sistema.conversor_origem !== 'gestor') {
            const conv = fiscal.conversao;
            it.sistema.uni_medida = conv.uni_estoque || it.sistema.uni_medida;
            it.sistema.conversor = conv.conversor ?? it.sistema.conversor;
            const qtdXml = Number(it.sistema.qtd_xml ?? it.xml?.qCom ?? 0);
            it.sistema.qtd = Number((qtdXml * Number(it.sistema.conversor || 1)).toFixed(6));
            const custoInfo = calcCustoNotaUnitario(it.sistema, it.xml || {});
            if (custoInfo.custoEstoque > 0) it.sistema.prc_custo = custoInfo.custoEstoque;
          }
          if (f.trib_nfe) {
            it.sistema.trib_nfe = { ...(keepSaida.trib_nfe || {}), ...(it.sistema.trib_nfe || {}), ...f.trib_nfe };
            delete it.sistema.trib_nfe._class_hydrated;
          }
          if (f.trib_nfce) {
            it.sistema.trib_nfce = { ...(keepSaida.trib_nfce || {}), ...(it.sistema.trib_nfce || {}), ...f.trib_nfce };
            delete it.sistema.trib_nfce._class_hydrated;
          }
        }
      } catch (_) { /* ignore */ }

      const idFornec = state.sessao?.fornecedor?.id_fornec;
      const codForn = it.xml?.cProd || it.sistema.cod_fornecedor || '';
      try {
        const qs = new URLSearchParams();
        if (idFornec) qs.set('id_fornec', String(idFornec));
        qs.set('id_identificador', String(patch.id_identificador));
        if (codForn) qs.set('cod_fornecedor', codForn);
        const qsConv = new URLSearchParams();
        qsConv.set('id_identificador', String(patch.id_identificador));
        if (idFornec) qsConv.set('id_fornec', String(idFornec));
        if (it.xml?.uCom) qsConv.set('uni_xml', it.xml.uCom);
        const [efRes, rgRes, cv] = await Promise.all([
          idFornec ? api(`/importacao/estoque-fornecedor?${qs}`) : Promise.resolve({ item: null }),
          api(`/importacao/regra-tributo?${qs}${it.sistema.cfop ? `&cfop_entrada=${encodeURIComponent(it.sistema.cfop)}` : ''}`),
          api(`/importacao/conversao-gestor?${qsConv}`),
        ]);
        const ef = efRes.item;
        const gest = cv.item;
        const fatorProduto = gest && Number(gest.conversor) > 0 ? Number(gest.conversor) : null;
        if (fatorProduto != null && !it.sistema.conversor_manual) {
          it.sistema.vender_pacote = false;
          it.sistema.qtd_pacotes = null;
          it.sistema.uni_medida = it.sistema.uni_medida_saida || it.sistema.uni_medida_cadastro || gest.uni_estoque || it.sistema.uni_medida || 'UN';
          it.sistema.conversor = fatorProduto;
          it.sistema.conversor_origem = 'gestor';
          const qtdXml = Number(it.sistema.qtd_xml ?? it.xml?.qCom ?? 0);
          it.sistema.qtd = Number((qtdXml * fatorProduto).toFixed(6));
          const custoInfo = calcCustoNotaUnitario(it.sistema, it.xml || {});
          if (custoInfo.custoEstoque > 0) it.sistema.prc_custo = custoInfo.custoEstoque;
        }
        applySugestoesRegra(it.sistema, rgRes.item, ef, it.xml || {});
        if (rgRes.item || efRes.item) {
          deps.showToast?.('Parâmetros anteriores carregados (regra / fornecedor)');
        }
      } catch (_) { /* ignore */ }
    }
    if (patch.criar_novo) {
      it.sistema.uni_medida = 'UN';
      it.sistema.uni_medida_saida = it.sistema.uni_medida_saida || 'UN';
      it.sistema.conversor = 1;
      it.sistema.conversor_origem = 'novo';
      const qtdXml = Number(it.sistema.qtd_xml ?? it.xml?.qCom ?? 0);
      it.sistema.qtd = Number(qtdXml.toFixed(6));
    }
    state.buscaProduto = patch.id_identificador ? patch.descricao : state.buscaProduto;
    if (patch.criar_novo) await aplicarCclassSeNovo(it.sistema);
    it.etapas_ok = { ...etapasOkOf(it), vinculo: true };
    state.itemTab = patch.criar_novo ? 'ficha' : 'vinculo';
    const gravou = await persistirItemNoServidor(it);
    if (gravou) await persistRegraEFornec(it);
    renderItemScreen();
    if (gravou) deps.showToast?.(patch.criar_novo ? 'Novo produto gravado' : 'Vínculo gravado');
  }

  function syncVendaPorMargem() {
    const custo = parseMoney($('#imp-custo-ficha')?.value) ?? Number($('#imp-custo')?.value || 0);
    const margem = Number($('#imp-margem')?.value || 0);
    const calc = calcVendaPorMargem(custo, margem);
    if (calc != null && $('#imp-venda')) $('#imp-venda').value = moneyInput(calc);
  }

  function collectItemPatch() {
    const g = (id) => $(id)?.value;
    const gn = (id) => {
      const v = g(id);
      if (v === '' || v == null) return undefined;
      return Number(v);
    };
    const gnDef = (id, def = 0) => {
      const v = gn(id);
      return v === undefined ? def : v;
    };
    const gnNull = (id) => {
      const v = g(id);
      if (v === '' || v == null) return null;
      const n = Number(v);
      return Number.isNaN(n) ? null : n;
    };
    const yn = (sel) => ($(sel)?.checked ? 'S' : 'N');

    const it = itemAt(state.itemIndex);
    const sys = it?.sistema || {};
    const trib = sys.tributos || {};
    const tn = sys.trib_nfe || {};
    const tc = sys.trib_nfce || {};

    const descNovo = g('#imp-desc-novo');
    const descricao = descNovo != null && descNovo !== ''
      ? descNovo
      : (g('#imp-desc') != null ? g('#imp-desc') : sys.descricao);
    const uniEstoque = $('#imp-uni') ? ($('#imp-uni').value || sys.uni_medida) : sys.uni_medida;
    const uniSaida = g('#imp-uni-ficha') != null ? (g('#imp-uni-ficha') || '') : (sys.uni_medida_saida || '');
    const csosnEntrada = g('#imp-csosn-entrada') || g('#imp-csosn-trib') || sys.csosn_entrada || sys.csosn || '';
    const csosnSaida = g('#imp-csosn-saida') != null ? (g('#imp-csosn-saida') || '') : (sys.csosn_saida || '');

    const aplicarEl = $('#imp-aplicar-saida');
    const aplicarSaida = aplicarEl ? yn('#imp-aplicar-saida') : (sys.aplicar_saida || 'S');

    const vDesc = gnDef('#imp-desc-val', sys.v_desc ?? 0);
    const vFrete = gnDef('#imp-frete', sys.v_frete ?? 0);
    const vSeguro = gnDef('#imp-seguro', sys.v_seguro ?? 0);
    const vOutro = gnDef('#imp-outro', sys.v_outro ?? 0);
    let conversor = gnDef('#imp-conversor', sys.conversor ?? 1) || 1;
    const qtdXmlRaw = gn('#imp-qtd-xml');
    const qtdXml = Number(
      qtdXmlRaw != null && qtdXmlRaw > 0
        ? qtdXmlRaw
        : (sys.qtd_xml ?? it?.xml?.qCom ?? 0)
    ) || Number(it?.xml?.qCom || 0) || 0;
    const qtdCampo = gn('#imp-qtd');
    let qtd = Number((qtdXml * conversor).toFixed(6));
    if (qtdCampo != null && qtdCampo > 0 && $('#imp-qtd')) {
      qtd = qtdCampo;
    } else if (Number(sys.qtd) > 0 && Math.abs(Number(sys.qtd) - qtd) > 1e-9 && sys.conversor_manual) {
      qtd = Number(sys.qtd);
    }
    const venderPacote = $('#imp-pacote') ? $('#imp-pacote').checked : !!sys.vender_pacote;
    const pacotesCampo = gn('#imp-qtd-pacotes');
    const pacotes = venderPacote ? (Number(pacotesCampo ?? sys.qtd_pacotes) || 0) : 0;
    if (pacotes > 0) {
      qtd = pacotes;
      if (qtdXml > 0) conversor = Number((pacotes / qtdXml).toFixed(6)) || conversor;
    }

    let custo = parseMoney($('#imp-custo-ficha')?.value);
    if (custo === undefined) custo = gn('#imp-custo-conv');
    if (custo === undefined) custo = sys.prc_custo;
    // Com conversão, o custo de estoque SEMPRE é total líquido ÷ qtd convertida
    // (evita gravar vUnCom da nota × quantidade convertida).
    if (Math.abs(conversor - 1) > 1e-9 || !(Number(custo) > 0)) {
      const merged = {
        ...sys,
        vender_pacote: venderPacote,
        qtd_pacotes: pacotes || null,
        conversor,
        qtd_xml: qtdXml,
        qtd,
        v_desc: vDesc,
        v_frete: vFrete,
        v_seguro: vSeguro,
        v_outro: vOutro,
        tributos: {
          ...trib,
          v_ipi: trib.v_ipi ?? 0,
          v_icms_st: trib.v_icms_st ?? 0,
        },
      };
      const calc = calcCustoNotaUnitario(merged, it?.xml || {});
      if (Math.abs(conversor - 1) > 1e-9 || !(Number(custo) > 0)) {
        custo = calc.custoEstoque;
      }
    }
    const custoNota = gn('#imp-custo') ?? sys.prc_custo_nota ?? calcCustoNotaUnitario({
      ...sys, conversor, qtd_xml: qtdXml, qtd, v_desc: vDesc, v_frete: vFrete, v_seguro: vSeguro, v_outro: vOutro,
    }, it?.xml || {}).custoXml;

    const margemLida = $('#imp-margem') ? Number($('#imp-margem').value) : Number(sys.margem_lb);
    const margem = Number.isFinite(margemLida) && margemLida > 0 ? margemLida : null;
    let venda = $('#imp-venda') ? (parseMoney($('#imp-venda').value) ?? 0) : sys.prc_venda;
    const calc = calcVendaPorMargem(custo, margem);
    if (calc != null && ($('#imp-margem') || margem > 0)) venda = calc;

    return {
      sistema: {
        descricao: descricao || '',
        desc_cmpl: g('#imp-desc-cmpl') != null ? g('#imp-desc-cmpl') : (sys.desc_cmpl || ''),
        referencia: g('#imp-ref') != null ? g('#imp-ref') : (sys.referencia || ''),
        status: g('#imp-status-prod') || sys.status || 'A',
        cod_barras: g('#imp-ean') != null ? g('#imp-ean') : (sys.cod_barras || ''),
        cod_fornecedor: sys.cod_fornecedor || it?.xml?.cProd || '',
        ncm: g('#imp-ncm') != null ? g('#imp-ncm') : (sys.ncm || ''),
        cest: g('#imp-cest') != null ? g('#imp-cest') : (sys.cest || ''),
        anp: g('#imp-anp') != null ? g('#imp-anp') : (sys.anp || ''),
        cfop: g('#imp-cfop') != null ? g('#imp-cfop') : (sys.cfop || ''),
        cfop_origem: g('#imp-cfop-origem') || sys.cfop_origem || '',
        cfop_saida: g('#imp-cfop-saida') != null ? g('#imp-cfop-saida') : (sys.cfop_saida || ''),
        cfop_nf: g('#imp-cfop-nf') != null ? g('#imp-cfop-nf') : (sys.cfop_nf || ''),
        csosn_entrada: csosnEntrada || '',
        csosn_saida: csosnSaida || '',
        csosn_cfe: g('#imp-csosn-cfe') != null ? (g('#imp-csosn-cfe') || '') : (sys.csosn_cfe || ''),
        csosn: csosnEntrada || '',
        cst_icms: g('#imp-cst-nota') || g('#imp-cst') || g('#imp-cst-saida') || sys.cst_icms || '',
        cst_saida: g('#imp-cst-saida') != null ? g('#imp-cst-saida') : (sys.cst_saida || ''),
        cst_cfe: g('#imp-cst-cfe') != null ? g('#imp-cst-cfe') : (sys.cst_cfe || ''),
        id_cti: g('#imp-cti') != null ? g('#imp-cti') : (sys.id_cti || ''),
        id_cti_cfe: g('#imp-cti-cfe') != null ? g('#imp-cti-cfe') : (sys.id_cti_cfe || ''),
        _cti_label: g('#imp-cti-disp') || sys._cti_label || '',
        _cti_cfe_label: g('#imp-cti-cfe-disp') || sys._cti_cfe_label || '',
        margem_lb: margem,
        id_grupo: $('#imp-grupo')
          ? ($('#imp-grupo').value ? Number($('#imp-grupo').value) : null)
          : (sys.id_grupo ?? null),
        aplicar_saida: aplicarSaida,
        gera_estoque: $('#imp-gera-estoque')
          ? ($('#imp-gera-estoque').checked ? 'S' : 'N')
          : (sys.gera_estoque || 'S'),
        gera_financeiro: $('#imp-gera-financeiro')
          ? ($('#imp-gera-financeiro').checked ? 'S' : 'N')
          : (sys.gera_financeiro || 'S'),
        id_regra: sys.id_regra ?? null,
        uni_medida: uniEstoque || '',
        uni_medida_cadastro: sys.uni_medida_cadastro || '',
        uni_medida_saida: uniSaida || '',
        uni_medida_xml: g('#imp-uni-xml') || sys.uni_medida_xml || '',
        conversor,
        conversor_manual: !!sys.conversor_manual || pacotes > 0,
        vender_pacote: venderPacote,
        qtd_pacotes: pacotes || null,
        trabalha_lote: $('#imp-trabalha-lote')
          ? ($('#imp-trabalha-lote').checked ? 'S' : 'N')
          : (sys.trabalha_lote || 'N'),
        qtd_xml: qtdXml,
        qtd,
        prc_custo: custo ?? 0,
        prc_custo_nota: custoNota ?? 0,
        prc_venda: venda ?? 0,
        v_desc: vDesc,
        v_frete: vFrete,
        v_seguro: vSeguro,
        v_outro: vOutro,
        id_identificador: sys.id_identificador ?? null,
        id_estoque: sys.id_estoque ?? null,
        criar_novo: !!sys.criar_novo,
        desvinculado: !!sys.desvinculado,
        lotes: $('#imp-trabalha-lote') && !$('#imp-trabalha-lote').checked
          ? []
          : ($('#imp-lote-num')
            ? [{
                num_lote: g('#imp-lote-num') || '',
                qtd_entrada: gn('#imp-lote-qtd') ?? '',
                dt_fabricacao: g('#imp-lote-fab') || '',
                dt_validade: g('#imp-lote-val') || '',
              }]
            : (sys.lotes || [])),
        tributos: {
          origem: trib.origem || '',
          cst_icms: g('#imp-cst') || g('#imp-cst-nota') || g('#imp-cst-saida') || trib.cst_icms || '',
          csosn: csosnEntrada || trib.csosn || '',
          v_bc_icms: gn('#imp-vbc') ?? trib.v_bc_icms ?? 0,
          p_icms: gn('#imp-picms') ?? trib.p_icms ?? 0,
          v_icms: gn('#imp-vicms') ?? trib.v_icms ?? 0,
          v_bc_st: gn('#imp-vbcst') ?? trib.v_bc_st ?? 0,
          v_icms_st: gn('#imp-vst') ?? trib.v_icms_st ?? 0,
          p_mva_st: trib.p_mva_st ?? 0,
          p_icms_st: trib.p_icms_st ?? 0,
          p_st: trib.p_st ?? 0,
          v_bc_st_ret: trib.v_bc_st_ret ?? 0,
          v_icms_st_ret: trib.v_icms_st_ret ?? 0,
          v_icms_deson: trib.v_icms_deson ?? 0,
          ind_deduz_deson: trib.ind_deduz_deson ?? '',
          mot_des_icms: trib.mot_des_icms || '',
          v_bc_fcp: trib.v_bc_fcp ?? 0,
          p_fcp: trib.p_fcp ?? 0,
          v_fcp: trib.v_fcp ?? 0,
          v_bc_fcp_st: trib.v_bc_fcp_st ?? 0,
          p_fcp_st: trib.p_fcp_st ?? 0,
          v_fcp_st: trib.v_fcp_st ?? 0,
          has_pis: !!trib.has_pis,
          has_cofins: !!trib.has_cofins,
          has_ipi: !!trib.has_ipi,
          cst_ipi: g('#imp-cst-ipi') != null
            ? (g('#imp-cst-ipi') || '49')
            : (trib.cst_ipi_informado ? (trib.cst_ipi || '49') : '49'),
          cst_ipi_informado: g('#imp-cst-ipi') != null ? true : !!trib.cst_ipi_informado,
          p_ipi: gn('#imp-pipi') ?? trib.p_ipi ?? 0,
          v_ipi: gn('#imp-vipi') ?? trib.v_ipi ?? 0,
          cst_pis: g('#imp-cst-pis') != null ? g('#imp-cst-pis') : (trib.cst_pis || ''),
          cst_pis_saida: g('#imp-cst-pis-saida') != null ? g('#imp-cst-pis-saida') : (trib.cst_pis_saida || ''),
          p_pis: gn('#imp-ppis-saida') ?? gn('#imp-ppis') ?? trib.p_pis ?? 0,
          v_pis: gn('#imp-vpis') ?? trib.v_pis ?? 0,
          cst_cofins: g('#imp-cst-cof') != null ? g('#imp-cst-cof') : (trib.cst_cofins || ''),
          cst_cofins_saida: g('#imp-cst-cof-saida') != null ? g('#imp-cst-cof-saida') : (trib.cst_cofins_saida || ''),
          p_cofins: gn('#imp-pcof-saida') ?? gn('#imp-pcof') ?? trib.p_cofins ?? 0,
          v_cofins: gn('#imp-vcof') ?? trib.v_cofins ?? 0,
        },
        trib_nfe: {
          id_class_trib: gnNull('#imp-nfe-class') ?? tn.id_class_trib ?? null,
          percent_red_aliq_cbs: gnDef('#imp-nfe-red-cbs', tn.percent_red_aliq_cbs ?? 0),
          percent_red_aliq_ibs: gnDef('#imp-nfe-red-ibs', tn.percent_red_aliq_ibs ?? 0),
          cst_class_trib: g('#imp-nfe-cst-class') || tn.cst_class_trib || '',
          aliq_cbs: gnDef('#imp-nfe-aliq-cbs-pad', tn.aliq_cbs ?? 0.9),
          aliq_ibs_uf: gnDef('#imp-nfe-aliq-ibs-uf', tn.aliq_ibs_uf ?? 0.1),
          aliq_ibs_mun: tn.aliq_ibs_mun ?? 0,
          vlr_bc_cbs: gnDef('#imp-nfe-bc-cbs', tn.vlr_bc_cbs ?? 0),
          vlr_bc_ibs: gnDef('#imp-nfe-bc-cbs', tn.vlr_bc_ibs ?? 0),
          aliq_efetiva_cbs: gnDef('#imp-nfe-efet-cbs', tn.aliq_efetiva_cbs ?? 0),
          aliq_efetiva_ibs_uf: gnDef('#imp-nfe-efet-ibs-uf', tn.aliq_efetiva_ibs_uf ?? 0),
          vlr_cbs: gnDef('#imp-nfe-vlr-cbs', tn.vlr_cbs ?? 0),
          vlr_ibs_uf: gnDef('#imp-nfe-vlr-ibs-uf', tn.vlr_ibs_uf ?? 0),
          vlr_ibs_tot: gnDef('#imp-nfe-vlr-ibs-tot', tn.vlr_ibs_tot ?? 0),
          diferimento_cbs: gnDef('#imp-nfe-dif-cbs', tn.diferimento_cbs ?? 0),
          cod_cred_presu_cbs: g('#imp-nfe-cod-cbs') != null ? g('#imp-nfe-cod-cbs') : (tn.cod_cred_presu_cbs || ''),
          aliq_cred_presu_cbs: gnDef('#imp-nfe-aliq-cbs', tn.aliq_cred_presu_cbs ?? 0),
          diferimento_ibs_uf: gnDef('#imp-nfe-dif-ibs-uf', tn.diferimento_ibs_uf ?? 0),
          diferimento_ibs_mun: gnDef('#imp-nfe-dif-ibs-mun', tn.diferimento_ibs_mun ?? 0),
          cod_cred_presu_ibs: g('#imp-nfe-cod-ibs') != null ? g('#imp-nfe-cod-ibs') : (tn.cod_cred_presu_ibs || ''),
          aliq_cred_presu_ibs: gnDef('#imp-nfe-aliq-ibs', tn.aliq_cred_presu_ibs ?? 0),
          id_class_trib_regular: gnNull('#imp-nfe-class-reg') ?? tn.id_class_trib_regular ?? null,
          deduz_cred_presu_cbs: $('#imp-nfe-deduz-cbs') ? yn('#imp-nfe-deduz-cbs') : (tn.deduz_cred_presu_cbs || 'N'),
          deduz_cred_presu_ibs: $('#imp-nfe-deduz-ibs') ? yn('#imp-nfe-deduz-ibs') : (tn.deduz_cred_presu_ibs || 'N'),
          ind_bem_movel_usado: $('#imp-nfe-bem-usado') ? yn('#imp-nfe-bem-usado') : (tn.ind_bem_movel_usado || 'N'),
          _class_label: g('#imp-busca-class-nfe') || tn._class_label || '',
          _class_cod: tn._class_cod || '',
        },
        trib_nfce: {
          id_class_trib: gnNull('#imp-nfce-class') ?? tc.id_class_trib ?? null,
          percent_red_aliq_cbs: gnDef('#imp-nfce-red-cbs', tc.percent_red_aliq_cbs ?? 0),
          percent_red_aliq_ibs: gnDef('#imp-nfce-red-ibs', tc.percent_red_aliq_ibs ?? 0),
          aliq_cbs: gnDef('#imp-nfce-aliq-cbs-pad', tc.aliq_cbs ?? 0),
          aliq_ibs_uf: gnDef('#imp-nfce-aliq-ibs-uf', tc.aliq_ibs_uf ?? 0),
          aliq_efetiva_cbs: gnDef('#imp-nfce-efet-cbs', tc.aliq_efetiva_cbs ?? 0),
          aliq_efetiva_ibs_uf: gnDef('#imp-nfce-efet-ibs-uf', tc.aliq_efetiva_ibs_uf ?? 0),
          vlr_bc_cbs: gnDef('#imp-nfce-bc-cbs', tc.vlr_bc_cbs ?? 0),
          vlr_bc_ibs: gnDef('#imp-nfce-bc-cbs', tc.vlr_bc_ibs ?? 0),
          vlr_cbs: gnDef('#imp-nfce-vlr-cbs', tc.vlr_cbs ?? 0),
          vlr_ibs_uf: gnDef('#imp-nfce-vlr-ibs-uf', tc.vlr_ibs_uf ?? 0),
          vlr_ibs_tot: gnDef('#imp-nfce-vlr-ibs-tot', tc.vlr_ibs_tot ?? 0),
          diferimento_cbs: gnDef('#imp-nfce-dif-cbs', tc.diferimento_cbs ?? 0),
          diferimento_ibs_uf: gnDef('#imp-nfce-dif-ibs-uf', tc.diferimento_ibs_uf ?? 0),
          diferimento_ibs_mun: gnDef('#imp-nfce-dif-ibs-mun', tc.diferimento_ibs_mun ?? 0),
          _class_label: g('#imp-busca-class-nfce') || tc._class_label || '',
        },
      },
      conferido: $('#imp-conferido') ? !!$('#imp-conferido').checked : !!it?.conferido,
      observacao: g('#imp-obs') != null ? (g('#imp-obs') || '') : (it?.observacao || ''),
      etapas_ok: { ...etapasOkOf(it) },
      lote_aba_visitada: !!it?.lote_aba_visitada,
      match: (sys.id_identificador || sys.criar_novo) ? (it?.match || null) : null,
    };
  }

  async function persistRegraEFornec(it) {
    const sys = it?.sistema || {};
    const trib = sys.tributos || {};
    const idFornec = state.sessao?.fornecedor?.id_fornec;
    if (sys.id_identificador) {
      try {
        const cv = await api('/importacao/conversao-gestor', {
          method: 'POST',
          body: {
            id_identificador: sys.id_identificador,
            id_fornec: idFornec || null,
            uni_estoque: sys.uni_medida_saida || sys.uni_medida_cadastro || sys.uni_medida || 'UN',
            conversor: Number(sys.conversor ?? 1) || 1,
          },
        });
        if (cv && cv.ok && it.sistema) {
          if (Number(cv.conversor) > 0) it.sistema.conversor = Number(cv.conversor);
          it.sistema.conversor_origem = 'gestor';
        }
      } catch (_) { /* ignore */ }
    }
    if (!idFornec) return;

    const regraBody = {
      id_regra: sys.id_regra || undefined,
      id_fornec: idFornec,
      id_identificador: sys.id_identificador || null,
      cod_fornecedor: sys.cod_fornecedor || it.xml?.cProd || '',
      cfop_entrada: sys.cfop || '',
      cfop_saida: sys.cfop_saida || '',
      cfop_nf: sys.cfop_nf || '',
      cst_entrada: trib.cst_icms || sys.cst_icms || '',
      cst_saida: sys.cst_saida || '',
      cst_cfe: sys.cst_cfe || '',
      csosn_entrada: sys.csosn_entrada || trib.csosn || '',
      csosn_saida: sys.csosn_saida || '',
      csosn_cfe: sys.csosn_cfe || '',
      cst_pis_entrada: trib.cst_pis || '',
      cst_pis_saida: trib.cst_pis_saida || trib.cst_pis || '',
      cst_cofins_entrada: trib.cst_cofins || '',
      cst_cofins_saida: trib.cst_cofins_saida || trib.cst_cofins || '',
      pis: trib.p_pis || 0,
      cofins: trib.p_cofins || 0,
      id_cti: sys.id_cti || '',
      id_cti_cfe: sys.id_cti_cfe || '',
      id_class_trib: sys.trib_nfe?.id_class_trib ?? null,
      id_class_trib_nfce: sys.trib_nfce?.id_class_trib ?? null,
      aplicar_saida: sys.aplicar_saida || 'S',
    };

    try {
      const rg = await api('/importacao/regra-tributo', { method: 'POST', body: regraBody });
      if (rg.ok && rg.item?.id_regra && it.sistema) {
        it.sistema.id_regra = rg.item.id_regra;
      }
    } catch (_) { /* ignore */ }

    if (!sys.id_identificador) return;
    try {
      await api('/importacao/estoque-fornecedor', {
        method: 'POST',
        body: {
          id_identificador: sys.id_identificador,
          id_fornec: idFornec,
          cod_no_fornecedor: sys.cod_fornecedor || it.xml?.cProd || '',
          cst: trib.cst_icms || sys.cst_icms || '',
          csosn: trib.csosn || sys.csosn || '',
          cofins: trib.p_cofins || 0,
          cst_cofins: trib.cst_cofins || '',
          pis: trib.p_pis || 0,
          cst_pis: trib.cst_pis || '',
          aliq_icms: trib.p_icms || 0,
          uni_medida: sys.uni_medida || '',
          conversor: Number(sys.conversor ?? 1) || 1,
          cfop: sys.cfop || '',
          ipi: trib.p_ipi || null,
          cst_ipi: trib.cst_ipi || '49',
          cod_barras: sys.cod_barras || '',
        },
      });
    } catch (_) { /* ignore */ }
  }

  async function saveItem(opts = {}) {
    const it = itemAt(state.itemIndex);
    const s = state.sessao;
    if (!it || !s) return false;
    const patch = collectItemPatch();
    if (state.itemTab === 'lote') patch.conferido = true;
    const usaLote = String(patch.sistema?.trabalha_lote || '').toUpperCase() === 'S';
    patch.lote_aba_visitada = usaLote;
    if (usaLote) {
      const lote = (patch.sistema?.lotes || [])[0] || {};
      const num = String(lote.num_lote || '').trim();
      const qtd = Number(lote.qtd_entrada || 0);
      if (!num || !(qtd > 0)) {
        deps.showMsg?.('Trabalha com lote: informe o número do lote e a quantidade de entrada.');
        return false;
      }
    }
    const res = await api(`/importacao/sessoes/${s.id}/itens/${it.nItem}`, {
      method: 'PUT',
      body: patch,
    });
    if (!res.ok) {
      gravarRascunhoNota();
      deps.showMsg?.(res.error || 'Erro ao salvar item. A última alteração ficou guardada neste aparelho.');
      return false;
    }
    state.sessao = res.sessao;
    const saved = itemAt(state.itemIndex) || state.sessao.itens.find((x) => Number(x.nItem) === Number(it.nItem));
    if (saved) await persistRegraEFornec(saved);
    deps.showToast?.('Item salvo');
    if (opts.next && state.itemIndex < (state.sessao.itens.length - 1)) {
      openItem(state.itemIndex + 1);
    } else if (opts.prev && state.itemIndex > 0) {
      openItem(state.itemIndex - 1);
    } else if (opts.back) {
      renderSessao();
      showView('sessao');
      setTab('itens');
    } else if (opts.semRender) {
      // quem chamou decide a próxima tela
    } else {
      const idx = state.sessao.itens.findIndex((x) => Number(x.nItem) === Number(it.nItem));
      if (idx >= 0) state.itemIndex = idx;
      renderItemScreen();
    }
    return true;
  }

  async function finalizarConferenciaItens() {
    const voltarSessao = (tab) => {
      renderSessao();
      showView('sessao');
      setTab(tab);
    };
    const pendentes = (state.sessao?.itens || []).filter((x) => !itemVinculado(x) || !x.conferido);
    if (pendentes.length) {
      deps.showMsg?.(`Ainda falta conferir: item ${pendentes.map((x) => x.nItem).join(', ')}.`);
      voltarSessao('itens');
      return;
    }
    const ir = await askConfirm('Prosseguir pro financeiro?', { okLabel: 'Sim', cancelLabel: 'Não' });
    voltarSessao(ir ? 'financeiro' : 'itens');
  }

  function exigirProdutoVinculado(it) {
    if (itemVinculado(it)) return true;
    deps.showMsg?.('Localize o produto no estoque ou cadastre como novo antes de continuar.');
    return false;
  }

  function aplicarPatchLocal(it, patch) {
    if (!it || !patch?.sistema) return;
    it.sistema = { ...it.sistema, ...patch.sistema };
    if (patch.sistema.tributos) {
      it.sistema.tributos = { ...(it.sistema.tributos || {}), ...patch.sistema.tributos };
    }
    if (patch.sistema.trib_nfe) {
      it.sistema.trib_nfe = { ...(it.sistema.trib_nfe || {}), ...patch.sistema.trib_nfe };
    }
    if (patch.sistema.trib_nfce) {
      it.sistema.trib_nfce = { ...(it.sistema.trib_nfce || {}), ...patch.sistema.trib_nfce };
    }
    it.conferido = patch.conferido;
    it.observacao = patch.observacao;
    if (patch.etapas_ok) it.etapas_ok = { ...etapasOkOf(it), ...patch.etapas_ok };
    if (patch.match !== undefined) it.match = patch.match;
  }

  /** Grava o que já foi feito neste item, sem exigir as etapas seguintes. */
  async function persistirItemNoServidor(it) {
    const s = state.sessao;
    if (!it || !s || !itemVinculado(it)) return false;
    const nItem = it.nItem;
    const outros = (s.itens || []).filter((row) => Number(row.nItem) !== Number(nItem) && itemVinculado(row))
      .map((row) => ({
        nItem: row.nItem,
        sistema: row.sistema,
        match: row.match,
        etapas_ok: row.etapas_ok,
        conferido: row.conferido,
        observacao: row.observacao,
        lote_aba_visitada: row.lote_aba_visitada,
      }));
    const res = await api(`/importacao/sessoes/${s.id}/itens/${nItem}`, {
      method: 'PUT',
      body: {
        sistema: it.sistema,
        conferido: !!it.conferido,
        observacao: it.observacao || '',
        etapas_ok: { ...etapasOkOf(it) },
        match: it.match || null,
        lote_aba_visitada: !!it.lote_aba_visitada,
      },
    });
    if (!res.ok) {
      gravarRascunhoNota();
      deps.showMsg?.(res.error || 'Erro ao gravar o vínculo.');
      return false;
    }
    state.sessao = res.sessao;
    for (const prev of outros) {
      const row = (state.sessao.itens || []).find((x) => Number(x.nItem) === Number(prev.nItem));
      if (!row || itemVinculado(row)) continue;
      row.sistema = prev.sistema;
      row.match = prev.match;
      row.etapas_ok = prev.etapas_ok;
      row.conferido = prev.conferido;
      row.observacao = prev.observacao;
      row.lote_aba_visitada = prev.lote_aba_visitada;
    }
    return true;
  }

  async function persistirVinculosLocais() {
    const copias = (state.sessao?.itens || []).filter((it) => itemVinculado(it)).map((it) => ({
      nItem: it.nItem,
      sistema: JSON.parse(JSON.stringify(it.sistema || {})),
      conferido: !!it.conferido,
      observacao: it.observacao || '',
      etapas_ok: { ...etapasOkOf(it) },
      match: it.match ? JSON.parse(JSON.stringify(it.match)) : null,
      lote_aba_visitada: !!it.lote_aba_visitada,
    }));
    for (const c of copias) {
      const res = await api(`/importacao/sessoes/${state.sessao.id}/itens/${c.nItem}`, {
        method: 'PUT',
        body: {
          sistema: c.sistema,
          conferido: c.conferido,
          observacao: c.observacao,
          etapas_ok: c.etapas_ok,
          match: c.match,
          lote_aba_visitada: c.lote_aba_visitada,
        },
      });
      if (!res.ok) {
        deps.showMsg?.(res.error || `Não foi possível gravar o item ${c.nItem}.`);
        return false;
      }
      state.sessao = res.sessao;
    }
    return true;
  }

  async function setItemTab(tabId) {
    const it = itemAt(state.itemIndex);
    if (tabId !== 'vinculo' && !exigirProdutoVinculado(it)) return;
    if (!canOpenEtapa(tabId, it)) {
      deps.showToast?.('Confirme a etapa atual antes de avançar');
      return;
    }
    const patch = collectItemPatch();
    aplicarPatchLocal(it, patch);
    if (it && state.itemTab && state.itemTab !== tabId && itemVinculado(it)) {
      const atualIdx = ITEM_TABS_ETAPA.findIndex((t) => t.id === state.itemTab);
      const destIdx = ITEM_TABS_ETAPA.findIndex((t) => t.id === tabId);
      if (destIdx > atualIdx) it.etapas_ok = { ...etapasOkOf(it), [state.itemTab]: true };
      const gravou = await persistirItemNoServidor(it);
      if (gravou && (state.itemTab === 'vinculo' || state.itemTab === 'conversao')) await persistRegraEFornec(it);
    }
    if (state.itemTab !== tabId) state.rolarTopo = true;
    state.itemTab = tabId;
    renderItemScreen();
  }

  async function voltarParaListaItens() {
    const atual = itemAt(state.itemIndex);
    aplicarPatchLocal(atual, collectItemPatch());
    if (atual && state.itemTab && itemVinculado(atual)) {
      atual.etapas_ok = { ...etapasOkOf(atual), [state.itemTab]: true };
      const gravou = await persistirItemNoServidor(atual);
      if (gravou && (state.itemTab === 'vinculo' || state.itemTab === 'conversao')) await persistRegraEFornec(atual);
    }
    renderSessao();
    showView('sessao');
    setTab('itens');
  }

  async function verificarItem() {
    const it = itemAt(state.itemIndex);
    if (!it || !exigirProdutoVinculado(it)) return;
    aplicarPatchLocal(it, collectItemPatch());
    const ok = {};
    ITEM_TABS_ETAPA.forEach((t) => { ok[t.id] = true; });
    it.etapas_ok = ok;
    it.conferido = true;
    state.rolarTopo = true;
    const saved = await persistirItemNoServidor(it);
    if (!saved) return;
    if (state.itemTab === 'vinculo' || state.itemTab === 'conversao') await persistRegraEFornec(it);
    deps.showToast?.('Item verificado.');
    const total = state.sessao?.itens?.length || 0;
    if (state.itemIndex < total - 1) openItem(state.itemIndex + 1);
    else renderItemScreen();
  }

  function avancarEtapa() {
    const idx = ITEM_TABS_ETAPA.findIndex((t) => t.id === state.itemTab);
    if (idx < 0 || idx >= ITEM_TABS_ETAPA.length - 1) return;
    if (!exigirProdutoVinculado(itemAt(state.itemIndex))) return;
    if (conferirEtapasAtivo()) {
      confirmEtapaAtual();
      deps.showToast?.('Etapa confirmada');
    }
    state.rolarTopo = true;
    setItemTab(ITEM_TABS_ETAPA[idx + 1].id);
  }

  function voltarEtapa() {
    const idx = ITEM_TABS_ETAPA.findIndex((t) => t.id === state.itemTab);
    if (idx <= 0) return;
    const patch = collectItemPatch();
    const it = itemAt(state.itemIndex);
    if (it && patch.sistema) it.sistema = { ...it.sistema, ...patch.sistema };
    setItemTab(ITEM_TABS_ETAPA[idx - 1].id);
  }

  function wireCodeSearch({ buscaSel, listSel, valueSel, endpoint, codeKey = 'codigo', extraQuery, onSelect, labelPreferDesc = false }) {
    const valueEl = $(valueSel);
    const displayEl = $(`${valueSel}-disp`) || $(buscaSel);
    const box = $(listSel);
    if (!displayEl || !box) return;

    const closeList = () => { box.hidden = true; box.innerHTML = ''; };
    const openList = () => { box.hidden = false; };

    const pickCode = (it) => it[codeKey] ?? it.cfop ?? it.cest ?? it.id_cti ?? it.id_class_trib ?? it.codigo ?? '';
    const pickDesc = (it) => it.descricao || it.desc_class_trib || it.resumo || it.label || '';

    const renderList = async (term) => {
      openList();
      const qs = new URLSearchParams();
      if (term) qs.set('q', term);
      if (typeof extraQuery === 'function') {
        const extra = extraQuery() || {};
        Object.entries(extra).forEach(([k, v]) => { if (v != null && v !== '') qs.set(k, v); });
      }
      const res = await api(`${endpoint}?${qs.toString()}`);
      const list = res.itens || [];
      if (!list.length) {
        box.innerHTML = '<p class="hint">Nenhum resultado</p>';
        return;
      }
      box.innerHTML = list.map((it) => {
        const code = String(pickCode(it));
        const desc = String(pickDesc(it));
        const label = labelPreferDesc
          ? (desc ? `${desc}${code ? ` (${code})` : ''}` : code)
          : (desc ? `${code} — ${desc}` : code);
        return `
          <button type="button" class="imp-prod-opt" data-code="${esc(code)}" data-desc="${esc(desc)}" data-label="${esc(label)}"
            data-extra="${esc(JSON.stringify({
    percent_red_aliq_cbs: it.percent_red_aliq_cbs,
    percent_red_aliq_ibs: it.percent_red_aliq_ibs,
    cst_class_trib: it.cst_class_trib,
    id_class_trib: it.id_class_trib,
    ncm: it.ncm,
    cod_class_trib: it.cod_class_trib,
    cfop: it.cfop,
    csosn_padrao: it.csosn_padrao,
    descricao: it.descricao || it.desc_class_trib || '',
    conversor: it.conversor,
    unidade: it.unidade,
    gera_estoque: it.gera_estoque,
    gera_financeiro: it.gera_financeiro,
  }))}">
            <strong>${esc(labelPreferDesc ? (desc || code) : code)}</strong>
            <span>${esc(labelPreferDesc ? code : desc)}${it.conversor != null ? ` · conv. ${it.conversor}` : ''}</span>
          </button>`;
      }).join('');
      $$('.imp-prod-opt', box).forEach((btn) => {
        btn.addEventListener('click', () => {
          if (valueEl) valueEl.value = btn.dataset.code;
          displayEl.value = btn.dataset.label || btn.dataset.code;
          let extra = {};
          try { extra = JSON.parse(btn.dataset.extra || '{}'); } catch (_) { /* ignore */ }
          onSelect?.(btn.dataset.code, btn.dataset.desc, extra);
          closeList();
          displayEl.blur();
        });
      });
    };

    const runSearch = () => {
      clearTimeout(buscaCodeTimer);
      const term = String(displayEl.value || '').trim();
      buscaCodeTimer = setTimeout(() => renderList(term), 220);
    };

    displayEl.addEventListener('focus', () => {
      displayEl.select();
      runSearch();
    });
    displayEl.addEventListener('input', runSearch);
    displayEl.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' || e.key === 'Search') {
        e.preventDefault();
        clearTimeout(buscaCodeTimer);
        renderList(String(displayEl.value || '').trim()).then(() => {
          const first = box.querySelector('.imp-prod-opt');
          if (first && $$('.imp-prod-opt', box).length === 1) first.click();
          else displayEl.blur();
        });
      }
      if (e.key === 'Escape') closeList();
    });

    if (!wireCodeSearch._docBound) {
      wireCodeSearch._docBound = true;
      document.addEventListener('click', (e) => {
        document.querySelectorAll('[data-combo-root]').forEach((root) => {
          if (root.contains(e.target)) return;
          const list = root.querySelector('.imp-combo-list');
          if (list && !list.hidden) {
            list.hidden = true;
            list.innerHTML = '';
          }
        });
      });
    }
  }

  function cbsBaseFromScreen(sys = {}) {
    const venda = parseMoney($('#imp-venda')?.value);
    if (venda != null && venda > 0) return venda;
    if (Number(sys.prc_venda) > 0) return Number(sys.prc_venda);
    const typed = Number($('#imp-nfe-bc-cbs')?.value || 0);
    if (typed > 0) return typed;
    try {
      return Number(calcCustoNotaUnitario(sys, itemAt(state.itemIndex)?.xml || {}).totalItem || 0);
    } catch (_) {
      return 0;
    }
  }

  async function applyClassTribSelection(target, code, extra = {}) {
    const it = itemAt(state.itemIndex);
    const key = target === 'nfce' ? 'trib_nfce' : 'trib_nfe';
    let info = { ...extra };
    try {
      const res = await api(`/importacao/class-trib?id=${encodeURIComponent(code)}`);
      const c = (res.itens || [])[0];
      if (c) {
        info = {
          ...info,
          percent_red_aliq_cbs: c.percent_red_aliq_cbs ?? info.percent_red_aliq_cbs,
          percent_red_aliq_ibs: c.percent_red_aliq_ibs ?? info.percent_red_aliq_ibs,
          cst_class_trib: c.cst_class_trib || info.cst_class_trib,
          cod_class_trib: c.cod_class_trib || info.cod_class_trib,
          desc: c.desc_class_trib || info.desc || info.descricao,
        };
      }
    } catch (_) { /* usa extra da lista */ }
    extra = info;
    if (target === 'nfce') {
      if ($('#imp-nfce-red-cbs')) $('#imp-nfce-red-cbs').value = extra.percent_red_aliq_cbs ?? '';
      if ($('#imp-nfce-red-ibs')) $('#imp-nfce-red-ibs').value = extra.percent_red_aliq_ibs ?? '';
    } else {
      if ($('#imp-nfe-red-cbs')) $('#imp-nfe-red-cbs').value = extra.percent_red_aliq_cbs ?? '';
      if ($('#imp-nfe-red-ibs')) $('#imp-nfe-red-ibs').value = extra.percent_red_aliq_ibs ?? '';
      if ($('#imp-nfe-cst-class')) $('#imp-nfe-cst-class').value = extra.cst_class_trib || '';
    }
    if (!it?.sistema) return;
    const prev = it.sistema[key] || {};
    const next = {
      ...prev,
      id_class_trib: Number(code),
      _class_label: extra._class_label
        || (extra.cod_class_trib || extra.desc
          ? `${extra.cod_class_trib || code} — ${extra.desc || extra.descricao || ''}`.trim()
          : prev._class_label),
      _class_cod: extra.cod_class_trib || prev._class_cod || '',
      percent_red_aliq_cbs: Number(extra.percent_red_aliq_cbs || 0),
      percent_red_aliq_ibs: Number(extra.percent_red_aliq_ibs || 0),
      cst_class_trib: extra.cst_class_trib || prev.cst_class_trib || '',
      aliq_cbs: Number(prev.aliq_cbs) > 0 ? Number(prev.aliq_cbs) : (Number(extra.aliq_cbs) || 0.9),
      aliq_ibs_uf: Number(prev.aliq_ibs_uf) > 0 ? Number(prev.aliq_ibs_uf) : (Number(extra.aliq_ibs_uf) || 0.1),
      aliq_ibs_mun: Number(prev.aliq_ibs_mun != null ? prev.aliq_ibs_mun : (extra.aliq_ibs_mun || 0)),
      _class_hydrated: true,
    };
    Object.assign(next, calcCbsIbs(next, cbsBaseFromScreen(it.sistema)));
    if (target === 'nfe') syncCbsIbsFields(next, 'nfe');
    else syncCbsIbsFields(next, 'nfce');
    it.sistema[key] = next;
  }

  function syncCbsIbsFields(cbs, target = 'nfe') {
    if (!cbs) return;
    const set = (id, v) => { if ($(id)) $(id).value = v == null ? '' : String(v); };
    const pfx = target === 'nfce' ? 'imp-nfce' : 'imp-nfe';
    set(`#${pfx}-bc-cbs`, cbs.vlr_bc_cbs);
    set(`#${pfx}-aliq-cbs-pad`, cbs.aliq_cbs);
    set(`#${pfx}-aliq-ibs-uf`, cbs.aliq_ibs_uf);
    set(`#${pfx}-red-cbs`, cbs.percent_red_aliq_cbs);
    set(`#${pfx}-red-ibs`, cbs.percent_red_aliq_ibs);
    set(`#${pfx}-efet-cbs`, cbs.aliq_efetiva_cbs);
    set(`#${pfx}-efet-ibs-uf`, cbs.aliq_efetiva_ibs_uf);
    set(`#${pfx}-vlr-cbs`, cbs.vlr_cbs);
    set(`#${pfx}-vlr-ibs-uf`, cbs.vlr_ibs_uf);
    set(`#${pfx}-vlr-ibs-tot`, cbs.vlr_ibs_tot);
  }

  function recalcCbsIbsFromInputs() {
    const it = itemAt(state.itemIndex);
    if (!it?.sistema) return;
    const tn = {
      ...(it.sistema.trib_nfe || {}),
      id_class_trib: $('#imp-nfe-class')?.value || it.sistema.trib_nfe?.id_class_trib,
      percent_red_aliq_cbs: Number($('#imp-nfe-red-cbs')?.value || 0),
      percent_red_aliq_ibs: Number($('#imp-nfe-red-ibs')?.value || 0),
      aliq_cbs: Number($('#imp-nfe-aliq-cbs-pad')?.value || 0),
      aliq_ibs_uf: Number($('#imp-nfe-aliq-ibs-uf')?.value || 0),
    };
    const venda = parseMoney($('#imp-venda')?.value);
    const base = (venda != null && venda > 0) ? venda : Number($('#imp-nfe-bc-cbs')?.value || 0);
    if (venda != null && venda > 0 && $('#imp-nfe-bc-cbs')) $('#imp-nfe-bc-cbs').value = String(venda);
    const cbs = calcCbsIbs(tn, base);
    it.sistema.trib_nfe = { ...tn, ...cbs };
    syncCbsIbsFields(cbs, 'nfe');

    const tc = {
      ...(it.sistema.trib_nfce || {}),
      id_class_trib: $('#imp-nfce-class')?.value || it.sistema.trib_nfce?.id_class_trib,
      percent_red_aliq_cbs: Number($('#imp-nfce-red-cbs')?.value || it.sistema.trib_nfce?.percent_red_aliq_cbs || 0),
      percent_red_aliq_ibs: Number($('#imp-nfce-red-ibs')?.value || it.sistema.trib_nfce?.percent_red_aliq_ibs || 0),
      aliq_cbs: Number($('#imp-nfce-aliq-cbs-pad')?.value || it.sistema.trib_nfce?.aliq_cbs || 0),
      aliq_ibs_uf: Number($('#imp-nfce-aliq-ibs-uf')?.value || it.sistema.trib_nfce?.aliq_ibs_uf || 0),
    };
    const nfceBase = (venda != null && venda > 0)
      ? venda
      : Number($('#imp-nfce-bc-cbs')?.value || base || 0);
    if (venda != null && venda > 0 && $('#imp-nfce-bc-cbs')) $('#imp-nfce-bc-cbs').value = String(venda);
    const nfce = calcCbsIbs(tc, nfceBase);
    it.sistema.trib_nfce = { ...tc, ...nfce };
    syncCbsIbsFields(nfce, 'nfce');
  }

  function applySimplesPisCofinsFromCst() {
    if (!state.emitenteSimples) return;
    const cst = String($('#imp-cst-pis-saida')?.value || '').replace(/\D/g, '').padStart(2, '0').slice(-2);
    if (cst === '01' || cst === '05') {
      if ($('#imp-ppis-saida')) $('#imp-ppis-saida').value = '0.65';
      if ($('#imp-pcof-saida')) $('#imp-pcof-saida').value = '3';
    }
  }

  function bindItemEvents(it) {
    $('#imp-item-voltar')?.addEventListener('click', () => voltarParaListaItens());
    $('#imp-voltar-itens')?.addEventListener('click', () => voltarParaListaItens());
    $('#imp-item-prev')?.addEventListener('click', () => {
      if (state.itemIndex <= 0) return;
      saveItem({ prev: true });
    });
    $('#imp-item-next')?.addEventListener('click', () => {
      if (state.itemIndex >= (state.sessao?.itens?.length || 0) - 1) return;
      saveItem({ next: true });
    });
    $$('.imp-step').forEach((btn) => {
      btn.addEventListener('click', () => setItemTab(btn.dataset.itemTab));
    });
    $('#imp-novo-grupo')?.addEventListener('click', async () => {
      const nome = await askPrompt('Nome do novo grupo:');
      if (!nome || !String(nome).trim()) return;
      const res = await api('/grupos', { method: 'POST', body: { descricao: String(nome).trim() } });
      if (!res.ok) {
        deps.showMsg?.(res.error || 'Erro ao criar grupo');
        return;
      }
      if (!res.grupo) return;
      const idNovo = Number(res.grupo.id_grupo);
      if (!(state.grupos || []).some((g) => Number(g.id_grupo) === idNovo)) {
        state.grupos = [...(state.grupos || []), res.grupo]
          .sort((a, b) => String(a.descricao).localeCompare(String(b.descricao), 'pt-BR'));
      }
      const sel = $('#imp-grupo');
      if (sel) {
        let opt = [...sel.options].find((o) => Number(o.value) === idNovo);
        if (!opt) {
          opt = document.createElement('option');
          opt.value = String(idNovo);
          opt.textContent = res.grupo.descricao;
          sel.appendChild(opt);
        }
        sel.value = String(idNovo);
      }
      if (it.sistema) it.sistema.id_grupo = idNovo;
      deps.showToast?.(res.grupo.existente ? 'Esse grupo já existia e foi selecionado' : 'Grupo cadastrado');
    });
    $('#imp-salvar-ficha')?.addEventListener('click', async () => {
      const ok = await saveItem({ semRender: true });
      if (!ok) return;
      state.itemTab = 'vinculo';
      renderItemScreen();
      deps.showToast?.('Ficha salva. Confirme o vínculo para prosseguir.');
    });
    $('#imp-verificar-item')?.addEventListener('click', () => verificarItem());
    $('#imp-proxima-etapa')?.addEventListener('click', () => avancarEtapa());
    $('#imp-etapa-anterior')?.addEventListener('click', () => voltarEtapa());
    $('#imp-etapa-cancelar')?.addEventListener('click', () => {
      const idx = ITEM_TABS_ETAPA.findIndex((t) => t.id === state.itemTab);
      if (idx <= 0) {
        showView('sessao');
        renderSessao();
        setTab('itens');
        return;
      }
      voltarEtapa();
    });
    $('#imp-usar-custo-nota')?.addEventListener('click', () => {
      const cur = itemAt(state.itemIndex);
      if (!cur) return;
      const info = calcCustoNotaUnitario(cur.sistema || {}, cur.xml || {});
      if ($('#imp-custo-ficha')) $('#imp-custo-ficha').value = String(info.custoEstoque);
      syncVendaPorMargem();
      deps.showToast?.('Custo da nota aplicado');
    });

    $('#imp-salvar-item')?.addEventListener('click', () => {
      if (conferirEtapasAtivo()) confirmEtapaAtual();
      saveItem();
    });
    $('#imp-salvar-proximo')?.addEventListener('click', async () => {
      if (!exigirProdutoVinculado(itemAt(state.itemIndex))) return;
      if (conferirEtapasAtivo()) confirmEtapaAtual();
      state.rolarTopo = true;
      const next = state.itemIndex < (state.sessao?.itens?.length || 0) - 1;
      if (next) {
        await saveItem({ next: true });
        return;
      }
      if (!(await saveItem({ semRender: true }))) return;
      await finalizarConferenciaItens();
    });
    const eanInp = $('#imp-ean');
    if (eanInp) {
      eanInp.dataset.anterior = eanInp.value;
      eanInp.addEventListener('change', () => conferirEanProdutoNovo(eanInp, eanInp.dataset.anterior));
    }
    $$('.imp-sugestao-opt').forEach((btn) => {
      btn.addEventListener('click', () => {
        applyVinculo({
          id_identificador: Number(btn.dataset.id),
          id_estoque: btn.dataset.estoque !== '' ? Number(btn.dataset.estoque) : null,
          descricao: btn.dataset.desc,
          cod_barras: btn.dataset.ean,
          uni_medida_saida: btn.dataset.uni || undefined,
          prc_custo: btn.dataset.custo !== '' ? Number(btn.dataset.custo) : undefined,
          prc_venda: btn.dataset.venda !== '' ? Number(btn.dataset.venda) : undefined,
          criar_novo: false,
        });
      });
    });
    ['#imp-custo-ficha', '#imp-venda'].forEach((sel) => {
      $(sel)?.addEventListener('blur', (e) => {
        const n = parseMoney(e.target.value);
        if (n != null) e.target.value = moneyInput(n);
        if (sel === '#imp-custo-ficha') syncVendaPorMargem();
        if (sel === '#imp-venda') recalcCbsIbsFromInputs();
      });
    });
    $('#imp-criar-novo')?.addEventListener('click', () => startCriarNovoProduto(it));
    $('#imp-limpar-vinc')?.addEventListener('click', async () => {
      const item = itemAt(state.itemIndex);
      if (!item) return;
      const idIdent = item.sistema?.id_identificador;
      const idFornec = state.sessao?.fornecedor?.id_fornec;
      if (idIdent && idFornec) {
        try {
          await api('/importacao/estoque-fornecedor', {
            method: 'POST',
            body: {
              id_identificador: idIdent,
              id_fornec: idFornec,
              inativar: true,
            },
          });
        } catch (_) { /* ignore */ }
      }
      item.match = null;
      item.sistema.id_identificador = null;
      item.sistema.id_estoque = null;
      item.sistema.descricao = '';
      item.sistema.cod_barras = '';
      item.sistema.criar_novo = false;
      item.sistema.desvinculado = true;
      item.sistema.id_regra = null;
      state.buscaProduto = item.xml?.xProd || '';
      await saveItem();
    });
    const syncClearBuscaProd = () => {
      const clearBtn = $('#imp-limpar-busca-prod');
      if (clearBtn) clearBtn.hidden = !String($('#imp-busca-prod')?.value || '').trim();
    };
    syncClearBuscaProd();
    $('#imp-limpar-busca-prod')?.addEventListener('click', () => {
      state.buscaProduto = '';
      const inp = $('#imp-busca-prod');
      if (inp) inp.value = '';
      syncClearBuscaProd();
      loadProdutosBusca('');
      inp?.focus();
    });
    $('#imp-btn-scan-prod')?.addEventListener('click', () => {
      deps.startScanner?.('importacao-prod');
    });
    $('#imp-btn-scan-ean')?.addEventListener('click', () => {
      deps.startScanner?.('importacao-ean');
    });
    $('#imp-nfe-bc-cbs')?.addEventListener('input', recalcCbsIbsFromInputs);
    $('#imp-nfe-aliq-cbs-pad')?.addEventListener('input', recalcCbsIbsFromInputs);
    $('#imp-nfe-aliq-ibs-uf')?.addEventListener('input', recalcCbsIbsFromInputs);
    $('#imp-nfce-bc-cbs')?.addEventListener('input', recalcCbsIbsFromInputs);
    $('#imp-nfce-aliq-cbs-pad')?.addEventListener('input', recalcCbsIbsFromInputs);
    $('#imp-nfce-aliq-ibs-uf')?.addEventListener('input', recalcCbsIbsFromInputs);
    $('#imp-trabalha-lote')?.addEventListener('change', (e) => {
      const block = $('#imp-lote-block');
      if (block) block.classList.toggle('is-off', !e.target.checked);
      const cur = itemAt(state.itemIndex);
      if (cur?.sistema) cur.sistema.trabalha_lote = e.target.checked ? 'S' : 'N';
    });
    $('#imp-cst-pis-saida-disp')?.addEventListener('change', applySimplesPisCofinsFromCst);
    $('#imp-cst-pis-saida')?.addEventListener('change', applySimplesPisCofinsFromCst);
    applySimplesPisCofinsFromCst();
    $('#imp-busca-prod')?.addEventListener('input', (e) => {
      state.buscaProduto = e.target.value;
      syncClearBuscaProd();
      clearTimeout(buscaProdTimer);
      buscaProdTimer = setTimeout(() => loadProdutosBusca(state.buscaProduto), 280);
    });
    $('#imp-busca-prod')?.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' || e.key === 'Search') {
        e.preventDefault();
        clearTimeout(buscaProdTimer);
        loadProdutosBusca(e.target.value);
        e.target.blur();
      }
    });
    $('#imp-busca-prod')?.addEventListener('search', (e) => {
      e.preventDefault();
      clearTimeout(buscaProdTimer);
      loadProdutosBusca(e.target.value);
      e.target.blur();
    });
    $('#imp-ncm')?.addEventListener('change', () => {
      const disp = $('#imp-cest-disp');
      if (disp) {
        disp.dispatchEvent(new Event('focus'));
      }
    });
    $('#imp-conversor')?.addEventListener('input', () => {
      const it = itemAt(state.itemIndex);
      if (it?.sistema) it.sistema.conversor_manual = true;
      syncQtdConvertida();
    });
    $('#imp-pacote')?.addEventListener('change', (e) => {
      const it = itemAt(state.itemIndex);
      const ligado = e.target.checked;
      const fator = $('#imp-conversor');
      if (it?.sistema) {
        it.sistema.conversor_manual = true;
        if (ligado) it.sistema.conversor_sem_pacote = Number(fator?.value || 1) || 1;
        else if (fator) fator.value = String(it.sistema.conversor_sem_pacote || 1);
      }
      const wrapFator = $('#imp-conv-fator-wrap');
      const wrapPacote = $('#imp-pacote-wrap');
      if (wrapFator) wrapFator.hidden = ligado;
      if (wrapPacote) wrapPacote.hidden = !ligado;
      syncQtdConvertida();
      if (ligado) $('#imp-qtd-pacotes')?.focus();
    });
    $('#imp-qtd-pacotes')?.addEventListener('input', () => {
      const it = itemAt(state.itemIndex);
      if (it?.sistema) it.sistema.conversor_manual = true;
      syncQtdConvertida();
    });
    $('#imp-qtd')?.addEventListener('input', () => {
      const it = itemAt(state.itemIndex);
      const qtdXml = Number($('#imp-qtd-xml')?.value || it?.sistema?.qtd_xml || it?.xml?.qCom || 0);
      const qtd = Number($('#imp-qtd')?.value || 0);
      if (qtdXml > 0 && qtd > 0) {
        const conv = Number((qtd / qtdXml).toFixed(6)) || 1;
        if ($('#imp-conversor')) $('#imp-conversor').value = String(conv);
        if (it?.sistema) {
          it.sistema.conversor_manual = true;
          it.sistema.conversor = conv;
          it.sistema.qtd = qtd;
          it.sistema.uni_medida = 'UN';
        }
        const sel = $('#imp-uni');
        if (sel) {
          sel.value = 'UN';
          const disp = $('#imp-uni-disp');
          if (disp) disp.value = 'UN';
        }
      }
      syncQtdConvertida({ fromQtdField: true });
    });
    $('#imp-uni')?.addEventListener('change', () => {
      syncQtdConvertida();
    });
    $('#imp-margem')?.addEventListener('input', syncVendaPorMargem);
    $('#imp-custo-ficha')?.addEventListener('input', syncVendaPorMargem);
    $('#imp-aplicar-saida')?.addEventListener('change', (e) => {
      const block = $('#imp-saida-block');
      if (block) block.classList.toggle('is-off', !e.target.checked);
    });
    $('#imp-cad-unidade')?.addEventListener('click', async () => {
      const unidade = await askPrompt('Unidade (ex.: CX):');
      if (!unidade) return;
      const descricao = (await askPrompt('Descrição da unidade:', { defaultValue: unidade })) || unidade;
      const conversorStr = await askPrompt('Conversor (padrão 1):', { defaultValue: '1' });
      const conversor = Number(conversorStr || 1) || 1;
      const res = await api('/importacao/unidades', {
        method: 'POST',
        body: { unidade, descricao, conversor },
      });
      if (!res.ok) {
        deps.showMsg?.(res.error || 'Erro ao cadastrar unidade');
        return;
      }
      state.unidades = [];
      await ensureUnidades();
      const item = itemAt(state.itemIndex);
      if (item?.sistema) {
        item.sistema.uni_medida = res.item?.unidade || unidade.toUpperCase();
        item.sistema.conversor = res.item?.conversor ?? conversor;
        item.sistema.conversor_manual = false;
        const qtdXml = Number(item.sistema.qtd_xml ?? item.xml?.qCom ?? 0);
        item.sistema.qtd = qtdPacotes(item.sistema) || Number((qtdXml * Number(item.sistema.conversor || 1)).toFixed(6));
        const custoInfo = calcCustoNotaUnitario(item.sistema, item.xml || {});
        if (custoInfo.custoEstoque > 0) item.sistema.prc_custo = custoInfo.custoEstoque;
      }
      deps.showToast?.('Unidade cadastrada');
      renderItemScreen();
    });
    $('#imp-busca-anp')?.addEventListener('input', (e) => {
      clearTimeout(buscaAnpTimer);
      buscaAnpTimer = setTimeout(() => loadAnpBusca(e.target.value), 280);
    });
    $('#imp-busca-anp')?.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' || e.key === 'Search') {
        e.preventDefault();
        loadAnpBusca(e.target.value);
        e.target.blur();
      }
    });

    const wireFiscal = (valueSel, listSel, endpoint, codeKey, extra = {}) => {
      wireCodeSearch({
        valueSel,
        listSel,
        endpoint,
        codeKey,
        ...extra,
      });
    };

    wireFiscal('#imp-cfop', '#imp-cfop-list', '/importacao/cfop', 'cfop', {
      onSelect: async (code) => {
        try {
          const params = await api('/importacao/params/cfop');
          const row = (params.itens || []).find((r) => String(r.cfop_conv || '') === String(code || ''));
          if (row) {
            if ($('#imp-gera-estoque')) $('#imp-gera-estoque').checked = row.gera_estoque !== 'N';
            if ($('#imp-gera-financeiro')) $('#imp-gera-financeiro').checked = row.gera_financeiro !== 'N';
          }
        } catch { /* ignore */ }
      },
    });
    wireFiscal('#imp-cfop-saida', '#imp-cfop-saida-list', '/importacao/cfop', 'cfop');
    wireFiscal('#imp-cfop-nf', '#imp-cfop-nf-list', '/importacao/cfop', 'cfop');
    wireFiscal('#imp-cti', '#imp-cti-list', '/importacao/taxa-uf', 'id_cti', {
      labelPreferDesc: true,
      onSelect: (code, desc) => {
        const it = itemAt(state.itemIndex);
        if (it?.sistema) it.sistema._cti_label = desc || code;
      },
    });
    wireFiscal('#imp-cti-cfe', '#imp-cti-cfe-list', '/importacao/taxa-uf', 'id_cti', {
      labelPreferDesc: true,
      onSelect: (code, desc) => {
        const it = itemAt(state.itemIndex);
        if (it?.sistema) it.sistema._cti_cfe_label = desc || code;
      },
    });
    wireFiscal('#imp-cst-pis', '#imp-cst-pis-list', '/importacao/cst-pis', 'codigo');
    wireFiscal('#imp-cst-cof', '#imp-cst-cof-list', '/importacao/cst-cofins', 'codigo');
    wireFiscal('#imp-cst-ipi', '#imp-cst-ipi-list', '/importacao/cst-ipi', 'codigo');
    wireFiscal('#imp-cst-pis-saida', '#imp-cst-pis-saida-list', '/importacao/cst-pis', 'codigo', {
      onSelect: () => applySimplesPisCofinsFromCst(),
    });
    wireFiscal('#imp-cst-cof-saida', '#imp-cst-cof-saida-list', '/importacao/cst-cofins', 'codigo');
    wireFiscal('#imp-cst-saida', '#imp-cst-saida-list', '/importacao/cst-icms', 'codigo');
    wireFiscal('#imp-cst-cfe', '#imp-cst-cfe-list', '/importacao/cst-icms', 'codigo');
    wireFiscal('#imp-uni-ficha', '#imp-uni-ficha-list', '/importacao/unidades', 'unidade');
    wireFiscal('#imp-uni', '#imp-uni-list', '/importacao/unidades', 'unidade', {
      onSelect: (code, desc, extra = {}) => {
        const it = itemAt(state.itemIndex);
        if (it?.sistema) {
          it.sistema.uni_medida = code;
          it.sistema.conversor_manual = false;
        }
        if (extra.conversor != null && $('#imp-conversor')) {
          $('#imp-conversor').value = extra.conversor;
        }
        syncQtdConvertida();
      },
    });
    wireFiscal('#imp-csosn-saida', '#imp-csosn-saida-list', '/importacao/csosn', 'codigo');
    wireFiscal('#imp-csosn-cfe', '#imp-csosn-cfe-list', '/importacao/csosn', 'codigo');
    wireFiscal('#imp-csosn-trib', '#imp-csosn-trib-list', '/importacao/csosn', 'codigo');
    wireFiscal('#imp-csosn-entrada', '#imp-csosn-entrada-list', '/importacao/csosn', 'codigo');

    wireCodeSearch({
      valueSel: '#imp-cest',
      listSel: '#imp-cest-list',
      endpoint: '/importacao/cest',
      codeKey: 'cest',
      extraQuery: () => ({
        ncm: String($('#imp-ncm')?.value || itemAt(state.itemIndex)?.sistema?.ncm
          || itemAt(state.itemIndex)?.xml?.NCM || '').replace(/\D/g, ''),
      }),
    });

    const onClassPick = (target) => (code, desc, extra = {}) => {
      applyClassTribSelection(target, code, {
        ...extra,
        desc,
        _class_label: desc
          ? `${extra.cod_class_trib || code} — ${desc}`
          : (extra.cod_class_trib || String(code)),
      });
    };

    wireCodeSearch({
      valueSel: '#imp-nfe-class',
      listSel: '#imp-class-nfe-list',
      buscaSel: '#imp-busca-class-nfe',
      endpoint: '/importacao/class-trib',
      codeKey: 'id_class_trib',
      onSelect: onClassPick('nfe'),
    });
    wireCodeSearch({
      valueSel: '#imp-nfce-class',
      listSel: '#imp-class-nfce-list',
      buscaSel: '#imp-busca-class-nfce',
      endpoint: '/importacao/class-trib',
      codeKey: 'id_class_trib',
      onSelect: onClassPick('nfce'),
    });
  }

  /* ── CONSULTAR / MANUAL ─────────────────────────────────────────────────── */

  function voltarListaNotas() {
    state.chaveConsulta = '';
    state.xmlTextPendente = null;
    showView('inicio');
    loadHome();
  }

  async function confirmarCiencia() {
    const c1 = await askConfirm('Confirmo ter realizado essa compra. Confirma ter efetuado essa compra?', { okLabel: 'Sim', cancelLabel: 'Não' });
    if (!c1) return false;
    const c2 = await askConfirm('Confirma o envio da manifestação de Ciência da operação dessa nota?', { okLabel: 'Sim', cancelLabel: 'Não' });
    if (!c2) {
      voltarListaNotas();
      return false;
    }
    const c3 = await askConfirm('Essa ação não pode ser desfeita, confirma?', { okLabel: 'Sim', cancelLabel: 'Não' });
    if (!c3) {
      voltarListaNotas();
      return false;
    }
    return true;
  }

  async function consultarChave(opts = {}) {
    const chave = String($('#imp-chave')?.value || '').replace(/\D/g, '');
    if (chave.length !== 44) {
      deps.showMsg?.('Informe a chave de acesso com 44 dígitos.');
      return;
    }
    const btn = $('#imp-btn-consultar');
    if (btn) btn.disabled = true;
    let xmlText = state.xmlTextPendente || null;
    const fileInput = $('#imp-xml-file');
    if (!xmlText && fileInput?.files?.[0]) {
      xmlText = await fileInput.files[0].text();
    }
    let res = await api('/importacao/sessoes', {
      method: 'POST',
      body: {
        chave,
        xmlText,
        allowDemo: !!opts.allowDemo,
      },
    });
    if (!res.ok && res.code === 'SEM_XML_COMPLETO') {
      if (btn) btn.disabled = false;
      const seguir = await confirmarCiencia();
      if (!seguir) return;
      if (btn) {
        btn.disabled = true;
        btn.textContent = 'Registrando ciência…';
      }
      res = await api('/importacao/sessoes', {
        method: 'POST',
        body: {
          chave,
          xmlText,
          allowDemo: !!opts.allowDemo,
          ciencia: true,
        },
      });
      if (btn) btn.textContent = 'Buscar na SEFAZ';
    }
    if (btn) btn.disabled = false;
    if (!res.ok) {
      deps.showMsg?.(res.error || 'Não foi possível consultar a NF-e');
      return;
    }
    state.xmlTextPendente = null;
    state.sessao = res.sessao;
    state.itemIndex = 0;
    state.tab = 'dados';
    renderSessao();
    setTab('dados');
    showView('sessao');
    const qtd = res.sessao?.itens?.length || 0;
    const nNf = res.sessao?.xml?.ide?.nNF || '';
    if (res.aviso) {
      deps.showMsg?.(res.aviso);
    } else if (res.fonte === 'sefaz') {
      deps.showToast?.(`NF ${nNf} consultada na SEFAZ (${qtd} itens)`);
    } else if (res.fonte === 'xml') {
      deps.showToast?.(`NF ${nNf} carregada do XML (${qtd} itens)`);
      if (res.sefazErro) {
        deps.showMsg?.(`XML local usado. SEFAZ: ${res.sefazErro}`);
      }
    } else {
      deps.showMsg?.(
        `Demonstração com dados simulados (NF ${nNf}, ${qtd} itens). Para dados reais, configure o certificado ou anexe o XML.`
      );
    }
  }

  async function criarManual() {
    const res = await api('/importacao/sessoes/manual', { method: 'POST', body: {} });
    if (!res.ok) {
      deps.showMsg?.(res.error || 'Erro ao criar lançamento manual');
      return;
    }
    state.sessao = res.sessao;
    state.itemIndex = 0;
    state.tab = 'itens';
    renderSessao();
    setTab('itens');
    showView('sessao');
    deps.showToast?.('Lançamento manual criado');
  }

  async function addItemManual() {
    const s = state.sessao;
    if (!s?.manual) return;
    const res = await api(`/importacao/sessoes/${s.id}/itens`, { method: 'POST', body: {} });
    if (!res.ok) {
      deps.showMsg?.(res.error || 'Erro ao adicionar item');
      return;
    }
    state.sessao = res.sessao;
    const idx = (state.sessao.itens?.length || 1) - 1;
    openItem(idx);
  }

  /** Notas emitidas para a loja (mesma lista do "Consultar compras"), só as que faltam lançar. */
  async function carregarNotasSefaz() {
    const panel = $('#imp-sefaz-panel');
    const box = $('#imp-sefaz-lista');
    const st = $('#imp-sefaz-status');
    if (!panel || !box) return;
    let res;
    try {
      res = await api('/compras');
    } catch {
      res = null;
    }
    if (!res?.ok) {
      panel.hidden = true;
      return;
    }
    panel.hidden = false;
    const pend = (res.notas || []).filter((n) => n.status === 'Pendente');
    if (st) st.textContent = res.certificadoOk ? `${pend.length} ${pend.length === 1 ? 'nota para lançar' : 'notas para lançar'}` : '';
    if (!res.certificadoOk) {
      box.innerHTML = '<div class="imp-aviso info"><strong>Notas emitidas contra a loja.</strong> Com o certificado digital configurado, o Gestor consulta na SEFAZ as notas emitidas para o seu CNPJ e mostra aqui para importar com um clique.</div>';
      return;
    }
    if (!pend.length) {
      box.innerHTML = '<p class="empty">Nenhuma nota da SEFAZ esperando lançamento.</p>';
      return;
    }
    box.innerHTML = `
      <div class="imp-sefaz-cab" aria-hidden="true"><span>Emissão</span><span>Fornecedor</span><span>Nota</span><span class="num">Valor</span><span></span></div>
      ${pend.slice(0, 30).map((n) => `
        <div class="imp-sefaz-linha">
          <span>${esc(fmtDateBr(n.dhEmi))}</span>
          <span class="imp-nl-forn">${esc(n.emitente || '—')}</span>
          <span>${esc(n.nNF || '—')} · ${esc(n.serie || '—')}</span>
          <span class="num">${money(n.vNF)}</span>
          <span class="imp-sefaz-acao"><button type="button" class="btn small primary" data-chave="${esc(n.chave)}">Importar</button></span>
        </div>`).join('')}`;
    $$('button[data-chave]', box).forEach((b) => b.addEventListener('click', async () => {
      const inp = $('#imp-chave');
      if (inp) inp.value = b.dataset.chave;
      syncChaveCount();
      b.disabled = true;
      b.textContent = 'Importando…';
      try {
        await consultarChave();
      } finally {
        b.disabled = false;
        b.textContent = 'Importar';
      }
    }));
  }

  /* ── PARÂMETROS ─────────────────────────────────────────────────────────── */

  async function loadParamsView(opts = {}) {
    await ensureUnidades();
    const res = await api('/importacao/params/cfop');
    const paraConfig = opts.destino === 'config';
    const host = paraConfig ? $('#cfg-tributos-host') : $('#imp-params-host');
    if (!host) return;
    state.paramsNaConfig = paraConfig;
    const itens = res.itens || [];
    const saida = res.saida || {};
    const sugerida = !saida.id_natope_padrao ? (res.natureza_sugerida || null) : null;
    const natDesc = saida.nat_padrao_descricao || sugerida?.descricao || '';
    const natCfop = saida.nat_padrao_cfop || sugerida?.cfop || '';
    const natId = saida.id_natope_padrao || sugerida?.id_natope || '';
    const conversoes = res.conversoes || [];
    host.innerHTML = `
      <section class="imp-section">
        <header class="imp-section-head"><h4>Parâmetros da nota de entrada</h4></header>
        <p class="hint">O 1º dígito do CFOP de entrada é ajustado automaticamente pela UF do fornecedor × UF do emitente (1=mesmo estado, 2=interestadual). CST permanece o da nota.</p>
        <div class="imp-field">
          <span>Natureza padrão de entrada</span>
          <div class="imp-nat-busca">
            <input type="hidden" id="imp-params-nat-id" value="${esc(natId)}" />
            <input id="imp-params-nat-busca" class="imp-combo-input" type="search" autocomplete="off" placeholder="Pesquisar por descrição ou CFOP…" data-descricao="${esc(natDesc)}" data-cfop="${esc(natCfop)}" value="${esc(natDesc ? `${natDesc}${natCfop ? ` · CFOP ${natCfop}` : ''}` : '')}" />
            <div id="imp-params-nat-list" class="imp-combo-list" hidden></div>
          </div>
          <p class="hint">Todas as notas abrem com esta natureza. Se você trocar na nota, a gravação usa a que foi alterada.</p>
        </div>
        <h5 class="imp-sub">Conversão por linha (entrada → saída NF-e / CF-e)</h5>
        <p class="hint">Colunas Estoque e Financeiro definem se aquele CFOP de entrada movimenta saldo ou entra no contas a pagar. Uso/consumo e imobilizado normalmente ficam sem estoque.</p>
        <div class="imp-params-scroll">
        <table class="imp-params-table" id="imp-params-table">
          <thead>
            <tr>
              <th>CFOP origem</th>
              <th>CFOP entrada</th>
              <th>CSOSN entr.</th>
              <th>Estoque</th>
              <th>Financeiro</th>
              <th>CFOP saí. NF-e</th>
              <th>CSOSN NF-e</th>
              <th>CST NF-e</th>
              <th>Taxa ICMS</th>
              <th>CFOP saí. CF-e</th>
              <th>CSOSN CF-e</th>
              <th>CST CF-e</th>
              <th>Taxa CFE</th>
              <th></th>
            </tr>
          </thead>
          <tbody>
            ${itens.map((r, i) => paramsRowHtml(r, i)).join('') || paramsRowHtml({}, 0)}
          </tbody>
        </table>
        </div>
        <div class="imp-vinc-btns" style="margin-top:.65rem">
          <button type="button" class="btn small outline" id="imp-params-add">Adicionar linha</button>
        </div>
        <div class="imp-check-list">
          <label class="imp-check">
            <input type="checkbox" id="imp-params-cclass-novos" ${ynChecked(saida.cclass_trib_novos === 'S') ? 'checked' : ''} />
            <span>Definir o cClassTrib 000001 em todos os itens novos</span>
          </label>
        </div>
        <div class="imp-vinc-btns">
          <button type="button" class="btn small" id="imp-params-cclass-existentes">Atribuir 000001 nos itens existentes</button>
        </div>
        <p class="hint">O botão lê TB_CLASS_TRIB e grava essa classificação na NF-e e na NFC-e dos produtos já cadastrados. Lojas que só usam o 000001 podem marcar o parâmetro. Ele começa desmarcado.</p>
      </section>
      <section class="imp-section" id="imp-params-saida-sec">
        <header class="imp-section-head"><h4>Dados de saída (padrão / fallback)</h4></header>
        <p class="hint">Usado quando a linha de conversão não tiver saída preenchida.</p>
        <div class="imp-fields">
          ${field('CFOP saída padrão', 'imp-params-cfop-saida', saida.cfop_saida || '', { third: true })}
          ${field('CSOSN saída padrão', 'imp-params-csosn-saida', saida.csosn_saida || '', { third: true })}
        </div>
        <div class="imp-check-list">
          <label class="imp-check">
            <input type="checkbox" id="imp-params-aplicar-saida" ${ynChecked(saida.aplicar_saida !== undefined ? saida.aplicar_saida : 'S') ? 'checked' : ''} />
            <span>Aplicar saída padrão</span>
          </label>
          <label class="imp-check">
            <input type="checkbox" id="imp-params-obrigar-fin" ${ynChecked(saida.obrigar_financeiro !== 'N') ? 'checked' : ''} />
            <span>Obrigar conferência da aba Financeiro antes de gravar</span>
          </label>
          <label class="imp-check">
            <input type="checkbox" id="imp-params-zerar-neg" ${ynChecked(saida.zerar_negativo === 'S') ? 'checked' : ''} />
            <span>Se o estoque estiver negativo na entrada, zerar e lançar a qtd da nota</span>
          </label>
          <label class="imp-check">
            <input type="checkbox" id="imp-params-conferir-etapas" ${ynChecked(saida.conferir_etapas === 'S') ? 'checked' : ''} />
            <span>Conferir etapa a etapa no item (só avança ao confirmar cada aba)</span>
          </label>
          <label class="imp-check">
            <input type="checkbox" id="imp-params-ajustar-precos" ${ynChecked(saida.ajustar_precos_venda === 'S') ? 'checked' : ''} />
            <span>Ajustar preços de venda ao finalizar nota de compra?</span>
          </label>
        </div>
        <p class="hint">Com esta opção marcada, ao gravar a nota abre a tela de reajuste. O relatório da entrada vem depois dessa tela.</p>
      </section>
      <section class="imp-section" id="imp-params-conv-sec">
        <header class="imp-section-head"><h4>Conversões de unidade (último vínculo)</h4></header>
        <p class="hint">Unidade de estoque vem de TB_UNI_MEDIDA (com conversor). Ao escolher a unidade, o conversor é preenchido; digite o conversor manualmente se precisar ajustar. Pode cadastrar unidade na hora.</p>
        <div class="imp-params-scroll">
        <table class="imp-params-table" id="imp-params-conv-table">
          <thead>
            <tr>
              <th>Unid. XML</th>
              <th>Unid. estoque (TB_UNI_MEDIDA)</th>
              <th>Conversor</th>
              <th></th>
            </tr>
          </thead>
          <tbody>
            ${(conversoes.length ? conversoes : [{ uni_xml: '', uni_estoque: '', conversor: 1 }]).map((c) => paramsConvRowHtml(c)).join('')}
          </tbody>
        </table>
        </div>
        <div class="imp-vinc-btns" style="margin-top:.65rem">
          <button type="button" class="btn small outline" id="imp-params-conv-add">Adicionar conversão</button>
          <button type="button" class="btn small outline" id="imp-params-cad-unidade">Cadastrar unidade</button>
        </div>
      </section>
    `;
    $('#imp-params-add')?.addEventListener('click', () => {
      const tbody = $('#imp-params-table tbody');
      if (!tbody) return;
      const i = tbody.children.length;
      tbody.insertAdjacentHTML('beforeend', paramsRowHtml({}, i));
      bindParamsRowEvents();
    });
    if (paraConfig && $('#cfg-saida-host')) {
      const saidaNode = host.querySelector('#imp-params-saida-sec');
      const convNode = host.querySelector('#imp-params-conv-sec');
      const dest = $('#cfg-saida-host');
      dest.innerHTML = '';
      if (saidaNode) dest.appendChild(saidaNode);
      if (convNode) dest.appendChild(convNode);
    }
    bindParamsRowEvents();
    bindParamsConvEvents();
    wireNaturezaPadrao();
    $('#imp-params-cclass-existentes')?.addEventListener('click', async () => {
      const ok = await askConfirm(
        'Atribuir o cClassTrib 000001 na NF-e e na NFC-e de todos os produtos já cadastrados?',
        { okLabel: 'Atribuir', cancelLabel: 'Cancelar' }
      );
      if (!ok) return;
      const resClass = await api('/importacao/params/cclass-000001', { method: 'POST', body: {} });
      if (!resClass.ok) {
        deps.showMsg?.(resClass.error || 'Não foi possível atribuir o cClassTrib.');
        return;
      }
      deps.showToast?.(`cClassTrib ${resClass.cod_class_trib || '000001'} aplicado em ${resClass.produtos || 0} produto(s).`);
    });
    $('#imp-params-conv-add')?.addEventListener('click', () => {
      const tbody = $('#imp-params-conv-table tbody');
      if (!tbody) return;
      tbody.insertAdjacentHTML('beforeend', paramsConvRowHtml({}));
      bindParamsConvEvents();
    });
    $('#imp-params-cad-unidade')?.addEventListener('click', async () => {
      const unidade = await askPrompt('Unidade (ex.: CX):');
      if (!unidade) return;
      const descricao = (await askPrompt('Descrição da unidade:', { defaultValue: unidade })) || unidade;
      const conversorStr = await askPrompt('Conversor (padrão 1):', { defaultValue: '1' });
      const conversor = Number(conversorStr || 1) || 1;
      const resCad = await api('/importacao/unidades', {
        method: 'POST',
        body: { unidade, descricao, conversor },
      });
      if (!resCad.ok) {
        deps.showMsg?.(resCad.error || 'Erro ao cadastrar unidade');
        return;
      }
      state.unidades = [];
      await ensureUnidades();
      deps.showToast?.(`Unidade ${resCad.item?.unidade || unidade} cadastrada`);
    });
    if (!paraConfig) showView('params');
  }

  function paramsConvRowHtml(c = {}) {
    const uni = String(c.uni_estoque || '').trim();
    return `
      <tr>
        <td><input type="text" class="imp-conv-xml" value="${esc(c.uni_xml || '')}" placeholder="CX" /></td>
        <td class="imp-params-combo" data-combo-root>
          <input type="hidden" class="imp-conv-est" value="${esc(uni)}" />
          <input type="search" class="imp-conv-est-disp" value="${esc(uni)}"
            placeholder="Pesquisar unidade…" autocomplete="off" enterkeyhint="search" />
          <div class="imp-combo-list imp-params-conv-uni-list" hidden></div>
        </td>
        <td><input type="number" step="0.0001" class="imp-conv-fator" value="${esc(String(c.conversor ?? 1))}" /></td>
        <td><button type="button" class="btn small outline imp-params-conv-del">Remover</button></td>
      </tr>
    `;
  }

  function bindParamsConvEvents() {
    $$('#imp-params-conv-table .imp-params-conv-del').forEach((btn) => {
      btn.onclick = () => {
        const tr = btn.closest('tr');
        const tbody = tr?.parentElement;
        tr?.remove();
        if (tbody && !tbody.children.length) {
          tbody.insertAdjacentHTML('beforeend', paramsConvRowHtml({}));
          bindParamsConvEvents();
        }
      };
    });
    $$('#imp-params-conv-table tbody tr').forEach((tr) => {
      wireParamsUnidadeCombo(tr);
    });
  }

  function wireParamsUnidadeCombo(tr) {
    const valueEl = tr.querySelector('.imp-conv-est');
    const displayEl = tr.querySelector('.imp-conv-est-disp');
    const box = tr.querySelector('.imp-params-conv-uni-list');
    const fatorEl = tr.querySelector('.imp-conv-fator');
    if (!displayEl || !box || !valueEl || displayEl.dataset.wired === '1') return;
    displayEl.dataset.wired = '1';

    const closeList = () => { box.hidden = true; box.innerHTML = ''; };
    const renderList = async (term) => {
      box.hidden = false;
      const qs = new URLSearchParams();
      if (term) qs.set('q', term);
      const res = await api(`/importacao/unidades?${qs}`);
      const list = res.itens || [];
      if (!list.length) {
        box.innerHTML = '<p class="hint">Nenhuma unidade — use “Cadastrar unidade”</p>';
        return;
      }
      box.innerHTML = list.map((it) => {
        const code = String(it.unidade || '');
        const desc = String(it.descricao || '');
        const label = desc ? `${code} — ${desc}` : code;
        return `
          <button type="button" class="imp-prod-opt"
            data-code="${esc(code)}" data-label="${esc(label)}" data-conversor="${esc(String(it.conversor ?? 1))}">
            <strong>${esc(code)}</strong>
            <span>${esc(desc || '')}${desc ? ' · ' : ''}conv. ${esc(String(it.conversor ?? 1))}</span>
          </button>`;
      }).join('');
      $$('.imp-prod-opt', box).forEach((btn) => {
        btn.addEventListener('click', () => {
          valueEl.value = btn.dataset.code || '';
          displayEl.value = btn.dataset.label || btn.dataset.code || '';
          if (fatorEl && btn.dataset.conversor != null) {
            fatorEl.value = btn.dataset.conversor;
          }
          closeList();
          displayEl.blur();
        });
      });
    };

    displayEl.addEventListener('focus', () => {
      displayEl.select();
      renderList(String(displayEl.value || '').trim());
    });
    displayEl.addEventListener('input', () => {
      clearTimeout(buscaCodeTimer);
      buscaCodeTimer = setTimeout(() => renderList(String(displayEl.value || '').trim()), 220);
      valueEl.value = String(displayEl.value || '').trim().toUpperCase();
    });
    displayEl.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' || e.key === 'Search') {
        e.preventDefault();
        renderList(String(displayEl.value || '').trim()).then(() => {
          const opts = $$('.imp-prod-opt', box);
          if (opts.length === 1) opts[0].click();
          else displayEl.blur();
        });
      }
      if (e.key === 'Escape') closeList();
    });
  }

  function paramsTaxaCell(cls, listCls, value, label, placeholder) {
    const code = String(value || '').trim();
    const disp = String(label || code || '').trim();
    return `
      <td class="imp-params-combo" data-combo-root>
        <input type="hidden" class="${cls}" value="${esc(code)}" />
        <input type="search" class="${cls}-disp" value="${esc(disp)}"
          placeholder="${esc(placeholder)}" autocomplete="off" enterkeyhint="search" />
        <div class="imp-combo-list ${listCls}" hidden></div>
      </td>
    `;
  }

  function paramsRowHtml(r = {}, i = 0) {
    return `
      <tr data-i="${i}">
        <td><input type="text" class="imp-cfop-origem" maxlength="4" value="${esc(r.cfop_origem || '')}" inputmode="numeric" title="CFOP origem" /></td>
        <td><input type="text" class="imp-cfop-conv" maxlength="4" value="${esc(r.cfop_conv || '')}" inputmode="numeric" title="CFOP entrada" /></td>
        <td><input type="text" class="imp-cfop-csosn" maxlength="3" value="${esc(r.csosn || '102')}" inputmode="numeric" title="CSOSN entrada" /></td>
        <td class="imp-params-check"><input type="checkbox" class="imp-gera-estoque" ${ynChecked(r.gera_estoque !== 'N') ? 'checked' : ''} title="Gera estoque" /></td>
        <td class="imp-params-check"><input type="checkbox" class="imp-gera-financeiro" ${ynChecked(r.gera_financeiro !== 'N') ? 'checked' : ''} title="Gera financeiro" /></td>
        <td><input type="text" class="imp-cfop-saida-nfe" maxlength="4" value="${esc(r.cfop_saida_nfe || '')}" inputmode="numeric" title="CFOP saída NF-e" /></td>
        <td><input type="text" class="imp-csosn-saida-nfe" maxlength="3" value="${esc(r.csosn_saida_nfe || '')}" inputmode="numeric" title="CSOSN saída NF-e" placeholder="CSOSN" /></td>
        <td><input type="text" class="imp-cst-saida-nfe" maxlength="3" value="${esc(r.cst_saida_nfe || '')}" inputmode="numeric" title="CST saída NF-e" placeholder="CST" /></td>
        ${paramsTaxaCell('imp-id-cti', 'imp-params-cti-list', r.id_cti, r.cti_label, 'Taxa ICMS…')}
        <td><input type="text" class="imp-cfop-saida-cfe" maxlength="4" value="${esc(r.cfop_saida_cfe || '')}" inputmode="numeric" title="CFOP saída CF-e" /></td>
        <td><input type="text" class="imp-csosn-saida-cfe" maxlength="3" value="${esc(r.csosn_saida_cfe || '')}" inputmode="numeric" title="CSOSN saída CF-e" placeholder="CSOSN" /></td>
        <td><input type="text" class="imp-cst-saida-cfe" maxlength="3" value="${esc(r.cst_saida_cfe || '')}" inputmode="numeric" title="CST saída CF-e" placeholder="CST" /></td>
        ${paramsTaxaCell('imp-id-cti-cfe', 'imp-params-cti-cfe-list', r.id_cti_cfe, r.cti_cfe_label, 'Taxa CFE…')}
        <td><button type="button" class="btn small outline imp-params-del">Remover</button></td>
      </tr>
    `;
  }

  function wireParamsTaxaCombo(tr, hiddenCls, listCls) {
    const valueEl = tr.querySelector(`.${hiddenCls}`);
    const displayEl = tr.querySelector(`.${hiddenCls}-disp`);
    const box = tr.querySelector(`.${listCls}`);
    if (!valueEl || !displayEl || !box || displayEl.dataset.wired === '1') return;
    displayEl.dataset.wired = '1';

    const closeList = () => { box.hidden = true; box.innerHTML = ''; };
    const renderList = async (term) => {
      box.hidden = false;
      const qs = new URLSearchParams();
      if (term) qs.set('q', term);
      const res = await api(`/importacao/taxa-uf?${qs.toString()}`);
      const list = res.itens || [];
      if (!list.length) {
        box.innerHTML = '<p class="hint">Nenhuma taxa</p>';
        return;
      }
      box.innerHTML = list.map((it) => {
        const code = String(it.id_cti || '');
        const desc = String(it.descricao || '');
        const label = desc ? `${desc}${code ? ` (${code})` : ''}` : code;
        return `
          <button type="button" class="imp-prod-opt" data-code="${esc(code)}" data-label="${esc(label)}">
            <strong>${esc(desc || code)}</strong>
            <span>${esc(code)}</span>
          </button>`;
      }).join('');
      $$('.imp-prod-opt', box).forEach((btn) => {
        btn.addEventListener('click', () => {
          valueEl.value = btn.dataset.code || '';
          displayEl.value = btn.dataset.label || btn.dataset.code || '';
          closeList();
          displayEl.blur();
        });
      });
    };

    displayEl.addEventListener('focus', () => {
      displayEl.select();
      renderList(String(displayEl.value || '').trim());
    });
    displayEl.addEventListener('input', () => {
      clearTimeout(buscaCodeTimer);
      buscaCodeTimer = setTimeout(() => renderList(String(displayEl.value || '').trim()), 220);
    });
    displayEl.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' || e.key === 'Search') {
        e.preventDefault();
        renderList(String(displayEl.value || '').trim()).then(() => {
          const opts = $$('.imp-prod-opt', box);
          if (opts.length === 1) opts[0].click();
          else displayEl.blur();
        });
      }
      if (e.key === 'Escape') closeList();
    });
  }

  function wireNaturezaPadrao() {
    const displayEl = $('#imp-params-nat-busca');
    const valueEl = $('#imp-params-nat-id');
    const box = $('#imp-params-nat-list');
    if (!displayEl || !valueEl || !box) return;
    let listaAberta = false;
    const posicionarLista = () => {
      const r = displayEl.getBoundingClientRect();
      const margem = 8;
      const largura = Math.min(Math.max(r.width, 280), window.innerWidth - margem * 2);
      let esquerda = r.left;
      if (esquerda + largura > window.innerWidth - margem) esquerda = window.innerWidth - margem - largura;
      if (esquerda < margem) esquerda = margem;
      const abaixo = window.innerHeight - r.bottom - margem;
      const acima = r.top - margem;
      const abrirAcima = abaixo < 140 && acima > abaixo;
      const altura = Math.max(96, Math.min(280, abrirAcima ? acima : abaixo));
      box.style.position = 'fixed';
      box.style.left = `${Math.round(esquerda)}px`;
      box.style.width = `${Math.round(largura)}px`;
      box.style.right = 'auto';
      box.style.zIndex = '80';
      box.style.maxHeight = `${Math.round(altura)}px`;
      if (abrirAcima) {
        box.style.top = 'auto';
        box.style.bottom = `${Math.round(window.innerHeight - r.top + 2)}px`;
      } else {
        box.style.bottom = 'auto';
        box.style.top = `${Math.round(r.bottom + 2)}px`;
      }
    };
    const fecharFora = (e) => {
      if (box.contains(e.target) || displayEl.contains(e.target)) return;
      closeList();
    };
    const closeList = () => {
      box.hidden = true;
      box.innerHTML = '';
      box.removeAttribute('style');
      if (!listaAberta) return;
      listaAberta = false;
      window.removeEventListener('scroll', posicionarLista, true);
      window.removeEventListener('resize', posicionarLista);
      document.removeEventListener('mousedown', fecharFora, true);
    };
    const openList = () => {
      posicionarLista();
      box.hidden = false;
      if (listaAberta) return;
      listaAberta = true;
      window.addEventListener('scroll', posicionarLista, true);
      window.addEventListener('resize', posicionarLista);
      document.addEventListener('mousedown', fecharFora, true);
    };
    const renderList = async (term) => {
      openList();
      const res = await api(`/importacao/naturezas?q=${encodeURIComponent(term || '')}`);
      if (!listaAberta) return;
      const list = res.itens || res.naturezas || [];
      if (!list.length) {
        box.innerHTML = '<p class="hint">Nenhuma natureza</p>';
        return;
      }
      box.innerHTML = list.map((it) => `
        <button type="button" class="imp-prod-opt" data-id="${esc(it.id_natope)}" data-desc="${esc(it.descricao || '')}" data-cfop="${esc(it.cfop || '')}">
          <strong>${esc(it.descricao || '')}</strong>
          <span>${esc(it.cfop ? `CFOP ${it.cfop}` : '')}</span>
        </button>`).join('');
      $$('.imp-prod-opt', box).forEach((btn) => {
        btn.addEventListener('click', () => {
          valueEl.value = btn.dataset.id || '';
          displayEl.dataset.descricao = btn.dataset.desc || '';
          displayEl.dataset.cfop = btn.dataset.cfop || '';
          displayEl.value = `${btn.dataset.desc || ''}${btn.dataset.cfop ? ` · CFOP ${btn.dataset.cfop}` : ''}`;
          closeList();
        });
      });
    };
    displayEl.addEventListener('focus', () => renderList(String(displayEl.value || '').trim()));
    displayEl.addEventListener('input', () => {
      valueEl.value = '';
      displayEl.dataset.descricao = '';
      displayEl.dataset.cfop = '';
      clearTimeout(buscaCodeTimer);
      buscaCodeTimer = setTimeout(() => renderList(String(displayEl.value || '').trim()), 220);
    });
    displayEl.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') closeList();
    });
  }

  function bindParamsRowEvents() {
    $$('#imp-params-table .imp-params-del').forEach((btn) => {
      btn.onclick = () => {
        const tr = btn.closest('tr');
        const tbody = tr?.parentElement;
        tr?.remove();
        if (tbody && !tbody.children.length) {
          tbody.insertAdjacentHTML('beforeend', paramsRowHtml({}, 0));
          bindParamsRowEvents();
        }
      };
    });
    $$('#imp-params-table tbody tr').forEach((tr) => {
      wireParamsTaxaCombo(tr, 'imp-id-cti', 'imp-params-cti-list');
      wireParamsTaxaCombo(tr, 'imp-id-cti-cfe', 'imp-params-cti-cfe-list');
    });
  }

  async function saveParams() {
    if (!$('#imp-params-table')) {
      deps.showMsg?.('Aguarde o carregamento dos parâmetros.');
      return;
    }
    const itens = $$('#imp-params-table tbody tr').map((tr) => ({
      cfop_origem: tr.querySelector('.imp-cfop-origem')?.value || '',
      cfop_conv: tr.querySelector('.imp-cfop-conv')?.value || '',
      csosn: tr.querySelector('.imp-cfop-csosn')?.value || '102',
      gera_estoque: tr.querySelector('.imp-gera-estoque')?.checked ? 'S' : 'N',
      gera_financeiro: tr.querySelector('.imp-gera-financeiro')?.checked ? 'S' : 'N',
      cfop_saida_nfe: tr.querySelector('.imp-cfop-saida-nfe')?.value || '',
      csosn_saida_nfe: tr.querySelector('.imp-csosn-saida-nfe')?.value || '',
      cst_saida_nfe: tr.querySelector('.imp-cst-saida-nfe')?.value || '',
      cfop_saida_cfe: tr.querySelector('.imp-cfop-saida-cfe')?.value || '',
      csosn_saida_cfe: tr.querySelector('.imp-csosn-saida-cfe')?.value || '',
      cst_saida_cfe: tr.querySelector('.imp-cst-saida-cfe')?.value || '',
      id_cti: tr.querySelector('.imp-id-cti')?.value || '',
      id_cti_cfe: tr.querySelector('.imp-id-cti-cfe')?.value || '',
      cti_label: tr.querySelector('.imp-id-cti-disp')?.value || '',
      cti_cfe_label: tr.querySelector('.imp-id-cti-cfe-disp')?.value || '',
    })).filter((r) => r.cfop_origem || r.cfop_conv);
    const saida = {
      cfop_saida: $('#imp-params-cfop-saida')?.value || '',
      csosn_saida: $('#imp-params-csosn-saida')?.value || '',
      aplicar_saida: $('#imp-params-aplicar-saida')?.checked ? 'S' : 'N',
      obrigar_financeiro: $('#imp-params-obrigar-fin')?.checked ? 'S' : 'N',
      zerar_negativo: $('#imp-params-zerar-neg')?.checked ? 'S' : 'N',
      conferir_etapas: $('#imp-params-conferir-etapas')?.checked ? 'S' : 'N',
      cclass_trib_novos: $('#imp-params-cclass-novos')?.checked ? 'S' : 'N',
      ...($('#imp-params-ajustar-precos')
        ? { ajustar_precos_venda: $('#imp-params-ajustar-precos').checked ? 'S' : 'N' }
        : {}),
      id_natope_padrao: Number($('#imp-params-nat-id')?.value || 0) || null,
      nat_padrao_descricao: String($('#imp-params-nat-busca')?.dataset.descricao || $('#imp-params-nat-busca')?.value || '').replace(/\s·\sCFOP\s\d+$/i, '').trim(),
      nat_padrao_cfop: $('#imp-params-nat-busca')?.dataset.cfop || '',
    };
    const conversoes = $$('#imp-params-conv-table tbody tr').map((tr) => ({
      uni_xml: tr.querySelector('.imp-conv-xml')?.value || '',
      uni_estoque: (tr.querySelector('.imp-conv-est')?.value
        || tr.querySelector('.imp-conv-est-disp')?.value || '').trim().toUpperCase(),
      conversor: Number(tr.querySelector('.imp-conv-fator')?.value || 1) || 1,
    })).filter((c) => c.uni_xml && c.uni_estoque);
    const res = await api('/importacao/params/cfop', {
      method: 'PUT',
      body: { itens, saida, conversoes },
    });
    if (!res.ok) {
      deps.showMsg?.(res.error || 'Erro ao salvar parâmetros');
      return;
    }
    state.saidaParams = res.saida || saida;
    deps.showToast?.('Parâmetros salvos');
    if (state.paramsNaConfig) return;
    showView('inicio');
    loadHome();
  }

  /* ── EVENTS / API PÚBLICA ───────────────────────────────────────────────── */

  function bindEvents() {
    $$('#imp-periodo [data-periodo]').forEach((b) => b.addEventListener('click', () => {
      state.periodo = b.dataset.periodo;
      syncPeriodoBtns();
      if (state.periodo === 'periodo') {
        const [de, ate] = [$('#imp-filtro-de'), $('#imp-filtro-ate')];
        if (de && !de.value) de.value = state.filtroDe || todayLocal();
        if (ate && !ate.value) ate.value = state.filtroAte || todayLocal();
        de?.focus();
        return;
      }
      loadHome();
    }));
    let buscaHomeTimer = null;
    $('#imp-filtro-busca')?.addEventListener('input', () => {
      clearTimeout(buscaHomeTimer);
      buscaHomeTimer = setTimeout(() => loadHome(), 400);
    });
    $('#imp-filtro-busca')?.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        clearTimeout(buscaHomeTimer);
        loadHome();
      }
    });
    $('#imp-itens-busca')?.addEventListener('input', (e) => {
      state.itensBusca = e.target.value;
      renderItensLista();
    });
    $('#imp-itens-novos')?.addEventListener('click', () => setFiltroItens('novos'));
    $('#imp-btn-manual-nova')?.addEventListener('click', () => criarManual());
    const drop = $('#imp-xml-drop');
    const lerXmlArquivo = async (file) => {
      if (!file) return;
      const txt = await file.text();
      const m = txt.match(/Id=["']NFe(\d{44})["']/i) || txt.match(/<chNFe>(\d{44})<\/chNFe>/i);
      if (!m) {
        deps.showMsg?.('Este arquivo não parece ser o XML de uma NF-e (não achei a chave de acesso).');
        return;
      }
      state.xmlTextPendente = txt;
      const inp = $('#imp-chave');
      if (inp) inp.value = m[1];
      syncChaveCount();
      const lbl = $('#imp-xml-drop-txt');
      if (lbl) lbl.textContent = file.name;
      await consultarChave();
      if (lbl) lbl.textContent = 'Arraste o XML aqui';
      const fi = $('#imp-xml-file');
      if (fi) fi.value = '';
    };
    $('#imp-xml-file')?.addEventListener('change', (e) => lerXmlArquivo(e.target.files?.[0]));
    drop?.addEventListener('dragover', (e) => {
      e.preventDefault();
      drop.classList.add('is-over');
    });
    drop?.addEventListener('dragleave', () => drop.classList.remove('is-over'));
    drop?.addEventListener('drop', (e) => {
      e.preventDefault();
      drop.classList.remove('is-over');
      lerXmlArquivo(e.dataTransfer?.files?.[0]);
    });
    $('#imp-btn-filtrar')?.addEventListener('click', () => loadHome());
    const blurAndFilter = (e) => {
      if (e.key === 'Enter' || e.key === 'Search') {
        e.preventDefault();
        e.target.blur();
        loadHome();
      }
    };
    $('#imp-filtro-de')?.addEventListener('keydown', blurAndFilter);
    $('#imp-filtro-ate')?.addEventListener('keydown', blurAndFilter);
    $('#imp-btn-nova')?.addEventListener('click', () => {
      showView('consultar');
      carregarNotasSefaz();
    });
    $('#imp-btn-manual')?.addEventListener('click', () => criarManual());
    $('#imp-itens-todos')?.addEventListener('click', () => setFiltroItens('todos'));
    $('#imp-itens-pendentes')?.addEventListener('click', () => setFiltroItens('pendentes'));
    $('#imp-itens-sem-vinculo')?.addEventListener('click', () => setFiltroItens('sem-vinculo'));
    $('#imp-itens-verificados')?.addEventListener('click', () => setFiltroItens('verificados'));
    $('#imp-btn-params')?.addEventListener('click', () => deps.openConfig?.('tributos'));
    $('#imp-btn-params-sessao')?.addEventListener('click', () => deps.openConfig?.('tributos'));
    $('#imp-btn-ver-pdf')?.addEventListener('click', () => abrirDanfePdf());
    $('#imp-voltar-lista')?.addEventListener('click', () => {
      showView('inicio');
      loadHome();
    });
    $('#imp-params-voltar')?.addEventListener('click', () => {
      showView('inicio');
      loadHome();
    });
    $('#imp-params-salvar')?.addEventListener('click', () => saveParams());

    $('#imp-btn-consultar')?.addEventListener('click', consultarChave);
    $('#imp-limpar-chave')?.addEventListener('click', () => {
      const field = $('#imp-chave');
      if (field) {
        field.value = '';
        field.focus();
      }
      syncChaveCount();
    });
    $('#imp-chave')?.addEventListener('input', syncChaveCount);
    $('#imp-chave')?.addEventListener('paste', () => setTimeout(syncChaveCount, 0));
    $('#imp-chave')?.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' || e.key === 'Search') {
        e.preventDefault();
        e.target.blur();
        consultarChave();
      }
    });
    $('#imp-btn-scan-chave')?.addEventListener('click', () => {
      deps.startScanner?.('importacao');
    });
    $('#imp-btn-demo')?.addEventListener('click', () => {
      const demo = '35260821234567890123456789012345678901234567';
      const inp = $('#imp-chave');
      if (inp) inp.value = demo;
      syncChaveCount();
      consultarChave({ allowDemo: true });
    });

    $$('#imp-tabs .imp-tab').forEach((btn) => {
      btn.addEventListener('click', () => {
        if (state.view === 'item') {
          showView('sessao');
          renderSessao();
        }
        setTab(btn.dataset.tab);
      });
    });

    $('#imp-btn-add-item')?.addEventListener('click', () => addItemManual());
    $('#imp-btn-conferir-todos')?.addEventListener('click', async () => {
      const s = state.sessao;
      if (!s) return;
      if (!(await persistirVinculosLocais())) return;
      const res = await api(`/importacao/sessoes/${encodeURIComponent(s.id)}/conferir-todos`, { method: 'POST' });
      if (!res.ok) {
        deps.showMsg?.(res.error || 'Não foi possível conferir os itens.');
        return;
      }
      state.sessao = res.sessao;
      deps.showToast?.(res.message || 'Itens conferidos');
      if (res.pendentes?.length) {
        deps.showMsg?.(`Itens sem vínculo (não conferidos): ${res.pendentes.join(', ')}`);
      }
      renderItensLista();
      updateConfirmBtn();
    });

    $('#imp-btn-confirmar')?.addEventListener('click', async () => {
      if (!state.sessao) return;
      if (!navigator.onLine || document.getElementById('app-conexao')?.classList.contains('is-off')) {
        gravarRascunhoNota();
        deps.showMsg?.('Sem conexão com o servidor. A conferência ficou guardada neste aparelho e a nota não entra no Clipp até você gravar com a conexão de volta.');
        return;
      }
      const btn = $('#imp-btn-confirmar');
      if (btn?.classList.contains('is-disabled') || btn?.getAttribute('aria-disabled') === 'true') {
        deps.showMsg?.(btn?.title || 'Confira todos os itens e vincule o fornecedor antes de gravar.');
        return;
      }
      const finConf = state.sessao?.financeiro || {};
      const formaConf = `${finConf.forma_pagto || ''} ${finConf.parcelamento || ''}`;
      const tPagConf = String(finConf.tPag || '').replace(/\D/g, '');
      const aVistaConf = !/prazo|boleto|cart[aã]o|pix|cheque|\d+\s*dias/i.test(formaConf)
        && !(finConf.parcelamento && !/vista/i.test(finConf.parcelamento))
        && (/vista/i.test(formaConf) || Number(finConf.id_fmapgto) === 2 || ['01', '90'].includes(tPagConf.padStart(2, '0').slice(-2)));
      try {
        const params = await api('/importacao/params/cfop');
        const obrigar = (params.saida?.obrigar_financeiro || 'S') !== 'N';
        const algumFin = (state.sessao.itens || []).some((it) => (it.sistema?.gera_financeiro || 'S') !== 'N');
        if (obrigar && algumFin && !state.sessao?.financeiro_ok && !aVistaConf) {
          deps.showMsg?.('Abra a aba Financeiro, confira as parcelas (valor e vencimento) e toque em Salvar financeiro antes de gravar.');
          setTab('financeiro');
          return;
        }
      } catch { /* segue se params falhar */ }
      const aPagarConf = valorAPagarNf(state.sessao);
      const parcConf = state.sessao?.financeiro?.parcelas || [];
      const somaParcConf = parcConf.reduce((acc, p) => acc + Number(p.vDup || 0), 0);
      const geraFinConf = (state.sessao.itens || []).some((it) => (it.sistema?.gera_financeiro || 'S') !== 'N');
      if (geraFinConf && aPagarConf.vNf > 0.009 && parcConf.length) {
        const erroParcConf = erroParcelasNf(state.sessao, somaParcConf);
        if (erroParcConf) {
          deps.showMsg?.(`${erroParcConf} Ajuste na aba Financeiro.`);
          setTab('financeiro');
          return;
        }
      } else if (geraFinConf && aPagarConf.vNf > 0.009 && !parcConf.length && !aVistaConf) {
        deps.showMsg?.(`Informe as parcelas na aba Financeiro (valor a pagar ${aPagarConf.alvo.toFixed(2)}) e salve antes de gravar.`);
        setTab('financeiro');
        return;
      }
      const nItens = state.sessao.itens?.length || 0;
      const nNf = state.sessao.xml?.ide?.nNF || state.sessao.cabecalho?.nNF || '—';
      const okConfirm = await askConfirm(
        `Confirmar gravação da NF-e ${nNf} com ${nItens} item(ns)?\n\nEsta ação registra a entrada no estoque.`,
        { okLabel: 'Gravar', cancelLabel: 'Cancelar' }
      );
      if (!okConfirm) return;
      if (btn) {
        btn.classList.add('is-disabled');
        btn.setAttribute('aria-disabled', 'true');
      }
      try {
        const res = await api(`/importacao/sessoes/${state.sessao.id}/confirmar`, {
          method: 'POST',
          body: {},
        });
        if (res.ok) {
          const sessaoGravada = state.sessao;
          limparRascunhoNota(state.sessao);
          let ajustarPrecos = res.ajustar_precos === true;
          if (res.ajustar_precos == null) {
            try {
              const paramsPos = await api('/importacao/params/cfop');
              if (paramsPos?.saida) {
                state.saidaParams = paramsPos.saida;
                ajustarPrecos = String(paramsPos.saida.ajustar_precos_venda || 'N').toUpperCase() === 'S';
              }
            } catch {
              ajustarPrecos = String(state.saidaParams?.ajustar_precos_venda || 'N').toUpperCase() === 'S';
            }
          }
          const linhasReaj = linhasParaReajuste(res.gravacao, sessaoGravada);
          if (ajustarPrecos && linhasReaj.length) {
            deps.showToast?.(res.message || 'Entrada confirmada');
            try { $('#dlg-msg')?.close(); } catch { /* ignore */ }
            try {
              await abrirReajustePrecos({ ...(res.gravacao || {}), relatorio: linhasReaj, nf_numero: res.gravacao?.nf_numero || sessaoGravada?.xml?.ide?.nNF || '' });
            } catch (errReaj) {
              deps.showMsg?.(errReaj?.message || 'Não foi possível abrir o reajuste de preços.');
            }
          } else {
            deps.showMsg?.(res.message || 'Entrada confirmada');
          }
          const querRelatorio = await askConfirm(
            'Deseja gerar o relatório com as alterações?',
            { okLabel: 'Gerar relatório', cancelLabel: 'Agora não' }
          );
          if (querRelatorio) {
            if (res.gravacao?.relatorio?.length) abrirRelatorioEntrada(res.gravacao);
            else deps.showMsg?.('Esta gravação não teve alteração de quantidade para o relatório.');
          }
          state.sessao = null;
          showView('inicio');
          loadHome();
        } else {
          deps.showMsg?.(res.error || 'Falha ao confirmar gravação');
          updateConfirmBtn();
        }
      } catch (err) {
        deps.showMsg?.(err.message || 'Falha ao confirmar gravação');
        updateConfirmBtn();
      }
    });

    $('#imp-voltar-inicio')?.addEventListener('click', () => {
      leaveSessaoToHome();
    });
    syncChaveCount();
  }

  function applyScannedChave(code) {
    const chave = extractChaveDigits(code);
    if (chave.length !== 44) return false;
    const page = document.getElementById('page-importacao');
    if (page?.hidden) return false;
    const inp = $('#imp-chave');
    if (!inp && state.view !== 'consultar' && state.view !== 'inicio') return false;
    if (state.view !== 'consultar') showView('consultar');
    const field = $('#imp-chave');
    if (field) field.value = chave;
    syncChaveCount();
    consultarChave();
    return true;
  }

  function extractChaveDigits(code) {
    const digits = String(code || '').replace(/\D/g, '');
    if (digits.length === 44) return digits;
    const run = digits.match(/\d{44}/);
    return run ? run[0] : (digits.length > 44 ? digits.slice(0, 44) : '');
  }

  function syncChaveCount() {
    const el = $('#imp-chave-count');
    if (!el) return;
    const n = String($('#imp-chave')?.value || '').replace(/\D/g, '').length;
    el.textContent = `${n} / 44 dígitos`;
    el.classList.toggle('is-ok', n === 44);
    el.classList.toggle('is-short', n > 0 && n < 44);
    el.classList.toggle('is-over', n > 44);
    const limpar = $('#imp-limpar-chave');
    if (limpar) limpar.hidden = n === 0;
  }

  function applyScannedProduto(code) {
    if (state.view !== 'item') return false;
    const raw = String(code || '').trim();
    if (!raw) return false;
    state.buscaProduto = raw;
    const inp = $('#imp-busca-prod');
    if (inp) {
      inp.value = raw;
      const clearBtn = $('#imp-limpar-busca-prod');
      if (clearBtn) clearBtn.hidden = false;
    }
    loadProdutosBusca(raw);
    return true;
  }

  function applyScannedEan(code) {
    if (state.view !== 'item') return false;
    const raw = String(code || '').trim();
    if (!raw) return false;
    const inp = $('#imp-ean');
    if (!inp) return false;
    const anterior = inp.dataset.anterior ?? inp.value;
    inp.value = raw;
    const it = itemAt(state.itemIndex);
    if (it?.sistema) it.sistema.cod_barras = raw;
    deps.showToast?.('Código de barras atualizado');
    conferirEanProdutoNovo(inp, anterior);
    return true;
  }

  async function leaveSessaoToHome() {
    const s = state.sessao;
    if (s?.id) {
      const ok = await askConfirm(
        s.editar_id_nfcompra
          ? 'Sair sem gravar as alterações desta nota? A nota cadastrada permanece como estava e esta conferência será descartada.'
          : 'Sair sem gravar esta nota? Ela não ficará pendente e nenhum lançamento da nota será gravado. Produtos e parâmetros já salvos no estoque permanecem.',
        { okLabel: 'Sair sem gravar', cancelLabel: 'Continuar' }
      );
      if (!ok) return false;
      try {
        await api(`/importacao/sessoes/${encodeURIComponent(s.id)}`, { method: 'DELETE' });
      } catch (_) { /* ignore */ }
    }
    state.sessao = null;
    showView('inicio');
    loadHome();
    return true;
  }

  /** Volta uma tela no fluxo de importação. Retorna true se tratou o back. */
  function handleBack() {
    const reaj = $('#dlg-reajuste');
    if (reaj?.open) {
      try { reaj.close(); } catch { /* ignore */ }
      return true;
    }
    if (state.view === 'item') {
      renderSessao();
      showView('sessao');
      setTab('itens');
      return true;
    }
    if (state.view === 'sessao') {
      leaveSessaoToHome();
      return true;
    }
    if (state.view === 'consultar' || state.view === 'params') {
      showView('inicio');
      loadHome();
      return true;
    }
    return false;
  }

  function abrirConsultaChave(chave) {
    const digits = extractChaveDigits(chave);
    if (digits.length !== 44) return false;
    state.sessao = null;
    state.itemIndex = 0;
    state.xmlTextPendente = null;
    state.chaveConsulta = digits;
    state.view = 'consultar';
    return true;
  }

  function chaveNota(s) {
    return String(s?.chave || '').replace(/\D/g, '');
  }

  function lerRascunhosNota() {
    try { return JSON.parse(localStorage.getItem(RASCUNHO_NOTA) || '{}'); } catch { return {}; }
  }

  function gravarRascunhoNota() {
    const s = state.sessao;
    const ch = chaveNota(s);
    if (!s || ch.length !== 44 || s.status === 'confirmada') return;
    if (state.view === 'item') {
      try {
        const patch = collectItemPatch();
        const it = itemAt(state.itemIndex);
        if (it && patch?.sistema) {
          it.sistema = { ...it.sistema, ...patch.sistema };
          if (patch.etapas_ok) it.etapas_ok = { ...etapasOkOf(it), ...patch.etapas_ok };
          if (patch.conferido != null) it.conferido = !!patch.conferido;
          if (patch.observacao != null) it.observacao = patch.observacao;
        }
      } catch (_) { /* a tela do item pode não estar aberta */ }
    }
    const all = lerRascunhosNota();
    all[ch] = {
      em: Date.now(),
      itemIndex: state.itemIndex,
      itemTab: state.itemTab,
      view: state.view,
      sessao: state.sessao,
    };
    try { localStorage.setItem(RASCUNHO_NOTA, JSON.stringify(all)); } catch (_) { /* quota */ }
  }

  function limparRascunhoNota(s) {
    const ch = chaveNota(s);
    if (ch.length !== 44) return;
    const all = lerRascunhosNota();
    if (!all[ch]) return;
    delete all[ch];
    try { localStorage.setItem(RASCUNHO_NOTA, JSON.stringify(all)); } catch (_) { /* ignore */ }
  }

  async function retomarRascunho(sessao) {
    const ch = chaveNota(sessao);
    const r = lerRascunhosNota()[ch];
    if (!r?.sessao || !sessao || state.sessao?.id !== sessao.id) return;
    const servidor = Date.parse(sessao.updatedAt || '') || 0;
    const temConferencia = (it) => {
      if (!it) return false;
      if (it.conferido) return true;
      return Object.values(it.etapas_ok || {}).some(Boolean);
    };
    const rascunhoTem = (r.sessao.itens || []).some(temConferencia);
    const servidorTem = (sessao.itens || []).some(temConferencia);
    if (!(r.em > servidor) && !(rascunhoTem && !servidorTem)) return;
    const localItens = new Map((r.sessao.itens || []).map((it) => [Number(it.nItem), it]));
    const itens = (sessao.itens || []).map((it) => {
      const loc = localItens.get(Number(it.nItem));
      if (!loc) return it;
      return {
        ...it,
        sistema: loc.sistema || it.sistema,
        etapas_ok: loc.etapas_ok || it.etapas_ok,
        conferido: !!loc.conferido,
        observacao: loc.observacao ?? it.observacao,
      };
    });
    state.sessao = { ...sessao, itens };
    state.itemIndex = Number.isInteger(r.itemIndex) ? r.itemIndex : 0;
    state.itemTab = r.itemTab || state.itemTab;
    for (const it of itens) {
      if (!localItens.has(Number(it.nItem))) continue;
      try {
        const res = await api(`/importacao/sessoes/${sessao.id}/itens/${it.nItem}`, {
          method: 'PUT',
          body: {
            sistema: it.sistema,
            conferido: !!it.conferido,
            observacao: it.observacao || '',
            etapas_ok: it.etapas_ok || {},
          },
        });
        if (res?.sessao) state.sessao = res.sessao;
      } catch (_) { /* fica no aparelho até a conexão voltar */ }
    }
    if (state.view === 'sessao') renderSessao();
    deps.showToast?.('Conferência retomada de onde parou. A nota ainda não entrou no Clipp.');
  }

  function abrirSessaoImportada(sessao) {
    state.sessao = sessao || null;
    state.itemIndex = 0;
    state.tab = 'dados';
    state.view = 'sessao';
    state.xmlTextPendente = null;
    retomarRascunho(sessao);
  }

  function onPageEnter() {
    const title = $('#page-title');
    const sub = $('#page-sub');
    if (title) title.textContent = 'Notas de entrada';
    if (sub) sub.textContent = 'Conferência por item';
    setDateFiltersToday();
    if (state.view === 'item' && state.sessao) {
      openItem(state.itemIndex);
      return;
    }
    if (state.view === 'sessao' && state.sessao) {
      renderSessao();
      showView('sessao');
      return;
    }
    if (state.view === 'params' && !state.paramsNaConfig) {
      loadParamsView();
      return;
    }
    if (state.view === 'consultar') {
      showView('consultar');
      const chave = state.chaveConsulta || '';
      if (chave) {
        state.chaveConsulta = '';
        state.xmlTextPendente = null;
        const file = $('#imp-xml-file');
        if (file) file.value = '';
        const field = $('#imp-chave');
        if (field) field.value = chave;
        syncChaveCount();
        consultarChave();
      }
      return;
    }
    showView('inicio');
    loadHome();
  }

  function isDirtyConferencia() {
    if (state.view === 'sessao' || state.view === 'item') return !!state.sessao;
    if (state.view === 'consultar') {
      const chave = String($('#imp-chave')?.value || '').replace(/\D/g, '');
      return chave.length >= 8 || !!state.xmlTextPendente;
    }
    return false;
  }

  function init(options) {
    deps = options || {};
    bindEvents();
    if (!state.rascunhoLigado) {
      state.rascunhoLigado = true;
      window.addEventListener('gestor-desconectado', () => {
        if (!state.sessao || state.sessao.status === 'confirmada') return;
        gravarRascunhoNota();
        deps.showToast?.('Sem conexão há 30 segundos. A conferência desta nota ficou guardada neste aparelho e não entra no Clipp.');
      });
      window.addEventListener('beforeunload', () => {
        if (state.sessao && state.sessao.status !== 'confirmada') gravarRascunhoNota();
      });
    }
  }

  return {
    init,
    onPageEnter,
    applyScannedChave,
    applyScannedChave: applyScannedChave,
    applyScannedProduto,
    applyScannedEan,
    handleBack,
    getView: () => state.view,
    isDirtyConferencia,
    abrirSessaoImportada,
    abrirConsultaChave,
    mountConfig: () => loadParamsView({ destino: 'config' }),
    saveConfig: () => saveParams(),
  };
})();

window.ImportacaoNfe = ImportacaoNfe;
