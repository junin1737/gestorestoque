'use strict';

/**
 * Venda rápida: venda gerencial sem abrir O.S.
 * 1) Pergunta quem está vendendo. 2) Itens (produto ou serviço), cada um com o vendedor da comissão.
 * 3) Cliente (opcional) e o caixa do PDV em que a venda entra. 4) Receber: forma de pagamento obrigatória,
 * pode dividir, "Analisa limite" na parte a prazo. 5) Pergunta se imprime o comprovante e começa outra venda.
 */

const VendaRapida = (() => {
  const $ = (s, el = document) => el.querySelector(s);
  const $$ = (s, el = document) => [...el.querySelectorAll(s)];
  const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const brl = (v) => Number(v || 0).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });
  const r2 = (v) => Math.round(Number(v || 0) * 100) / 100;
  const campo = (v, casas = 2) => (Number(v) ? Number(v).toLocaleString('pt-BR', { minimumFractionDigits: casas, maximumFractionDigits: casas }) : '');
  function numTela(v) {
    let s = String(v ?? '').trim().replace(/[R$\s]/g, '');
    if (!s) return 0;
    if (s.includes(',')) s = s.replace(/\./g, '').replace(',', '.');
    const n = Number(s);
    return Number.isFinite(n) ? n : 0;
  }

  const st = {
    opcoes: null, // formas, funcionários, caixas, crédito do cliente
    vendedor: null, // { id, nome } — fica para a próxima venda
    caixa: null, // id do TB_PDV_MOV — fica para a próxima venda
    aba: 'produtos',
    cliente: null, // { id, nome, documento }
    itens: [], // { id_identificador, descricao, unidade, servico, qtd, vlr_unit, desconto, id_vendedor }
    descontoGeral: 0,
    gravando: false,
  };

  const raiz = () => $('#vr-raiz');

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

  async function carregarOpcoes() {
    const r = await api(`/venda-rapida/opcoes?cliente=${encodeURIComponent(st.cliente?.id || '')}`);
    if (r.ok) st.opcoes = r;
    else showMsg(r.error || 'Não foi possível abrir a venda rápida.');
    return r.ok;
  }

  async function onPageEnter() {
    raiz().innerHTML = '<p class="fin-carregando">Carregando…</p>';
    if (!(await carregarOpcoes())) { raiz().innerHTML = '<p class="fin-vazio">Sem acesso à venda rápida.</p>'; return; }
    const caixas = st.opcoes.caixas || [];
    if (st.caixa && !caixas.some((c) => c.id === st.caixa)) st.caixa = null;
    if (!st.caixa && caixas.length === 1) st.caixa = caixas[0].id;
    if (!st.vendedor) { pedirVendedor(); return; }
    render();
  }

  /* ---------------- 1) Quem está vendendo ---------------- */
  function pedirVendedor() {
    const funcs = st.opcoes?.funcionarios || [];
    raiz().innerHTML = `<div class="vr vr-quem">
      <section class="vr-card"><h2>Quem está vendendo?</h2><p class="vr-sub">O vendedor vai para todos os itens. Dá para trocar item por item depois.</p>
        <input type="search" class="vr-busca" id="vr-q-func" placeholder="Buscar funcionário" aria-label="Buscar funcionário" autocomplete="off" />
        <div class="vr-funcs" id="vr-funcs">${funcs.map((f) => `<button type="button" data-func="${f.id}"><span class="vr-av">${esc(iniciais(f.nome))}</span><b>${esc(f.nome)}</b></button>`).join('') || '<p class="fin-vazio">Nenhum funcionário ativo no Clipp.</p>'}</div>
      </section></div>`;
    $('#vr-q-func').addEventListener('input', (e) => {
      const q = e.target.value.trim().toLowerCase();
      $$('[data-func]').forEach((b) => { b.hidden = !!q && !b.textContent.toLowerCase().includes(q); });
    });
    $$('[data-func]').forEach((b) => b.addEventListener('click', () => {
      const f = funcs.find((x) => x.id === Number(b.dataset.func));
      st.vendedor = { id: f.id, nome: f.nome };
      st.itens.forEach((it) => { if (!it.vendedorTrocado) it.id_vendedor = f.id; });
      render();
    }));
    $('#vr-q-func').focus();
  }

  function iniciais(nome) {
    const p = String(nome || '?').trim().split(/\s+/);
    return ((p[0]?.[0] || '?') + (p.length > 1 ? p[p.length - 1][0] : '')).toUpperCase();
  }

  /* ---------------- 2) Tela da venda ---------------- */
  function totais() {
    const bruto = r2(st.itens.reduce((s, it) => s + it.qtd * it.vlr_unit, 0));
    const descItens = r2(st.itens.reduce((s, it) => s + Number(it.desconto || 0), 0));
    const total = r2(bruto - descItens - Number(st.descontoGeral || 0));
    return { bruto, descItens, total };
  }

  function opcoesVendedor(sel) {
    return (st.opcoes?.funcionarios || []).map((f) => `<option value="${f.id}" ${f.id === Number(sel) ? 'selected' : ''}>${esc(f.nome)}</option>`).join('');
  }

  function render() {
    const caixas = st.opcoes?.caixas || [];
    raiz().innerHTML = `<div class="vr">
      <div class="vr-principal">
        <section class="vr-card vr-busca-box">
          <div class="vr-busca-topo">
            <div class="fin-chips" role="tablist"><button type="button" data-aba="produtos" class="${st.aba === 'produtos' ? 'on' : ''}">Produtos</button><button type="button" data-aba="servicos" class="${st.aba === 'servicos' ? 'on' : ''}">Serviços</button></div>
            <div class="vr-busca-campo"><input type="search" class="vr-busca" id="vr-q" placeholder="${st.aba === 'servicos' ? 'Buscar serviço pelo nome ou código' : 'Código, código de barras ou nome do produto'}" autocomplete="off" aria-label="Buscar item" />
              <div class="vr-resultados" id="vr-res" hidden></div></div>
          </div>
        </section>
        <section class="vr-card vr-itens">
          <div class="fin-tabela-wrap"><table class="fin-tabela vr-tabela"><thead><tr><th>Item</th><th class="n">Qtd</th><th class="n">Unitário</th><th class="n">Desconto</th><th>Vendedor</th><th class="n">Total</th><th></th></tr></thead>
          <tbody id="vr-linhas"></tbody></table></div>
        </section>
      </div>
      <aside class="vr-lateral">
        <section class="vr-card">
          <div class="vr-lin"><span class="vr-rot">Vendedor</span><b>${esc(st.vendedor?.nome || '')}</b><button type="button" class="fin-limpar" id="vr-trocar-vend">Trocar</button></div>
          <div class="vr-lin vr-cli"><span class="vr-rot">Cliente</span>
            ${st.cliente ? `<b>${esc(st.cliente.nome)}</b><button type="button" class="fin-limpar" id="vr-tirar-cli">Tirar</button>` : '<span class="vr-legenda">Consumidor (sem cliente)</span>'}</div>
          <div class="vr-busca-campo"><input type="search" class="vr-busca" id="vr-q-cli" placeholder="Buscar cliente por nome ou CPF/CNPJ" autocomplete="off" aria-label="Buscar cliente" />
            <div class="vr-resultados" id="vr-res-cli" hidden></div></div>
          ${st.opcoes?.credito?.analisa ? `<p class="vr-legenda vr-limite">Analisa limite · disponível <b>${brl(Math.max(0, st.opcoes.credito.disponivel))}</b> a prazo</p>` : ''}
          <label class="fin-campo vr-caixa">Caixa do PDV
            <select id="vr-caixa">${caixas.length ? `<option value="">Escolha o caixa</option>${caixas.map((c) => `<option value="${c.id}" ${c.id === st.caixa ? 'selected' : ''}>Caixa ${String(c.pdv).padStart(3, '0')}${c.operador ? ` · ${esc(c.operador)}` : ''}</option>`).join('')}` : '<option value="">Nenhum caixa aberto</option>'}</select></label>
          ${caixas.length ? '' : '<p class="vr-aviso">Caixa fechado. Abra o caixa no PDV do Clipp e clique em Atualizar.</p><button type="button" class="btn" id="vr-atualizar">Atualizar</button>'}
        </section>
        <section class="vr-card vr-totais" id="vr-totais"></section>
      </aside></div>`;
    pintarItens();
    pintarTotais();
    ligar();
    $('#vr-q').focus();
  }

  function pintarItens() {
    const corpo = $('#vr-linhas');
    if (!corpo) return;
    corpo.innerHTML = st.itens.length ? st.itens.map((it, i) => `<tr data-i="${i}">
      <td><b>${esc(it.descricao)}</b><small class="fin-item-sub">${it.servico ? 'Serviço' : esc(it.unidade || 'UN')} · cód. ${it.id_identificador}</small></td>
      <td class="n"><input class="num vr-in" data-campo="qtd" inputmode="decimal" value="${esc(campo(it.qtd, it.qtd % 1 ? 3 : 0))}" aria-label="Quantidade" ${it.servico ? '' : ''} /></td>
      <td class="n"><input class="num vr-in" data-campo="vlr_unit" inputmode="decimal" value="${esc(campo(it.vlr_unit))}" aria-label="Preço unitário" /></td>
      <td class="n"><input class="num vr-in" data-campo="desconto" inputmode="decimal" value="${esc(campo(it.desconto))}" placeholder="0,00" aria-label="Desconto" /></td>
      <td><select class="vr-in" data-campo="id_vendedor" aria-label="Vendedor da comissão">${opcoesVendedor(it.id_vendedor)}</select></td>
      <td class="n"><b>${brl(it.qtd * it.vlr_unit - it.desconto)}</b></td>
      <td><button type="button" class="btn sm" data-tirar="${i}" aria-label="Tirar item">✕</button></td></tr>`).join('')
      : '<tr><td colspan="7" class="fin-vazio">Busque o produto ou o serviço acima para incluir.</td></tr>';
  }

  function pintarTotais() {
    const box = $('#vr-totais');
    if (!box) return;
    const t = totais();
    box.innerHTML = `
      <div class="vr-lin"><span>Itens (${st.itens.length})</span><b>${brl(t.bruto)}</b></div>
      ${t.descItens ? `<div class="vr-lin neg"><span>Desconto nos itens</span><b>− ${brl(t.descItens)}</b></div>` : ''}
      <label class="vr-lin"><span>Desconto geral</span><input class="num vr-desc-geral" id="vr-desc-geral" inputmode="decimal" placeholder="0,00" value="${esc(campo(st.descontoGeral))}" /></label>
      <div class="vr-total"><span>Total</span><b>${brl(t.total)}</b></div>
      <button type="button" class="btn primary vr-receber" id="vr-receber" ${st.itens.length && !st.gravando ? '' : 'disabled'}>${st.gravando ? 'Gravando…' : 'Receber'}</button>
      ${st.itens.length ? '<button type="button" class="fin-limpar vr-cancelar" id="vr-limpar">Cancelar esta venda</button>' : ''}`;
    $('#vr-desc-geral').addEventListener('change', (e) => {
      const v = r2(numTela(e.target.value));
      const max = r2(t.bruto - t.descItens);
      if (v < 0 || v > max) { showMsg(`O desconto geral vai de R$ 0,00 a ${brl(max)}.`); e.target.value = campo(st.descontoGeral); return; }
      st.descontoGeral = v;
      pintarTotais();
    });
    $('#vr-receber').addEventListener('click', receber);
    $('#vr-limpar')?.addEventListener('click', async () => {
      if (!(await showConfirm('Cancelar esta venda? Os itens saem da tela e nada é gravado.', { okLabel: 'Cancelar venda', cancelLabel: 'Voltar' }))) return;
      novaVenda();
    });
  }

  function ligar() {
    $$('[data-aba]').forEach((b) => b.addEventListener('click', () => { st.aba = b.dataset.aba; render(); }));
    $('#vr-trocar-vend').addEventListener('click', pedirVendedor);
    $('#vr-tirar-cli')?.addEventListener('click', async () => { st.cliente = null; await carregarOpcoes(); render(); });
    $('#vr-atualizar')?.addEventListener('click', onPageEnter);
    $('#vr-caixa').addEventListener('change', (e) => { st.caixa = Number(e.target.value) || null; });
    busca($('#vr-q'), $('#vr-res'), async (q) => {
      const r = await api(`/venda-rapida/itens?${new URLSearchParams({ q, aba: st.aba })}`);
      return (r.itens || []).map((it) => ({
        id: it.id_identificador, item: it,
        html: `<b>${esc(it.descricao)}</b><span>${brl(it.prc_venda)}${it.servico ? ' · serviço' : ` · estoque ${Number(it.disponivel || 0).toLocaleString('pt-BR')}`}${it.cod_barras ? ` · ${esc(it.cod_barras)}` : ''}</span>`,
      }));
    }, (x) => incluirItem(x.item));
    busca($('#vr-q-cli'), $('#vr-res-cli'), async (q) => {
      const r = await api(`/venda-rapida/clientes?${new URLSearchParams({ q })}`);
      return (r.clientes || []).map((c) => ({ id: c.id, item: c, html: `<b>${esc(c.nome)}</b><span>${esc([c.documento, c.telefone].filter(Boolean).join(' · ') || `Cliente ${c.id}`)}</span>` }));
    }, async (x) => {
      st.cliente = { id: x.item.id, nome: x.item.nome, documento: x.item.documento };
      await carregarOpcoes();
      render();
    });
    const corpo = $('#vr-linhas');
    corpo.addEventListener('change', (e) => {
      const tr = e.target.closest('[data-i]');
      if (!tr) return;
      const it = st.itens[Number(tr.dataset.i)];
      const c = e.target.dataset.campo;
      if (c === 'id_vendedor') { it.id_vendedor = Number(e.target.value); it.vendedorTrocado = true; return; }
      const v = numTela(e.target.value);
      if (c === 'qtd' && !(v > 0)) { showMsg('A quantidade precisa ser maior que zero.'); }
      else if (c === 'desconto' && (v < 0 || v > it.qtd * it.vlr_unit)) { showMsg('O desconto do item passou do valor dele.'); }
      else if (c === 'vlr_unit' && v < 0) { showMsg('O preço não pode ser negativo.'); }
      else it[c] = c === 'qtd' ? Math.round(v * 1000) / 1000 : r2(v);
      st.descontoGeral = Math.min(st.descontoGeral, r2(totais().bruto - totais().descItens));
      pintarItens();
      pintarTotais();
    });
    corpo.addEventListener('click', (e) => {
      const b = e.target.closest('[data-tirar]');
      if (!b) return;
      st.itens.splice(Number(b.dataset.tirar), 1);
      if (!st.itens.length) st.descontoGeral = 0;
      pintarItens();
      pintarTotais();
    });
  }

  /** Busca com lista suspensa: espera parar de digitar; Enter escolhe o primeiro (leitor de código de barras). */
  function busca(input, lista, buscar, escolher) {
    let timer = 0;
    let atual = [];
    let geracao = 0;
    const fechar = () => { lista.hidden = true; };
    const mostrar = (itens) => {
      atual = itens;
      lista.innerHTML = itens.length ? itens.map((x, i) => `<button type="button" data-r="${i}">${x.html}</button>`).join('') : '<p class="vr-legenda">Nada encontrado.</p>';
      lista.hidden = false;
    };
    const rodar = async () => {
      const q = input.value.trim();
      if (q.length < 1) { fechar(); return; }
      const g = ++geracao;
      const itens = await buscar(q);
      if (g === geracao) mostrar(itens);
    };
    input.addEventListener('input', () => { clearTimeout(timer); timer = setTimeout(rodar, 280); });
    input.addEventListener('keydown', async (e) => {
      if (e.key === 'Escape') fechar();
      if (e.key !== 'Enter') return;
      e.preventDefault();
      clearTimeout(timer);
      const q = input.value.trim();
      if (!q) return;
      const g = ++geracao;
      const itens = await buscar(q);
      if (g !== geracao) return;
      if (itens.length === 1 || (itens.length && /^\d{6,}$/.test(q))) { input.value = ''; fechar(); escolher(itens[0]); } else mostrar(itens);
    });
    lista.addEventListener('click', (e) => {
      const b = e.target.closest('[data-r]');
      if (!b) return;
      input.value = '';
      fechar();
      escolher(atual[Number(b.dataset.r)]);
    });
    document.addEventListener('click', (e) => { if (!lista.contains(e.target) && e.target !== input) fechar(); });
  }

  function incluirItem(it) {
    const ja = st.itens.find((x) => x.id_identificador === it.id_identificador && !x.servico);
    if (ja) ja.qtd = Math.round((ja.qtd + 1) * 1000) / 1000;
    else {
      st.itens.push({
        id_identificador: it.id_identificador, descricao: it.descricao, unidade: it.unidade, servico: !!it.servico,
        qtd: 1, vlr_unit: r2(it.prc_venda), desconto: 0, id_vendedor: st.vendedor?.id ?? 0,
      });
    }
    if (!it.servico && Number(it.disponivel) <= 0) showToast(`${it.descricao}: sem saldo em estoque. A venda baixa mesmo assim.`);
    pintarItens();
    pintarTotais();
    $('#vr-q')?.focus();
  }

  /* ---------------- 3) Receber ---------------- */
  async function receber() {
    if (!st.itens.length) return;
    // Lê de novo os caixas e o crédito: quem abriu o caixa no Clipp agora já consegue gravar.
    await carregarOpcoes();
    const caixas = st.opcoes?.caixas || [];
    if (!caixas.length) {
      await janela(`<header><div><h2>Caixa fechado</h2><p>Abra o caixa no PDV do Clipp e clique em Receber de novo.</p></div></header>
        <footer><button type="button" class="btn primary" data-fechar>Entendi</button></footer>`);
      render();
      return;
    }
    if (!st.caixa || !caixas.some((c) => c.id === st.caixa)) {
      if (caixas.length === 1) st.caixa = caixas[0].id;
      else { showMsg('Escolha o caixa do PDV em que a venda vai entrar.'); render(); $('#vr-caixa')?.focus(); return; }
    }
    const t = totais();
    const parcelas = st.opcoes.parcelas || [];
    if (!parcelas.length) { showMsg('Nenhuma forma de pagamento ativa. Configure em Configurações › Pagamentos.'); return; }
    const credito = st.opcoes.credito?.analisa ? st.opcoes.credito : null;
    const grupos = new Map();
    parcelas.forEach((p) => { if (!grupos.has(p.forma)) grupos.set(p.forma, []); grupos.get(p.forma).push(p); });
    const opcoesParcela = (sel) => [...grupos.entries()].map(([forma, lista]) => `<optgroup label="${esc(forma)}">${lista.map((p) => `<option value="${p.id}" ${Number(sel) === p.id ? 'selected' : ''}>${esc(p.descricao)}${p.id_conta ? ' · recebe na conta' : ''}</option>`).join('')}</optgroup>`).join('');
    const padrao = parcelas.find((p) => p.tipo === 'dinheiro') || parcelas[0];
    const caixa = caixas.find((c) => c.id === st.caixa);
    const res = await janela(`<header><div><h2>Receber ${brl(t.total)}</h2><p>${esc(st.cliente?.nome || 'Consumidor')} · caixa ${String(caixa.pdv).padStart(3, '0')} · ${esc(st.vendedor?.nome || '')}</p></div></header>
      <div class="corpo">
        <div class="fin-campo"><span>Pagamento (obrigatório)</span><div id="vr-pags" class="vr-pags"></div>
          <button type="button" class="btn sm" id="vr-mais">+ Dividir em outra forma</button></div>
        <div class="vr-resto" id="vr-resto"></div>
        ${credito ? `<p class="vr-legenda">Este cliente tem o limite analisado. Limite ${brl(credito.limite)} · em aberto ${brl(credito.aberto)} · <b>disponível ${brl(Math.max(0, credito.disponivel))}</b>.</p>` : ''}
      </div>
      <footer><button type="button" class="btn" data-fechar>Voltar</button><button type="button" class="btn primary" id="vr-ok">Gravar venda</button></footer>`, {
      aoAbrir: (dlg, fechar) => {
        const pags = [{ id_parcela: padrao.id, valor: t.total }];
        const desenhar = () => {
          $('#vr-pags', dlg).innerHTML = pags.map((p, i) => {
            const par = parcelas.find((x) => x.id === Number(p.id_parcela));
            const info = par && par.parcelas > 1 ? `${par.parcelas}x de ${brl(Number(p.valor || 0) / par.parcelas)}` : '';
            return `<div class="vr-pag" data-i="${i}"><select data-c="parcela">${opcoesParcela(p.id_parcela)}</select>
              <input class="num" data-c="valor" inputmode="decimal" value="${esc(campo(p.valor))}" aria-label="Valor" />
              ${pags.length > 1 ? `<button type="button" class="btn sm" data-x="${i}" aria-label="Tirar">✕</button>` : ''}
              ${info ? `<small class="vr-legenda">${esc(info)}</small>` : ''}</div>`;
          }).join('');
          conferir();
        };
        const conferir = () => {
          const soma = r2(pags.reduce((s, p) => s + Number(p.valor || 0), 0));
          const resto = r2(t.total - soma);
          const prazo = r2(pags.filter((p) => parcelas.find((x) => x.id === Number(p.id_parcela))?.tipo === 'prazo').reduce((s, p) => s + Number(p.valor || 0), 0));
          const estourou = !!credito && prazo > 0.005 && prazo - credito.disponivel > 0.005;
          const el = $('#vr-resto', dlg);
          el.className = `vr-resto ${Math.abs(resto) < 0.005 && !estourou ? 'ok' : 'falta'}`;
          el.textContent = estourou ? `A prazo ${brl(prazo)} passa do limite disponível (${brl(Math.max(0, credito.disponivel))}).`
            : Math.abs(resto) < 0.005 ? 'Pagamento confere com o total.' : (resto > 0 ? `Falta lançar ${brl(resto)}` : `Passou ${brl(-resto)} do total`);
          $('#vr-ok', dlg).disabled = Math.abs(resto) >= 0.005 || estourou;
        };
        $('#vr-pags', dlg).addEventListener('change', (e) => {
          const l = e.target.closest('[data-i]');
          if (!l) return;
          if (e.target.dataset.c === 'parcela') pags[Number(l.dataset.i)].id_parcela = Number(e.target.value);
          desenhar();
        });
        $('#vr-pags', dlg).addEventListener('input', (e) => {
          const l = e.target.closest('[data-i]');
          if (!l || e.target.dataset.c !== 'valor') return;
          pags[Number(l.dataset.i)].valor = r2(numTela(e.target.value));
          conferir();
        });
        $('#vr-pags', dlg).addEventListener('focusout', (e) => { if (e.target.dataset?.c === 'valor') desenhar(); });
        $('#vr-pags', dlg).addEventListener('click', (e) => {
          const b = e.target.closest('[data-x]');
          if (!b) return;
          pags.splice(Number(b.dataset.x), 1);
          desenhar();
        });
        $('#vr-mais', dlg).addEventListener('click', () => {
          const soma = pags.reduce((s, p) => s + Number(p.valor || 0), 0);
          const outra = parcelas.find((p) => !pags.some((x) => Number(x.id_parcela) === p.id)) || padrao;
          pags.push({ id_parcela: outra.id, valor: Math.max(0, r2(t.total - soma)) });
          desenhar();
        });
        $('#vr-ok', dlg).addEventListener('click', () => fechar(pags.map((p) => ({ id_parcela: Number(p.id_parcela), valor: Number(p.valor || 0) }))));
        desenhar();
      },
    });
    if (!res) return;
    st.gravando = true;
    pintarTotais();
    const r = await api('/venda-rapida', {
      method: 'POST',
      body: {
        id_cliente: st.cliente?.id || null,
        id_vendedor: st.vendedor?.id ?? 0,
        id_pdv_mov: st.caixa,
        desconto_geral: st.descontoGeral,
        itens: st.itens.map((it) => ({ id_identificador: it.id_identificador, qtd: it.qtd, vlr_unit: it.vlr_unit, desconto: it.desconto, id_vendedor: it.id_vendedor })),
        pagamentos: res,
      },
    });
    st.gravando = false;
    if (!r.ok) { pintarTotais(); showMsg(r.error || 'Não foi possível gravar a venda.'); return; }
    showToast(`Venda gerencial ${r.id_venda} gravada (${brl(r.total)}) no caixa ${String(r.caixa || '').padStart(3, '0')}. Para emitir a nota, converta a venda no Clipp.`);
    const imprimir = await showConfirm(`Venda ${r.id_venda} gravada. Deseja imprimir o comprovante?`, { okLabel: 'Imprimir', cancelLabel: 'Agora não' });
    if (imprimir) await imprimirComprovante(r.id_venda);
    novaVenda();
  }

  async function imprimirComprovante(id) {
    const c = await api(`/venda-rapida/${id}/comprovante`);
    if (!c.ok) { showMsg(c.error || 'Não foi possível montar o comprovante.'); return; }
    const w = window.open('', '_blank', 'width=420,height=640');
    if (!w) { showMsg('Libere as janelas do navegador para imprimir.'); return; }
    w.document.write(`<!doctype html><html lang="pt-BR"><head><meta charset="utf-8"><title>Venda ${c.id}</title><style>
      body{font-family:Arial,sans-serif;font-size:12px;width:72mm;margin:4mm auto;color:#000}h1{font-size:14px;margin:0 0 2px;text-align:center}
      p{margin:2px 0}.c{text-align:center}table{width:100%;border-collapse:collapse;margin:6px 0}td{padding:2px 0;vertical-align:top}
      td.n{text-align:right;white-space:nowrap}.t{border-top:1px dashed #000;font-weight:bold}.aviso{margin-top:8px;font-size:10px;text-align:center}</style></head><body>
      <h1>${esc((typeof state !== 'undefined' ? state : window.state)?.emitente?.nome_fanta || 'Comprovante de venda')}</h1>
      <p class="c">Venda gerencial ${c.id} · ${esc(c.data)}</p>
      <p>Cliente: ${esc(c.cliente)}</p>${c.vendedor ? `<p>Vendedor: ${esc(c.vendedor)}</p>` : ''}
      <table>${c.itens.map((i) => `<tr><td>${Number(i.qtd).toLocaleString('pt-BR')} × ${esc(i.descricao)}</td><td class="n">${brl(i.total)}</td></tr>`).join('')}
      <tr class="t"><td>Total</td><td class="n">${brl(c.total)}</td></tr></table>
      ${c.pagamentos.map((p) => `<p>${esc(p.forma)}: ${brl(p.valor)}</p>`).join('')}
      <p class="aviso">Documento sem valor fiscal.</p><script>window.onload=()=>{window.print();}<\/script></body></html>`);
    w.document.close();
  }

  function novaVenda() {
    st.itens = [];
    st.cliente = null;
    st.descontoGeral = 0;
    onPageEnter();
  }

  return { onPageEnter };
})();

window.VendaRapida = VendaRapida;
