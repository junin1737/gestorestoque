'use strict';

const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const {
  chaveRotinaDesligamento,
  normalizarRotinasDesligamento,
} = require('./rotinas-horario');

/** Segunda-feira 22:00:30 local — dentro da janela de 90s de 22:00. */
function seg220030() {
  return new Date(2026, 10, 30, 22, 0, 30, 0); // 2026-11-30 é segunda
}

describe('chaveRotinaDesligamento', () => {
  it('não desliga com ativo false', () => {
    const rotinas = { ativo: false, horas: { '1': '22:00' } };
    assert.equal(chaveRotinaDesligamento(rotinas, seg220030()), '');
  });

  it('não desliga com ativo ausente/null/undefined', () => {
    const horas = { '1': '22:00' };
    assert.equal(chaveRotinaDesligamento({ horas }, seg220030()), '');
    assert.equal(chaveRotinaDesligamento({ ativo: null, horas }, seg220030()), '');
    assert.equal(chaveRotinaDesligamento({ ativo: undefined, horas }, seg220030()), '');
    assert.equal(chaveRotinaDesligamento(null, seg220030()), '');
    assert.equal(chaveRotinaDesligamento(undefined, seg220030()), '');
  });

  it('não desliga com horas vazias mesmo se ativo true (config parcial/stale)', () => {
    assert.equal(chaveRotinaDesligamento({ ativo: true, horas: {} }, seg220030()), '');
    assert.equal(chaveRotinaDesligamento({ ativo: true }, seg220030()), '');
    assert.equal(
      chaveRotinaDesligamento({ ativo: true, horas: { '1': '', '2': null } }, seg220030()),
      ''
    );
    // Leftover legacy keys with empty horas must not shut down
    assert.equal(
      chaveRotinaDesligamento({
        ativo: true,
        horas: {},
        dias: [1, 2, 3, 4, 5],
        hora: '22:00',
      }, seg220030()),
      ''
    );
  });

  it('desliga dentro da janela com rotina ativa e horário válido', () => {
    const chave = chaveRotinaDesligamento(
      { ativo: true, horas: { '1': '22:00' } },
      seg220030()
    );
    assert.equal(chave, '2026-10-30 22:00');
  });

  it('não desliga fora da janela', () => {
    const cedo = new Date(2026, 10, 30, 21, 59, 50, 0);
    const tarde = new Date(2026, 10, 30, 22, 1, 30, 0);
    const rotinas = { ativo: true, horas: { '1': '22:00' } };
    assert.equal(chaveRotinaDesligamento(rotinas, cedo), '');
    assert.equal(chaveRotinaDesligamento(rotinas, tarde), '');
  });

  it('não desliga em dia sem horário marcado', () => {
    // domingo
    const dom = new Date(2026, 10, 29, 22, 0, 30, 0);
    assert.equal(
      chaveRotinaDesligamento({ ativo: true, horas: { '1': '22:00' } }, dom),
      ''
    );
  });
});

describe('normalizarRotinasDesligamento', () => {
  it('exige ativo true e ao menos um horário válido', () => {
    assert.deepEqual(normalizarRotinasDesligamento({ ativo: true, horas: {} }), {
      ativo: false,
      horas: {},
    });
    assert.deepEqual(
      normalizarRotinasDesligamento({ ativo: true, horas: { '1': '22:00' } }),
      { ativo: true, horas: { '1': '22:00' } }
    );
  });
});
