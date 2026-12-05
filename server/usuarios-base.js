'use strict';

const ID_MT_ENTRADAS = 900001;
const ID_REVENDA = 900002;

function funcionarioAtivo(status, id) {
  if (Number(id) === 0) return true;
  const st = String(status ?? 'A').trim().toUpperCase();
  return st === 'A' || st === '';
}

function ehEspecial(u) {
  return !!(u && (u.supervisor || u.mtEntradas || u.revenda || Number(u.id) === ID_MT_ENTRADAS || Number(u.id) === ID_REVENDA));
}

/**
 * A lista do painel segue os funcionários ativos da base aberta.
 * Supervisor e MT Entradas permanecem. Quem não está ativo nesta base sai,
 * para não sobrar nome nem senha de outra base (ou de um cadastro antigo no mesmo código).
 * Quem continua ativo conserva permissões e senha; só o nome é atualizado.
 */
function reconciliarUsuariosDaBase(usuarios, funcionarios) {
  const lista = Array.isArray(usuarios) ? usuarios : [];
  const ativos = new Map();
  for (const f of funcionarios || []) {
    const id = Number(f.id);
    if (!Number.isFinite(id) || id === 0) continue;
    if (!funcionarioAtivo(f.status, id)) continue;
    ativos.set(id, { id, nome: String(f.nome || '').trim() });
  }

  let changed = false;
  const especiais = [];
  const demais = [];
  const ids = new Set();
  for (const u of lista) {
    const id = Number(u.id);
    if (ehEspecial(u)) {
      if (ids.has(id)) { changed = true; continue; }
      especiais.push(u);
      ids.add(id);
      continue;
    }
    const atual = ativos.get(id);
    if (!atual || ids.has(id)) {
      changed = true;
      continue;
    }
    if (u.nome !== atual.nome) {
      u.nome = atual.nome;
      changed = true;
    }
    demais.push(u);
    ids.add(id);
  }
  for (const atual of ativos.values()) {
    if (ids.has(atual.id)) continue;
    demais.push({
      id: atual.id,
      nome: atual.nome,
      supervisor: false,
      permissoes: null,
    });
    ids.add(atual.id);
    changed = true;
  }
  demais.sort((a, b) => String(a.nome).localeCompare(String(b.nome), 'pt'));
  return { usuarios: [...especiais, ...demais], changed };
}

module.exports = { reconciliarUsuariosDaBase, funcionarioAtivo };
