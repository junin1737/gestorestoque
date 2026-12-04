/*
 * Relógio da máquina onde o Gestor roda, para as telas.
 * O servidor manda junto com a página a hora de parede e o fuso do Windows dele (window.__RELOGIO_SERVIDOR__).
 * Assim o celular pelo túnel, noutro fuso ou com outro relógio, mostra a mesma hora da loja.
 * Sem esse dado (página aberta direto no computador do Gestor), usa o relógio do próprio computador.
 */
(function (global) {
  const srv = global.__RELOGIO_SERVIDOR__;
  const temServidor = !!(srv && Number.isFinite(Number(srv.parede)) && Number.isFinite(Number(srv.fuso)));
  // Diferença entre a hora de parede da máquina do Gestor e o relógio deste aparelho, medida ao abrir a página.
  const delta = temServidor ? Number(srv.parede) - Date.now() : 0;
  const fusoServidor = temServidor ? Number(srv.fuso) : null;

  function partes(instante) {
    // Agora: relógio da máquina do Gestor. Instante vindo do servidor: lido no fuso do Windows dele.
    let data;
    if (instante == null || instante === '') {
      if (!temServidor) data = new Date();
      else {
        const d = new Date(Date.now() + delta);
        return {
          y: d.getUTCFullYear(), m: d.getUTCMonth() + 1, d: d.getUTCDate(),
          h: d.getUTCHours(), min: d.getUTCMinutes(), s: d.getUTCSeconds(), diaSemana: d.getUTCDay(),
        };
      }
    } else data = instante instanceof Date ? instante : new Date(instante);
    if (temServidor) {
      const d = new Date(data.getTime() - fusoServidor * 60000);
      return {
        y: d.getUTCFullYear(), m: d.getUTCMonth() + 1, d: d.getUTCDate(),
        h: d.getUTCHours(), min: d.getUTCMinutes(), s: d.getUTCSeconds(), diaSemana: d.getUTCDay(),
      };
    }
    return {
      y: data.getFullYear(), m: data.getMonth() + 1, d: data.getDate(),
      h: data.getHours(), min: data.getMinutes(), s: data.getSeconds(), diaSemana: data.getDay(),
    };
  }

  function pad(n) {
    return String(n).padStart(2, '0');
  }

  function hoje() {
    const p = partes();
    return `${p.y}-${pad(p.m)}-${pad(p.d)}`;
  }

  function somarDias(iso, dias) {
    const [y, m, d] = String(iso || '').split('-').map(Number);
    const dt = new Date(Date.UTC(y, (m || 1) - 1, d || 1));
    dt.setUTCDate(dt.getUTCDate() + Number(dias || 0));
    return dt.toISOString().slice(0, 10);
  }

  function dePartes(p, comSegundos) {
    const data = `${pad(p.d)}/${pad(p.m)}/${p.y}`;
    const hora = comSegundos ? `${pad(p.h)}:${pad(p.min)}:${pad(p.s)}` : `${pad(p.h)}:${pad(p.min)}`;
    return `${data} ${hora}`;
  }

  function texto(instante) {
    return dePartes(partes(instante), false);
  }

  function textoCompleto(instante) {
    return dePartes(partes(instante), true);
  }

  function data(instante) {
    const p = partes(instante);
    return `${pad(p.d)}/${pad(p.m)}/${p.y}`;
  }

  global.GestorHora = { fuso: 'maquina', partes, hoje, somarDias, texto, textoCompleto, data };
})(window);
