'use strict';

const DIAS_ROTINA = [0, 1, 2, 3, 4, 5, 6];

function horaValida(v) {
  if (!/^\d{2}:\d{2}$/.test(String(v || ''))) return '';
  const [hh, mm] = String(v).split(':').map(Number);
  if (hh > 23 || mm > 59) return '';
  return String(v);
}

/**
 * Normaliza rotinas para { ativo, horas }.
 * - ativo só permanece true se for boolean true e houver ao menos um horário válido;
 * - ignora chaves sobrando (dias/hora legados só entram se horas estiver ausente);
 * - objeto horas vazio / parcial / array / null → sem desligamento.
 */
function normalizarRotinasDesligamento(rotinas) {
  if (!rotinas || typeof rotinas !== 'object') return { ativo: false, horas: {} };
  const horas = {};
  const bruto = rotinas.horas;
  const temHoras =
    bruto != null && typeof bruto === 'object' && !Array.isArray(bruto);

  if (temHoras) {
    for (const [dia, hora] of Object.entries(bruto)) {
      const d = Number(dia);
      const h = horaValida(hora);
      if (DIAS_ROTINA.includes(d) && h) horas[String(d)] = h;
    }
  } else if (Array.isArray(rotinas.dias)) {
    const h = horaValida(rotinas.hora);
    if (h) {
      for (const dia of rotinas.dias) {
        const d = Number(dia);
        if (DIAS_ROTINA.includes(d)) horas[String(d)] = h;
      }
    }
  }

  const ativo = rotinas.ativo === true && Object.keys(horas).length > 0;
  return { ativo, horas };
}

/** Chave do dia se o horário já chegou e ainda está na janela de 90s. Vazio se não deve desligar. */
function chaveRotinaDesligamento(rotinas, agora) {
  const r = normalizarRotinasDesligamento(rotinas);
  if (!r.ativo) return '';
  const when = agora instanceof Date ? agora : new Date();
  const hora = String(r.horas[String(when.getDay())] || '');
  if (!hora) return '';
  const [hh, mm] = hora.split(':').map(Number);
  const alvo = new Date(when.getFullYear(), when.getMonth(), when.getDate(), hh, mm, 0, 0);
  const delta = when.getTime() - alvo.getTime();
  if (delta < 0 || delta >= 90 * 1000) return '';
  return `${when.getFullYear()}-${when.getMonth()}-${when.getDate()} ${hora}`;
}

module.exports = {
  chaveRotinaDesligamento,
  normalizarRotinasDesligamento,
  horaValida,
};
