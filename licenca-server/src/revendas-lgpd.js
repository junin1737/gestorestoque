/**
 * Revendas (convite para definir a senha, pacote de módulos, financeiro) e o termo LGPD do primeiro acesso.
 * As funções recebem os utilitários do index.js (h) para não duplicar código.
 */

export const TERMO_VERSAO = '2026-12-04';

/** Módulos que podem entrar ou não no pacote de cada revenda. Estoque e Usuários ficam sempre. */
export const MODULOS_PACOTE = [
  ['clientes', 'Clientes'],
  ['condicionais', 'Condicionais'],
  ['servicos', 'Serviços (O.S)'],
  ['venda_rapida', 'Venda rápida'],
  ['financeiro', 'Financeiro'],
  ['rank_vendedores', 'Rank de Vendedores'],
  ['relatorios', 'Relatórios'],
  ['alteracoes', 'Alterações de saldo'],
  ['importacao', 'Notas de entrada'],
  ['compras', 'Consultar compras'],
  ['central_ofertas', 'Central de ofertas'],
  ['massa', 'Alteração em massa'],
  ['classificacao_ncm', 'Classificação por NCM'],
  ['dashboard_padrao', 'Dashboard'],
  ['dashboard_contador', 'Dashboard do contador'],
  ['dashboard_entradas', 'Dashboard de entradas'],
  ['online', 'Acesso pela internet'],
];
const CHAVES_PACOTE = new Set(MODULOS_PACOTE.map(([k]) => k));

