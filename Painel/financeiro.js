'use strict';

/**
 * Financeiro: resumo, contas a receber, contas a pagar, caixa diário e bancos (tabelas do Clipp).
 * Também monta o relatório de comissões, o Rank de Vendedores e as abas de configuração
 * Pagamentos e Comissões e metas.
 */

const Financeiro = (() => {
  const $ = (s, el = document) => el.querySelector(s);
  const $$ = (s, el = document) => [...el.querySelectorAll(s)];
  const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const brl = (v) => Number(v || 0).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });
  const num2 = (v) => (Number(v) ? Number(v).toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 }) : '');
  const dataBr = (iso) => (iso ? `${iso.slice(8, 10)}/${iso.slice(5, 7)}/${iso.slice(0, 4)}` : '—');
  const hoje = () => (window.GestorHora?.hoje ? GestorHora.hoje() : new Date().toISOString().slice(0, 10));
  const somarDias = (iso, d) => { const x = new Date(`${iso}T12:00:00Z`); x.setUTCDate(x.getUTCDate() + d); return x.toISOString().slice(0, 10); };
  const inicioMes = () => `${hoje().slice(0, 8)}01`;
  function numTela(v) {
    let s = String(v ?? '').trim().replace(/[R$\s]/g, '');
    if (!s) return 0;
    if (s.includes(',')) s = s.replace(/\./g, '').replace(',', '.');
    const n = Number(s);
    return Number.isFinite(n) ? Math.round(n * 100) / 100 : 0;
  }

  const SECOES = {
    resumo: { titulo: 'Financeiro', sub: 'Resumo de contas, caixa e bancos' },
    receber: { titulo: 'Contas a receber', sub: 'Financeiro' },
    pagar: { titulo: 'Contas a pagar', sub: 'Financeiro' },
    caixa: { titulo: 'Caixa diário', sub: 'Financeiro' },
    bancos: { titulo: 'Bancos', sub: 'Saldos, extrato e transferências' },
  };

  let secao = 'resumo';
  let apoio = null;
  const filtros = {
    receber: { situacao: 'abertos', de: '', ate: '', q: '' },
    pagar: { situacao: 'abertos', de: '', ate: '', q: '' },
    caixa: { de: '', ate: '' },
    bancos: { conta: null, de: '', ate: '' },
  };

  const raiz = () => $('#fin-raiz');
  const podeGravar = () => !state.usuario?.contador && !state.usuario?.mtEntradas;

  /* ---------------- Janela ---------------- */
  function janela(html, { classe = '', aoAbrir } = {}) {
    return new Promise((resolve) => {
      const dlg = document.createElement('dialog');
      dlg.className = `fin-dlg ${classe}`;
      dlg.innerHTML = html;
      document.body.appendChild(dlg);
      let valor;
      const fechar = (v) => { valor = v; if (dlg.open) dlg.close(); };
      dlg.addEventListener('close', () => { dlg.remove(); resolve(valor); });
      dlg.addEventListener('click', (e) => { if (e.target.closest('[data-fechar]')) fechar(undefined); });
      dlg.showModal();
      aoAbrir?.(dlg, fechar);
    });
  }

  async function carregarApoio(forcar) {
    if (apoio && !forcar) return apoio;
    const r = await api('/financeiro/apoio');
    if (r.ok) apoio = r;
    return apoio || { contas: [], plano: [], padrao: {}, portadores: [] };
  }

  function opcoesDestino(sel) {
    const contas = (apoio?.contas || []).filter((c) => c.ativa);
    return `<option value="caixa" ${sel === 'caixa' ? 'selected' : ''}>Caixa Geral</option>${contas.map((c) => `<option value="${c.id}" ${String(sel) === String(c.id) ? 'selected' : ''}>${esc(c.descricao)} (banco)</option>`).join('')}`;
  }
  function destinoDe(v) { return v === 'caixa' ? { tipo: 'caixa' } : { tipo: 'banco', id_conta: Number(v) }; }

  function opcoesPlano(grupos, sel, excluir = []) {
    const lista = (apoio?.plano || []).filter((p) => p.analitica && (!grupos || grupos.includes(p.grupo)) && !excluir.includes(p.id));
    return `<option value="">Escolha a conta</option>${lista.map((p) => `<option value="${p.id}" ${Number(sel) === p.id ? 'selected' : ''}>${esc(p.codigo)} · ${esc(p.descricao)}</option>`).join('')}`;
  }

  /** Campo de busca de cliente/fornecedor com lista de resultados. */
  function ligarBuscaPessoa(dlg, tipo, aoEscolher) {
    const input = $('[data-pessoa]', dlg);
    const lista = $('[data-pessoa-lista]', dlg);
    let timer = 0;
    input.addEventListener('input', () => {
      clearTimeout(timer);
      aoEscolher(null);
      const q = input.value.trim();
      if (q.length < 2) { lista.hidden = true; return; }
      timer = setTimeout(async () => {
        const r = await api(`/financeiro/pessoas?tipo=${tipo}&q=${encodeURIComponent(q)}`);
        const pessoas = r.pessoas || [];
        lista.hidden = false;
        lista.innerHTML = pessoas.length
          ? pessoas.map((p) => `<button type="button" data-id="${p.id}" data-nome="${esc(p.nome)}"><b>${esc(p.nome)}</b><small>Cód. ${p.id}${p.detalhe ? ` · ${esc(p.detalhe)}` : ''}</small></button>`).join('')
          : '<p class="fin-vazio-mini">Ninguém encontrado.</p>';
      }, 250);
    });
    lista.addEventListener('click', (e) => {
      const b = e.target.closest('[data-id]');
      if (!b) return;
      input.value = b.dataset.nome;
      lista.hidden = true;
      aoEscolher({ id: Number(b.dataset.id), nome: b.dataset.nome });
    });
  }

  /* ---------------- Navegação ---------------- */
  function definir(s) { if (SECOES[s]) secao = s; }
  function atual() { return secao; }

  async function onPageEnter() {
    const s = SECOES[secao] || SECOES.resumo;
    $('#page-title').textContent = s.titulo;
    $('#page-sub').textContent = s.sub;
    await carregarApoio();
    await render();
  }

  function abas() {
    return `<div class="fin-abas" role="tablist">${Object.entries(SECOES).map(([k, v]) => `<button type="button" class="${k === secao ? 'on' : ''}" data-fin-aba="${k}">${k === 'resumo' ? 'Resumo' : esc(v.titulo)}</button>`).join('')}</div>`;
  }

  async function render() {
    const r = raiz();
    if (!r) return;
    r.innerHTML = `<div class="fin">${abas()}<div id="fin-conteudo" class="fin-conteudo"><p class="fin-carregando">Carregando…</p></div></div>`;
    $$('[data-fin-aba]', r).forEach((b) => b.addEventListener('click', () => {
      secao = b.dataset.finAba;
      if (typeof setNavActive === 'function') setNavActive('financeiro');
      onPageEnter();
    }));
    const fn = { resumo: renderResumo, receber: () => renderTitulos('receber'), pagar: () => renderTitulos('pagar'), caixa: renderCaixa, bancos: renderBancos }[secao];
    await fn();
  }

  /* ---------------- Resumo ---------------- */
  async function renderResumo() {
    const box = $('#fin-conteudo');
    const r = await api('/financeiro/resumo');
    if (!r.ok) { box.innerHTML = `<p class="fin-vazio">${esc(r.error)}</p>`; return; }
    const tile = (rotulo, valor, extra, cls = '', alvo = '') => `<button type="button" class="fin-kpi ${cls}" ${alvo ? `data-ir="${alvo}"` : 'disabled'}><span>${rotulo}</span><b>${brl(valor)}</b>${extra ? `<small>${extra}</small>` : ''}</button>`;
    const totalBancos = (r.bancos || []).reduce((s, b) => s + Number(b.saldo || 0), 0);
    box.innerHTML = `
      <section class="fin-bloco"><h3>Contas a receber</h3><div class="fin-kpis">
        ${tile('Em aberto', r.receber.aberto, `${r.receber.quantidade || 0} títulos`, '', 'receber')}
        ${tile('Vencido', r.receber.vencido, 'cobrar', r.receber.vencido > 0 ? 'alerta' : '', 'receber')}
        ${tile('Vence hoje', r.receber.hoje, '', '', 'receber')}
      </div></section>
      <section class="fin-bloco"><h3>Contas a pagar</h3><div class="fin-kpis">
        ${tile('Em aberto', r.pagar.aberto, `${r.pagar.quantidade || 0} contas`, '', 'pagar')}
        ${tile('Vencido', r.pagar.vencido, 'atrasadas', r.pagar.vencido > 0 ? 'alerta' : '', 'pagar')}
        ${tile('Vence hoje', r.pagar.hoje, '', '', 'pagar')}
      </div></section>
      <section class="fin-bloco"><h3>Disponível</h3><div class="fin-kpis">
        ${tile('Caixa Geral', r.caixa, 'saldo do caixa diário', '', 'caixa')}
        ${(r.bancos || []).map((b) => tile(esc(b.descricao), b.saldo, 'conta bancária', b.saldo < 0 ? 'alerta' : '', 'bancos')).join('')}
        ${tile('Total', Number(r.caixa || 0) + totalBancos, 'caixa + bancos', 'destaque')}
      </div></section>`;
    $$('[data-ir]', box).forEach((b) => b.addEventListener('click', () => { secao = b.dataset.ir; if (typeof setNavActive === 'function') setNavActive('financeiro'); onPageEnter(); }));
  }

  /**
   * Filtro de data que aceita digitar: o navegador dispara "change" a cada parte da data (o ano "0002" vira data válida).
   * Só aplica com ano completo, espera parar de digitar e nunca redesenha o campo que está com o foco.
   */
  function ligarDatas(box, f, aoMudar) {
    let timer = 0;
    $$('input[type="date"][data-f]', box).forEach((i) => {
      const aplicar = () => {
        const v = i.value;
        if (v && !/^(19|20)d{2}-d{2}-d{2}$/.test(v)) return;
        if (f[i.dataset.f] === v) return;
        f[i.dataset.f] = v;
        if (f.de && f.ate && f.de > f.ate) {
          const outro = i.dataset.f === 'de' ? 'ate' : 'de';
          f[outro] = v;
          const el = $(`input[data-f="${outro}"]`, box);
          if (el) el.value = v;
        }
        clearTimeout(timer);
        timer = setTimeout(aoMudar, 500);
      };
      i.addEventListener('input', aplicar);
      i.addEventListener('change', aplicar);
    });
  }

  /* ---------------- Contas a receber / pagar ---------------- */
  const SIT = { abertos: 'Em aberto', vencidos: 'Vencidos', pagos: 'Quitados', todos: 'Todos' };
  const BADGE = { aberto: ['Em aberto', 'b-aberto'], vencido: ['Vencido', 'b-vencido'], parcial: ['Parcial', 'b-parcial'], pago: ['Quitado', 'b-pago'] };

  async function renderTitulos(tipo) {
    const f = filtros[tipo];
    const box = $('#fin-conteudo');
    const pessoa = tipo === 'receber' ? 'Cliente' : 'Fornecedor';
    box.innerHTML = `
      <div class="fx-filtros">
        <div class="fx-filtros-l">
          <div class="fin-chips" role="tablist" aria-label="Situação">${Object.entries(SIT).map(([k, v]) => `<button type="button" data-sit="${k}" class="${f.situacao === k ? 'on' : ''}">${v}</button>`).join('')}</div>
          <span class="fin-esp"></span>
          ${podeGravar() ? `<button type="button" class="btn primary" data-novo>+ Nova conta a ${tipo === 'receber' ? 'receber' : 'pagar'}</button>` : ''}
        </div>
        <div class="fx-filtros-l">
          <div class="fin-periodo"><span>Vencimento</span>
            <input type="date" data-f="de" value="${esc(f.de)}" aria-label="Vencimento de" />
            <span>até</span>
            <input type="date" data-f="ate" value="${esc(f.ate)}" aria-label="Vencimento até" />
            ${f.de || f.ate ? '<button type="button" class="fin-limpar" data-limpar-datas title="Tirar o filtro de datas">Limpar</button>' : ''}
          </div>
          <input type="search" class="fin-busca" data-f="q" placeholder="Buscar documento, ${pessoa.toLowerCase()} ou histórico" value="${esc(f.q)}" aria-label="Buscar" />
        </div>
      </div>
      <div id="fin-tit-resumo" class="fin-kpis compacto"></div>
      <div class="fin-tabela-wrap"><table class="fin-tabela"><thead><tr>
        <th>Vencimento</th><th>Documento</th><th>${pessoa}</th><th>Histórico</th><th class="n">Valor</th><th class="n">Saldo</th><th>Situação</th>
      </tr></thead><tbody id="fin-tit-linhas"><tr><td colspan="7" class="fin-carregando">Carregando…</td></tr></tbody></table></div>`;
    const recarregar = () => carregarTitulos(tipo);
    $$('[data-sit]', box).forEach((b) => b.addEventListener('click', () => { f.situacao = b.dataset.sit; renderTitulos(tipo); }));
    let timer = 0;
    $('input[type="search"][data-f]', box)?.addEventListener('input', (e) => {
      f.q = e.target.value;
      clearTimeout(timer);
      timer = setTimeout(recarregar, 300);
    });
    ligarDatas(box, f, recarregar);
    $('[data-limpar-datas]', box)?.addEventListener('click', () => { f.de = ''; f.ate = ''; renderTitulos(tipo); });
    $('[data-novo]', box)?.addEventListener('click', () => (tipo === 'receber' ? novoReceber() : novoPagar()));
    await recarregar();
  }

  async function carregarTitulos(tipo) {
    const f = filtros[tipo];
    const qs = new URLSearchParams({ situacao: f.situacao });
    if (f.de) qs.set('de', f.de);
    if (f.ate) qs.set('ate', f.ate);
    if (f.q) qs.set('q', f.q);
    const r = await api(`/financeiro/${tipo}?${qs}`);
    const corpo = $('#fin-tit-linhas');
    if (!corpo) return;
    if (!r.ok) { corpo.innerHTML = `<tr><td colspan="7" class="fin-vazio">${esc(r.error)}</td></tr>`; return; }
    const res = r.resumo || {};
    $('#fin-tit-resumo').innerHTML = `
      <div class="fin-kpi"><span>Em aberto na lista</span><b>${brl(res.aberto)}</b><small>${res.quantidade || 0} títulos</small></div>
      <div class="fin-kpi ${res.vencido > 0 ? 'alerta' : ''}"><span>Vencido</span><b>${brl(res.vencido)}</b></div>
      <div class="fin-kpi"><span>${tipo === 'receber' ? 'Recebido' : 'Pago'}</span><b>${brl(tipo === 'receber' ? res.recebido : res.pago)}</b></div>`;
    const titulos = r.titulos || [];
    corpo.innerHTML = titulos.length ? titulos.map((t) => {
      const [rot, cls] = BADGE[t.situacao] || ['', ''];
      return `<tr data-id="${t.id}" tabindex="0"><td>${dataBr(t.vencimento)}${t.atraso ? `<small class="fin-atraso">${t.atraso} dia${t.atraso > 1 ? 's' : ''}</small>` : ''}</td>
        <td>${esc(t.documento)}${t.venda ? `<small>${esc(t.venda)}</small>` : ''}</td>
        <td>${esc(tipo === 'receber' ? t.cliente : t.fornecedor)}</td>
        <td class="fin-hist">${esc(t.historico)}</td>
        <td class="n">${brl(t.valor)}</td><td class="n"><b>${brl(t.saldo)}</b></td>
        <td><span class="fin-badge ${cls}">${rot}</span></td></tr>`;
    }).join('') : '<tr><td colspan="7" class="fin-vazio">Nenhuma conta neste filtro.</td></tr>';
    $$('tr[data-id]', corpo).forEach((tr) => {
      const abrir = () => abrirTitulo(tipo, Number(tr.dataset.id));
      tr.addEventListener('click', abrir);
      tr.addEventListener('keydown', (e) => { if (e.key === 'Enter') abrir(); });
    });
  }

  async function abrirTitulo(tipo, id) {
    const r = await api(`/financeiro/${tipo}/${id}`);
    if (!r.ok) { showMsg(r.error); return; }
    const t = r.titulo;
    const receber = tipo === 'receber';
    const [rot, cls] = BADGE[t.situacao] || ['', ''];
    const baixas = (t.baixas || []).map((b) => `<tr><td>${dataBr(b.data)}</td><td class="n">${brl(b.valor)}</td><td class="n">${b.desconto ? brl(b.desconto) : '—'}</td><td class="n">${b.juros ? brl(b.juros) : '—'}</td><td>${esc(receber ? b.destino : b.origem)}</td>
      <td>${podeGravar() ? `<button type="button" class="btn sm perigo" data-estornar="${b.id}">Estornar</button>` : ''}</td></tr>`).join('');
    const acao = await janela(`<header><div><h2>${receber ? 'Conta a receber' : 'Conta a pagar'} ${esc(t.documento)}</h2><p>${esc(receber ? t.cliente : t.fornecedor)}</p></div><span class="fin-esp"></span><span class="fin-badge ${cls}">${rot}</span></header>
      <div class="corpo">
        <div class="fin-ficha">
          <div><span>Emissão</span><b>${dataBr(t.emissao)}</b></div>
          <div><span>Vencimento</span><b>${dataBr(t.vencimento)}</b></div>
          <div><span>Valor</span><b>${brl(t.valor)}</b></div>
          <div><span>Saldo</span><b>${brl(t.saldo)}</b></div>
          ${receber ? `<div><span>Portador</span><b>${esc(t.portador || '—')}</b></div>` : `<div><span>Conta de despesa</span><b>${esc(t.conta_despesa || '—')}</b></div>`}
        </div>
        ${t.historico ? `<p class="fin-obs">${esc(t.historico)}</p>` : ''}
        <h3 class="fin-sub">${receber ? 'Recebimentos' : 'Pagamentos'}</h3>
        ${baixas ? `<div class="fin-tabela-wrap"><table class="fin-tabela mini"><thead><tr><th>Data</th><th class="n">Valor</th><th class="n">Desconto</th><th class="n">Juros</th><th>${receber ? 'Entrou em' : 'Saiu de'}</th><th></th></tr></thead><tbody>${baixas}</tbody></table></div>` : '<p class="fin-vazio-mini">Nenhum ainda.</p>'}
      </div>
      <footer><button type="button" class="btn" data-fechar>Fechar</button>${t.saldo > 0.004 && podeGravar() ? `<button type="button" class="btn primary" id="fin-baixar">${receber ? 'Receber' : 'Pagar'}</button>` : ''}</footer>`, {
      aoAbrir: (dlg, fechar) => {
        $('#fin-baixar', dlg)?.addEventListener('click', () => fechar({ baixar: true }));
        $$('[data-estornar]', dlg).forEach((b) => b.addEventListener('click', () => fechar({ estornar: Number(b.dataset.estornar) })));
      },
    });
    if (!acao) return;
    if (acao.baixar) await baixar(tipo, t);
    if (acao.estornar) await estornar(tipo, acao.estornar, t);
  }

  async function baixar(tipo, t) {
    const receber = tipo === 'receber';
    const dados = await janela(`<header><div><h2>${receber ? 'Receber' : 'Pagar'} ${esc(t.documento)}</h2><p>${esc(receber ? t.cliente : t.fornecedor)} · saldo ${brl(t.saldo)}</p></div></header>
      <div class="corpo">
        <div class="fin-g2">
          <label class="fin-campo">Valor da conta a quitar<input class="num" id="bx-principal" inputmode="decimal" value="${num2(t.saldo)}" /></label>
          <label class="fin-campo">Data<input type="date" id="bx-data" value="${hoje()}" /></label>
          <label class="fin-campo">Desconto<input class="num" id="bx-desc" inputmode="decimal" placeholder="0,00" /></label>
          <label class="fin-campo">Juros / acréscimo<input class="num" id="bx-juros" inputmode="decimal" placeholder="0,00" /></label>
        </div>
        <label class="fin-campo">${receber ? 'Onde o dinheiro entrou' : 'De onde o dinheiro saiu'}<select id="bx-destino">${opcoesDestino('caixa')}</select></label>
        <div class="fin-total-linha"><span>${receber ? 'Total recebido' : 'Total pago'}</span><b id="bx-total">${brl(t.saldo)}</b></div>
        <p class="fin-dica" id="bx-dica"></p>
        <div class="fin-erro" id="bx-erro"></div>
      </div>
      <footer><button type="button" class="btn" data-fechar>Cancelar</button><button type="button" class="btn primary" id="bx-ok">Confirmar</button></footer>`, {
      aoAbrir: (dlg, fechar) => {
        const calc = () => {
          const p = numTela($('#bx-principal', dlg).value);
          const d = numTela($('#bx-desc', dlg).value);
          const j = numTela($('#bx-juros', dlg).value);
          $('#bx-total', dlg).textContent = brl(p - d + j);
          $('#bx-dica', dlg).textContent = p < t.saldo - 0.004 ? `Baixa parcial: fica ${brl(t.saldo - p)} em aberto.` : '';
          return { principal: p, desconto: d, juros: j };
        };
        $$('input', dlg).forEach((i) => i.addEventListener('input', calc));
        $('#bx-ok', dlg).addEventListener('click', () => {
          const v = calc();
          if (!(v.principal > 0)) { $('#bx-erro', dlg).textContent = 'Informe o valor.'; return; }
          if (v.principal > t.saldo + 0.004) { $('#bx-erro', dlg).textContent = `O valor passa do saldo (${brl(t.saldo)}).`; return; }
          const dest = destinoDe($('#bx-destino', dlg).value);
          fechar({ ...v, data: $('#bx-data', dlg).value, [receber ? 'destino' : 'origem']: dest });
        });
        $('#bx-principal', dlg).select();
      },
    });
    if (!dados) return;
    const r = await api(`/financeiro/${tipo}/${t.id}/baixa`, { method: 'POST', body: dados });
    if (!r.ok) { showMsg(r.error); return; }
    showToast(receber ? `Recebido ${brl(r.recebido)}` : `Pago ${brl(r.pago)}`);
    await carregarApoio(true);
    await carregarTitulos(tipo);
  }

  async function estornar(tipo, idBaixa, t) {
    const receber = tipo === 'receber';
    let credito = false;
    const ok = await janela(`<header><div><h2>Estornar ${receber ? 'recebimento' : 'pagamento'}</h2><p>${esc(t.documento)} · ${esc(receber ? t.cliente : t.fornecedor)}</p></div></header>
      <div class="corpo"><p>A baixa é desfeita e o valor volta para a ${receber ? 'conta a receber' : 'conta a pagar'}. O caixa ou o banco recebe o lançamento contrário, com a data de hoje.</p>
      ${receber ? '' : '<label class="fin-check"><input type="checkbox" id="es-cred" /> Gerar crédito para o fornecedor</label>'}</div>
      <footer><button type="button" class="btn" data-fechar>Voltar</button><button type="button" class="btn perigo" id="es-ok">Estornar</button></footer>`, {
      aoAbrir: (dlg, fechar) => $('#es-ok', dlg).addEventListener('click', () => { credito = !!$('#es-cred', dlg)?.checked; fechar(true); }),
    });
    if (!ok) return;
    const r = await api(`/financeiro/${tipo}/baixa/${idBaixa}/estorno`, { method: 'POST', body: { credito } });
    if (!r.ok) { showMsg(r.error); return; }
    showToast('Estornado.');
    await carregarApoio(true);
    await carregarTitulos(tipo);
  }

  async function novoReceber() {
    let cliente = null;
    const dados = await janela(`<header><div><h2>Nova conta a receber</h2><p>Lança no contas a receber do Clipp</p></div></header>
      <div class="corpo">
        <label class="fin-campo">Cliente<input data-pessoa placeholder="Nome ou código" autocomplete="off" /></label>
        <div class="fin-res" data-pessoa-lista hidden></div>
        <div class="fin-g2">
          <label class="fin-campo">Valor total<input class="num" id="nr-valor" inputmode="decimal" /></label>
          <label class="fin-campo">Parcelas<input type="number" id="nr-parc" min="1" max="60" value="1" /></label>
          <label class="fin-campo">1º vencimento<input type="date" id="nr-venc" value="${somarDias(hoje(), 30)}" /></label>
          <label class="fin-campo">Dias entre parcelas<input type="number" id="nr-int" min="1" value="30" /></label>
          <label class="fin-campo">Documento<input id="nr-doc" maxlength="20" placeholder="Opcional" /></label>
          <label class="fin-campo">Origem<select id="nr-orig">${opcoesPlano(['4', '1'], apoio?.padrao?.mercadorias)}</select></label>
        </div>
        <label class="fin-campo">Histórico<input id="nr-hist" maxlength="100" placeholder="Ex.: Serviço combinado em 3x" /></label>
        <div class="fin-erro" id="nr-erro"></div>
      </div>
      <footer><button type="button" class="btn" data-fechar>Cancelar</button><button type="button" class="btn primary" id="nr-ok">Gravar</button></footer>`, {
      aoAbrir: (dlg, fechar) => {
        ligarBuscaPessoa(dlg, 'cliente', (p) => { cliente = p; });
        $('#nr-ok', dlg).addEventListener('click', () => {
          const erro = $('#nr-erro', dlg);
          if (!cliente) { erro.textContent = 'Escolha o cliente na lista.'; return; }
          const valor = numTela($('#nr-valor', dlg).value);
          if (!(valor > 0)) { erro.textContent = 'Informe o valor.'; return; }
          fechar({
            id_cliente: cliente.id, valor, parcelas: Number($('#nr-parc', dlg).value) || 1, intervalo: Number($('#nr-int', dlg).value) || 30,
            vencimento: $('#nr-venc', dlg).value, documento: $('#nr-doc', dlg).value, historico: $('#nr-hist', dlg).value,
            id_ctapla: Number($('#nr-orig', dlg).value) || null,
          });
        });
        $('[data-pessoa]', dlg).focus();
      },
    });
    if (!dados) return;
    const r = await api('/financeiro/receber', { method: 'POST', body: dados });
    if (!r.ok) { showMsg(r.error); return; }
    showToast(`${r.ids.length} conta(s) a receber gravada(s).`);
    await carregarTitulos('receber');
  }

  async function novoPagar() {
    let fornecedor = null;
    const dados = await janela(`<header><div><h2>Nova conta a pagar</h2><p>Lança no contas a pagar do Clipp</p></div></header>
      <div class="corpo">
        <label class="fin-campo">Fornecedor<input data-pessoa placeholder="Nome, fantasia ou código" autocomplete="off" /></label>
        <div class="fin-res" data-pessoa-lista hidden></div>
        <label class="fin-campo">Conta de despesa<select id="np-desp">${opcoesPlano(['3', '1', '2'])}</select></label>
        <div class="fin-g2">
          <label class="fin-campo">Valor<input class="num" id="np-valor" inputmode="decimal" /></label>
          <label class="fin-campo">Parcelas<input type="number" id="np-parc" min="1" max="120" value="1" /></label>
          <label class="fin-campo">1º vencimento<input type="date" id="np-venc" value="${somarDias(hoje(), 30)}" /></label>
          <label class="fin-campo">Dias entre parcelas<input type="number" id="np-int" min="1" value="30" /></label>
          <label class="fin-campo">Documento<input id="np-doc" maxlength="20" placeholder="Nº da nota, boleto…" /></label>
          <label class="fin-campo">Pagar pela conta<select id="np-conta"><option value="">—</option>${(apoio?.contas || []).filter((c) => c.ativa).map((c) => `<option value="${c.id}">${esc(c.descricao)}</option>`).join('')}</select></label>
        </div>
        <label class="fin-check"><input type="checkbox" id="np-porparc" /> O valor é de cada parcela (aluguel, mensalidade)</label>
        <label class="fin-campo">Histórico<input id="np-hist" maxlength="100" placeholder="Ex.: Aluguel da loja" /></label>
        <div class="fin-erro" id="np-erro"></div>
      </div>
      <footer><button type="button" class="btn" data-fechar>Cancelar</button><button type="button" class="btn primary" id="np-ok">Gravar</button></footer>`, {
      aoAbrir: (dlg, fechar) => {
        ligarBuscaPessoa(dlg, 'fornecedor', (p) => { fornecedor = p; });
        $('#np-ok', dlg).addEventListener('click', () => {
          const erro = $('#np-erro', dlg);
          if (!fornecedor) { erro.textContent = 'Escolha o fornecedor na lista.'; return; }
          if (!$('#np-desp', dlg).value) { erro.textContent = 'Escolha a conta de despesa.'; return; }
          const valor = numTela($('#np-valor', dlg).value);
          if (!(valor > 0)) { erro.textContent = 'Informe o valor.'; return; }
          fechar({
            id_fornecedor: fornecedor.id, id_ctapla: Number($('#np-desp', dlg).value), valor,
            parcelas: Number($('#np-parc', dlg).value) || 1, intervalo: Number($('#np-int', dlg).value) || 30,
            vencimento: $('#np-venc', dlg).value, documento: $('#np-doc', dlg).value, historico: $('#np-hist', dlg).value,
            valor_por_parcela: $('#np-porparc', dlg).checked, id_conta: Number($('#np-conta', dlg).value) || null,
          });
        });
        $('[data-pessoa]', dlg).focus();
      },
    });
    if (!dados) return;
    const r = await api('/financeiro/pagar', { method: 'POST', body: dados });
    if (!r.ok) { showMsg(r.error); return; }
    showToast(`${r.ids.length} conta(s) a pagar gravada(s).`);
    await carregarTitulos('pagar');
  }

  /* ---------------- Caixa diário ---------------- */
  async function renderCaixa() {
    const f = filtros.caixa;
    if (!f.de) { f.de = hoje(); f.ate = hoje(); }
    const box = $('#fin-conteudo');
    box.innerHTML = `
      <div class="fin-barra">
        <label class="fin-campo-in">De<input type="date" data-f="de" value="${esc(f.de)}" /></label>
        <label class="fin-campo-in">até<input type="date" data-f="ate" value="${esc(f.ate)}" /></label>
        <span class="fin-esp"></span>
        ${podeGravar() ? '<button type="button" class="btn" data-lanc="entrada">+ Entrada</button><button type="button" class="btn" data-lanc="saida">− Saída</button><button type="button" class="btn primary" data-transf>Transferir</button>' : ''}
      </div>
      <div id="fin-caixa-corpo"><p class="fin-carregando">Carregando…</p></div>`;
    ligarDatas(box, f, carregarCaixa);
    $$('[data-lanc]', box).forEach((b) => b.addEventListener('click', () => lancamentoCaixa(b.dataset.lanc)));
    $('[data-transf]', box)?.addEventListener('click', () => transferir());
    await carregarCaixa();
  }

  async function carregarCaixa() {
    const f = filtros.caixa;
    const box = $('#fin-caixa-corpo');
    if (!box) return;
    const r = await api(`/financeiro/caixa?${new URLSearchParams({ de: f.de, ate: f.ate })}`);
    if (!$('#fin-caixa-corpo')) return;
    if (!r.ok) { box.innerHTML = `<p class="fin-vazio">${esc(r.error)}</p>`; return; }
    box.innerHTML = `
      <div class="fin-kpis compacto">
        <div class="fin-kpi"><span>Saldo anterior</span><b>${brl(r.saldo_anterior)}</b></div>
        <div class="fin-kpi ok"><span>Entradas</span><b>${brl(r.entradas)}</b></div>
        <div class="fin-kpi alerta"><span>Saídas</span><b>${brl(r.saidas)}</b></div>
        <div class="fin-kpi destaque"><span>Saldo</span><b>${brl(r.saldo)}</b></div>
      </div>
      ${r.pendente_pdv > 0 ? `<p class="fin-aviso">Há ${brl(r.pendente_pdv)} em vendas em dinheiro em caixa${r.caixas_abertos.length > 1 ? 's' : ''} do PDV ainda aberto${r.caixas_abertos.length > 1 ? 's' : ''}. Esse valor entra aqui quando o caixa for fechado no Clipp.</p>` : ''}
      <div class="fin-tabela-wrap"><table class="fin-tabela"><thead><tr><th>Data</th><th>Hora</th><th>Histórico</th><th class="n">Entrada</th><th class="n">Saída</th><th class="n">Saldo</th><th></th></tr></thead>
      <tbody>${r.lancamentos.length ? r.lancamentos.map((l) => `<tr><td>${dataBr(l.data)}</td><td>${esc(l.hora)}</td><td class="fin-hist">${esc(l.historico)}${l.contra ? `<small>${esc(l.contra)}</small>` : ''}</td>
        <td class="n ok">${l.entrada ? brl(l.entrada) : ''}</td><td class="n neg">${l.saida ? brl(l.saida) : ''}</td><td class="n"><b>${brl(l.saldo)}</b></td>
        <td>${l.manual && podeGravar() ? `<button type="button" class="btn sm" data-estorno="${l.id}">Estornar</button>` : ''}</td></tr>`).join('')
        : '<tr><td colspan="7" class="fin-vazio">Nenhum lançamento no período.</td></tr>'}</tbody></table></div>`;
    $$('[data-estorno]', box).forEach((b) => b.addEventListener('click', async () => {
      if (!(await showConfirm('Estornar este lançamento? Entra o lançamento contrário com a data de hoje.', { okLabel: 'Estornar' }))) return;
      const rr = await api(`/financeiro/caixa/${b.dataset.estorno}/estorno`, { method: 'POST', body: {} });
      if (!rr.ok) { showMsg(rr.error); return; }
      showToast('Lançamento estornado.');
      renderCaixa();
    }));
  }

  async function lancamentoCaixa(tipo) {
    const entrada = tipo === 'entrada';
    const caixa = apoio?.padrao?.caixa;
    const dados = await janela(`<header><div><h2>${entrada ? 'Entrada' : 'Saída'} de caixa</h2><p>Lançamento no Caixa Geral</p></div></header>
      <div class="corpo">
        <div class="fin-g2">
          <label class="fin-campo">Valor<input class="num" id="lc-valor" inputmode="decimal" /></label>
          <label class="fin-campo">Data<input type="date" id="lc-data" value="${hoje()}" /></label>
        </div>
        <label class="fin-campo">${entrada ? 'De onde veio (conta do plano)' : 'Para onde foi (conta do plano)'}<select id="lc-conta">${opcoesPlano(null, null, [caixa])}</select></label>
        <label class="fin-campo">Histórico<input id="lc-hist" maxlength="60" placeholder="${entrada ? 'Ex.: Reforço de caixa' : 'Ex.: Compra de material de limpeza'}" /></label>
        <div class="fin-erro" id="lc-erro"></div>
      </div>
      <footer><button type="button" class="btn" data-fechar>Cancelar</button><button type="button" class="btn primary" id="lc-ok">Lançar</button></footer>`, {
      aoAbrir: (dlg, fechar) => {
        $('#lc-ok', dlg).addEventListener('click', () => {
          const valor = numTela($('#lc-valor', dlg).value);
          const erro = $('#lc-erro', dlg);
          if (!(valor > 0)) { erro.textContent = 'Informe o valor.'; return; }
          if (!$('#lc-conta', dlg).value) { erro.textContent = 'Escolha a conta.'; return; }
          if (!$('#lc-hist', dlg).value.trim()) { erro.textContent = 'Informe o histórico.'; return; }
          fechar({ tipo, valor, data: $('#lc-data', dlg).value, id_ctapla: Number($('#lc-conta', dlg).value), historico: $('#lc-hist', dlg).value });
        });
        $('#lc-valor', dlg).focus();
      },
    });
    if (!dados) return;
    const r = await api('/financeiro/caixa', { method: 'POST', body: dados });
    if (!r.ok) { showMsg(r.error); return; }
    showToast('Lançamento gravado.');
    renderCaixa();
  }

  async function transferir(origemPadrao) {
    const dados = await janela(`<header><div><h2>Transferir</h2><p>Entre o Caixa Geral e as contas bancárias</p></div></header>
      <div class="corpo">
        <div class="fin-g2">
          <label class="fin-campo">De<select id="tr-de">${opcoesDestino(origemPadrao || 'caixa')}</select></label>
          <label class="fin-campo">Para<select id="tr-para">${opcoesDestino((apoio?.contas || [])[0]?.id || 'caixa')}</select></label>
          <label class="fin-campo">Valor<input class="num" id="tr-valor" inputmode="decimal" /></label>
          <label class="fin-campo">Data<input type="date" id="tr-data" value="${hoje()}" /></label>
        </div>
        <label class="fin-campo">Histórico<input id="tr-hist" maxlength="60" placeholder="Ex.: Depósito do caixa" /></label>
        <div class="fin-erro" id="tr-erro"></div>
      </div>
      <footer><button type="button" class="btn" data-fechar>Cancelar</button><button type="button" class="btn primary" id="tr-ok">Transferir</button></footer>`, {
      aoAbrir: (dlg, fechar) => {
        $('#tr-ok', dlg).addEventListener('click', () => {
          const valor = numTela($('#tr-valor', dlg).value);
          const erro = $('#tr-erro', dlg);
          if ($('#tr-de', dlg).value === $('#tr-para', dlg).value) { erro.textContent = 'Escolha contas diferentes.'; return; }
          if (!(valor > 0)) { erro.textContent = 'Informe o valor.'; return; }
          fechar({ origem: destinoDe($('#tr-de', dlg).value), destino: destinoDe($('#tr-para', dlg).value), valor, data: $('#tr-data', dlg).value, historico: $('#tr-hist', dlg).value });
        });
        $('#tr-valor', dlg).focus();
      },
    });
    if (!dados) return;
    const r = await api('/financeiro/transferencia', { method: 'POST', body: dados });
    if (!r.ok) { showMsg(r.error); return; }
    showToast('Transferência gravada.');
    await carregarApoio(true);
    render();
  }

  /* ---------------- Bancos ---------------- */
  async function renderBancos() {
    const box = $('#fin-conteudo');
    await carregarApoio(true);
    const contas = apoio?.contas || [];
    const f = filtros.bancos;
    if (!f.conta && contas.length) f.conta = contas[0].id;
    if (!f.de) { f.de = somarDias(hoje(), -30); f.ate = hoje(); }
    box.innerHTML = `
      <div class="fin-contas">${contas.length ? contas.map((c) => `<button type="button" class="fin-conta ${c.id === f.conta ? 'on' : ''} ${c.ativa ? '' : 'inativa'}" data-conta="${c.id}">
        <span>${esc(c.descricao)}</span><b class="${c.saldo < 0 ? 'neg' : ''}">${brl(c.saldo)}</b><small>${[c.agencia && `Ag. ${c.agencia}`, c.conta && `C/C ${c.conta}`].filter(Boolean).map(esc).join(' · ') || 'Conta bancária'}</small>${c.ultima_conciliacao ? `<small class="fin-concil">Conciliada até ${dataBr(c.ultima_conciliacao)}</small>` : ''}</button>`).join('')
        : '<p class="fin-vazio">Nenhuma conta bancária cadastrada no Clipp.</p>'}</div>
      ${contas.length ? `<div class="fin-barra">
        <label class="fin-campo-in">De<input type="date" data-f="de" value="${esc(f.de)}" /></label>
        <label class="fin-campo-in">até<input type="date" data-f="ate" value="${esc(f.ate)}" /></label>
        <span class="fin-esp"></span>
        ${podeGravar() ? '<button type="button" class="btn" data-conciliar>Conciliar extrato (OFX)</button><button type="button" class="btn" data-blanc="entrada">+ Crédito</button><button type="button" class="btn" data-blanc="saida">− Débito / tarifa</button><button type="button" class="btn primary" data-transf>Transferir</button>' : ''}
      </div><div id="fin-extrato"><p class="fin-carregando">Carregando…</p></div>` : ''}`;
    $$('[data-conta]', box).forEach((b) => b.addEventListener('click', () => { f.conta = Number(b.dataset.conta); renderBancos(); }));
    ligarDatas(box, f, carregarExtrato);
    $$('[data-blanc]', box).forEach((b) => b.addEventListener('click', () => lancamentoBanco(f.conta, b.dataset.blanc)));
    $('[data-transf]', box)?.addEventListener('click', () => transferir(String(f.conta)));
    $('[data-conciliar]', box)?.addEventListener('click', () => renderConciliacao(f.conta));
    if (contas.length) await carregarExtrato();
  }

  async function carregarExtrato() {
    const f = filtros.bancos;
    const box = $('#fin-extrato');
    if (!box || !f.conta) return;
    const r = await api(`/financeiro/bancos/${f.conta}/extrato?${new URLSearchParams({ de: f.de, ate: f.ate })}`);
    if (!r.ok) { box.innerHTML = `<p class="fin-vazio">${esc(r.error)}</p>`; return; }
    box.innerHTML = `<div class="fin-kpis compacto"><div class="fin-kpi"><span>Saldo anterior</span><b>${brl(r.saldo_anterior)}</b></div><div class="fin-kpi destaque"><span>Saldo no fim do período</span><b>${brl(r.saldo)}</b></div></div>
      <div class="fin-tabela-wrap"><table class="fin-tabela"><thead><tr><th>Data</th><th>Tipo</th><th>Histórico</th><th class="n">Valor</th><th class="n">Saldo</th></tr></thead>
      <tbody>${r.movimentos.length ? r.movimentos.map((m) => `<tr><td>${dataBr(m.data)}</td><td><span class="fin-badge b-tipo">${esc(m.tipo)}</span></td><td class="fin-hist">${esc(m.historico)}${m.contra ? `<small>${esc(m.contra)}</small>` : ''}</td>
        <td class="n ${m.valor < 0 ? 'neg' : 'ok'}">${brl(m.valor)}</td><td class="n"><b>${brl(m.saldo)}</b>${m.conciliado ? '<small class="fin-concil">conciliado</small>' : ''}</td></tr>`).join('')
        : '<tr><td colspan="5" class="fin-vazio">Nenhum movimento no período.</td></tr>'}</tbody></table></div>`;
  }

  /* ---------------- Conciliação pelo OFX ---------------- */
  const cc = { conta: null, texto: '', dados: null, pares: [], selE: null, arquivo: '' };

  async function renderConciliacao(idConta) {
    cc.conta = Number(idConta);
    const conta = (apoio?.contas || []).find((c) => c.id === cc.conta);
    const box = $('#fin-conteudo');
    box.innerHTML = `
      <div class="fx-filtros">
        <div class="fx-filtros-l"><button type="button" class="btn" data-voltar>← Voltar ao extrato</button>
          <b class="cc-titulo">Conciliação · ${esc(conta?.descricao || '')}</b>
          ${conta?.ultima_conciliacao ? `<span class="fin-dica">conciliada até ${dataBr(conta.ultima_conciliacao)}</span>` : ''}
          <span class="fin-esp"></span>
          <label class="btn primary cc-arquivo">${cc.texto ? 'Trocar arquivo OFX' : 'Escolher arquivo OFX'}<input type="file" accept=".ofx,.OFX,application/x-ofx" hidden id="cc-file" /></label></div>
        <p class="fin-dica">Exporte o extrato no internet banking em OFX (Money/Quicken). O Gestor coloca lado a lado com o movimento da conta e já sugere os pares: mesmo valor e data até 5 dias. Confira, ajuste e conclua. Depois de conciliado, nenhum lançamento pode entrar com data anterior.</p>
      </div>
      <div id="cc-corpo">${cc.texto ? '<p class="fin-carregando">Lendo o extrato…</p>' : '<p class="fin-vazio">Escolha o arquivo OFX do extrato desta conta.</p>'}</div>`;
    $('[data-voltar]', box).addEventListener('click', () => { cc.texto = ''; cc.dados = null; renderBancos(); });
    $('#cc-file', box).addEventListener('change', async (e) => {
      const arq = e.target.files?.[0];
      if (!arq) return;
      const buf = await arq.arrayBuffer();
      // OFX dos bancos brasileiros costuma vir em Windows-1252 (CHARSET:1252).
      const cabeca = new TextDecoder('ascii').decode(buf.slice(0, 400));
      cc.texto = new TextDecoder(/CHARSET:\s*(1252|ISO-?8859-?1)/i.test(cabeca) || !/UTF-?8/i.test(cabeca) ? 'windows-1252' : 'utf-8').decode(buf);
      cc.arquivo = arq.name;
      await lerConciliacao();
    });
    if (cc.texto) await lerConciliacao();
  }

  async function lerConciliacao() {
    const corpo = $('#cc-corpo');
    if (!corpo) return;
    corpo.innerHTML = '<p class="fin-carregando">Lendo o extrato…</p>';
    const r = await api(`/financeiro/bancos/${cc.conta}/ofx`, { method: 'POST', body: { texto: cc.texto } });
    if (!r.ok) { corpo.innerHTML = `<p class="fin-vazio">${esc(r.error)}</p>`; return; }
    cc.dados = r;
    cc.pares = r.pares.map((p) => ({ ...p, ok: true })).sort((a, b) => a.extrato - b.extrato);
    cc.selE = null;
    pintarConciliacao();
  }

  function pintarConciliacao() {
    const corpo = $('#cc-corpo');
    const r = cc.dados;
    if (!corpo || !r) return;
    const parE = new Map(cc.pares.map((p, i) => [p.extrato, i]));
    const parS = new Map(cc.pares.map((p, i) => [p.sistema, i]));
    const ext = r.extrato.lancamentos;
    const conferidos = cc.pares.filter((p) => p.ok);
    const semParE = ext.filter((l) => !parE.has(l.seq));
    const semParS = r.sistema.filter((m) => !m.conciliado && !parS.has(m.id) && m.data >= r.extrato.de && m.data <= r.extrato.ate);
    const badge = (i) => `<button type="button" class="cc-par ${cc.pares[i].ok ? 'ok' : ''}" data-par="${i}" title="${cc.pares[i].ok ? 'Par conferido. Clique para desfazer.' : 'Par sugerido desmarcado. Clique para desfazer.'}">${i + 1}</button>`;
    corpo.innerHTML = `
      <div class="fin-kpis compacto">
        <div class="fin-kpi"><span>Extrato ${esc(cc.arquivo)}</span><b>${dataBr(r.extrato.de)} a ${dataBr(r.extrato.ate)}</b><small>${ext.length} lançamentos · ${brl(r.soma_extrato)}</small></div>
        <div class="fin-kpi"><span>Saldo no banco</span><b>${r.extrato.saldo ? brl(r.extrato.saldo.valor) : '—'}</b><small>${r.extrato.saldo?.data ? `em ${dataBr(r.extrato.saldo.data)}` : 'o OFX não trouxe'}</small></div>
        <div class="fin-kpi ok"><span>Pares conferidos</span><b>${conferidos.length}</b><small>de ${ext.length} do extrato</small></div>
        <div class="fin-kpi ${semParE.length || semParS.length ? 'alerta' : ''}"><span>Sem par</span><b>${semParE.length} no banco · ${semParS.length} no sistema</b></div>
      </div>
      <div class="cc-grade">
        <section class="cc-lado"><h3>Extrato do banco (OFX)</h3>
          <div class="fin-tabela-wrap"><table class="fin-tabela mini"><thead><tr><th>Data</th><th>Histórico</th><th class="n">Valor</th><th></th></tr></thead><tbody>
          ${ext.map((l) => { const i = parE.get(l.seq); return `<tr class="${i != null ? 'cc-pareado' : 'cc-solto'} ${cc.selE === l.seq ? 'cc-sel' : ''}" data-e="${l.seq}">
            <td>${dataBr(l.data)}</td><td class="fin-hist">${esc(l.historico)}</td><td class="n ${l.valor < 0 ? 'neg' : 'ok'}">${brl(l.valor)}</td>
            <td>${i != null ? badge(i) : `<button type="button" class="btn sm" data-lancar="${l.seq}" title="Lançar este movimento no sistema">Lançar</button>`}</td></tr>`; }).join('')}
          </tbody></table></div></section>
        <section class="cc-lado"><h3>Movimento no sistema</h3>
          <div class="fin-tabela-wrap"><table class="fin-tabela mini"><thead><tr><th>Data</th><th>Histórico</th><th class="n">Valor</th><th></th></tr></thead><tbody>
          ${r.sistema.map((m) => { const i = parS.get(m.id); return `<tr class="${m.conciliado ? 'cc-feito' : i != null ? 'cc-pareado' : 'cc-solto'}" data-s="${m.id}">
            <td>${dataBr(m.data)}</td><td class="fin-hist">${esc(m.historico)}${m.contra ? `<small>${esc(m.contra)}</small>` : ''}</td><td class="n ${m.valor < 0 ? 'neg' : 'ok'}">${brl(m.valor)}</td>
            <td>${m.conciliado ? '<small class="fin-concil">já conciliado</small>' : i != null ? badge(i) : ''}</td></tr>`; }).join('') || '<tr><td colspan="4" class="fin-vazio-mini">Nenhum movimento no período.</td></tr>'}
          </tbody></table></div></section>
      </div>
      <p class="fin-dica">Para juntar à mão: clique numa linha sem par do extrato e depois na do sistema com o mesmo valor. Clique no número do par para desfazer. "Lançar" grava no sistema um movimento que só está no banco (tarifa, rendimento…).</p>
      <div class="fx-filtros cc-rodape"><div class="fx-filtros-l">
        <label class="fin-campo-in">Conciliar até<input type="date" id="cc-ate" value="${esc(r.extrato.ate || hoje())}" /></label>
        <label class="fin-campo-in">Saldo do banco<input class="num" id="cc-saldo" inputmode="decimal" value="${r.extrato.saldo ? esc(num2(r.extrato.saldo.valor) || '0,00') : ''}" placeholder="0,00" /></label>
        <span class="fin-esp"></span>
        <button type="button" class="btn primary" id="cc-ok" ${conferidos.length ? '' : 'disabled'}>Conciliar ${conferidos.length} movimento${conferidos.length === 1 ? '' : 's'}</button>
      </div>${semParS.length ? `<p class="fin-aviso">${semParS.length} movimento(s) do sistema no período não aparecem no extrato. Confira antes: depois de conciliar até a data, não dá para lançar nada antes dela.</p>` : ''}</div>`;
    corpo.querySelectorAll('[data-par]').forEach((b) => b.addEventListener('click', (e) => {
      e.stopPropagation();
      cc.pares.splice(Number(b.dataset.par), 1);
      pintarConciliacao();
    }));
    corpo.querySelectorAll('tr.cc-solto[data-e]').forEach((tr) => tr.addEventListener('click', (e) => {
      if (e.target.closest('[data-lancar]')) return;
      cc.selE = cc.selE === Number(tr.dataset.e) ? null : Number(tr.dataset.e);
      pintarConciliacao();
    }));
    corpo.querySelectorAll('tr.cc-solto[data-s]').forEach((tr) => tr.addEventListener('click', () => {
      if (cc.selE == null) { showToast('Clique primeiro na linha do extrato.'); return; }
      const l = ext.find((x) => x.seq === cc.selE);
      const m = r.sistema.find((x) => x.id === Number(tr.dataset.s));
      if (Math.abs(l.valor - m.valor) > 0.004) { showMsg(`Os valores não batem: ${brl(l.valor)} no banco e ${brl(m.valor)} no sistema.`); return; }
      cc.pares.push({ extrato: l.seq, sistema: m.id, dias: 0, ok: true, manual: true });
      cc.selE = null;
      pintarConciliacao();
    }));
    corpo.querySelectorAll('[data-lancar]').forEach((b) => b.addEventListener('click', () => {
      const l = ext.find((x) => x.seq === Number(b.dataset.lancar));
      lancamentoBanco(cc.conta, l.valor >= 0 ? 'entrada' : 'saida', { valor: Math.abs(l.valor), data: l.data, historico: l.historico, depois: lerConciliacao });
    }));
    $('#cc-ok', corpo)?.addEventListener('click', async () => {
      const ate = $('#cc-ate', corpo).value;
      const saldoTxt = $('#cc-saldo', corpo).value.trim();
      const pares = cc.pares.filter((p) => p.ok).map((p) => ({ id_movbco: p.sistema, data: ext.find((x) => x.seq === p.extrato)?.data }));
      if (!(await showConfirm(`Conciliar ${pares.length} movimento(s) até ${dataBr(ate)}? Depois disso nenhum lançamento desta conta pode entrar com data anterior.`, { okLabel: 'Conciliar' }))) return;
      const rr = await api(`/financeiro/bancos/${cc.conta}/conciliar`, { method: 'POST', body: { pares, ate, saldo_banco: saldoTxt ? numTela(saldoTxt) : null } });
      if (!rr.ok) { showMsg(rr.error); return; }
      showToast(`${rr.conciliados} movimento(s) conciliados até ${dataBr(rr.ate)}.`);
      cc.texto = '';
      cc.dados = null;
      await carregarApoio(true);
      renderBancos();
    });
  }

  async function lancamentoBanco(idConta, tipo, { valor: vPre, data: dPre, historico: hPre, depois } = {}) {
    const entrada = tipo === 'entrada';
    const conta = (apoio?.contas || []).find((c) => c.id === idConta);
    const dados = await janela(`<header><div><h2>${entrada ? 'Crédito' : 'Débito'} em ${esc(conta?.descricao || 'conta')}</h2><p>${entrada ? 'Rendimento, depósito identificado…' : 'Tarifa, saque para despesa…'}</p></div></header>
      <div class="corpo">
        <div class="fin-g2">
          <label class="fin-campo">Valor<input class="num" id="lb-valor" inputmode="decimal" value="${vPre ? esc(num2(vPre)) : ''}" /></label>
          <label class="fin-campo">Data<input type="date" id="lb-data" value="${esc(dPre || hoje())}" /></label>
        </div>
        <label class="fin-campo">Conta do plano<select id="lb-conta">${opcoesPlano(null, null, [conta?.ctapla])}</select></label>
        <label class="fin-campo">Histórico<input id="lb-hist" maxlength="60" value="${esc(String(hPre || '').slice(0, 60))}" placeholder="${entrada ? 'Ex.: Rendimento' : 'Ex.: Tarifa bancária'}" /></label>
        <div class="fin-erro" id="lb-erro"></div>
      </div>
      <footer><button type="button" class="btn" data-fechar>Cancelar</button><button type="button" class="btn primary" id="lb-ok">Lançar</button></footer>`, {
      aoAbrir: (dlg, fechar) => {
        $('#lb-ok', dlg).addEventListener('click', () => {
          const valor = numTela($('#lb-valor', dlg).value);
          const erro = $('#lb-erro', dlg);
          if (!(valor > 0)) { erro.textContent = 'Informe o valor.'; return; }
          if (!$('#lb-conta', dlg).value) { erro.textContent = 'Escolha a conta.'; return; }
          if (!$('#lb-hist', dlg).value.trim()) { erro.textContent = 'Informe o histórico.'; return; }
          fechar({ tipo, valor, data: $('#lb-data', dlg).value, id_ctapla: Number($('#lb-conta', dlg).value), historico: $('#lb-hist', dlg).value });
        });
        $('#lb-valor', dlg).focus();
      },
    });
    if (!dados) return;
    const r = await api(`/financeiro/bancos/${idConta}/lancamento`, { method: 'POST', body: dados });
    if (!r.ok) { showMsg(r.error); return; }
    showToast('Movimento gravado.');
    if (typeof depois === 'function') await depois();
    else renderBancos();
  }

  /* ================================================================ */
  /* Relatório de comissões                                            */
  /* ================================================================ */
  const rel = { de: '', ate: '', modo: 'recebidas', visao: 'venda', P: true, S: true, vendedor: '', dados: null };

  async function onComissoes() {
    $('#page-title').textContent = 'Comissões por vendedor';
    $('#page-sub').textContent = 'Relatórios · Financeiro';
    if (!rel.de) { rel.de = inicioMes(); rel.ate = hoje(); }
    const box = $('#com-raiz');
    const cfg = await api('/comissoes/config');
    const fonte = cfg.ok && cfg.config?.fonte === 'gestor' ? 'Gestor' : 'Clipp';
    box.innerHTML = `<div class="fin">
      <div class="fin-filtros-rel">
        <div class="fin-g4">
          <label class="fin-campo">De<input type="date" id="rc-de" value="${esc(rel.de)}" /></label>
          <label class="fin-campo">Até<input type="date" id="rc-ate" value="${esc(rel.ate)}" /></label>
          <label class="fin-campo">Vendedor<select id="rc-vend"><option value="">Todos</option></select></label>
          <div class="fin-campo"><span>Incluir</span><div class="fin-checks"><label class="fin-check"><input type="checkbox" id="rc-p" ${rel.P ? 'checked' : ''} /> Vendas</label><label class="fin-check"><input type="checkbox" id="rc-s" ${rel.S ? 'checked' : ''} /> Serviços</label></div></div>
        </div>
        <div class="fin-modo">
          <label class="${rel.modo === 'recebidas' ? 'on' : ''}"><input type="radio" name="rc-modo" value="recebidas" ${rel.modo === 'recebidas' ? 'checked' : ''} /><b>Comissões de vendas e serviços recebidos</b><small>Mostra a situação no contas a receber e separa a comissão do que já foi recebido</small></label>
          <label class="${rel.modo === 'finalizadas' ? 'on' : ''}"><input type="radio" name="rc-modo" value="finalizadas" ${rel.modo === 'finalizadas' ? 'checked' : ''} /><b>Serviços e vendas finalizados</b><small>Tudo o que foi vendido no período, recebido ou não</small></label>
        </div>
        <div class="fin-barra"><div class="fin-chips" role="tablist" aria-label="Visão">
            <button type="button" data-visao="venda" class="${rel.visao === 'venda' ? 'on' : ''}">Por venda e item</button>
            <button type="button" data-visao="forma" class="${rel.visao === 'forma' ? 'on' : ''}">Analítico por forma de pagamento</button></div></div>
        <div class="fin-barra"><p class="fin-dica">Comissão = valor do item × percentual do cadastro do <b>${fonte}</b>. Valor do item = quantidade × unitário − desconto + acréscimo (frete não entra). Cancelamento não comissiona e devolução sai do valor.</p><span class="fin-esp"></span>
          <button type="button" class="btn" id="rc-imprimir" disabled>Imprimir</button><button type="button" class="btn primary" id="rc-gerar">Gerar relatório</button></div>
      </div>
      <div id="rc-resultado"></div></div>`;
    const eq = await api('/comissoes/equipe');
    if (eq.ok) {
      $('#rc-vend').innerHTML = `<option value="">Todos</option>${eq.funcionarios.map((f) => `<option value="${f.id}" ${String(rel.vendedor) === String(f.id) ? 'selected' : ''}>${esc(f.nome)}</option>`).join('')}`;
    }
    $$('input[name="rc-modo"]', box).forEach((r) => r.addEventListener('change', () => {
      rel.modo = r.value;
      $$('.fin-modo label', box).forEach((l) => l.classList.toggle('on', l.contains(r) && r.checked));
    }));
    $('#rc-gerar').addEventListener('click', gerarRelatorio);
    $$('[data-visao]', box).forEach((b) => b.addEventListener('click', () => {
      rel.visao = b.dataset.visao;
      $$('[data-visao]', box).forEach((x) => x.classList.toggle('on', x === b));
      if (rel.dados) pintarRelatorio(rel.dados);
    }));
    $('#rc-imprimir').addEventListener('click', () => imprimirRelatorio());
    if (rel.dados) pintarRelatorio(rel.dados);
  }

  async function gerarRelatorio() {
    rel.de = $('#rc-de').value;
    rel.ate = $('#rc-ate').value;
    rel.vendedor = $('#rc-vend').value;
    rel.P = $('#rc-p').checked;
    rel.S = $('#rc-s').checked;
    if (!rel.P && !rel.S) { showMsg('Marque Vendas, Serviços ou os dois.'); return; }
    const tipos = [rel.P && 'P', rel.S && 'S'].filter(Boolean).join(',');
    $('#rc-resultado').innerHTML = '<p class="fin-carregando">Calculando…</p>';
    const r = await api(`/comissoes/relatorio?${new URLSearchParams({ de: rel.de, ate: rel.ate, modo: rel.modo, tipos, id_vendedor: rel.vendedor })}`);
    if (!r.ok) { $('#rc-resultado').innerHTML = `<p class="fin-vazio">${esc(r.error)}</p>`; return; }
    rel.dados = r;
    pintarRelatorio(r);
  }

  const SIT_VENDA = { recebida: ['Recebida', 'b-pago'], parcial: ['Recebida parcial', 'b-parcial'], pendente: ['Pendente', 'b-aberto'], finalizada: ['Finalizada', 'b-pago'], cancelada: ['Cancelada', 'b-vencido'] };
  const MODELO = { GR: 'Gerencial', 65: 'NFC-e', 55: 'NF-e', 59: 'CF-e' };

  function pintarRelatorio(r) {
    const box = $('#rc-resultado');
    $('#rc-imprimir').disabled = !r.vendedores.length;
    box.innerHTML = `
      <div class="fin-kpis compacto">
        <div class="fin-kpi"><span>Vendas (produtos)</span><b>${brl(r.totais.produtos)}</b></div>
        <div class="fin-kpi"><span>Serviços</span><b>${brl(r.totais.servicos)}</b></div>
        <div class="fin-kpi destaque"><span>Comissão total</span><b>${brl(r.totais.comissao)}</b></div>
        ${r.modo === 'recebidas' ? `<div class="fin-kpi"><span>De vendas já recebidas</span><b>${brl(r.totais.comissao_recebida)}</b></div>
        <div class="fin-kpi"><span>Aguardando o cliente pagar</span><b>${brl(r.totais.comissao_aguardando)}</b></div>` : ''}
        <div class="fin-kpi alerta"><span>Cancelado / devolvido</span><b>${brl(r.totais.cancelado + r.totais.devolvido)}</b></div>
      </div>
      ${r.vendedores.length && rel.visao === 'forma' ? r.vendedores.map((v) => htmlAnalitico(v)).join('') : ''}
      ${r.vendedores.length && rel.visao !== 'forma' ? r.vendedores.map((v) => `
        <details class="fin-vendedor" open>
          <summary><span class="fin-av">${esc(String(v.nome).slice(0, 1).toUpperCase())}</span><b>${esc(v.nome)}</b>
            <span class="fin-esp"></span>
            <span class="fin-pill">Vendas ${brl(v.total_produtos)} · com. ${brl(v.comissao_produtos)}</span>
            <span class="fin-pill">Serviços ${brl(v.total_servicos)} · com. ${brl(v.comissao_servicos)}</span>
            <span class="fin-pill forte">${brl(v.comissao_total)}</span></summary>
          <div class="fin-tabela-wrap"><table class="fin-tabela mini"><thead><tr><th>Data</th><th>Venda</th><th>Cliente</th><th>Item</th><th>Situação</th><th class="n">Valor do item</th><th class="n">%</th><th class="n">Comissão</th></tr></thead>
          <tbody>${v.vendas.map((s) => {
            const [rot, cls] = SIT_VENDA[s.situacao] || ['', ''];
            const badge = `<span class="fin-badge ${cls}">${rot}${s.situacao === 'parcial' ? ` ${Math.round(s.fracao * 100)}%` : ''}</span>`;
            return s.itens.map((i, n) => `<tr class="${n ? 'fin-cont' : ''}"><td>${n ? '' : dataBr(s.data)}</td><td>${n ? '' : `${esc(MODELO[s.modelo] || s.modelo)} ${s.numero || s.id}`}</td><td>${n ? '' : esc(s.cliente || 'Consumidor')}</td>
              <td>${esc(i.descricao)}<small class="fin-item-sub">${i.tipo === 'S' ? 'Serviço' : 'Produto'}${i.qtd !== 1 ? ` · ${String(i.qtd).replace('.', ',')} un` : ''}${i.devolvido ? ` · devolvido ${brl(i.devolvido)}` : ''}</small></td>
              <td>${n ? '' : badge}</td>
              <td class="n">${brl(i.base)}</td><td class="n">${pctTxt(i.percentual)}</td><td class="n"><b>${brl(i.comissao)}</b></td></tr>`).join('');
          }).join('')}</tbody></table></div>
        </details>`).join('') : ''}
      ${r.vendedores.length ? '' : '<p class="fin-vazio">Nenhuma venda no período.</p>'}`;
  }

  const MEIO_NOME = { vista: 'À vista (dinheiro)', pix: 'PIX', prazo: 'A prazo', cartao: 'Cartão' };

  /** Analítico: quanto o vendedor ganhou em cada forma de pagamento, já que o percentual muda conforme a forma. */
  function linhasAnalitico(v) {
    return (v.por_meio || []).map((x) => ({
      tipo: x.tipo === 'S' ? 'Serviços' : 'Vendas', forma: MEIO_NOME[x.meio] || x.meio, vendas: x.vendas, base: x.base, percentual: x.percentual, comissao: x.comissao,
    }));
  }

  function htmlAnalitico(v) {
    const linhas = linhasAnalitico(v);
    const tot = linhas.reduce((t, x) => ({ base: t.base + x.base, comissao: t.comissao + x.comissao }), { base: 0, comissao: 0 });
    return `<details class="fin-vendedor" open>
      <summary><span class="fin-av">${esc(String(v.nome).slice(0, 1).toUpperCase())}</span><b>${esc(v.nome)}</b><span class="fin-esp"></span>
        <span class="fin-pill forte">${brl(v.comissao_total)}</span></summary>
      <div class="fin-tabela-wrap"><table class="fin-tabela mini"><thead><tr><th>Tipo</th><th>Forma de pagamento</th><th class="n">Vendas</th><th class="n">Base</th><th class="n">%</th><th class="n">Comissão</th></tr></thead>
      <tbody>${linhas.map((x) => `<tr><td>${x.tipo}</td><td>${esc(x.forma)}</td><td class="n">${x.vendas}</td><td class="n">${brl(x.base)}</td><td class="n">${pctTxt(x.percentual)}</td><td class="n"><b>${brl(x.comissao)}</b></td></tr>`).join('') || '<tr><td colspan="6" class="fin-vazio-mini">Sem comissão no período.</td></tr>'}
      <tr class="fin-total"><td colspan="3"><b>Total</b></td><td class="n"><b>${brl(tot.base)}</b></td><td></td><td class="n"><b>${brl(tot.comissao)}</b></td></tr></tbody></table></div>
      ${Math.abs(tot.comissao - v.comissao_total) >= 0.01 ? `<p class="fin-dica">A soma por forma (${brl(tot.comissao)}) pode diferir em centavos do total por item (${brl(v.comissao_total)}) por causa do arredondamento de cada item.</p>` : ''}
    </details>`;
  }

  function pctTxt(p) {
    return `${Number(p || 0).toLocaleString('pt-BR', { maximumFractionDigits: 2 })}%`;
  }

  function imprimirRelatorio() {
    const r = rel.dados;
    if (!r) return;
    const linhas = rel.visao === 'forma' ? r.vendedores.map((v) => `<h2>${esc(v.nome)} — comissão ${brl(v.comissao_total)}</h2>
      <table><thead><tr><th>Tipo</th><th>Forma de pagamento</th><th>Vendas</th><th>Base</th><th>%</th><th>Comissão</th></tr></thead><tbody>
      ${linhasAnalitico(v).map((x) => `<tr><td>${x.tipo}</td><td>${esc(x.forma)}</td><td>${x.vendas}</td><td>${brl(x.base)}</td><td>${pctTxt(x.percentual)}</td><td>${brl(x.comissao)}</td></tr>`).join('')}
      </tbody></table>`).join('') : r.vendedores.map((v) => `<h2>${esc(v.nome)} — comissão ${brl(v.comissao_total)}</h2>
      <p>Vendas ${brl(v.total_produtos)} (com. ${brl(v.comissao_produtos)}) · Serviços ${brl(v.total_servicos)} (com. ${brl(v.comissao_servicos)})</p>
      <table><thead><tr><th>Data</th><th>Venda</th><th>Cliente</th><th>Item</th><th>Situação</th><th>Valor do item</th><th>%</th><th>Comissão</th></tr></thead><tbody>
      ${v.vendas.map((s) => s.itens.map((i) => `<tr><td>${dataBr(s.data)}</td><td>${esc(MODELO[s.modelo] || s.modelo)} ${s.numero || s.id}</td><td>${esc(s.cliente || 'Consumidor')}</td><td>${esc(i.descricao)}</td><td>${esc((SIT_VENDA[s.situacao] || [''])[0])}</td><td>${brl(i.base)}</td><td>${pctTxt(i.percentual)}</td><td>${brl(i.comissao)}</td></tr>`).join('')).join('')}
      </tbody></table>`).join('');
    const w = window.open('', '_blank');
    if (!w) { showMsg('Libere as janelas do navegador para imprimir.'); return; }
    w.document.write(`<!doctype html><html lang="pt-BR"><head><meta charset="utf-8"><title>Comissões</title><style>
      body{font-family:Segoe UI,Arial,sans-serif;color:#152033;margin:24px;font-size:12px}h1{font-size:18px;margin:0 0 4px}h2{font-size:14px;margin:18px 0 2px}
      table{width:100%;border-collapse:collapse;margin-top:6px}th,td{border-bottom:1px solid #dde3ee;padding:4px 6px;text-align:left}th{background:#eef2f8}
      td:nth-child(${rel.visao === 'forma' ? 'n+3' : 'n+6'}),th:nth-child(${rel.visao === 'forma' ? 'n+3' : 'n+6'}){text-align:right}</style></head><body>
      <h1>Comissões por vendedor</h1><p>${dataBr(r.de)} a ${dataBr(r.ate)} · ${r.modo === 'recebidas' ? 'Vendas e serviços recebidos' : 'Vendas e serviços finalizados'} · total ${brl(r.totais.comissao)}</p>
      ${linhas}<script>window.onload=()=>window.print()<\/script></body></html>`);
    w.document.close();
  }

  /* ================================================================ */
  /* Rank de vendedores (aba do Dashboard)                             */
  /* ================================================================ */
  const rk = { timer: 0, periodo: 'mes', tv: false, host: null };

  function periodoRank() {
    const h = hoje();
    if (rk.periodo === 'hoje') return { de: h, ate: h };
    if (rk.periodo === 'semana') {
      const d = new Date(`${h}T12:00:00Z`).getUTCDay();
      return { de: somarDias(h, -((d + 6) % 7)), ate: h };
    }
    return { de: inicioMes(), ate: h };
  }

  async function onRank(host) {
    if (host) rk.host = host;
    const box = rk.host;
    if (!box) return;
    box.innerHTML = `<div class="rk ${rk.tv ? 'tv' : ''}" id="rank">
      <div class="rk-topo">
        <div class="fin-chips">${[['hoje', 'Hoje'], ['semana', 'Semana'], ['mes', 'Mês']].map(([k, v]) => `<button type="button" data-per="${k}" class="${rk.periodo === k ? 'on' : ''}">${v}</button>`).join('')}</div>
        <span class="fin-esp"></span><span class="rk-relogio" id="rank-relogio"></span>
        <button type="button" class="btn" id="rank-tv">${rk.tv ? 'Sair da tela cheia' : 'Tela cheia (TV)'}</button>
      </div>
      <div id="rank-corpo"><p class="fin-carregando">Carregando…</p></div></div>`;
    $$('[data-per]', box).forEach((b) => b.addEventListener('click', () => { rk.periodo = b.dataset.per; onRank(); }));
    $('#rank-tv', box).addEventListener('click', () => {
      rk.tv = !rk.tv;
      const el = $('#rank', box);
      if (rk.tv && el?.requestFullscreen) el.requestFullscreen().catch(() => {});
      else if (!rk.tv && document.fullscreenElement) document.exitFullscreen().catch(() => {});
      onRank();
    });
    await atualizarRank();
  }

  function pararRank() { clearTimeout(rk.timer); rk.timer = 0; }

  async function atualizarRank() {
    pararRank();
    // Saiu da aba (ou do Dashboard): para de atualizar.
    if (!rk.host?.isConnected || !$('#rank-corpo', rk.host)) return;
    const r = await api(`/rank-vendedores?${new URLSearchParams(periodoRank())}`);
    const box = rk.host?.isConnected ? $('#rank-corpo', rk.host) : null;
    if (!box) return;
    if (!r.ok) { box.innerHTML = `<p class="fin-vazio">${esc(r.error)}</p>`; return; }
    pintarRank(r, box);
    const seg = Number(r.config?.atualizar_segundos) || 30;
    const rel = $('#rank-relogio', rk.host);
    if (rel) rel.textContent = `Atualizado às ${window.GestorHora ? GestorHora.textoCompleto().slice(11) : ''} · a cada ${seg}s`;
    rk.timer = setTimeout(atualizarRank, seg * 1000);
  }

  function pintarRank(r, box) {
    const cfg = r.config || {};
    const vs = r.vendedores || [];
    const max = Math.max(1, ...vs.map((v) => v.total));
    const soma = (k) => vs.reduce((t, v) => t + Number(v[k] || 0), 0);
    const av = (v, cls = '') => `<span class="rk-av ${cls}">${v.foto ? `<img src="${esc(v.foto)}" alt="" />` : esc(String(v.nome).trim().slice(0, 1).toUpperCase())}</span>`;
    const qtd = (n) => Number(n || 0).toLocaleString('pt-BR', { maximumFractionDigits: 2 });
    const divisao = (v) => {
      const t = v.total || 1;
      return `<div class="rk-split" title="Vendas ${brl(v.produtos)} · Serviços ${brl(v.servicos)}"><i class="p" style="width:${(v.produtos / t) * 100}%"></i><i class="s" style="width:${(v.servicos / t) * 100}%"></i></div>`;
    };
    // Pódio na ordem 2º, 1º, 3º.
    const top = vs.slice(0, 3);
    const podio = [top[1], top[0], top[2]].filter(Boolean).map((v) => `<div class="rk-podio-item p${v.posicao}">
        ${av(v, 'grande')}<span class="rk-pos">${v.posicao}º</span>
        <b class="rk-nome">${esc(v.nome)}</b><span class="rk-total">${brl(v.total)}</span>${divisao(v)}
        <small>Vendas ${brl(v.produtos)} · Serviços ${brl(v.servicos)}</small>
        <div class="rk-degrau"></div></div>`).join('');
    const linhas = vs.map((v) => `<div class="rk-linha">
        <span class="rk-n">${v.posicao}º</span>${av(v)}
        <div class="rk-info"><div class="rk-info-topo"><b>${esc(v.nome)}</b><span>${brl(v.total)}</span></div>
          <div class="rk-barra"><i class="p" style="width:${(v.produtos / max) * 100}%"></i><i class="s" style="width:${(v.servicos / max) * 100}%"></i></div>
          <small>Vendas ${brl(v.produtos)} · Serviços ${brl(v.servicos)}${cfg.mostrar_contador ? ` · ${qtd(v.qtd_produtos)} produtos · ${qtd(v.qtd_servicos)} serviços` : ''}</small></div></div>`).join('');
    const meta = (rotulo, pct, falta, cls) => (pct == null ? '' : `<div class="rk-meta ${cls}"><span>${rotulo}</span>
        <div class="rk-meta-trilho"><i style="width:${Math.min(100, pct)}%"></i></div>
        <b>${String(pct).replace('.', ',')}%</b><small>${falta > 0 ? `falta ${brl(falta)}` : 'meta batida'}</small></div>`);
    const metas = cfg.mostrar_metas ? vs.filter((v) => v.meta_produto > 0 || v.meta_servico > 0).map((v) => `
      <div class="rk-metas-pessoa"><div class="rk-metas-nome">${av(v, 'mini')}<b>${esc(v.nome)}</b></div>
        ${meta('Vendas', v.pct_produto, v.falta_produto, 'p')}${meta('Serviços', v.pct_servico, v.falta_servico, 's')}</div>`).join('') : '';
    const premios = cfg.mostrar_premios ? (r.premios || []).map((p) => (p.tipo === 'coletiva'
      ? `<div class="rk-premio ${p.atingiu ? 'ganhou' : ''}"><div class="rk-premio-topo"><b>${esc(p.descricao || 'Meta da equipe')}</b><span>${esc(p.premio)}</span></div>
          <div class="rk-meta-trilho"><i style="width:${p.pct}%"></i></div>
          <small>${p.atingiu ? 'Meta da equipe batida. Prêmio liberado.' : `${brl(p.atual)} de ${brl(p.valor_meta)} · falta ${brl(p.falta)}`}</small></div>`
      : `<div class="rk-premio"><div class="rk-premio-topo"><b>${esc(p.descricao || 'Meta individual')}</b><span>${esc(p.premio)}</span></div>
          <small>${p.ganhadores?.length ? `Ganhando: ${p.ganhadores.map(esc).join(', ')}` : `Quem bater ${p.valor_meta ? brl(p.valor_meta) : 'a própria meta'} ${p.alvo === 'servico' ? 'em serviços' : p.alvo === 'produto' ? 'em vendas' : 'no total'} ganha.`}</small></div>`)).join('') : '';
    box.innerHTML = vs.length ? `
      <div class="rk-resumo"><div><span>Total da equipe</span><b>${brl(r.totais?.total ?? soma('total'))}</b></div>
        <div><span class="rk-leg p">Vendas</span><b>${brl(soma('produtos'))}</b></div>
        <div><span class="rk-leg s">Serviços</span><b>${brl(soma('servicos'))}</b></div></div>
      <div class="rk-podio">${podio}</div>
      <section class="rk-bloco"><h3>Classificação</h3><div class="rk-lista">${linhas}</div></section>
      ${metas ? `<section class="rk-bloco"><h3>Metas do mês</h3><div class="rk-metas">${metas}</div></section>` : ''}
      ${premios ? `<section class="rk-bloco"><h3>Prêmios</h3><div class="rk-premios">${premios}</div></section>` : ''}`
      : '<p class="fin-vazio">Ninguém vendeu neste período ainda.</p>';
  }

  /* ================================================================ */
  /* Configurações: Pagamentos                                         */
  /* ================================================================ */
  let pagInativos = false;

  async function montarCfgPagamentos(host) {
    if (!host) return;
    host.innerHTML = '<p class="fin-carregando">Carregando…</p>';
    const [r, cfgR] = await Promise.all([api('/pagamentos'), api('/comissoes/config')]);
    if (!r.ok) { host.innerHTML = `<p class="fin-vazio">${esc(r.error)}</p>`; return; }
    const cfg = cfgR?.config || {};
    // Só os ativos; "Mostrar inativos" traz o resto para reativar.
    const formas = r.formas.filter((f) => f.venda && (pagInativos || f.ativo));
    const porForma = new Map(formas.map((f) => [f.id, []]));
    r.parcelas.filter((p) => pagInativos || p.ativo).forEach((p) => porForma.get(p.id_forma)?.push(p));
    const inativos = r.formas.filter((f) => f.venda && !f.ativo).length + r.parcelas.filter((p) => !p.ativo).length;
    const conta = (id) => r.contas.find((c) => c.id === id)?.descricao || '';
    host.innerHTML = `<div class="fin cfg-fin">
      <section class="cfg-bloco"><h3>Venda pela O.S</h3>
        <label class="fin-check grande"><input type="checkbox" id="cfg-osgr" ${cfg.os_finaliza_gr ? 'checked' : ''} /> <span><b>Finalizar O.S como venda gerencial</b><small>A O.S vira venda no Clipp com baixa de estoque e financeiro, usando as formas abaixo. Desmarcado, continua indo para o DAV.</small></span></label>
        <label class="fin-check grande"><input type="checkbox" id="cfg-dias-uteis" ${cfg.vencimento_dias_uteis ? 'checked' : ''} /> <span><b>Vencimento em dias úteis</b><small>Marcado, a parcela que vencer no sábado ou no domingo passa para a segunda-feira. Desmarcado, vence no dia exato da contagem.</small></span></label>
      </section>
      <div class="fin-barra"><p class="fin-dica">Mesma configuração do Clipp. No PIX e no cartão, escolha a conta bancária para a venda já cair recebida nela.</p><span class="fin-esp"></span>
        ${inativos ? `<label class="fin-check"><input type="checkbox" id="cfg-inativos" ${pagInativos ? 'checked' : ''} /> Mostrar inativos (${inativos})</label>` : ''}</div>
      ${formas.map((f) => `<section class="cfg-forma ${f.ativo ? '' : 'inativa'}">
        <header><b>${esc(f.descricao)}</b><span class="fin-esp"></span>
          <label class="fin-check"><input type="checkbox" data-forma="${f.id}" ${f.ativo ? 'checked' : ''} /> Ativa</label>
          <button type="button" class="btn sm" data-nova-parcela="${f.id}">+ Parcelamento</button></header>
        <div class="fin-tabela-wrap"><table class="fin-tabela mini"><thead><tr><th>Parcelamento</th><th>Parcelas</th><th>Dias</th><th>Juros</th><th>Recebe na conta</th><th></th></tr></thead><tbody>
        ${(porForma.get(f.id) || []).map((p) => `<tr class="${p.ativo ? '' : 'inativa'}"><td>${esc(p.descricao)}${p.ativo ? '' : ' <small class="fin-item-sub">inativo</small>'}</td><td>${p.parcelas || 'À vista'}${p.entrada ? ' (1+)' : ''}</td><td>${esc(p.dias.join(', '))}</td>
          <td>${p.juros ? `${String(p.juros).replace('.', ',')}%` : '—'}</td><td>${esc(conta(p.id_conta)) || '—'}</td>
          <td><button type="button" class="btn sm" data-editar-parcela="${p.id}">Alterar</button></td></tr>`).join('') || '<tr><td colspan="6" class="fin-vazio-mini">Nenhum parcelamento ativo.</td></tr>'}
        </tbody></table></div></section>`).join('') || '<p class="fin-vazio">Nenhuma forma de pagamento ativa.</p>'}</div>`;
    const salvarCfg = async (el, body, ok) => {
      const rr = await api('/comissoes/config', { method: 'POST', body });
      if (!rr.ok) { showMsg(rr.error); el.checked = !el.checked; return; }
      showToast(ok);
    };
    $('#cfg-osgr', host).addEventListener('change', (e) => salvarCfg(e.target, { os_finaliza_gr: e.target.checked },
      e.target.checked ? 'A O.S passa a finalizar como venda gerencial.' : 'A O.S volta a ir para o DAV.'));
    $('#cfg-dias-uteis', host).addEventListener('change', (e) => salvarCfg(e.target, { vencimento_dias_uteis: e.target.checked },
      e.target.checked ? 'Vencimento em dias úteis ligado.' : 'Vencimento no dia exato, mesmo no fim de semana.'));
    $('#cfg-inativos', host)?.addEventListener('change', (e) => { pagInativos = e.target.checked; montarCfgPagamentos(host); });
    $$('[data-forma]', host).forEach((c) => c.addEventListener('change', async () => {
      const rr = await api(`/pagamentos/forma/${c.dataset.forma}`, { method: 'POST', body: { ativo: c.checked } });
      if (!rr.ok) showMsg(rr.error);
      montarCfgPagamentos(host);
    }));
    $$('[data-nova-parcela]', host).forEach((b) => b.addEventListener('click', () => editarParcela(host, r, { id_forma: Number(b.dataset.novaParcela), parcelas: 1, dias: [30], ativo: true })));
    $$('[data-editar-parcela]', host).forEach((b) => b.addEventListener('click', () => editarParcela(host, r, r.parcelas.find((p) => p.id === Number(b.dataset.editarParcela)))));
  }

  async function editarParcela(host, r, p) {
    const dados = await janela(`<header><div><h2>${p.id ? 'Alterar' : 'Novo'} parcelamento</h2><p>${esc(r.formas.find((f) => f.id === p.id_forma)?.descricao || '')}</p></div></header>
      <div class="corpo">
        <label class="fin-campo">Descrição<input id="pp-desc" maxlength="40" value="${esc(p.descricao || '')}" placeholder="Ex.: Cartão de crédito 3x" /></label>
        <div class="fin-g2">
          <label class="fin-campo">Nº de parcelas (0 = à vista)<input type="number" id="pp-n" min="0" max="99" value="${Number(p.parcelas || 0)}" /></label>
          <label class="fin-campo">Juros (%)<input class="num" id="pp-juros" inputmode="decimal" value="${num2(p.juros)}" /></label>
        </div>
        <label class="fin-campo">Dias de cada parcela (separados por vírgula)<input id="pp-dias" value="${esc((p.dias || []).join(', '))}" placeholder="30, 30, 30" /></label>
        <label class="fin-check"><input type="checkbox" id="pp-ent" ${p.entrada ? 'checked' : ''} /> Primeira parcela de entrada (no dia da venda)</label>
        <div class="fin-g2">
          <label class="fin-campo">Recebe na conta bancária<select id="pp-conta"><option value="">Não (fica em aberto no contas a receber)</option>${r.contas.map((c) => `<option value="${c.id}" ${p.id_conta === c.id ? 'selected' : ''}>${esc(c.descricao)}</option>`).join('')}</select></label>
          <label class="fin-campo">Portador<select id="pp-port"><option value="">Em carteira</option>${r.portadores.map((x) => `<option value="${x.id}" ${p.id_portador === x.id ? 'selected' : ''}>${esc(x.descricao)}</option>`).join('')}</select></label>
        </div>
        <label class="fin-check"><input type="checkbox" id="pp-ativo" ${p.ativo !== false ? 'checked' : ''} /> Ativo</label>
        <div class="fin-erro" id="pp-erro"></div>
      </div>
      <footer><button type="button" class="btn" data-fechar>Cancelar</button><button type="button" class="btn primary" id="pp-ok">Salvar</button></footer>`, {
      aoAbrir: (dlg, fechar) => {
        $('#pp-ok', dlg).addEventListener('click', () => {
          const n = Number($('#pp-n', dlg).value) || 0;
          const dias = $('#pp-dias', dlg).value.split(/[,;\s]+/).map((x) => Number(x)).filter((x) => Number.isFinite(x) && x >= 0);
          if (!$('#pp-desc', dlg).value.trim()) { $('#pp-erro', dlg).textContent = 'Informe a descrição.'; return; }
          if (n > 0 && dias.length && dias.length !== n) { $('#pp-erro', dlg).textContent = `Informe ${n} prazo${n > 1 ? 's' : ''} em dias (um por parcela) ou deixe em branco para 30 em 30.`; return; }
          fechar({
            id: p.id || null, id_forma: p.id_forma, descricao: $('#pp-desc', dlg).value, parcelas: n, dias: dias.length ? dias : null,
            intervalo: 30, entrada: $('#pp-ent', dlg).checked, juros: numTela($('#pp-juros', dlg).value),
            id_conta: Number($('#pp-conta', dlg).value) || null, id_portador: Number($('#pp-port', dlg).value) || null, ativo: $('#pp-ativo', dlg).checked,
          });
        });
      },
    });
    if (!dados) return;
    const rr = await api('/pagamentos/parcela', { method: 'POST', body: dados });
    if (!rr.ok) { showMsg(rr.error); return; }
    showToast('Parcelamento salvo.');
    montarCfgPagamentos(host);
  }

  /* ================================================================ */
  /* Configurações: Comissões, Metas e prêmios, Rank                   */
  /* ================================================================ */
  const MEIO_ROT = { vista: 'À vista', pix: 'PIX', prazo: 'Prazo', cartao: 'Cartão' };
  let cfgComAba = 'comissoes';

  async function montarCfgComissoes(host) {
    if (!host) return;
    host.innerHTML = '<p class="fin-carregando">Carregando…</p>';
    const [eq, pr] = await Promise.all([api('/comissoes/equipe'), api('/comissoes/premios')]);
    if (!eq.ok) { host.innerHTML = `<p class="fin-vazio">${esc(eq.error)}</p>`; return; }
    const cfg = eq.config;
    const abas = [['comissoes', 'Comissões'], ['metas', 'Metas e prêmios'], ['rank', 'Rank de Vendedores']];
    host.innerHTML = `<div class="fin cfg-fin">
      <div class="fin-chips cfg-subabas" role="tablist">${abas.map(([k, v]) => `<button type="button" role="tab" data-subaba="${k}" class="${cfgComAba === k ? 'on' : ''}" aria-selected="${cfgComAba === k}">${v}</button>`).join('')}</div>
      <div id="cc-corpo"></div></div>`;
    $$('[data-subaba]', host).forEach((b) => b.addEventListener('click', () => { cfgComAba = b.dataset.subaba; montarCfgComissoes(host); }));
    const corpo = $('#cc-corpo', host);
    if (cfgComAba === 'metas') abaMetas(host, corpo, eq, pr);
    else if (cfgComAba === 'rank') abaRankCfg(host, corpo, cfg);
    else abaComissoes(host, corpo, eq);
  }

  function abaComissoes(host, corpo, eq) {
    const cfg = eq.config;
    const gestor = cfg.fonte === 'gestor';
    const meios = eq.meios || ['vista', 'pix', 'prazo', 'cartao'];
    const pctCampo = (f, k) => `<input class="num pct" data-com="${f.id}" data-k="${k}" inputmode="decimal" value="${num2(f.comissao[k])}" placeholder="0" aria-label="${esc(f.nome)} ${k}" />`;
    const clippTxt = (f) => `à vista ${f.comissao_clipp.vista ?? 0}% · prazo ${f.comissao_clipp.prazo ?? 0}% · cartão ${f.comissao_clipp.cartao ?? 0}%`;
    corpo.innerHTML = `
      <section class="cfg-bloco"><h3>De onde vem o percentual</h3>
        <div class="cfg-fonte">
          <label class="${gestor ? '' : 'on'}"><input type="radio" name="cc-fonte" value="clipp" ${gestor ? '' : 'checked'} /><b>Cadastro de funcionários do Clipp</b><small>À vista (vale também para PIX), prazo e cartão. Um percentual para produto e serviço.</small></label>
          <label class="${gestor ? 'on' : ''}"><input type="radio" name="cc-fonte" value="gestor" ${gestor ? 'checked' : ''} /><b>Tabela do Gestor</b><small>Percentual separado para vendas e serviços, em cada forma de pagamento.</small></label>
        </div>
        <p class="fin-dica">A comissão de cada item é o valor do item (quantidade × unitário − desconto + acréscimo) × o percentual. Exemplo: item de R$ 2.500,00 com 10% = R$ 250,00.</p>
      </section>
      ${gestor ? `<section class="cfg-bloco"><h3>Percentual de comissão por funcionário</h3>
        <div class="fin-tabela-wrap"><table class="fin-tabela mini cfg-com"><thead>
          <tr><th rowspan="2">Funcionário</th><th colspan="${meios.length}" class="grupo p">Vendas de produtos (%)</th><th colspan="${meios.length}" class="grupo s">Serviços (%)</th></tr>
          <tr>${meios.map((m) => `<th class="p">${MEIO_ROT[m]}</th>`).join('')}${meios.map((m) => `<th class="s">${MEIO_ROT[m]}</th>`).join('')}</tr></thead>
          <tbody>${eq.funcionarios.map((f) => `<tr data-func="${f.id}"><td><b>${esc(f.nome)}</b></td>
            ${meios.map((m) => `<td class="p">${pctCampo(f, `P_${m}`)}</td>`).join('')}${meios.map((m) => `<td class="s">${pctCampo(f, `S_${m}`)}</td>`).join('')}</tr>`).join('')}</tbody></table></div>
        <div class="fin-barra"><p class="fin-dica">Dica: digite o percentual na primeira coluna e use "Repetir na linha" para copiar para as outras formas.</p><span class="fin-esp"></span>
          <button type="button" class="btn" id="cc-repetir">Repetir na linha</button><button type="button" class="btn primary" id="cc-salvar-com">Salvar comissões</button></div>
      </section>` : `<section class="cfg-bloco"><h3>Percentuais do Clipp</h3>
        <p class="fin-dica">Para mudar, altere o cadastro do funcionário no Clipp.</p>
        <div class="fin-tabela-wrap"><table class="fin-tabela mini"><thead><tr><th>Funcionário</th><th>Comissão no Clipp</th></tr></thead>
          <tbody>${eq.funcionarios.map((f) => `<tr><td><b>${esc(f.nome)}</b></td><td>${clippTxt(f)}</td></tr>`).join('')}</tbody></table></div>
      </section>`}`;
    $$('input[name="cc-fonte"]', corpo).forEach((r) => r.addEventListener('change', async () => {
      const rr = await api('/comissoes/config', { method: 'POST', body: { fonte: r.value } });
      if (!rr.ok) { showMsg(rr.error); return; }
      showToast(r.value === 'gestor' ? 'Comissão pela tabela do Gestor.' : 'Comissão pelo cadastro do Clipp.');
      montarCfgComissoes(host);
    }));
    $('#cc-repetir', corpo)?.addEventListener('click', () => {
      for (const tr of $$('tr[data-func]', corpo)) {
        for (const t of ['P', 'S']) {
          const base = $(`[data-k="${t}_${meios[0]}"]`, tr)?.value;
          if (base && numTela(base) > 0) meios.slice(1).forEach((m) => { const i = $(`[data-k="${t}_${m}"]`, tr); if (i && !(numTela(i.value) > 0)) i.value = base; });
        }
      }
      showToast('Percentual repetido nas formas que estavam em branco. Confira e salve.');
    });
    $('#cc-salvar-com', corpo)?.addEventListener('click', async () => {
      for (const tr of $$('tr[data-func]', corpo)) {
        const comissao = {};
        $$('[data-com]', tr).forEach((i) => { comissao[i.dataset.k] = numTela(i.value); });
        const rr = await api(`/comissoes/equipe/${tr.dataset.func}`, { method: 'POST', body: { comissao } });
        if (!rr.ok) { showMsg(rr.error); return; }
      }
      showToast('Comissões salvas.');
    });
  }

  function abaMetas(host, corpo, eq, pr) {
    corpo.innerHTML = `
      <section class="cfg-bloco"><h3>Meta do mês por funcionário</h3>
        <p class="fin-dica">Aparece na corrida das metas do Rank. Desmarque "No Rank" para tirar o funcionário da classificação.</p>
        <div class="fin-tabela-wrap"><table class="fin-tabela mini cfg-metas"><thead><tr><th>Funcionário</th><th class="n">Meta de vendas (R$)</th><th class="n">Meta de serviços (R$)</th><th>No Rank</th></tr></thead>
          <tbody>${eq.funcionarios.map((f) => `<tr data-func="${f.id}"><td><b>${esc(f.nome)}</b></td>
            <td><input class="num" data-meta="P" inputmode="decimal" value="${num2(f.meta_produto)}" placeholder="0,00" aria-label="Meta de vendas de ${esc(f.nome)}" /></td>
            <td><input class="num" data-meta="S" inputmode="decimal" value="${num2(f.meta_servico)}" placeholder="0,00" aria-label="Meta de serviços de ${esc(f.nome)}" /></td>
            <td><input type="checkbox" class="cfg-sw" data-rank ${f.rank ? 'checked' : ''} aria-label="${esc(f.nome)} no Rank" /></td></tr>`).join('')}</tbody></table></div>
        <div class="fin-barra"><span class="fin-esp"></span><button type="button" class="btn primary" id="cc-salvar-metas">Salvar metas</button></div>
      </section>
      <section class="cfg-bloco"><h3>Prêmios</h3>
        <p class="fin-dica">Coletiva: a soma da equipe no mês. Individual: cada um que bater o valor (ou a própria meta, se o valor ficar em branco).</p>
        <div id="cc-premios-lista">${(pr.premios || []).map((p) => `<div class="cfg-premio ${p.ativo ? '' : 'inativa'}"><b>${p.tipo === 'coletiva' ? 'Coletiva' : 'Individual'}</b>
          <span>${esc(p.descricao || '')} · ${p.alvo === 'produto' ? 'vendas' : p.alvo === 'servico' ? 'serviços' : 'total'} ${p.valor_meta ? brl(p.valor_meta) : '(meta de cada um)'} → <b>${esc(p.premio)}</b></span>
          <span class="fin-esp"></span><button type="button" class="btn sm" data-premio="${p.id}">Alterar</button><button type="button" class="btn sm perigo" data-premio-x="${p.id}">Excluir</button></div>`).join('') || '<p class="fin-vazio-mini">Nenhum prêmio cadastrado.</p>'}</div>
        <div class="fin-barra"><span class="fin-esp"></span><button type="button" class="btn" id="cc-novo-premio">+ Prêmio</button></div>
      </section>`;
    $('#cc-salvar-metas', corpo).addEventListener('click', async () => {
      for (const tr of $$('tr[data-func]', corpo)) {
        const body = { meta_produto: numTela($('[data-meta="P"]', tr).value), meta_servico: numTela($('[data-meta="S"]', tr).value), rank: $('[data-rank]', tr).checked };
        const rr = await api(`/comissoes/equipe/${tr.dataset.func}`, { method: 'POST', body });
        if (!rr.ok) { showMsg(rr.error); return; }
      }
      showToast('Metas salvas.');
    });
    const premioPor = (id) => (pr.premios || []).find((p) => p.id === id);
    $('#cc-novo-premio', corpo).addEventListener('click', () => editarPremio(host, { tipo: 'coletiva', alvo: 'total', ativo: true }));
    $$('[data-premio]', corpo).forEach((b) => b.addEventListener('click', () => editarPremio(host, premioPor(Number(b.dataset.premio)))));
    $$('[data-premio-x]', corpo).forEach((b) => b.addEventListener('click', async () => {
      if (!(await showConfirm('Excluir este prêmio?', { okLabel: 'Excluir' }))) return;
      const rr = await api(`/comissoes/premios/${b.dataset.premioX}`, { method: 'DELETE' });
      if (!rr.ok) { showMsg(rr.error); return; }
      montarCfgComissoes(host);
    }));
  }

  function abaRankCfg(host, corpo, cfg) {
    corpo.innerHTML = `<section class="cfg-bloco"><h3>Rank de Vendedores</h3>
        <p class="fin-dica">O Rank é uma aba do Dashboard. Só aparece para quem tiver a permissão "Rank de Vendedores" em Usuários.</p>
        <div class="fin-checks col">
          <label class="fin-check"><input type="checkbox" id="cc-metas" ${cfg.rank.mostrar_metas ? 'checked' : ''} /> Mostrar as metas do mês</label>
          <label class="fin-check"><input type="checkbox" id="cc-premios" ${cfg.rank.mostrar_premios ? 'checked' : ''} /> Mostrar os prêmios</label>
          <label class="fin-check"><input type="checkbox" id="cc-cont" ${cfg.rank.mostrar_contador ? 'checked' : ''} /> Mostrar quantos produtos e serviços cada um vendeu</label>
          <label class="fin-campo-in">Atualizar a cada<input type="number" id="cc-seg" min="15" max="600" value="${cfg.rank.atualizar_segundos}" /> segundos</label>
        </div>
        <div class="fin-barra"><span class="fin-esp"></span><button type="button" class="btn primary" id="cc-salvar-rank">Salvar</button></div>
      </section>`;
    $('#cc-salvar-rank', corpo).addEventListener('click', async () => {
      const body = { rank: { mostrar_metas: $('#cc-metas', corpo).checked, mostrar_premios: $('#cc-premios', corpo).checked, mostrar_contador: $('#cc-cont', corpo).checked, atualizar_segundos: Number($('#cc-seg', corpo).value) || 30 } };
      const rr = await api('/comissoes/config', { method: 'POST', body });
      if (!rr.ok) { showMsg(rr.error); return; }
      showToast('Rank salvo.');
    });
  }

  async function editarPremio(host, p) {
    const dados = await janela(`<header><div><h2>${p.id ? 'Alterar' : 'Novo'} prêmio</h2><p>Aparece no Rank de Vendedores</p></div></header>
      <div class="corpo">
        <div class="fin-g2">
          <label class="fin-campo">Tipo<select id="pm-tipo"><option value="coletiva" ${p.tipo === 'coletiva' ? 'selected' : ''}>Coletiva (equipe)</option><option value="individual" ${p.tipo === 'individual' ? 'selected' : ''}>Individual</option></select></label>
          <label class="fin-campo">Conta<select id="pm-alvo"><option value="total" ${p.alvo === 'total' ? 'selected' : ''}>Vendas + serviços</option><option value="produto" ${p.alvo === 'produto' ? 'selected' : ''}>Só vendas</option><option value="servico" ${p.alvo === 'servico' ? 'selected' : ''}>Só serviços</option></select></label>
        </div>
        <label class="fin-campo">Descrição<input id="pm-desc" maxlength="120" value="${esc(p.descricao || '')}" placeholder="Ex.: Meta da loja em dezembro" /></label>
        <div class="fin-g2">
          <label class="fin-campo">Valor da meta (R$)<input class="num" id="pm-valor" inputmode="decimal" value="${num2(p.valor_meta)}" placeholder="Individual: em branco usa a meta de cada um" /></label>
          <label class="fin-campo">Prêmio<input id="pm-premio" maxlength="120" value="${esc(p.premio || '')}" placeholder="Ex.: 1 folga, PIX de R$ 200" /></label>
        </div>
        <label class="fin-check"><input type="checkbox" id="pm-ativo" ${p.ativo !== false ? 'checked' : ''} /> Ativo</label>
        <div class="fin-erro" id="pm-erro"></div>
      </div>
      <footer><button type="button" class="btn" data-fechar>Cancelar</button><button type="button" class="btn primary" id="pm-ok">Salvar</button></footer>`, {
      aoAbrir: (dlg, fechar) => {
        $('#pm-ok', dlg).addEventListener('click', () => {
          const tipo = $('#pm-tipo', dlg).value;
          const valor = numTela($('#pm-valor', dlg).value);
          if (!$('#pm-premio', dlg).value.trim()) { $('#pm-erro', dlg).textContent = 'Informe o prêmio.'; return; }
          if (tipo === 'coletiva' && !(valor > 0)) { $('#pm-erro', dlg).textContent = 'A meta coletiva precisa de valor.'; return; }
          fechar({ id: p.id || null, tipo, alvo: $('#pm-alvo', dlg).value, descricao: $('#pm-desc', dlg).value, valor_meta: valor, premio: $('#pm-premio', dlg).value, ativo: $('#pm-ativo', dlg).checked });
        });
      },
    });
    if (!dados) return;
    const rr = await api('/comissoes/premios', { method: 'POST', body: dados });
    if (!rr.ok) { showMsg(rr.error); return; }
    montarCfgComissoes(host);
  }

  return {
    definir, atual, onPageEnter, onComissoes, onRank, pararRank, montarCfgPagamentos, montarCfgComissoes,
    titulo: () => (SECOES[secao] || SECOES.resumo).titulo,
  };
})();

window.Financeiro = Financeiro;
