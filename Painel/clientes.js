/**
 * Cadastro de clientes — TB_CLIENTE e as filhas de pessoa, endereço, contato e referência.
 * Lista à esquerda; ficha com resumo, observação em destaque e abas à direita.
 */
const Clientes = (() => {
  let deps = {};
  const UFS = ['AC', 'AL', 'AP', 'AM', 'BA', 'CE', 'DF', 'ES', 'GO', 'MA', 'MT', 'MS', 'MG', 'PA', 'PB', 'PR', 'PE', 'PI', 'RJ', 'RN', 'RS', 'RO', 'RR', 'SC', 'SP', 'SE', 'TO'];
  let tipos = [];
  let tiposEnd = [];
  let vendedores = [];
  let tabelas = [];
  let opcoesCarregadas = false;
  let abertoId = 0;
  let atual = null;
  let resumoAtual = null;
  let abaAtual = 'dados';
  let filtro = { q: '', status: 'A', pessoa: '' };
  let timerBusca = null;
  let pedidoLista = 0;
  let pedidoResumo = 0;

  const $ = (sel, root = document) => root.querySelector(sel);
  const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];
  const esc = (s) => (deps.escapeHtml ? deps.escapeHtml(s) : String(s ?? '').replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`));
  const api = (...args) => deps.api(...args);
  const moeda = (v) => (Number(v) || 0).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });
  const numero = (v) => (Number(v) || 0).toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 });

  function dataBr(iso) {
    const m = String(iso || '').match(/^(\d{4})-(\d{2})-(\d{2})/);
    return m ? `${m[3]}/${m[2]}/${m[1]}` : '';
  }

  function hojeIso() {
    const h = GestorHora.partes();
    return `${h.y}-${String(h.m).padStart(2, '0')}-${String(h.d).padStart(2, '0')}`;
  }

  function diasEntre(isoA, isoB) {
    const a = Date.parse(`${isoA}T00:00:00Z`);
    const b = Date.parse(`${isoB}T00:00:00Z`);
    if (Number.isNaN(a) || Number.isNaN(b)) return null;
    return Math.round((b - a) / 86400000);
  }

  function haQuanto(iso) {
    const d = diasEntre(iso, hojeIso());
    if (d == null) return '';
    if (d <= 0) return 'hoje';
    if (d === 1) return 'ontem';
    if (d < 60) return `há ${d} dias`;
    const meses = Math.floor(d / 30.44);
    if (meses < 24) return `há ${meses} meses`;
    return `há ${Math.floor(d / 365.25)} anos`;
  }

  function iniciais(nome) {
    const partes = String(nome || '').trim().split(/\s+/).filter((p) => p.length > 2 || /^[A-ZÀ-Ú]/.test(p));
    const usar = partes.length ? partes : String(nome || '?').trim().split(/\s+/);
    const ini = (usar[0]?.[0] || '?') + (usar.length > 1 ? usar[usar.length - 1][0] : '');
    return ini.toUpperCase();
  }

  /* ---------- Filtros da lista ---------- */
  function chaveFiltro() {
    const id = deps.getUsuario?.()?.id;
    return id == null ? '' : `ge-clientes-filtro-${id}`;
  }

  function filtrosVazios() {
    return { q: '', status: 'A', pessoa: '' };
  }

  function lerFiltrosSalvos() {
    const chave = chaveFiltro();
    if (!chave) return filtrosVazios();
    try {
      return { ...filtrosVazios(), ...JSON.parse(sessionStorage.getItem(chave) || '{}') };
    } catch {
      return filtrosVazios();
    }
  }

  function gravarFiltros() {
    const chave = chaveFiltro();
    if (!chave) return;
    try { sessionStorage.setItem(chave, JSON.stringify(filtro)); } catch { /* ignore */ }
  }

  function pintarChips() {
    $$('.cli-chip[data-status]').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.status === filtro.status)));
    $$('.cli-chip[data-pessoa]').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.pessoa === filtro.pessoa)));
  }

  function aplicarFiltrosNaTela(f) {
    filtro = { ...filtrosVazios(), ...f };
    if ($('#cli-busca')) $('#cli-busca').value = filtro.q || '';
    pintarChips();
  }

  function limparFiltrosVisiveis() {
    aplicarFiltrosNaTela(filtrosVazios());
    fecharForm();
    const lista = $('#cli-lista');
    if (lista) lista.innerHTML = '';
    const total = $('#cli-total');
    if (total) total.textContent = '';
  }

  /* ---------- Lista ---------- */
  async function listar() {
    const lista = $('#cli-lista');
    if (!lista) return;
    filtro.q = $('#cli-busca')?.value || '';
    gravarFiltros();
    const meu = ++pedidoLista;
    if (!lista.children.length) lista.innerHTML = '<p class="cli-lista-nota">Carregando…</p>';
    const qs = new URLSearchParams({ q: filtro.q, status: filtro.status, pessoa: filtro.pessoa });
    const res = await api(`/clientes?${qs}`);
    if (meu !== pedidoLista) return;
    const total = $('#cli-total');
    if (!res.ok) {
      lista.innerHTML = `<p class="cli-lista-nota">${esc(res.error || 'Falha ao listar.')}</p>`;
      if (total) total.textContent = '';
      return;
    }
    const itens = res.itens || [];
    if (total) {
      const n = Number(res.total ?? itens.length);
      const rotulo = filtro.status === 'A' ? 'ativos' : filtro.status === 'I' ? 'inativos' : 'clientes';
      total.textContent = `${n.toLocaleString('pt-BR')} ${n === 1 ? rotulo.replace(/s$/, '') : rotulo}`;
    }
    if (!itens.length) {
      lista.innerHTML = '<p class="cli-lista-nota">Nenhum cliente neste filtro.</p>';
      return;
    }
    lista.innerHTML = itens.map((it) => {
      const doc = it.cnpj ? `CNPJ ${it.cnpj}` : it.cpf ? `CPF ${it.cpf}` : `Cód. ${it.id}`;
      const lugar = [it.cidade, it.uf].filter(Boolean).join('/');
      const etiquetas = [
        it.cnpj ? '<span class="cli-pill">PJ</span>' : '',
        it.status === 'I' ? '<span class="cli-pill">Inativo</span>' : '',
      ].join('');
      return `<button type="button" role="listitem" class="cli-item${it.id === abertoId ? ' is-ativo' : ''}" data-cli="${it.id}">
        <span class="cli-avatar" aria-hidden="true">${esc(iniciais(it.nome))}</span>
        <span class="cli-item-txt">
          <strong>${esc(it.nome)}${it.apelido ? ` <small>(${esc(it.apelido)})</small>` : ''}</strong>
          <span>${esc([doc, lugar].filter(Boolean).join(' · '))}</span>
        </span>
        <span class="cli-item-fim">${it.fone ? `<small>${esc(mascaraFone(it.fone))}</small>` : ''}${etiquetas}</span>
      </button>`;
    }).join('') + (itens.length >= (res.limite || 80)
      ? `<p class="cli-lista-nota">Mostrando ${itens.length}. Refine a busca para ver outros.</p>` : '');
  }

  function marcarNaLista() {
    $$('#cli-lista .cli-item').forEach((el) => el.classList.toggle('is-ativo', Number(el.dataset.cli) === abertoId));
  }

  /* ---------- Opções ---------- */
  async function carregarOpcoes() {
    if (opcoesCarregadas) return;
    const res = await api('/clientes/opcoes');
    if (!res.ok) return;
    tipos = res.tipos || [];
    tiposEnd = res.enderecos || [];
    vendedores = res.vendedores || [];
    tabelas = res.tabelas || [];
    opcoesCarregadas = true;
  }

  function opcoesSelect(sel, itens, atualId, rotulo) {
    if (!sel) return;
    const valor = atualId == null ? '' : String(atualId);
    let html = '<option value="">—</option>' + itens.map((i) =>
      `<option value="${i.id}">${esc(i[rotulo])}</option>`).join('');
    if (valor && !itens.some((i) => String(i.id) === valor)) html += `<option value="${esc(valor)}">Código ${esc(valor)}</option>`;
    sel.innerHTML = html;
    sel.value = valor;
  }

  function opcoesUf(atualUf) {
    const uf = String(atualUf || '').trim().toUpperCase();
    return `<option value="">UF</option>${UFS.map((s) => `<option value="${s}" ${s === uf ? 'selected' : ''}>${s}</option>`).join('')}`;
  }

  /* ---------- Máscaras ---------- */
  function mascaraCep(v) {
    const d = String(v || '').replace(/\D/g, '').slice(0, 8);
    return d.length > 5 ? `${d.slice(0, 5)}-${d.slice(5)}` : d;
  }

  function mascaraCpf(v) {
    const d = String(v || '').replace(/\D/g, '').slice(0, 11);
    if (d.length > 9) return `${d.slice(0, 3)}.${d.slice(3, 6)}.${d.slice(6, 9)}-${d.slice(9)}`;
    if (d.length > 6) return `${d.slice(0, 3)}.${d.slice(3, 6)}.${d.slice(6)}`;
    if (d.length > 3) return `${d.slice(0, 3)}.${d.slice(3)}`;
    return d;
  }

  function mascaraCnpj(v) {
    const d = String(v || '').replace(/\D/g, '').slice(0, 14);
    if (d.length > 12) return `${d.slice(0, 2)}.${d.slice(2, 5)}.${d.slice(5, 8)}/${d.slice(8, 12)}-${d.slice(12)}`;
    if (d.length > 8) return `${d.slice(0, 2)}.${d.slice(2, 5)}.${d.slice(5, 8)}/${d.slice(8)}`;
    if (d.length > 5) return `${d.slice(0, 2)}.${d.slice(2, 5)}.${d.slice(5)}`;
    if (d.length > 2) return `${d.slice(0, 2)}.${d.slice(2)}`;
    return d;
  }

  function mascaraFone(v) {
    const d = String(v || '').replace(/\D/g, '').slice(0, 11);
    if (d.length > 10) return `(${d.slice(0, 2)}) ${d.slice(2, 7)}-${d.slice(7)}`;
    if (d.length > 6) return `(${d.slice(0, 2)}) ${d.slice(2, 6)}-${d.slice(6)}`;
    if (d.length > 2) return `(${d.slice(0, 2)}) ${d.slice(2)}`;
    return d;
  }

  function ligarMascara(el, fn) {
    if (!el || el.dataset.mask === '1') return;
    el.dataset.mask = '1';
    el.addEventListener('input', () => {
      const pos = el.selectionStart || 0;
      const antes = el.value.length;
      el.value = fn(el.value);
      const p = Math.max(0, pos + (el.value.length - antes));
      if (document.activeElement === el) el.setSelectionRange(p, p);
    });
  }

  /* ---------- Cidade ---------- */
  function ligarCidade(input, ufSelGetter) {
    if (!input || input.dataset.cidade === '1') return;
    input.dataset.cidade = '1';
    let timer = null;
    const caixa = () => {
      let box = input.parentElement?.querySelector('.cli-sugestoes');
      if (!box) {
        box = document.createElement('div');
        box.className = 'cli-sugestoes';
        input.parentElement?.appendChild(box);
      }
      return box;
    };
    input.addEventListener('blur', () => setTimeout(() => { caixa().innerHTML = ''; }, 200));
    input.addEventListener('input', () => {
      input.dataset.idCidade = '';
      clearTimeout(timer);
      timer = setTimeout(async () => {
        const q = input.value.trim();
        const box = caixa();
        if (q.length < 2) { box.innerHTML = ''; return; }
        const uf = ufSelGetter()?.value || '';
        const res = await api(`/clientes/cidades?q=${encodeURIComponent(q)}&uf=${encodeURIComponent(uf)}`);
        const itens = res.itens || [];
        box.innerHTML = itens.map((c) =>
          `<button type="button" data-id="${c.id}" data-nome="${esc(c.nome)}" data-uf="${esc(c.uf)}">${esc(c.nome)} - ${esc(c.uf)}</button>`).join('')
          || '<p>Nenhuma cidade.</p>';
        box.querySelectorAll('[data-id]').forEach((btn) => {
          btn.addEventListener('mousedown', (e) => e.preventDefault());
          btn.addEventListener('click', () => {
            input.value = btn.dataset.nome;
            input.dataset.idCidade = btn.dataset.id;
            input.dataset.uf = btn.dataset.uf || '';
            const ufSel = ufSelGetter();
            if (ufSel && btn.dataset.uf) ufSel.value = btn.dataset.uf;
            box.innerHTML = '';
          });
        });
      }, 250);
    });
  }

  function ligarTrocaUf(ufSel, cidade) {
    if (!ufSel || ufSel.dataset.troca === '1') return;
    ufSel.dataset.troca = '1';
    ufSel.addEventListener('change', () => {
      if (cidade && cidade.dataset.uf && cidade.dataset.uf !== ufSel.value) {
        cidade.value = '';
        cidade.dataset.idCidade = '';
        cidade.dataset.uf = '';
      }
    });
  }

  /* ---------- Linhas repetidas ---------- */
  function linhaEndereco(end = {}) {
    const tipo = Number(end.tipoend) === 1 ? 1 : 2;
    const tiposHtml = (tiposEnd.length ? tiposEnd : [{ id: 2, descricao: 'Entrega' }, { id: 1, descricao: 'Cobrança' }])
      .map((t) => `<option value="${t.id}" ${Number(t.id) === tipo ? 'selected' : ''}>${esc(t.descricao)}</option>`).join('');
    return `<div class="cli-linha cli-linha-end" data-end>
      <label class="cli-f">Uso<select data-k="tipoend">${tiposHtml}</select></label>
      <label class="cli-f">CEP<input data-k="cep" value="${esc(end.cep || '')}" inputmode="numeric" maxlength="9" placeholder="00000-000" /></label>
      <label class="cli-f s2" style="grid-column: span 3">Logradouro<input data-k="logradouro" value="${esc(end.logradouro || '')}" maxlength="40" /></label>
      <label class="cli-f">Número<input data-k="numero" value="${esc(end.numero || '')}" maxlength="5" /></label>
      <label class="cli-f" style="grid-column: span 2">Complemento<input data-k="complemento" value="${esc(end.complemento || '')}" maxlength="30" /></label>
      <label class="cli-f" style="grid-column: span 2">Bairro<input data-k="bairro" value="${esc(end.bairro || '')}" maxlength="35" /></label>
      <label class="cli-f">UF<select data-k="uf">${opcoesUf(end.uf)}</select></label>
      <label class="cli-f" style="grid-column: span 4">Cidade
        <input data-k="cidade" value="${esc(end.cidade || '')}" data-id-cidade="${end.id_cidade || ''}" data-uf="${esc(end.uf || '')}" autocomplete="off" placeholder="Digite para buscar" />
      </label>
      <button type="button" class="btn small" data-rm aria-label="Remover este endereço">Remover</button>
      <input type="hidden" data-k="end_tipo" value="${esc(end.end_tipo || '')}" />
    </div>`;
  }

  function linhaContato(c = {}) {
    return `<div class="cli-linha cli-linha-cont" data-contato>
      <label class="cli-f">Nome<input data-k="nome" value="${esc(c.nome || '')}" maxlength="60" /></label>
      <label class="cli-f">Telefone<input data-k="fone" value="${esc(mascaraFone(c.fone))}" maxlength="15" inputmode="tel" /></label>
      <label class="cli-f">E-mail<input data-k="email" value="${esc(c.email || '')}" maxlength="100" type="email" /></label>
      <button type="button" class="btn small" data-rm aria-label="Remover este contato">Remover</button>
    </div>`;
  }

  function linhaReferencia(r = {}) {
    return `<div class="cli-linha cli-linha-ref" data-ref>
      <label class="cli-f">Nome<input data-k="nome" value="${esc(r.nome || '')}" maxlength="40" /></label>
      <label class="cli-f">Telefone<input data-k="fone" value="${esc(mascaraFone(r.fone))}" maxlength="15" inputmode="tel" /></label>
      <button type="button" class="btn small" data-rm aria-label="Remover esta referência">Remover</button>
    </div>`;
  }

  function prepararLinhas(box) {
    if (!box) return;
    box.querySelectorAll('.cli-linha').forEach((linha) => {
      if (linha.dataset.pronta === '1') return;
      linha.dataset.pronta = '1';
      linha.querySelector('[data-rm]')?.addEventListener('click', () => { linha.remove(); contarAbas(); });
      linha.querySelectorAll('[data-k="fone"]').forEach((el) => ligarMascara(el, mascaraFone));
      const cep = linha.querySelector('[data-k="cep"]');
      if (cep) ligarMascara(cep, mascaraCep);
      const cidade = linha.querySelector('[data-k="cidade"]');
      const uf = linha.querySelector('[data-k="uf"]');
      if (cidade) {
        ligarCidade(cidade, () => uf);
        ligarTrocaUf(uf, cidade);
      }
    });
  }

  function lerLinhas(box, chaves) {
    if (!box) return [];
    return [...box.querySelectorAll('.cli-linha')].map((linha) => {
      const item = {};
      for (const k of chaves) {
        const el = linha.querySelector(`[data-k="${k}"]`);
        item[k] = el?.value || '';
        if (k === 'cidade' && el) item.id_cidade = el.dataset.idCidade || '';
      }
      return item;
    });
  }

  function contarAbas() {
    const ends = 1 + $$('#cli-ends .cli-linha').length;
    const conts = $$('#cli-contatos .cli-linha').length + $$('#cli-refs .cli-linha').length;
    const abaEnd = $('.cli-aba[data-aba="end"]');
    const abaCont = $('.cli-aba[data-aba="cont"]');
    if (abaEnd) abaEnd.textContent = `Endereços (${ends})`;
    if (abaCont) abaCont.textContent = conts ? `Contatos (${conts})` : 'Contatos';
  }

  /* ---------- Abas ---------- */
  function mostrarAbaFicha(aba) {
    abaAtual = aba || 'dados';
    $$('.cli-aba').forEach((b) => b.setAttribute('aria-selected', String(b.dataset.aba === abaAtual)));
    $$('.cli-painel').forEach((p) => { p.hidden = p.dataset.painel !== abaAtual; });
  }

  /* ---------- Pessoa ---------- */
  function definirPessoa(tipo) {
    const pj = tipo === 'pj';
    const campo = $('#cli-pessoa-tipo');
    if (campo) campo.value = pj ? 'pj' : 'pf';
    $$('[data-pessoa-tipo]').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.pessoaTipo === (pj ? 'pj' : 'pf'))));
    ['cli-bloco-pf', 'cli-bloco-pf-mais'].forEach((id) => { const el = document.getElementById(id); if (el) el.hidden = pj; });
    ['cli-bloco-pj', 'cli-bloco-pj-mais'].forEach((id) => { const el = document.getElementById(id); if (el) el.hidden = !pj; });
    atualizarTopo();
  }

  /* ---------- Aniversário e idade ---------- */
  function classificarNascimento(iso) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(String(iso || ''))) return '';
    const mes = Number(iso.slice(5, 7));
    const dia = Number(iso.slice(8, 10));
    const prova = new Date(Date.UTC(2000, mes - 1, dia));
    if (prova.getUTCMonth() !== mes - 1 || prova.getUTCDate() !== dia) return '';
    const hoje = GestorHora.partes();
    const quando = `${String(dia).padStart(2, '0')}/${String(mes).padStart(2, '0')}`;
    if (mes === hoje.m && dia === hoje.d) return 'Aniversário hoje';
    const hojeUtc = Date.UTC(hoje.y, hoje.m - 1, hoje.d);
    const inicio = hojeUtc - ((hoje.diaSemana + 6) % 7) * 86400000;
    for (let i = 0; i < 7; i += 1) {
      const dt = new Date(inicio + i * 86400000);
      if (dt.getUTCMonth() + 1 === mes && dt.getUTCDate() === dia) return `Aniversário nesta semana (${quando})`;
    }
    if (mes === hoje.m) return `Aniversário neste mês (${quando})`;
    return '';
  }

  function idade(iso) {
    const m = String(iso || '').match(/^(\d{4})-(\d{2})-(\d{2})$/);
    if (!m) return null;
    const h = GestorHora.partes();
    let anos = h.y - Number(m[1]);
    if (h.m < Number(m[2]) || (h.m === Number(m[2]) && h.d < Number(m[3]))) anos -= 1;
    return anos >= 0 && anos < 130 ? anos : null;
  }

  function atualizarIdade() {
    const iso = $('#cli-nascimento')?.value || '';
    const anos = idade(iso);
    const el = $('#cli-idade');
    if (el) el.textContent = anos == null ? '—' : `${anos} ${anos === 1 ? 'ano' : 'anos'}`;
    const aviso = $('#cli-aniv-aviso');
    const txt = classificarNascimento(iso);
    if (aviso) { aviso.textContent = txt; aviso.hidden = !txt; }
  }

  /* ---------- Topo, observação e resumo ---------- */
  function celularDigitos() {
    const d = String($('#cli-celular')?.value || '').replace(/\D/g, '');
    return d.length >= 10 ? d : '';
  }

  function atualizarTopo() {
    const nome = $('#cli-nome')?.value.trim() || '';
    const titulo = $('#cli-titulo');
    if (titulo) titulo.textContent = abertoId ? (nome || `Cliente ${abertoId}`) : (nome || 'Novo cliente');
    const av = $('#cli-avatar');
    if (av) av.textContent = nome ? iniciais(nome) : '+';
    const pill = $('#cli-pill-status');
    if (pill) {
      const ativo = ($('#cli-status-form')?.value || 'A') !== 'I';
      pill.hidden = !abertoId;
      pill.textContent = ativo ? 'Ativo' : 'Inativo';
      pill.className = `cli-pill ${ativo ? 'cli-pill-ok' : ''}`;
    }
    const sub = $('#cli-topo-sub');
    if (sub) {
      const pj = $('#cli-pessoa-tipo')?.value === 'pj';
      const tipoTxt = $('#cli-tipo')?.selectedOptions?.[0]?.value ? $('#cli-tipo').selectedOptions[0].textContent : '';
      const vendTxt = $('#cli-vendedor')?.selectedOptions?.[0]?.value ? $('#cli-vendedor').selectedOptions[0].textContent : '';
      const apelido = $('#cli-apelido')?.value.trim();
      sub.textContent = [
        abertoId ? `Código ${abertoId}` : 'Cadastro novo',
        pj ? 'Pessoa jurídica' : 'Pessoa física',
        tipoTxt,
        apelido ? `chama de “${apelido}”` : '',
        vendTxt ? `vendedor ${vendTxt}` : '',
      ].filter(Boolean).join(' · ');
    }
    const wa = $('#cli-wa');
    if (wa) wa.hidden = !abertoId || !celularDigitos();
    const os = $('#cli-nova-os');
    if (os) os.hidden = !abertoId || !deps.servicosAtivo?.();
  }

  function atualizarObsAviso() {
    const txt = ($('#cli-obs')?.value || '').trim();
    const box = $('#cli-obs-aviso');
    if (box) box.hidden = !txt || !abertoId;
    const span = $('#cli-obs-texto');
    if (span) span.textContent = txt;
  }

  function atualizarCredito() {
    const box = $('#cli-credito-uso');
    if (!box) return;
    const limite = lerValor($('#cli-limite')?.value);
    const usado = resumoAtual?.receber?.disponivel ? Number(resumoAtual.receber.total) || 0 : null;
    if (!limite || usado == null) { box.hidden = true; return; }
    const pct = Math.min(100, Math.round((usado / limite) * 100));
    box.hidden = false;
    box.innerHTML = `<div class="cli-credito-txt"><span>Usado ${moeda(usado)}</span><span>${usado > limite ? `Passou ${moeda(usado - limite)}` : `Disponível ${moeda(limite - usado)}`}</span></div>
      <div class="cli-barra${usado > limite ? ' is-estouro' : ''}" role="img" aria-label="${pct}% do limite usado"><i style="width:${pct}%"></i></div>`;
  }

  function pintarResumo() {
    const box = $('#cli-resumo');
    if (!box) return;
    if (!abertoId || !atual) { box.hidden = true; box.innerHTML = ''; return; }
    const r = resumoAtual;
    const ult = atual.ultima_compra || r?.vendas?.[0]?.data || '';
    const limite = Number(atual.limite) || 0;
    const aberto = r?.receber?.disponivel ? r.receber : null;
    const cartoes = [
      { rot: 'Cliente desde', val: dataBr(atual.cadastro) || '—', sub: atual.cadastro ? haQuanto(atual.cadastro) : '' },
      { rot: 'Última compra', val: dataBr(ult) || '—', sub: ult ? haQuanto(ult) : 'nenhuma compra' },
      { rot: 'Compras em 12 meses', val: r ? moeda(r.compras_12m?.valor) : '…', sub: r ? `${r.compras_12m?.vendas || 0} ${r.compras_12m?.vendas === 1 ? 'venda' : 'vendas'}` : '' },
      { rot: 'Limite de crédito', val: limite ? moeda(limite) : 'Sem limite', sub: limite && aberto ? `${moeda(Math.max(0, limite - aberto.total))} disponível` : '' },
    ];
    if (aberto) {
      const vencidas = aberto.contas.filter((c) => c.vencida).length;
      cartoes.push({
        rot: 'Em aberto',
        val: moeda(aberto.total),
        sub: vencidas ? `${vencidas} ${vencidas === 1 ? 'parcela vencida' : 'parcelas vencidas'}` : (aberto.contas.length ? 'nada vencido' : 'nenhuma conta'),
        alerta: vencidas > 0,
      });
    }
    box.hidden = false;
    box.innerHTML = cartoes.map((c) => `<div class="cli-card${c.alerta ? ' is-alerta' : ''}">
      <span>${esc(c.rot)}</span><strong>${esc(c.val)}</strong>${c.sub ? `<small>${esc(c.sub)}</small>` : ''}</div>`).join('');
  }

  function pintarFinanceiroEHistorico() {
    const r = resumoAtual;
    const rec = $('#cli-receber');
    if (rec) {
      if (!abertoId) rec.innerHTML = '<p class="cli-vazio-p">Grave o cliente para ver as contas.</p>';
      else if (!r) rec.innerHTML = '<p class="cli-vazio-p">Carregando…</p>';
      else if (!r.receber?.disponivel) rec.innerHTML = '<p class="cli-vazio-p">Esta base não tem contas a receber.</p>';
      else if (!r.receber.contas.length) rec.innerHTML = '<p class="cli-vazio-p">Nenhuma conta em aberto.</p>';
      else {
        const hoje = hojeIso();
        rec.innerHTML = `<div class="cli-tab-wrap"><table class="cli-tab">
          <thead><tr><th scope="col">Documento</th><th scope="col">Vencimento</th><th scope="col" class="num">Valor</th><th scope="col">Situação</th></tr></thead>
          <tbody>${r.receber.contas.map((c) => {
            const d = diasEntre(c.vencimento, hoje);
            const sit = c.vencida
              ? `<span class="cli-pill cli-pill-vermelho">Vencida há ${d} ${d === 1 ? 'dia' : 'dias'}</span>`
              : '<span class="cli-pill">A vencer</span>';
            return `<tr><td>${esc(c.documento || `Título ${c.id}`)}</td><td>${dataBr(c.vencimento)}</td><td class="num">${moeda(c.valor)}</td><td>${sit}</td></tr>`;
          }).join('')}</tbody>
          <tfoot><tr><td colspan="2">Total</td><td class="num">${moeda(r.receber.total)}</td><td></td></tr></tfoot>
        </table></div>`;
      }
    }
    const vendas = $('#cli-hist-vendas');
    if (vendas) {
      if (!abertoId) vendas.innerHTML = '<p class="cli-vazio-p">Cadastro novo, ainda sem vendas.</p>';
      else if (!r) vendas.innerHTML = '<p class="cli-vazio-p">Carregando…</p>';
      else if (!r.vendas?.length) vendas.innerHTML = '<p class="cli-vazio-p">Nenhuma venda para este cliente.</p>';
      else {
        vendas.innerHTML = `<div class="cli-tab-wrap"><table class="cli-tab">
          <thead><tr><th scope="col">Data</th><th scope="col">Documento</th><th scope="col" class="num">Itens</th><th scope="col" class="num">Total</th></tr></thead>
          <tbody>${r.vendas.map((v) => `<tr><td>${dataBr(v.data)}</td><td>${esc(v.documento)}</td><td class="num">${v.itens}</td><td class="num">${moeda(v.valor)}</td></tr>`).join('')}</tbody>
        </table></div>`;
      }
    }
    const osCard = $('#cli-hist-os-card');
    const os = $('#cli-hist-os');
    const mostrarOs = !!deps.servicosAtivo?.();
    if (osCard) osCard.hidden = !mostrarOs;
    if (os && mostrarOs) {
      os.innerHTML = !r ? '<p class="cli-vazio-p">…</p>' : (r.os?.length
        ? `<ul class="cli-hist-lista">${r.os.map((o) => `<li><span>O.S ${o.id}${o.equipamento ? ` · ${esc(o.equipamento)}` : ''}<br /><small>${dataBr(o.data)}</small></span><span class="cli-pill ${o.status === 'Cancelada' ? '' : o.final ? 'cli-pill-ok' : 'cli-pill-azul'}">${esc(o.status || '—')}</span></li>`).join('')}</ul>`
        : '<p class="cli-vazio-p">Nenhuma O.S.</p>');
    }
    const ped = $('#cli-hist-pedidos');
    if (ped) {
      ped.innerHTML = !abertoId || !r ? '<p class="cli-vazio-p">—</p>' : (r.pedidos?.length
        ? `<ul class="cli-hist-lista">${r.pedidos.map((p) => `<li><span>Pedido ${p.id}<br /><small>${dataBr(p.data)}</small></span><span class="cli-pill">${esc(p.status || '—')}</span></li>`).join('')}</ul>`
        : '<p class="cli-vazio-p">Nenhum pedido.</p>');
    }
    atualizarCredito();
  }

  async function carregarResumo(id) {
    const meu = ++pedidoResumo;
    resumoAtual = null;
    pintarResumo();
    pintarFinanceiroEHistorico();
    if (!id) return;
    const res = await api(`/clientes/${encodeURIComponent(id)}/resumo`);
    if (meu !== pedidoResumo || id !== abertoId) return;
    resumoAtual = res.ok ? res : { compras_12m: { valor: 0, vendas: 0 }, vendas: [], receber: { disponivel: false }, os: [], pedidos: [] };
    pintarResumo();
    pintarFinanceiroEHistorico();
  }

  /* ---------- Ficha ---------- */
  function setVal(id, valor) {
    const el = document.getElementById(id);
    if (el) el.value = valor == null ? '' : String(valor);
  }

  function lerValor(v) {
    let s = String(v ?? '').replace(/[^\d,.-]/g, '');
    if (s.includes(',')) s = s.replace(/\./g, '').replace(',', '.');
    const n = Number(s);
    return Number.isFinite(n) ? n : 0;
  }

  function preencherTipoLogradouro(valorAtual) {
    const sel = $('#cli-end-tipo');
    if (!sel) return;
    const valor = String(valorAtual || '').trim();
    const tem = [...sel.options].some((op) => op.value.toLowerCase() === valor.toLowerCase());
    if (valor && !tem) {
      const op = document.createElement('option');
      op.value = valor;
      op.textContent = valor;
      sel.appendChild(op);
    }
    sel.value = [...sel.options].find((op) => op.value.toLowerCase() === valor.toLowerCase())?.value || '';
  }

  function abrirForm(cliente) {
    const form = $('#cli-form');
    const vazio = $('#cli-vazio');
    if (form) form.hidden = false;
    if (vazio) vazio.hidden = true;
    $('#cli-aba-cadastro')?.classList.add('is-aberto');
    atual = cliente || null;
    abertoId = cliente?.id || 0;
    const c = cliente || {};
    setVal('cli-nome', c.nome);
    setVal('cli-apelido', c.apelido);
    setVal('cli-status-form', c.status === 'I' ? 'I' : 'A');
    opcoesSelect($('#cli-tipo'), tipos, c.id_tipo, 'descricao');
    opcoesSelect($('#cli-vendedor'), vendedores, c.id_vendedor, 'nome');
    opcoesSelect($('#cli-tabela'), tabelas, c.id_tab_preco, 'descricao');
    const tabWrap = $('#cli-tabela-wrap');
    if (tabWrap) tabWrap.hidden = !tabelas.length && !c.id_tab_preco;
    setVal('cli-cpf', c.cpf);
    setVal('cli-identidade', c.identidade);
    setVal('cli-nascimento', c.nascimento);
    setVal('cli-natur', c.naturalidade);
    setVal('cli-profissao', c.profissao);
    setVal('cli-local-trab', c.local_trab);
    setVal('cli-renda', c.renda ? numero(c.renda) : '');
    setVal('cli-admissao', c.admissao);
    setVal('cli-pai', c.nome_pai);
    setVal('cli-mae', c.nome_mae);
    setVal('cli-cnpj', c.cnpj);
    setVal('cli-fantasia', c.fantasia);
    setVal('cli-ie', c.insc_estadual);
    setVal('cli-im', c.insc_municipal);
    setVal('cli-suframa', c.suframa);
    setVal('cli-ind-ie', c.ind_ie);
    setVal('cli-abertura', c.abertura);
    setVal('cli-responsavel', c.responsavel);
    setVal('cli-obs', c.obs);
    setVal('cli-aviso', c.aviso_venda);
    setVal('cli-inf-nfe', c.inf_nfe);
    setVal('cli-cep', c.cep);
    preencherTipoLogradouro(c.end_tipo);
    setVal('cli-logradouro', c.logradouro);
    setVal('cli-numero', c.numero);
    setVal('cli-comple', c.complemento);
    setVal('cli-bairro', c.bairro);
    const uf = $('#cli-uf');
    if (uf) { uf.innerHTML = opcoesUf(c.uf); uf.value = String(c.uf || '').trim().toUpperCase(); }
    const cidade = $('#cli-cidade');
    if (cidade) {
      cidade.value = c.cidade || '';
      cidade.dataset.idCidade = c.id_cidade || '';
      cidade.dataset.uf = String(c.uf || '').trim().toUpperCase();
    }
    setVal('cli-celular', mascaraFone(c.celular));
    setVal('cli-residencial', mascaraFone(c.residencial));
    setVal('cli-comercial', mascaraFone(c.comercial));
    setVal('cli-fax', mascaraFone(c.fax));
    setVal('cli-email', c.email);
    setVal('cli-email-nfe', c.email_nfe);
    setVal('cli-email-adic', c.email_adic);
    setVal('cli-contato', c.contato);
    setVal('cli-limite', c.limite ? numero(c.limite) : '');
    setVal('cli-analisa-limite', c.analisa_limite ? 'S' : 'N');
    const dia = $('#cli-dia-vencto');
    if (dia) {
      dia.innerHTML = '<option value="">—</option>' + Array.from({ length: 31 }, (_, i) => `<option value="${i + 1}">${i + 1}</option>`).join('');
      dia.value = c.dia_vencto ? String(c.dia_vencto) : '';
    }
    setVal('cli-produtor', c.produtor_rural ? 'S' : 'N');

    const ends = $('#cli-ends');
    if (ends) { ends.innerHTML = (c.enderecos || []).map(linhaEndereco).join(''); prepararLinhas(ends); }
    const conts = $('#cli-contatos');
    if (conts) { conts.innerHTML = (c.contatos || []).map(linhaContato).join(''); prepararLinhas(conts); }
    const refs = $('#cli-refs');
    if (refs) { refs.innerHTML = (c.referencias || []).map(linhaReferencia).join(''); prepararLinhas(refs); }

    const rod = $('#cli-rodape-info');
    if (rod) rod.textContent = abertoId ? (c.cadastro ? `Cadastrado em ${dataBr(c.cadastro)}` : '') : 'Cadastro novo';
    const salvar = $('#cli-salvar');
    if (salvar) salvar.textContent = abertoId ? 'Salvar alterações' : 'Cadastrar cliente';
    mostrarMsg('');
    definirPessoa(c.pessoa === 'pj' ? 'pj' : 'pf');
    mostrarAbaFicha('dados');
    contarAbas();
    atualizarIdade();
    atualizarObsAviso();
    atualizarTopo();
    marcarNaLista();
    carregarResumo(abertoId);
    if (!abertoId) $('#cli-nome')?.focus();
  }

  function fecharForm() {
    abertoId = 0;
    atual = null;
    resumoAtual = null;
    const form = $('#cli-form');
    const vazio = $('#cli-vazio');
    if (form) form.hidden = true;
    if (vazio) vazio.hidden = false;
    $('#cli-aba-cadastro')?.classList.remove('is-aberto');
    marcarNaLista();
  }

  async function abrir(id) {
    await carregarOpcoes();
    const res = await api(`/clientes/${encodeURIComponent(id)}`);
    if (!res.ok) {
      deps.showMsg?.(res.error || 'Não foi possível abrir o cliente.');
      return;
    }
    abrirForm(res.cliente);
    if (window.matchMedia?.('(max-width: 900px)').matches) window.scrollTo({ top: 0 });
  }

  function corpo() {
    const cidade = $('#cli-cidade');
    const v = (id) => document.getElementById(id)?.value || '';
    return {
      id: abertoId || undefined,
      nome: v('cli-nome'),
      apelido: v('cli-apelido'),
      status: v('cli-status-form') || 'A',
      id_tipo: v('cli-tipo'),
      id_vendedor: v('cli-vendedor'),
      ...(($('#cli-tabela-wrap')?.hidden) ? {} : { id_tab_preco: v('cli-tabela') }),
      pessoa: v('cli-pessoa-tipo') || 'pf',
      cpf: v('cli-cpf'),
      identidade: v('cli-identidade'),
      nascimento: v('cli-nascimento'),
      naturalidade: v('cli-natur'),
      profissao: v('cli-profissao'),
      local_trab: v('cli-local-trab'),
      renda: v('cli-renda'),
      admissao: v('cli-admissao'),
      nome_pai: v('cli-pai'),
      nome_mae: v('cli-mae'),
      cnpj: v('cli-cnpj'),
      fantasia: v('cli-fantasia'),
      insc_estadual: v('cli-ie'),
      insc_municipal: v('cli-im'),
      suframa: v('cli-suframa'),
      ind_ie: v('cli-ind-ie'),
      abertura: v('cli-abertura'),
      responsavel: v('cli-responsavel'),
      obs: v('cli-obs'),
      aviso_venda: v('cli-aviso'),
      inf_nfe: v('cli-inf-nfe'),
      contato: v('cli-contato'),
      celular: v('cli-celular'),
      residencial: v('cli-residencial'),
      comercial: v('cli-comercial'),
      fax: v('cli-fax'),
      email: v('cli-email'),
      email_nfe: v('cli-email-nfe'),
      email_adic: v('cli-email-adic'),
      limite: v('cli-limite'),
      analisa_limite: v('cli-analisa-limite') === 'S',
      dia_vencto: v('cli-dia-vencto'),
      produtor_rural: v('cli-produtor') === 'S',
      cep: v('cli-cep'),
      end_tipo: v('cli-end-tipo'),
      logradouro: v('cli-logradouro'),
      numero: v('cli-numero'),
      bairro: v('cli-bairro'),
      complemento: v('cli-comple'),
      id_cidade: cidade?.dataset.idCidade || '',
      enderecos: lerLinhas($('#cli-ends'), ['tipoend', 'cep', 'end_tipo', 'logradouro', 'numero', 'complemento', 'bairro', 'cidade']).map((e) => ({
        tipoend: e.tipoend,
        cep: e.cep,
        end_tipo: e.end_tipo,
        logradouro: e.logradouro,
        numero: e.numero,
        complemento: e.complemento,
        bairro: e.bairro,
        id_cidade: e.id_cidade,
      })),
      contatos: lerLinhas($('#cli-contatos'), ['nome', 'fone', 'email']),
      referencias: lerLinhas($('#cli-refs'), ['nome', 'fone']),
    };
  }

  function mostrarMsg(txt, tipo) {
    const msg = $('#cli-msg');
    if (!msg) return;
    msg.textContent = txt || '';
    msg.className = `cli-msg${tipo ? ` is-${tipo}` : ''}`;
  }

  /** Leva o erro para a aba do campo que precisa de correção. */
  function abaDoErro(texto) {
    const t = String(texto || '').toLowerCase();
    if (/cep|cidade|logradouro/.test(t)) return 'end';
    if (/limite|vencimento|valor inválido/.test(t)) return 'fin';
    return 'dados';
  }

  async function salvar() {
    const btn = $('#cli-salvar');
    if (!($('#cli-nome')?.value || '').trim()) {
      mostrarAbaFicha('dados');
      mostrarMsg('Informe o nome do cliente.', 'erro');
      $('#cli-nome')?.focus();
      return;
    }
    if (btn) btn.disabled = true;
    mostrarMsg('Gravando…');
    const res = await api('/clientes', { method: 'POST', body: corpo() });
    if (btn) btn.disabled = false;
    if (!res.ok) {
      mostrarAbaFicha(abaDoErro(res.error));
      mostrarMsg(res.error || 'Não foi possível gravar.', 'erro');
      return;
    }
    const aba = abaAtual;
    abertoId = res.id;
    if (res.cliente) abrirForm(res.cliente);
    mostrarAbaFicha(aba);
    mostrarMsg(`Cliente ${res.id} gravado.`, 'ok');
    listar();
  }

  /* ---------- Aniversariantes (aba própria) ---------- */
  function mostrarAba(aba) {
    const qual = aba === 'aniversario' ? 'aniversario' : 'cadastro';
    document.querySelectorAll('#cli-abas .tab').forEach((b) => {
      b.classList.toggle('active', b.dataset.cliAba === qual);
    });
    const cad = $('#cli-aba-cadastro');
    const aniv = $('#cli-aba-aniversario');
    if (cad) cad.hidden = qual !== 'cadastro';
    if (aniv) aniv.hidden = qual !== 'aniversario';
    if (qual === 'aniversario') carregarAniversariantes();
  }

  async function carregarAniversariantes() {
    const lista = $('#cli-aniv-lista');
    if (!lista) return;
    lista.innerHTML = '<p class="hint">Carregando…</p>';
    const res = await api('/clientes/aniversariantes');
    if (!res.ok) {
      lista.innerHTML = `<p class="hint">${esc(res.error || 'Não foi possível listar os aniversariantes.')}</p>`;
      return;
    }
    const icone = `<svg viewBox="0 0 24 24" aria-hidden="true"><path fill="currentColor" d="M12.04 2C6.58 2 2.15 6.4 2.15 11.83c0 1.74.46 3.44 1.34 4.94L2 22l5.39-1.41a10 10 0 0 0 4.65 1.18h.01c5.46 0 9.89-4.4 9.89-9.83C21.94 6.4 17.5 2 12.04 2zm0 17.96h-.01a8.2 8.2 0 0 1-4.18-1.15l-.3-.18-3.2.84.85-3.12-.2-.32a8.16 8.16 0 0 1-1.25-4.36c0-4.52 3.7-8.2 8.24-8.2 2.2 0 4.27.86 5.82 2.41a8.14 8.14 0 0 1 2.41 5.8c0 4.53-3.7 8.21-8.18 8.21zm4.5-6.15c-.25-.12-1.46-.72-1.68-.8-.23-.08-.39-.12-.56.12-.16.25-.64.8-.79.96-.14.17-.29.19-.54.06-.25-.12-1.05-.39-2-1.23-.74-.66-1.24-1.47-1.38-1.72-.15-.25-.02-.38.1-.5.11-.11.25-.29.37-.43.12-.14.16-.25.25-.41.08-.17.04-.31-.02-.43-.06-.12-.56-1.34-.76-1.84-.2-.48-.41-.42-.56-.42h-.48c-.17 0-.43.06-.66.31-.23.25-.86.84-.86 2.05s.88 2.38 1 2.54c.12.17 1.73 2.64 4.2 3.7.59.25 1.05.4 1.41.52.59.19 1.13.16 1.56.1.48-.07 1.46-.6 1.67-1.18.21-.58.21-1.07.14-1.18-.06-.1-.23-.16-.48-.28z"/></svg>`;
    const porId = new Map();
    const card = (it) => {
      porId.set(it.id, it);
      const acao = `<button type="button" class="cli-wa" data-aniv="${it.id}" aria-label="Enviar pelo WhatsApp da loja">${icone}</button>`;
      return `
      <article class="cond-card cli-aniv-card">
        <span class="cond-card-top"><strong>${esc(it.nome)}</strong><span class="cond-pill">${esc(it.quando || '')}</span></span>
        <span class="hint">${esc(it.apelido ? `Apelido ${it.apelido}` : it.nome)}</span>
        <p class="hint">${esc(it.mensagem || '')}</p>
        <div class="cli-aniv-acoes">${acao}</div>
      </article>`;
    };
    const grupo = (titulo, itens, extra) => `
      <section class="cli-aniv-grupo${extra ? ` ${extra}` : ''}">
        <h3>${titulo}</h3>
        <div class="cli-aniv-cards">${(itens || []).length ? itens.map(card).join('') : '<p class="empty">Nenhum cliente.</p>'}</div>
      </section>`;
    lista.innerHTML = `<div class="cli-aniv-grupos">${grupo('Hoje', res.dia)}${grupo('Esta semana', res.semana)}${grupo('Este mês', res.mes, 'is-mes')}</div>`;
    lista.querySelectorAll('[data-aniv]').forEach((btn) => {
      btn.addEventListener('click', () => enviarAniversario(porId.get(Number(btn.dataset.aniv)), btn));
    });
  }

  async function enviarAniversario(it, btn) {
    if (!it?.telefone) {
      deps.showMsg?.('Cliente sem celular cadastrado.');
      return;
    }
    if (window.confirmarAvisoWhatsapp && !(await window.confirmarAvisoWhatsapp())) return;
    if (btn) btn.disabled = true;
    const res = await api('/whatsapp/enviar', { method: 'POST', body: { numero: it.telefone, texto: it.mensagem } });
    if (btn) btn.disabled = false;
    deps.showMsg?.(res.ok
      ? 'Mensagem de aniversário enviada pelo WhatsApp da loja.'
      : (res.error || 'Não foi possível enviar pelo WhatsApp da loja.'));
  }

  /* ---------- Ligações ---------- */
  function ligar() {
    document.querySelectorAll('#cli-abas .tab').forEach((btn) => {
      btn.addEventListener('click', () => mostrarAba(btn.dataset.cliAba));
    });
    $$('.cli-chip[data-status]').forEach((b) => b.addEventListener('click', () => {
      filtro.status = b.dataset.status;
      pintarChips();
      listar();
    }));
    $$('.cli-chip[data-pessoa]').forEach((b) => b.addEventListener('click', () => {
      filtro.pessoa = filtro.pessoa === b.dataset.pessoa ? '' : b.dataset.pessoa;
      pintarChips();
      listar();
    }));
    $('#cli-busca')?.addEventListener('input', () => {
      clearTimeout(timerBusca);
      timerBusca = setTimeout(() => listar(), 250);
    });
    $('#cli-lista')?.addEventListener('click', (e) => {
      const item = e.target.closest('[data-cli]');
      if (item) abrir(Number(item.dataset.cli));
    });
    $('#cli-novo-btn')?.addEventListener('click', async () => {
      await carregarOpcoes();
      abrirForm(null);
    });
    $('#cli-fechar')?.addEventListener('click', () => fecharForm());
    $('#cli-cancelar')?.addEventListener('click', () => {
      if (abertoId) abrir(abertoId);
      else fecharForm();
    });
    $('#cli-salvar')?.addEventListener('click', salvar);
    $$('.cli-aba').forEach((b) => b.addEventListener('click', () => mostrarAbaFicha(b.dataset.aba)));
    $$('[data-pessoa-tipo]').forEach((b) => b.addEventListener('click', () => definirPessoa(b.dataset.pessoaTipo)));
    ['cli-nome', 'cli-apelido', 'cli-status-form', 'cli-tipo', 'cli-vendedor', 'cli-celular'].forEach((id) => {
      document.getElementById(id)?.addEventListener('input', atualizarTopo);
      document.getElementById(id)?.addEventListener('change', atualizarTopo);
    });
    $('#cli-obs')?.addEventListener('input', atualizarObsAviso);
    $('#cli-limite')?.addEventListener('input', atualizarCredito);
    $('#cli-nascimento')?.addEventListener('input', atualizarIdade);
    $('#cli-nascimento')?.addEventListener('change', atualizarIdade);
    $('#cli-obs-editar')?.addEventListener('click', () => {
      mostrarAbaFicha('dados');
      const obs = $('#cli-obs');
      obs?.scrollIntoView({ block: 'center', behavior: 'smooth' });
      obs?.focus();
    });
    $('#cli-wa')?.addEventListener('click', () => {
      const d = celularDigitos();
      if (!d) return;
      const nome = ($('#cli-apelido')?.value || '').trim() || ($('#cli-nome')?.value || '').trim().split(/\s+/)[0] || '';
      const texto = nome ? `Olá, ${nome}!` : 'Olá!';
      window.open(`https://wa.me/55${d}?text=${encodeURIComponent(texto)}`, '_blank', 'noopener');
    });
    $('#cli-nova-os')?.addEventListener('click', () => {
      if (!abertoId) return;
      deps.novaOs?.(abertoId);
    });
    ligarMascara($('#cli-cep'), mascaraCep);
    ligarMascara($('#cli-cpf'), mascaraCpf);
    ligarMascara($('#cli-cnpj'), mascaraCnpj);
    ['cli-celular', 'cli-residencial', 'cli-comercial', 'cli-fax'].forEach((id) => ligarMascara(document.getElementById(id), mascaraFone));
    ligarCidade($('#cli-cidade'), () => $('#cli-uf'));
    ligarTrocaUf($('#cli-uf'), $('#cli-cidade'));
    $('#cli-add-end')?.addEventListener('click', () => {
      const box = $('#cli-ends');
      if (!box) return;
      box.insertAdjacentHTML('beforeend', linhaEndereco());
      prepararLinhas(box);
      contarAbas();
      box.lastElementChild?.querySelector('[data-k="cep"]')?.focus();
    });
    $('#cli-add-contato')?.addEventListener('click', () => {
      const box = $('#cli-contatos');
      if (!box) return;
      box.insertAdjacentHTML('beforeend', linhaContato());
      prepararLinhas(box);
      contarAbas();
      box.lastElementChild?.querySelector('input')?.focus();
    });
    $('#cli-add-ref')?.addEventListener('click', () => {
      const box = $('#cli-refs');
      if (!box) return;
      box.insertAdjacentHTML('beforeend', linhaReferencia());
      prepararLinhas(box);
      contarAbas();
      box.lastElementChild?.querySelector('input')?.focus();
    });
  }

  /** Botão Voltar do Android: com a ficha aberta, volta para a lista. */
  function handleBack() {
    if ($('#page-clientes')?.hidden !== false) return false;
    if (abertoId || !$('#cli-form')?.hidden) {
      fecharForm();
      return true;
    }
    return false;
  }

  async function onPageEnter() {
    aplicarFiltrosNaTela(lerFiltrosSalvos());
    await carregarOpcoes();
    listar();
  }

  function init(options) {
    deps = options || {};
    ligar();
  }

  return { init, onPageEnter, limparFiltrosVisiveis, handleBack };
})();

window.Clientes = Clientes;
