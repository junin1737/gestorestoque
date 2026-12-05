-- Revendas: pacote de módulos e convite para definir a senha; termo LGPD aceito no Gestor; financeiro das revendas.
-- O worker também cria tudo isso sozinho na primeira chamada (revendas-lgpd.js → garantir).
ALTER TABLE revendas ADD COLUMN modulos TEXT;
ALTER TABLE revendas ADD COLUMN convite_hash TEXT;
ALTER TABLE revendas ADD COLUMN convite_expira TEXT;
CREATE TABLE IF NOT EXISTS termos_aceite (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  cnpj TEXT NOT NULL, aplicacao TEXT NOT NULL, versao TEXT NOT NULL, termo_hash TEXT NOT NULL,
  dono_nome TEXT, dono_cpf TEXT, empresa_razao TEXT, empresa_cnpj TEXT, empresa_receita TEXT,
  revenda_id INTEGER, revenda_resp_nome TEXT, revenda_resp_cpf TEXT, revenda_razao TEXT, revenda_cnpj TEXT, revenda_receita TEXT,
  usuario TEXT, ip TEXT, pais TEXT, aparelho TEXT, criado_em TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_termos_cliente ON termos_aceite (cnpj, aplicacao, versao);
CREATE TABLE IF NOT EXISTS revenda_parcelas (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  revenda_id INTEGER NOT NULL, descricao TEXT NOT NULL, vencimento TEXT NOT NULL, valor REAL NOT NULL,
  pago_em TEXT, valor_pago REAL, forma TEXT, obs TEXT, criado_em TEXT NOT NULL, atualizado_em TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_parcelas_revenda ON revenda_parcelas (revenda_id, vencimento);