export const TERMO_TEXTO = `TERMO DE USO, RESPONSABILIDADE E TRATAMENTO DE DADOS — AMBIENTE DE TESTE
Versão ${TERMO_VERSAO}

ATENÇÃO: O GESTOR ESTOQUE ONLINE ESTÁ EM AMBIENTE DE TESTE (VERSÃO DE AVALIAÇÃO). Ele pode ter erros, mudar sem aviso, ficar fora do ar e gravar informações de forma diferente da esperada. Use com cópia de segurança (backup) da base de dados e confira tudo o que for gravado.

1. PARTES
De um lado, a MT Automações (desenvolvedora e licenciadora do Gestor Estoque Online). Do outro, a EMPRESA usuária, representada pelo responsável identificado ao final deste termo, e a REVENDA que instala, treina e dá suporte à EMPRESA, também identificada ao final.

2. OBJETO
Este termo regula o uso do Gestor Estoque Online e de seus módulos (estoque, vendas, ordens de serviço, financeiro, relatórios, acesso pela internet e outros) durante o período de teste, e o tratamento dos dados pessoais que passam por ele.

3. AMBIENTE DE TESTE E LIMITAÇÃO DE RESPONSABILIDADE
3.1. O sistema é fornecido "no estado em que se encontra", para avaliação. Não há garantia de funcionamento contínuo, de ausência de falhas nem de adequação a um fim específico.
3.2. A EMPRESA e a REVENDA reconhecem que o sistema grava diretamente na base de dados do sistema de gestão da EMPRESA (Clipp) e que alterações em massa, vendas, baixas de estoque, lançamentos financeiros e demais operações podem não ser reversíveis.
3.3. É responsabilidade exclusiva da EMPRESA e da REVENDA manter cópias de segurança (backup) da base de dados antes de usar o sistema e com a frequência necessária, e conferir os dados gravados.
3.4. Na máxima extensão permitida pela lei, a MT Automações não responde por perda de dados, lucros cessantes, prejuízos fiscais, multas, autuações, interrupção de atividade ou danos indiretos decorrentes do uso, do mau uso ou da impossibilidade de uso do sistema durante o teste.
3.5. A emissão de documentos fiscais, a apuração de tributos e o cumprimento das obrigações fiscais, trabalhistas e contábeis continuam sendo responsabilidade da EMPRESA e de seu contador.

4. RESPONSABILIDADES DA EMPRESA E DA REVENDA
4.1. Usar o sistema dentro da lei, com dados verdadeiros e com autorização de quem for titular dos dados tratados.
4.2. Cadastrar e manter usuários e senhas, não compartilhar acessos e responder pelos atos praticados com os seus acessos.
4.3. A REVENDA responde solidariamente pela instalação, configuração, treinamento e suporte prestados à EMPRESA, e por manter a EMPRESA informada de que o sistema está em teste.
4.4. Comunicar à MT Automações qualquer falha, incidente de segurança ou uso indevido de que tenha conhecimento.

5. DADOS PESSOAIS (LEI Nº 13.709/2018 — LGPD)
5.1. Papéis: a EMPRESA é a controladora dos dados pessoais de seus clientes, fornecedores, funcionários e demais pessoas que cadastra no sistema. A MT Automações atua como operadora, tratando esses dados apenas para prestar o serviço, conforme as instruções da EMPRESA. Os dados de identificação da EMPRESA, da REVENDA e de seus responsáveis são tratados pela MT Automações como controladora, para cadastro, licenciamento, segurança, suporte e cumprimento de obrigações legais.
5.2. Bases legais: execução de contrato e de procedimentos preliminares (art. 7º, V), cumprimento de obrigação legal ou regulatória (art. 7º, II), exercício regular de direitos (art. 7º, VI) e legítimo interesse para segurança, prevenção a fraudes e melhoria do serviço (art. 7º, IX), observados os direitos dos titulares.
5.3. Dados tratados: dados cadastrais e de contato, dados de vendas, estoque, financeiro e ordens de serviço que a EMPRESA registra, registros de acesso (data, hora, endereço IP e aparelho) e os dados deste aceite.
5.4. Armazenamento: os dados operacionais ficam na base de dados da EMPRESA, no computador dela. O servidor de licenças da MT Automações guarda o cadastro da licença, os registros de acesso e de aceite. O acesso pela internet passa por túnel criptografado.
5.5. Compartilhamento: os dados podem ser compartilhados com a REVENDA responsável (para suporte) e com fornecedores de infraestrutura necessários ao serviço (hospedagem, rede, mensagens), sempre limitados à finalidade. Não há venda de dados pessoais.
5.6. Segurança: são adotadas medidas técnicas e administrativas razoáveis (senhas com criptografia, conexões cifradas, controle de acesso por usuário), sem que exista garantia absoluta contra incidentes. Incidentes relevantes serão comunicados na forma do art. 48 da LGPD.
5.7. Direitos dos titulares (art. 18): confirmação, acesso, correção, anonimização, bloqueio, eliminação, portabilidade, informação sobre compartilhamento e revogação do consentimento, quando cabível. Pedidos sobre dados que a EMPRESA cadastrou devem ser feitos à EMPRESA (controladora). Pedidos sobre os dados deste termo: MT Automações — (34) 3674-1937.
5.8. Retenção: os registros de acesso são guardados pelo prazo do art. 15 do Marco Civil da Internet (Lei nº 12.965/2014) e os dados de aceite e de cadastro pelo prazo necessário ao exercício regular de direitos.

6. MARCO CIVIL DA INTERNET E SIGILO
O uso do sistema pela internet observa a Lei nº 12.965/2014, inclusive quanto à guarda de registros de acesso, à inviolabilidade das comunicações e ao fornecimento de dados apenas por ordem judicial ou quando a lei exigir.

7. PROPRIEDADE INTELECTUAL
O software, sua marca, seu código e sua documentação pertencem à MT Automações (Lei nº 9.609/1998). É proibido copiar, descompilar, revender ou ceder o sistema sem autorização.

8. VERACIDADE DAS INFORMAÇÕES
Quem aceita declara, sob as penas da lei, que os nomes, CPFs, razões sociais e CNPJs informados são verdadeiros e que tem poderes para representar a EMPRESA e a REVENDA. Informar dados falsos pode configurar crime de falsidade ideológica (art. 299 do Código Penal) e outros previstos em lei, além de gerar responsabilidade civil.

9. VIGÊNCIA, BLOQUEIO E ALTERAÇÕES
O teste pode ser encerrado, suspenso ou bloqueado a qualquer momento. Este termo pode ser atualizado; uma nova versão será apresentada para novo aceite.

10. REGISTRO DO ACEITE
O aceite é registrado eletronicamente com data, hora, endereço IP, aparelho, versão e conteúdo deste termo, e com os dados informados abaixo, servindo como prova da concordância (Lei nº 14.063/2020 e art. 10, § 2º, da MP nº 2.200-2/2001).

11. FORO
Fica eleito o foro da comarca da sede da MT Automações para resolver questões deste termo, salvo disposição legal em contrário.

Ao clicar em "Li e aceito", a EMPRESA e a REVENDA declaram que leram todo este termo, entenderam que o sistema está em ambiente de teste e concordam com todas as condições.`;

