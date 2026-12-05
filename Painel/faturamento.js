'use strict';

/** Aba Faturamento. As notas já autorizadas abrem o DANFSe nacional. */

const Faturamento = (() => {
  const $ = (s, el = document) => el.querySelector(s);
  const $$ = (s, el = document) => [...el.querySelectorAll(s)];

  function abrirAba(nome) {
    $$('#fat-abas .tab').forEach((b) => {
      const on = b.dataset.fat === nome;
      b.classList.toggle('active', on);
      b.setAttribute('aria-selected', on ? 'true' : 'false');
    });
    const painel = $('#fat-painel-nfse');
    if (painel) painel.hidden = nome !== 'nfse';
  }

  function esc(v) {
    return String(v ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  }

  function dinheiro(v) {
    const n = Number(v);
    if (!Number.isFinite(n)) return '—';
    return n.toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });
  }

  function linha(nota) {
    const status = nota.status === 'autorizada' ? 'Autorizada' : nota.status === 'cancelada' ? 'Cancelada' : 'Rejeitada';
    const amb = nota.ambiente === 'producao' ? 'Produção' : 'Homologação';
    const danfse = nota.status === 'autorizada'
      ? `<a class="btn" href="/api/os/${encodeURIComponent(nota.id_os)}/nfse/danfse" target="_blank" rel="noopener">DANFSe</a>`
      : '';
    const xml = nota.arquivo
      ? `<a class="btn" href="/api/os/${encodeURIComponent(nota.id_os)}/nfse/xml" target="_blank" rel="noopener">XML</a>`
      : '';
    return `<tr>
      <td>${esc(nota.id_os || '—')}</td>
      <td>${esc(status)}</td>
      <td>${esc(amb)}</td>
      <td>${esc(dinheiro(nota.valor))}</td>
      <td>${esc(nota.chave || nota.motivo || '—')}</td>
      <td>${danfse} ${xml}</td>
    </tr>`;
  }

  async function carregar() {
    const raiz = $('#fat-nfse-lista');
    if (!raiz || typeof api !== 'function') return;
    raiz.innerHTML = '<p class="hint">Carregando NFS-e…</p>';
    const res = await api('/os/nfse/notas');
    if (!res?.ok) {
      raiz.innerHTML = `<p class="hint">${res?.error || 'Não foi possível ler as NFS-e.'}</p>`;
      return;
    }
    const notas = Array.isArray(res.notas) ? res.notas : [];
    if (!notas.length) {
      raiz.innerHTML = `<div class="fat-vazio"><h2>NFS-e</h2><p>Nenhuma nota de serviço emitida ainda. A emissão exige CPF ou CNPJ do cliente e o ambiente configurado em Configurações, na aba NFS-e.</p></div>`;
      return;
    }
    raiz.innerHTML = `<div class="est-table-wrap"><table class="table">
      <thead><tr><th>O.S</th><th>Situação</th><th>Ambiente</th><th>Valor</th><th>Chave</th><th></th></tr></thead>
      <tbody>${notas.map(linha).join('')}</tbody>
    </table></div>`;
  }

  function init() {
    $$('#fat-abas .tab').forEach((b) => {
      b.addEventListener('click', () => abrirAba(b.dataset.fat));
    });
  }

  function onPageEnter() {
    abrirAba('nfse');
    carregar();
  }

  return { init, onPageEnter };
})();

window.Faturamento = Faturamento;
