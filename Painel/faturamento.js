'use strict';

/** Aba Faturamento. A subaba NFS-e é o lugar da nota de serviço; a busca dos finalizados entra depois. */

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

  function init() {
    $$('#fat-abas .tab').forEach((b) => {
      b.addEventListener('click', () => abrirAba(b.dataset.fat));
    });
  }

  function onPageEnter() {
    abrirAba('nfse');
  }

  return { init, onPageEnter };
})();

window.Faturamento = Faturamento;