export function criarRevendasLgpd(h) {
  const { json, agoraIso, texto, soDigitos, cpfValido, cnpjValido, registrarEvento, instalacaoDaRequisicao, hashPbkdf2, senhaRevendaFraca } = h;
  let pronto = false;

  async function sha256Hex(s) {
    const d = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(String(s)));
    return [...new Uint8Array(d)].map((b) => b.toString(16).padStart(2, '0')).join('');
  }

  async function garantir(env) {
    if (pronto) return;
    for (const coluna of ['modulos TEXT', 'convite_hash TEXT', 'convite_expira TEXT']) {
      try {
        await env.DB.prepare(`ALTER TABLE revendas ADD COLUMN ${coluna}`).run();
      } catch (e) {
        if (!/duplicate column/i.test(String(e?.message || e))) throw e;
      }
    }
    await env.DB.prepare(`CREATE TABLE IF NOT EXISTS termos_aceite (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      cnpj TEXT NOT NULL, aplicacao TEXT NOT NULL, versao TEXT NOT NULL, termo_hash TEXT NOT NULL,
      dono_nome TEXT, dono_cpf TEXT, empresa_razao TEXT, empresa_cnpj TEXT, empresa_receita TEXT,
      revenda_id INTEGER, revenda_resp_nome TEXT, revenda_resp_cpf TEXT, revenda_razao TEXT, revenda_cnpj TEXT, revenda_receita TEXT,
      usuario TEXT, ip TEXT, pais TEXT, aparelho TEXT, criado_em TEXT NOT NULL)`).run();
    await env.DB.prepare('CREATE INDEX IF NOT EXISTS idx_termos_cliente ON termos_aceite (cnpj, aplicacao, versao)').run();
    await env.DB.prepare(`CREATE TABLE IF NOT EXISTS revenda_parcelas (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      revenda_id INTEGER NOT NULL, descricao TEXT NOT NULL, vencimento TEXT NOT NULL, valor REAL NOT NULL,
      pago_em TEXT, valor_pago REAL, forma TEXT, obs TEXT, criado_em TEXT NOT NULL, atualizado_em TEXT NOT NULL)`).run();
    await env.DB.prepare('CREATE INDEX IF NOT EXISTS idx_parcelas_revenda ON revenda_parcelas (revenda_id, vencimento)').run();
    pronto = true;
  }

  function modulosDe(rev) {
    if (!rev?.modulos) return null;
    try {
      const lista = JSON.parse(rev.modulos);
      return Array.isArray(lista) ? lista.filter((k) => CHAVES_PACOTE.has(k)) : null;
    } catch {
      return null;
    }
  }

  /** O que vai na licença do Gestor: a revenda, o pacote de módulos dela e se o termo atual foi aceito. */
  async function dadosLicenca(env, cli, cnpj, app) {
    await garantir(env);
    const rev = cli?.revenda_id
      ? await env.DB.prepare('SELECT id, nome, cnpj, modulos, senha_hash, ativo FROM revendas WHERE id = ?').bind(cli.revenda_id).first()
      : null;
    const aceite = await env.DB.prepare('SELECT criado_em FROM termos_aceite WHERE cnpj = ? AND aplicacao = ? AND versao = ? ORDER BY id DESC LIMIT 1')
      .bind(cnpj, app, TERMO_VERSAO).first();
    return {
      revenda: rev ? { id: rev.id, nome: rev.nome, cnpj: rev.cnpj, senha_definida: !!rev.senha_hash, ativa: Number(rev.ativo) === 1 } : null,
      modulos_revenda: modulosDe(rev),
      termo: { versao: TERMO_VERSAO, aceito: !!aceite, aceito_em: aceite?.criado_em || null },
    };
  }

  /* ---------------- Receita Federal (BrasilAPI) ---------------- */
  async function consultarCnpj(cnpj) {
    try {
      const ctrl = new AbortController();
      const t = setTimeout(() => ctrl.abort(), 6000);
      const r = await fetch(`https://brasilapi.com.br/api/cnpj/v1/${cnpj}`, { signal: ctrl.signal, headers: { Accept: 'application/json' } });
      clearTimeout(t);
      if (r.status === 404) return { encontrado: false };
      if (!r.ok) return { consultado: false };
      const d = await r.json();
      return {
        consultado: true,
        encontrado: true,
        razao: String(d.razao_social || '').trim(),
        situacao: String(d.descricao_situacao_cadastral || '').trim().toUpperCase(),
      };
    } catch {
      return { consultado: false };
    }
  }

  function receitaTexto(r) {
    if (r.consultado === false) return 'Receita não consultada (serviço indisponível)';
    return `${r.razao || '—'} · situação ${r.situacao || '—'}`;
  }

  /* ---------------- Termo (Gestor) ---------------- */
  async function termoDados(request, env, app) {
    await garantir(env);
    const cnpj = await instalacaoDaRequisicao(request, env, app);
    if (!cnpj) return json({ ok: false, error: 'Esta instalação não está confirmada no cadastro do cliente.' }, 403);
    const cli = await env.DB.prepare('SELECT c.razao, c.fantasia, c.revenda_id, r.nome AS revenda_nome, r.cnpj AS revenda_cnpj FROM clientes c LEFT JOIN revendas r ON r.id = c.revenda_id WHERE c.cnpj = ? AND c.aplicacao = ?')
      .bind(cnpj, app).first();
    const dados = await dadosLicenca(env, cli, cnpj, app);
    return json({
      ok: true,
      versao: TERMO_VERSAO,
      texto: TERMO_TEXTO,
      aceito: dados.termo.aceito,
      empresa: { cnpj, razao: cli?.razao || cli?.fantasia || '' },
      revenda: cli?.revenda_id ? { id: cli.revenda_id, nome: cli.revenda_nome, cnpj: cli.revenda_cnpj } : null,
    });
  }

  async function termoAceite(request, env, app) {
    await garantir(env);
    const cnpjInst = await instalacaoDaRequisicao(request, env, app);
    if (!cnpjInst) return json({ ok: false, error: 'Esta instalação não está confirmada no cadastro do cliente.' }, 403);
    let body;
    try { body = await request.json(); } catch { return json({ ok: false, error: 'JSON inválido.' }, 400); }
    if (body.versao !== TERMO_VERSAO) return json({ ok: false, error: 'O termo mudou. Abra de novo e leia a versão atual.' }, 409);
    const nomeCompleto = (v) => String(v || '').trim().split(/\s+/).filter((p) => p.length >= 2).length >= 2;
    const dono = { nome: texto(body.dono?.nome, 120), cpf: soDigitos(body.dono?.cpf) };
    const empresa = { razao: texto(body.empresa?.razao, 150), cnpj: soDigitos(body.empresa?.cnpj) };
    if (!nomeCompleto(dono.nome)) return json({ ok: false, error: 'Informe o nome completo do responsável pela empresa.' }, 400);
    if (!cpfValido(dono.cpf)) return json({ ok: false, error: 'CPF do responsável pela empresa inválido. Informar CPF falso é crime (art. 299 do Código Penal).' }, 400);
    if (!empresa.razao) return json({ ok: false, error: 'Informe a razão social da empresa.' }, 400);
    if (!cnpjValido(empresa.cnpj)) return json({ ok: false, error: 'CNPJ da empresa inválido.' }, 400);
    const cli = await env.DB.prepare('SELECT revenda_id FROM clientes WHERE cnpj = ? AND aplicacao = ?').bind(cnpjInst, app).first();
    const rev = cli?.revenda_id ? await env.DB.prepare('SELECT id, nome, cnpj FROM revendas WHERE id = ?').bind(cli.revenda_id).first() : null;
    let revenda = null;
    if (rev) {
      revenda = { nome: texto(body.revenda?.responsavel, 120), cpf: soDigitos(body.revenda?.cpf), razao: texto(body.revenda?.razao, 150), cnpj: soDigitos(body.revenda?.cnpj) };
      if (!nomeCompleto(revenda.nome)) return json({ ok: false, error: 'Informe o nome completo do responsável pela revenda.' }, 400);
      if (!cpfValido(revenda.cpf)) return json({ ok: false, error: 'CPF do responsável pela revenda inválido. Informar CPF falso é crime (art. 299 do Código Penal).' }, 400);
      if (!revenda.razao) return json({ ok: false, error: 'Informe a razão social da revenda.' }, 400);
      if (!cnpjValido(revenda.cnpj)) return json({ ok: false, error: 'CNPJ da revenda inválido.' }, 400);
      if (revenda.cnpj !== rev.cnpj) return json({ ok: false, error: `O CNPJ da revenda precisa ser o da revenda cadastrada para esta loja (${rev.nome}).` }, 400);
    }
    // Validação online na Receita: CNPJ inexistente, baixado ou nulo não passa.
    const recEmp = await consultarCnpj(empresa.cnpj);
    if (recEmp.encontrado === false) return json({ ok: false, error: 'O CNPJ da empresa não foi encontrado na Receita Federal.' }, 400);
    if (/BAIXADA|NULA/.test(recEmp.situacao || '')) return json({ ok: false, error: `O CNPJ da empresa está com situação ${recEmp.situacao} na Receita Federal.` }, 400);
    let recRev = null;
    if (revenda) {
      recRev = await consultarCnpj(revenda.cnpj);
      if (recRev.encontrado === false) return json({ ok: false, error: 'O CNPJ da revenda não foi encontrado na Receita Federal.' }, 400);
      if (/BAIXADA|NULA/.test(recRev.situacao || '')) return json({ ok: false, error: `O CNPJ da revenda está com situação ${recRev.situacao} na Receita Federal.` }, 400);
    }
    const agora = agoraIso();
    const hash = await sha256Hex(TERMO_TEXTO);
    await env.DB.prepare(`INSERT INTO termos_aceite (cnpj, aplicacao, versao, termo_hash, dono_nome, dono_cpf, empresa_razao, empresa_cnpj, empresa_receita,
      revenda_id, revenda_resp_nome, revenda_resp_cpf, revenda_razao, revenda_cnpj, revenda_receita, usuario, ip, pais, aparelho, criado_em)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).bind(
      cnpjInst, app, TERMO_VERSAO, hash, dono.nome, dono.cpf, empresa.razao, empresa.cnpj, receitaTexto(recEmp),
      rev?.id ?? null, revenda?.nome ?? null, revenda?.cpf ?? null, revenda?.razao ?? null, revenda?.cnpj ?? null, recRev ? receitaTexto(recRev) : null,
      texto(body.usuario, 80), request.headers.get('CF-Connecting-IP') || '', request.headers.get('CF-IPCountry') || '',
      texto(body.aparelho || request.headers.get('User-Agent'), 300), agora,
    ).run();
    await registrarEvento(env, cnpjInst, app, 'termo_lgpd', `Termo ${TERMO_VERSAO} aceito por ${dono.nome} (CPF ${dono.cpf})${revenda ? ` · revenda ${revenda.razao} por ${revenda.nome}` : ''}`);
    return json({ ok: true, versao: TERMO_VERSAO, aceito_em: agora });
  }

  /* ---------------- Convite da revenda (link para definir a senha) ---------------- */
  async function criarConvite(id, request, env) {
    await garantir(env);
    const rev = await env.DB.prepare('SELECT id, nome FROM revendas WHERE id = ?').bind(id).first();
    if (!rev) return json({ ok: false, error: 'Revenda não encontrada.' }, 404);
    const bytes = crypto.getRandomValues(new Uint8Array(24));
    const token = [...bytes].map((b) => b.toString(16).padStart(2, '0')).join('');
    const expira = new Date(Date.now() + 7 * 86400000).toISOString();
    await env.DB.prepare('UPDATE revendas SET convite_hash = ?, convite_expira = ?, atualizado_em = ? WHERE id = ?')
      .bind(await sha256Hex(token), expira, agoraIso(), id).run();
    await registrarEvento(env, '*', null, 'revenda', `Link de senha gerado: ${rev.nome}`);
    const origem = new URL(request.url).origin;
    return json({ ok: true, link: `${origem}/revenda/senha?t=${token}`, expira, revenda_nome: rev.nome });
  }

  async function revendaDoConvite(env, token) {
    if (!/^[0-9a-f]{48}$/.test(String(token || ''))) return null;
    const rev = await env.DB.prepare('SELECT id, nome, convite_expira FROM revendas WHERE convite_hash = ?').bind(await sha256Hex(token)).first();
    if (!rev || !rev.convite_expira || rev.convite_expira < agoraIso()) return null;
    return rev;
  }

  async function paginaConvite(url, env) {
    await garantir(env);
    const token = url.searchParams.get('t') || '';
    const rev = await revendaDoConvite(env, token);
    const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
    const corpo = rev ? `<h1>Senha da revenda</h1><p>Revenda <b>${esc(rev.nome)}</b>. Esta senha entra no Gestor Estoque dos seus clientes (usuário <b>Revenda ${esc(rev.nome)}</b>) e autoriza alterações de usuários.</p>
      <form id="f"><label>Nova senha<input type="password" id="s1" minlength="8" required autocomplete="new-password" /></label>
      <label>Repita a senha<input type="password" id="s2" minlength="8" required autocomplete="new-password" /></label>
      <p class="dica">Pelo menos 8 caracteres, com letras e números.</p><p class="erro" id="e"></p><button type="submit">Definir senha</button></form>
      <script>document.getElementById('f').addEventListener('submit',async(ev)=>{ev.preventDefault();const s1=document.getElementById('s1').value,s2=document.getElementById('s2').value,e=document.getElementById('e');
      if(s1!==s2){e.textContent='As senhas não conferem.';return;}const r=await fetch('/api/revenda/convite',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({t:${JSON.stringify(token)},senha:s1})}).then(x=>x.json()).catch(()=>({ok:false,error:'Sem conexão.'}));
      if(!r.ok){e.textContent=r.error||'Não foi possível definir a senha.';return;}document.querySelector('main').innerHTML='<h1>Senha definida</h1><p>Pronto. Use esta senha para entrar no Gestor dos seus clientes como Revenda.</p>';});</script>`
      : '<h1>Link inválido ou vencido</h1><p>Peça um link novo à MT Automações — (34) 3674-1937.</p>';
    return new Response(`<!doctype html><html lang="pt-BR"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Senha da revenda</title><style>
      body{margin:0;font-family:system-ui,Segoe UI,Arial,sans-serif;background:#eef2f7;color:#152033;display:grid;place-items:center;min-height:100vh}
      main{background:#fff;border-radius:18px;padding:28px;max-width:420px;width:calc(100% - 32px);box-shadow:0 12px 40px rgba(20,30,60,.12)}
      h1{font-size:1.3rem;margin:0 0 10px}label{display:grid;gap:4px;margin:12px 0;font-size:.9rem;color:#4a5870}input{padding:10px 12px;border:1px solid #d6dde8;border-radius:10px;font:inherit}
      button{width:100%;padding:12px;border:0;border-radius:10px;background:#2563eb;color:#fff;font:inherit;font-weight:700;cursor:pointer;margin-top:6px}.dica{font-size:.8rem;color:#6b7891}.erro{color:#dc2626;font-weight:600;min-height:1em}
      </style></head><body><main>${corpo}</main></body></html>`, { headers: { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store', 'X-Robots-Tag': 'noindex' } });
  }

  async function definirSenhaConvite(request, env) {
    await garantir(env);
    let body;
    try { body = await request.json(); } catch { return json({ ok: false, error: 'JSON inválido.' }, 400); }
    const rev = await revendaDoConvite(env, body.t);
    if (!rev) return json({ ok: false, error: 'Link inválido ou vencido. Peça um novo à MT Automações.' }, 400);
    const fraca = senhaRevendaFraca(body.senha);
    if (fraca) return json({ ok: false, error: fraca }, 400);
    const agora = agoraIso();
    await env.DB.prepare(`UPDATE revendas SET senha_hash = ?, senha_temporaria = 0, senha_atualizado_em = ?, convite_hash = NULL, convite_expira = NULL, atualizado_em = ? WHERE id = ?`)
      .bind(await hashPbkdf2(String(body.senha)), agora, agora, rev.id).run();
    await registrarEvento(env, '*', null, 'revenda', `Senha definida pelo link: ${rev.nome}`);
    return json({ ok: true });
  }

  /* ---------------- Pacote de módulos ---------------- */
  async function salvarModulos(id, request, env) {
    await garantir(env);
    let body;
    try { body = await request.json(); } catch { return json({ ok: false, error: 'JSON inválido.' }, 400); }
    const rev = await env.DB.prepare('SELECT id, nome FROM revendas WHERE id = ?').bind(id).first();
    if (!rev) return json({ ok: false, error: 'Revenda não encontrada.' }, 404);
    const lista = body.todos === true || body.modulos == null ? null : (Array.isArray(body.modulos) ? body.modulos.filter((k) => CHAVES_PACOTE.has(k)) : null);
    await env.DB.prepare('UPDATE revendas SET modulos = ?, atualizado_em = ? WHERE id = ?').bind(lista ? JSON.stringify(lista) : null, agoraIso(), id).run();
    await registrarEvento(env, '*', null, 'revenda', `Módulos de ${rev.nome}: ${lista ? lista.join(', ') || 'nenhum' : 'todos'}`);
    return json({ ok: true, modulos: lista });
  }

  async function lerModulos(id, env) {
    await garantir(env);
    const rev = await env.DB.prepare('SELECT id, nome, modulos FROM revendas WHERE id = ?').bind(id).first();
    if (!rev) return json({ ok: false, error: 'Revenda não encontrada.' }, 404);
    return json({ ok: true, revenda: { id: rev.id, nome: rev.nome }, modulos: modulosDe(rev), disponiveis: MODULOS_PACOTE.map(([k, n]) => ({ chave: k, nome: n })) });
  }

  /* ---------------- Termos aceitos (log no painel) ---------------- */
  async function listarTermos(url, env) {
    await garantir(env);
    const q = String(url.searchParams.get('q') || '').trim();
    const dig = soDigitos(q);
    const where = [];
    const params = [];
    if (q) {
      where.push('(t.cnpj LIKE ? OR t.empresa_razao LIKE ? OR t.dono_nome LIKE ? OR t.revenda_razao LIKE ? OR c.fantasia LIKE ?)');
      params.push(dig ? `%${dig}%` : '§', `%${q}%`, `%${q}%`, `%${q}%`, `%${q}%`);
    }
    const { results } = await env.DB.prepare(`SELECT t.*, c.fantasia FROM termos_aceite t
      LEFT JOIN clientes c ON c.cnpj = t.cnpj AND c.aplicacao = t.aplicacao
      ${where.length ? `WHERE ${where.join(' AND ')}` : ''} ORDER BY t.id DESC LIMIT 300`).bind(...params).all();
    return json({ ok: true, versao_atual: TERMO_VERSAO, termos: results });
  }

  /* ---------------- Financeiro das revendas ---------------- */
  const r2 = (v) => Math.round(Number(v || 0) * 100) / 100;
  const dataOk = (v) => /^\d{4}-\d{2}-\d{2}$/.test(String(v || '')) && !Number.isNaN(Date.parse(`${v}T12:00:00Z`));
  const somarDias = (iso, n) => { const d = new Date(`${iso}T12:00:00Z`); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };
  const somarMeses = (iso, n) => {
    const [y, m, d] = iso.split('-').map(Number);
    const alvo = new Date(Date.UTC(y, m - 1 + n, 1, 12));
    const ultimo = new Date(Date.UTC(alvo.getUTCFullYear(), alvo.getUTCMonth() + 1, 0, 12)).getUTCDate();
    alvo.setUTCDate(Math.min(d, ultimo));
    return alvo.toISOString().slice(0, 10);
  };

  async function listarParcelas(url, env) {
    await garantir(env);
    const where = [];
    const params = [];
    const rev = String(url.searchParams.get('revenda') || '');
    if (/^\d{1,9}$/.test(rev)) { where.push('p.revenda_id = ?'); params.push(Number(rev)); }
    const sit = String(url.searchParams.get('situacao') || 'abertas');
    const hoje = new Date(Date.now() - 3 * 3600000).toISOString().slice(0, 10);
    if (sit === 'abertas') where.push('p.pago_em IS NULL');
    if (sit === 'vencidas') { where.push('p.pago_em IS NULL AND p.vencimento < ?'); params.push(hoje); }
    if (sit === 'recebidas') where.push('p.pago_em IS NOT NULL');
    const { results } = await env.DB.prepare(`SELECT p.*, r.nome AS revenda_nome FROM revenda_parcelas p
      LEFT JOIN revendas r ON r.id = p.revenda_id ${where.length ? `WHERE ${where.join(' AND ')}` : ''}
      ORDER BY p.vencimento, p.id LIMIT 1000`).bind(...params).all();
    const tot = await env.DB.prepare(`SELECT
      COALESCE(SUM(CASE WHEN pago_em IS NULL THEN valor END), 0) AS aberto,
      COALESCE(SUM(CASE WHEN pago_em IS NULL AND vencimento < ? THEN valor END), 0) AS vencido,
      COALESCE(SUM(CASE WHEN pago_em IS NOT NULL AND substr(pago_em, 1, 7) = ? THEN valor_pago END), 0) AS recebido_mes
      FROM revenda_parcelas ${/^\d{1,9}$/.test(rev) ? 'WHERE revenda_id = ?' : ''}`)
      .bind(...[hoje, hoje.slice(0, 7), ...(/^\d{1,9}$/.test(rev) ? [Number(rev)] : [])]).first();
    return json({ ok: true, hoje, parcelas: results, totais: { aberto: r2(tot?.aberto), vencido: r2(tot?.vencido), recebido_mes: r2(tot?.recebido_mes) } });
  }

  async function lancarParcelas(id, request, env) {
    await garantir(env);
    let body;
    try { body = await request.json(); } catch { return json({ ok: false, error: 'JSON inválido.' }, 400); }
    const rev = await env.DB.prepare('SELECT id, nome FROM revendas WHERE id = ?').bind(id).first();
    if (!rev) return json({ ok: false, error: 'Revenda não encontrada.' }, 404);
    const descricao = texto(body.descricao, 120);
    const valor = r2(body.valor);
    const qtd = Math.max(1, Math.min(60, Math.floor(Number(body.quantidade) || 1)));
    if (!descricao) return json({ ok: false, error: 'Informe a descrição.' }, 400);
    if (!(valor > 0)) return json({ ok: false, error: 'Informe o valor de cada parcela.' }, 400);
    if (!dataOk(body.vencimento)) return json({ ok: false, error: 'Informe o primeiro vencimento.' }, 400);
    const mensal = body.intervalo === 'mensal' || !Number(body.intervalo);
    const dias = Math.max(1, Math.floor(Number(body.intervalo) || 30));
    const agora = agoraIso();
    const stmts = [];
    for (let i = 0; i < qtd; i++) {
      const venc = mensal ? somarMeses(body.vencimento, i) : somarDias(body.vencimento, i * dias);
      stmts.push(env.DB.prepare('INSERT INTO revenda_parcelas (revenda_id, descricao, vencimento, valor, obs, criado_em, atualizado_em) VALUES (?, ?, ?, ?, ?, ?, ?)')
        .bind(id, qtd > 1 ? `${descricao} ${i + 1}/${qtd}` : descricao, venc, valor, texto(body.obs, 300), agora, agora));
    }
    await env.DB.batch(stmts);
    await registrarEvento(env, '*', null, 'revenda_fin', `${qtd} parcela(s) de R$ ${valor.toFixed(2)} para ${rev.nome}: ${descricao}`);
    return json({ ok: true, lancadas: qtd });
  }

  async function receberParcela(id, request, env) {
    await garantir(env);
    let body;
    try { body = await request.json(); } catch { return json({ ok: false, error: 'JSON inválido.' }, 400); }
    const p = await env.DB.prepare('SELECT * FROM revenda_parcelas WHERE id = ?').bind(id).first();
    if (!p) return json({ ok: false, error: 'Parcela não encontrada.' }, 404);
    if (p.pago_em) return json({ ok: false, error: 'Esta parcela já foi recebida.' }, 409);
    const data = dataOk(body.data) ? body.data : new Date(Date.now() - 3 * 3600000).toISOString().slice(0, 10);
    const valor = body.valor != null && body.valor !== '' ? r2(body.valor) : r2(p.valor);
    if (!(valor > 0)) return json({ ok: false, error: 'Informe o valor recebido.' }, 400);
    await env.DB.prepare('UPDATE revenda_parcelas SET pago_em = ?, valor_pago = ?, forma = ?, obs = COALESCE(?, obs), atualizado_em = ? WHERE id = ?')
      .bind(data, valor, texto(body.forma, 40), texto(body.obs, 300), agoraIso(), id).run();
    await registrarEvento(env, '*', null, 'revenda_fin', `Parcela ${id} recebida: R$ ${valor.toFixed(2)} em ${data}`);
    return json({ ok: true });
  }

  async function estornarParcela(id, env) {
    await garantir(env);
    const p = await env.DB.prepare('SELECT * FROM revenda_parcelas WHERE id = ?').bind(id).first();
    if (!p) return json({ ok: false, error: 'Parcela não encontrada.' }, 404);
    if (!p.pago_em) return json({ ok: false, error: 'Esta parcela não foi recebida.' }, 409);
    await env.DB.prepare('UPDATE revenda_parcelas SET pago_em = NULL, valor_pago = NULL, forma = NULL, atualizado_em = ? WHERE id = ?').bind(agoraIso(), id).run();
    await registrarEvento(env, '*', null, 'revenda_fin', `Recebimento da parcela ${id} estornado`);
    return json({ ok: true });
  }

  async function excluirParcela(id, env) {
    await garantir(env);
    const p = await env.DB.prepare('SELECT * FROM revenda_parcelas WHERE id = ?').bind(id).first();
    if (!p) return json({ ok: false, error: 'Parcela não encontrada.' }, 404);
    if (p.pago_em) return json({ ok: false, error: 'Parcela recebida não pode ser excluída. Estorne antes.' }, 409);
    await env.DB.prepare('DELETE FROM revenda_parcelas WHERE id = ?').bind(id).run();
    await registrarEvento(env, '*', null, 'revenda_fin', `Parcela ${id} excluída: ${p.descricao}`);
    return json({ ok: true });
  }

  /** Rotas do painel (sessão de admin já conferida). Devolve null quando a rota não é daqui. */
  async function rotaAdmin(request, env, url) {
    let m;
    if (url.pathname === '/api/admin/termos' && request.method === 'GET') return listarTermos(url, env);
    if (url.pathname === '/api/admin/revendas-financeiro' && request.method === 'GET') return listarParcelas(url, env);
    if ((m = url.pathname.match(/^\/api\/admin\/revendas\/(\d{1,9})\/convite$/)) && request.method === 'POST') return criarConvite(Number(m[1]), request, env);
    if ((m = url.pathname.match(/^\/api\/admin\/revendas\/(\d{1,9})\/modulos$/))) {
      if (request.method === 'GET') return lerModulos(Number(m[1]), env);
      if (request.method === 'PUT') return salvarModulos(Number(m[1]), request, env);
    }
    if ((m = url.pathname.match(/^\/api\/admin\/revendas\/(\d{1,9})\/parcelas$/)) && request.method === 'POST') return lancarParcelas(Number(m[1]), request, env);
    if ((m = url.pathname.match(/^\/api\/admin\/parcelas\/(\d{1,9})\/receber$/)) && request.method === 'POST') return receberParcela(Number(m[1]), request, env);
    if ((m = url.pathname.match(/^\/api\/admin\/parcelas\/(\d{1,9})\/estornar$/)) && request.method === 'POST') return estornarParcela(Number(m[1]), env);
    if ((m = url.pathname.match(/^\/api\/admin\/parcelas\/(\d{1,9})$/)) && request.method === 'DELETE') return excluirParcela(Number(m[1]), env);
    return null;
  }

  return { garantir, dadosLicenca, termoDados, termoAceite, paginaConvite, definirSenhaConvite, rotaAdmin };
}
