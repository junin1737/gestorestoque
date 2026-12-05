'use strict';

/**
 * Rotas do Financeiro (contas a receber/pagar, caixa, bancos), das formas de pagamento,
 * das comissões/metas e do rank de vendedores.
 * Permissões: financeiro (menu Financeiro e configurações de pagamento/comissão), relatorios (relatório de comissões),
 * rank_vendedores (dashboard do rank: só para quem o cliente liberar).
 */

const express = require('express');
const auth = require('./auth');
const fin = require('./financeiro');
const pagamentos = require('./pagamentos');
const comissoes = require('./comissoes');
const fb = require('./fin-base');

const router = express.Router();

function usuario(req) {
  return { id: req.usuario?.id ?? null, nome: req.usuario?.supervisor ? 'Supervisor' : (req.usuario?.nome || '') };
}

function rota(fn) {
  return async (req, res) => {
    try {
      res.json({ ok: true, ...(await fn(req, res)) });
    } catch (err) {
      res.json({ ok: false, error: String(err?.message || 'Falha no financeiro.') });
    }
  };
}

function exigir(...modulos) {
  return (req, res, next) => {
    if (auth.temAcesso(req.usuario, ...modulos)) return next();
    return res.status(403).json({ ok: false, code: 'SEM_PERMISSAO', error: 'Sem permissão para esta operação.' });
  };
}

/** Gravar no financeiro: precisa do Financeiro e não pode ser o contador nem o acesso MT. */
function podeGravar(req, res, next) {
  if (req.usuario?.contador || req.usuario?.mtEntradas) {
    return res.status(403).json({ ok: false, code: 'SEM_PERMISSAO', error: 'Este acesso só consulta.' });
  }
  return next();
}

// Venda rápida: venda gerencial sem O.S (permissão própria "Venda rápida").
const vendaRapida = require('./venda-rapida');
router.get('/venda-rapida/opcoes', exigir('venda_rapida'), rota((req) => vendaRapida.opcoes(req.query.cliente)));
router.get('/venda-rapida/itens', exigir('venda_rapida'), rota((req) => require('./os').buscarItens(req.query.q, req.query.aba)));
router.get('/venda-rapida/clientes', exigir('venda_rapida'), rota((req) => require('./os').buscarClientes(req.query.q)));
router.post('/venda-rapida', exigir('venda_rapida'), podeGravar, rota((req) => vendaRapida.finalizar(req.body, usuario(req))));
router.get('/venda-rapida/:id/comprovante', exigir('venda_rapida'), rota((req) => vendaRapida.comprovante(req.params.id)));

router.use('/financeiro', exigir('financeiro'));
router.get('/financeiro/apoio', rota(() => fin.apoio()));
router.get('/financeiro/resumo', rota(() => fin.resumo()));
router.get('/financeiro/pessoas', rota((req) => fin.buscarPessoas(req.query.tipo, req.query.q)));
router.get('/financeiro/receber', rota((req) => fin.listarReceber(req.query)));
router.get('/financeiro/receber/:id', rota((req) => fin.detalheReceber(req.params.id)));
router.post('/financeiro/receber', podeGravar, rota((req) => fin.novoReceber(req.body, usuario(req))));
router.post('/financeiro/receber/:id/baixa', podeGravar, rota((req) => fin.receber(req.params.id, req.body, usuario(req))));
router.post('/financeiro/receber/baixa/:id/estorno', podeGravar, rota((req) => fin.estornarRecebimento(req.params.id, usuario(req))));
router.get('/financeiro/pagar', rota((req) => fin.listarPagar(req.query)));
router.get('/financeiro/pagar/:id', rota((req) => fin.detalhePagar(req.params.id)));
router.post('/financeiro/pagar', podeGravar, rota((req) => fin.novoPagar(req.body, usuario(req))));
router.post('/financeiro/pagar/:id/baixa', podeGravar, rota((req) => fin.pagar(req.params.id, req.body, usuario(req))));
router.post('/financeiro/pagar/baixa/:id/estorno', podeGravar, rota((req) => fin.estornarPagamento(req.params.id, req.body, usuario(req))));
router.get('/financeiro/caixa', rota((req) => fin.caixaDiario(req.query)));
router.post('/financeiro/caixa', podeGravar, rota((req) => fin.lancamentoCaixa(req.body, usuario(req))));
router.post('/financeiro/caixa/:id/estorno', podeGravar, rota((req) => fin.estornarLancamento(req.params.id, usuario(req))));
router.get('/financeiro/bancos', rota(() => fin.bancos()));
router.get('/financeiro/bancos/:id/extrato', rota((req) => fin.extratoBanco(req.params.id, req.query)));
router.post('/financeiro/bancos/:id/ofx', rota((req) => fin.conciliacaoPrevia(req.params.id, req.body)));
router.post('/financeiro/bancos/:id/conciliar', podeGravar, rota((req) => fin.conciliar(req.params.id, req.body, usuario(req))));
router.post('/financeiro/bancos/:id/lancamento', podeGravar, rota((req) => fin.lancamentoBanco(req.params.id, req.body, usuario(req))));
router.post('/financeiro/transferencia', podeGravar, rota((req) => fin.transferir(req.body, usuario(req))));

// Formas de pagamento e parcelamento (Configurações › Pagamentos)
router.use('/pagamentos', exigir('financeiro', 'servicos'));
router.get('/pagamentos', rota(() => pagamentos.listar()));
router.post('/pagamentos/parcela', podeGravar, exigir('financeiro'), rota((req) => pagamentos.salvarParcela(req.body)));
router.post('/pagamentos/forma/:id', podeGravar, exigir('financeiro'), rota((req) => pagamentos.salvarForma(req.params.id, req.body)));

// Comissões, metas e prêmios (Configurações › Comissões e metas)
router.get('/comissoes/config', exigir('financeiro', 'servicos', 'relatorios', 'rank_vendedores'), rota(() => ({ config: comissoes.lerConfig() })));
router.post('/comissoes/config', exigir('financeiro'), podeGravar, rota((req) => ({ config: comissoes.salvarConfig(req.body) })));
router.get('/comissoes/equipe', exigir('financeiro'), rota(() => comissoes.listarEquipe()));
router.post('/comissoes/equipe/:id', exigir('financeiro'), podeGravar, rota((req) => comissoes.salvarFuncionario(req.params.id, req.body)));
router.get('/comissoes/premios', exigir('financeiro'), rota(() => comissoes.listarPremios()));
router.post('/comissoes/premios', exigir('financeiro'), podeGravar, rota((req) => comissoes.salvarPremio(req.body)));
router.delete('/comissoes/premios/:id', exigir('financeiro'), podeGravar, rota((req) => comissoes.excluirPremio(req.params.id)));
router.get('/comissoes/relatorio', exigir('relatorios'), rota((req) => comissoes.relatorio(req.query)));

// Rank de vendedores: permissão própria (o cliente decide se usa).
router.get('/rank-vendedores', exigir('rank_vendedores'), rota((req) => comissoes.rank(req.query)));

// Troca de base: as contas do plano são relidas.
router.use((req, _res, next) => {
  if (req.path === '/connect') fb.limparCache();
  next();
});

module.exports = router;
