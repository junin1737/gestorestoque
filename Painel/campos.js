'use strict';
/**
 * Padrão de tamanho dos campos em todo o painel (regra da loja, 2026-11-30):
 * - valor (R$) e porcentagem: no máximo 12 dígitos, com largura do tamanho do número;
 * - CPF, CNPJ, CEP, IE e telefone: largura do tamanho do valor, não a linha inteira.
 * Vale também para os campos que as telas montam depois (observa o DOM), sem marcar um por um.
 */
(() => {
  const MAX_DIGITOS = 12;
  const TIPOS_FORA = new Set(['checkbox', 'radio', 'hidden', 'date', 'datetime-local', 'time', 'month', 'file', 'color', 'range', 'email', 'password', 'url', 'button', 'submit', 'reset']);

  // Nome do campo (id, name, data-field) que indica valor ou %.
  const VALOR_ID = /(^|[-_.])(preco|prc|margem|markup|custo|valor|vlr|desconto|desc-val|aliq|perc|pct|frete|seguro|outro|acresc|acrescimo|lucro|juros|multa|venda|vnf|vprod|bc|ppis|pcof|ipi|icms|red)([-_.]|\d|$)/i;
  // Rótulo que indica valor ou %.
  const VALOR_ROTULO = /(valor|vlr|preço|preco|custo|margem|markup|desconto|frete|seguro|outras despesas|al[ií]q|%|acr[ée]scimo|juros|multa|base cbs|total nf|r\$)/i;
  // Rótulos que parecem valor mas não são (códigos, quantidades, textos).
  const NAO_VALOR = /(c[óo]d|cst|csosn|cfop|class|qtd|quantidade|n[ºo°]\b|número|numero|fatura|descri|nome|busca|pesquis|ncm|cest|anp|lote|unidade|tpag)/i;
  const ID_FORA = /(busca|search|list|filtro-campo|hint|nome|descr|obs)/i;

  function rotuloDe(el) {
    const partes = [];
    if (el.labels && el.labels.length) partes.push(el.labels[0].textContent);
    else {
      const lab = el.closest('label');
      if (lab) partes.push(lab.textContent);
    }
    const campo = el.closest('.imp-field, .field, .form-field, .pf-campo, .cli-campo');
    if (campo && !partes.length) partes.push((campo.querySelector('span, .lbl, label') || {}).textContent || '');
    partes.push(el.getAttribute('aria-label') || '', el.getAttribute('placeholder') || '', el.title || '');
    return partes.join(' ').replace(/\s+/g, ' ').trim();
  }

  function tipoDocumento(nome, rotulo) {
    const t = `${nome} ${rotulo}`.toLowerCase();
    if (/cpf\s*\/\s*cnpj|cnpj\s*\/\s*cpf|documento/.test(t)) return 'cnpj';
    if (/cnpj/.test(t)) return 'cnpj';
    if (/cpf/.test(t)) return 'cpf';
    if (/(^|[-_. ])cep([-_. ]|$)/.test(t)) return 'cep';
    if (/(^|[-_. ])ddd([-_. ]|$)/.test(t)) return 'ddd';
    if (/inscri[çc][ãa]o (estadual|municipal)|(^|[-_ ])(ie|im|insc)([-_ ]|$)/.test(t)) return 'ie';
    if (/fone|telefone|celular|whats/.test(t)) return 'fone';
    return '';
  }

  function classificar(el) {
    if (!(el instanceof HTMLInputElement) || el.dataset.tam) return;
    const tipo = (el.getAttribute('type') || 'text').toLowerCase();
    if (TIPOS_FORA.has(tipo)) return;
    const nome = [el.id, el.name, el.dataset.field, el.dataset.k, el.dataset.f].filter(Boolean).join(' ');
    // Busca (mesmo que fale em CPF/CNPJ no texto de ajuda) e quantidade ficam como estão.
    if (tipo === 'search' || ID_FORA.test(nome) || /(^|[-_.])(qtd|quant|qtde)/i.test(nome)) return;
    const rotulo = rotuloDe(el);
    const doc = tipoDocumento(nome, rotulo);
    if (doc) {
      el.dataset.tam = doc;
      return;
    }
    const decimal = (el.getAttribute('inputmode') || '').toLowerCase() === 'decimal';
    const porNome = VALOR_ID.test(nome);
    const porRotulo = VALOR_ROTULO.test(rotulo) && !NAO_VALOR.test(rotulo);
    if ((decimal || porNome || porRotulo) && !NAO_VALOR.test(rotulo)) {
      el.dataset.tam = 'valor';
    }
  }

  function varrer(raiz) {
    if (!raiz || raiz.nodeType !== 1) return;
    if (raiz.tagName === 'INPUT') classificar(raiz);
    raiz.querySelectorAll?.('input').forEach(classificar);
  }

  /** Corta os dígitos além do 12º (o que foi digitado ou colado a mais), mantendo vírgula e pontos. */
  function limitar(ev) {
    const el = ev.target;
    if (!(el instanceof HTMLInputElement) || el.dataset.tam !== 'valor') return;
    const v = String(el.value || '');
    let digitos = 0;
    let cortou = false;
    let saida = '';
    for (const ch of v) {
      if (ch >= '0' && ch <= '9') {
        digitos += 1;
        if (digitos > MAX_DIGITOS) {
          cortou = true;
          continue;
        }
      }
      saida += ch;
    }
    if (!cortou) return;
    let pos = null;
    try { pos = el.selectionStart; } catch { /* type=number não tem cursor */ }
    el.value = saida;
    if (pos != null) {
      const p = Math.min(pos - (v.length - saida.length), saida.length);
      try { el.setSelectionRange(p, p); } catch { /* ignore */ }
    }
  }

  function iniciar() {
    varrer(document.body);
    document.addEventListener('input', limitar, true);
    new MutationObserver((muts) => {
      for (const m of muts) m.addedNodes.forEach(varrer);
    }).observe(document.body, { childList: true, subtree: true });
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', iniciar);
  else iniciar();

  window.GestorCampos = { varrer, MAX_DIGITOS };
})();
