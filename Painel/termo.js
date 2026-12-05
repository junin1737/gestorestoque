'use strict';

/**
 * Termo de uso e LGPD do primeiro acesso. Aparece depois do login enquanto a licença disser que a versão atual
 * não foi aceita. Primeiro o texto inteiro; os dados (responsável, empresa e revenda) só no fim, para confirmar
 * que leu e aceita. O texto e o registro do aceite ficam no servidor de licenças (log no painel da MT).
 */
const TermoLgpd = (() => {
  const $ = (s, el = document) => el.querySelector(s);
  const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const dig = (v) => String(v || '').replace(/\D/g, '');
  let aberto = false;

  function cpfValido(v) {
    const d = dig(v);
    if (!/^\d{11}$/.test(d) || /^(\d)\1{10}$/.test(d)) return false;
    const dv = (n) => { let s = 0; for (let i = 0; i < n; i++) s += Number(d[i]) * (n + 1 - i); const r = (s * 10) % 11; return r === 10 ? 0 : r; };
    return dv(9) === Number(d[9]) && dv(10) === Number(d[10]);
  }
  function cnpjValido(v) {
    const d = dig(v);
    if (d.length !== 14 || /^(\d)\1+$/.test(d)) return false;
    const dv = (n) => { let soma = 0; let peso = n - 7; for (let i = 0; i < n; i++) { soma += Number(d[i]) * peso; peso = peso === 2 ? 9 : peso - 1; } const r = soma % 11; return r < 2 ? 0 : 11 - r; };
    return dv(12) === Number(d[12]) && dv(13) === Number(d[13]);
  }
  const fmtCpf = (v) => { const d = dig(v).slice(0, 11); return d.replace(/^(\d{3})(\d)/, '$1.$2').replace(/^(\d{3})\.(\d{3})(\d)/, '$1.$2.$3').replace(/\.(\d{3})(\d)/, '.$1-$2'); };
  const fmtCnpj = (v) => { const d = dig(v).slice(0, 14); return d.replace(/^(\d{2})(\d)/, '$1.$2').replace(/^(\d{2})\.(\d{3})(\d)/, '$1.$2.$3').replace(/\.(\d{3})(\d)/, '.$1/$2').replace(/(\d{4})(\d)/, '$1-$2'); };
  const nomeCompleto = (v) => String(v || '').trim().split(/\s+/).filter((p) => p.length >= 2).length >= 2;

  /** Chamado depois do login. Só abre se a licença disser que o termo atual ainda não foi aceito. */
  async function conferir(licenca) {
    const u = (typeof state !== 'undefined' ? state : window.state)?.usuario;
    if (!u || u.contador || u.mtEntradas || aberto) return;
    const termo = licenca?.termo;
    if (!termo || termo.aceito) return;
    const r = await api('/termo');
    if (!r.ok || r.aceito) return;
    abrir(r);
  }

  function abrir(t) {
    aberto = true;
    const dlg = document.createElement('dialog');
    dlg.className = 'termo-dlg';
    const rev = t.revenda;
    dlg.innerHTML = `
      <header><div><h2>Termo de uso e de dados (LGPD)</h2><p><b>Ambiente de teste.</b> Leia até o fim. Os dados para o aceite aparecem no final.</p></div></header>
      <div class="termo-corpo" id="tm-corpo">
        <pre class="termo-texto">${esc(t.texto)}</pre>
        <section class="termo-dados" id="tm-dados">
          <h3>Dados de quem aceita</h3>
          <p class="termo-alerta">Informe dados verdadeiros. Informar CPF ou CNPJ falso pode configurar crime de falsidade ideológica (art. 299 do Código Penal). Os CNPJs são conferidos na Receita Federal e o aceite fica registrado com data, hora, IP e aparelho.</p>
          <fieldset><legend>Responsável pela empresa</legend>
            <label>Nome completo<input id="tm-dono-nome" maxlength="120" autocomplete="name" /></label>
            <label>CPF<input id="tm-dono-cpf" inputmode="numeric" maxlength="14" placeholder="000.000.000-00" /></label>
          </fieldset>
          <fieldset><legend>Empresa</legend>
            <label>Razão social<input id="tm-emp-razao" maxlength="150" value="${esc(t.empresa?.razao || '')}" /></label>
            <label>CNPJ<input id="tm-emp-cnpj" inputmode="numeric" maxlength="18" value="${esc(fmtCnpj(t.empresa?.cnpj || ''))}" ${t.empresa?.cnpj && dig(t.empresa.cnpj).length === 14 ? 'readonly' : ''} /></label>
          </fieldset>
          ${rev ? `<fieldset><legend>Revenda (${esc(rev.nome)})</legend>
            <label>Nome completo do responsável<input id="tm-rev-nome" maxlength="120" /></label>
            <label>CPF do responsável<input id="tm-rev-cpf" inputmode="numeric" maxlength="14" placeholder="000.000.000-00" /></label>
            <label>Razão social da revenda<input id="tm-rev-razao" maxlength="150" value="${esc(rev.nome || '')}" /></label>
            <label>CNPJ da revenda<input id="tm-rev-cnpj" inputmode="numeric" maxlength="18" value="${esc(fmtCnpj(rev.cnpj || ''))}" readonly /></label>
          </fieldset>` : ''}
          <label class="termo-check"><input type="checkbox" id="tm-li" /> <span>Li todo o termo, entendi que o sistema está em <b>ambiente de teste</b> e aceito todas as condições em nome da empresa${rev ? ' e da revenda' : ''}.</span></label>
          <p class="termo-erro" id="tm-erro"></p>
        </section>
      </div>
      <footer><button type="button" class="btn" id="tm-sair">Sair sem aceitar</button><span class="termo-esp"></span>
        <button type="button" class="btn" id="tm-ir">Ir para os dados ↓</button><button type="button" class="btn primary" id="tm-ok" disabled>Li e aceito</button></footer>`;
    document.body.appendChild(dlg);
    // Não fecha com Esc: sem aceite o Gestor não segue.
    dlg.addEventListener('cancel', (e) => e.preventDefault());
    dlg.showModal();
    const corpo = $('#tm-corpo', dlg);
    const ok = $('#tm-ok', dlg);
    const erro = $('#tm-erro', dlg);
    const mascara = (id, f) => { const el = $(id, dlg); if (el && !el.readOnly) el.addEventListener('input', () => { el.value = f(el.value); }); };
    mascara('#tm-dono-cpf', fmtCpf);
    mascara('#tm-rev-cpf', fmtCpf);
    mascara('#tm-emp-cnpj', fmtCnpj);
    $('#tm-li', dlg).addEventListener('change', (e) => { ok.disabled = !e.target.checked; });
    $('#tm-ir', dlg).addEventListener('click', () => $('#tm-dados', dlg).scrollIntoView({ behavior: 'smooth', block: 'start' }));
    corpo.addEventListener('scroll', () => {
      const fim = corpo.scrollTop + corpo.clientHeight >= corpo.scrollHeight - 40;
      $('#tm-ir', dlg).hidden = fim;
    });
    $('#tm-sair', dlg).addEventListener('click', async () => {
      try { await api('/logout', { method: 'POST', body: {} }); } catch { /* sai de qualquer jeito */ }
      location.reload();
    });
    ok.addEventListener('click', async () => {
      erro.textContent = '';
      const v = (id) => $(id, dlg)?.value.trim() || '';
      const dados = {
        versao: t.versao,
        dono: { nome: v('#tm-dono-nome'), cpf: dig(v('#tm-dono-cpf')) },
        empresa: { razao: v('#tm-emp-razao'), cnpj: dig(v('#tm-emp-cnpj')) },
        revenda: rev ? { responsavel: v('#tm-rev-nome'), cpf: dig(v('#tm-rev-cpf')), razao: v('#tm-rev-razao'), cnpj: dig(v('#tm-rev-cnpj')) } : null,
      };
      const falha = (msg, id) => { erro.textContent = msg; if (id) $(id, dlg)?.focus(); };
      if (!nomeCompleto(dados.dono.nome)) return falha('Informe o nome completo do responsável pela empresa.', '#tm-dono-nome');
      if (!cpfValido(dados.dono.cpf)) return falha('CPF do responsável pela empresa inválido. Informar CPF falso é crime.', '#tm-dono-cpf');
      if (!dados.empresa.razao) return falha('Informe a razão social da empresa.', '#tm-emp-razao');
      if (!cnpjValido(dados.empresa.cnpj)) return falha('CNPJ da empresa inválido.', '#tm-emp-cnpj');
      if (rev) {
        if (!nomeCompleto(dados.revenda.responsavel)) return falha('Informe o nome completo do responsável pela revenda.', '#tm-rev-nome');
        if (!cpfValido(dados.revenda.cpf)) return falha('CPF do responsável pela revenda inválido. Informar CPF falso é crime.', '#tm-rev-cpf');
        if (!dados.revenda.razao) return falha('Informe a razão social da revenda.', '#tm-rev-razao');
      }
      ok.disabled = true;
      ok.textContent = 'Conferindo na Receita…';
      const r = await api('/termo/aceite', { method: 'POST', body: dados });
      ok.textContent = 'Li e aceito';
      ok.disabled = false;
      if (!r.ok) return falha(r.error || 'Não foi possível registrar o aceite.');
      aberto = false;
      dlg.close();
      dlg.remove();
      showToast('Termo aceito. Bom teste!');
    });
  }

  return { conferir };
})();

window.TermoLgpd = TermoLgpd;
