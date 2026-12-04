'use strict';

const os = require('os');
const { spawnSync } = require('child_process');

function placaVirtual(nome) {
  return /vethernet|hyper-v|virtual|vmware|vbox|bluetooth|teredo|isatap|wsl|loopback|pseudo|tunnel|wan miniport|default switch|npcap|virtualbox/i.test(String(nome || ''));
}

function ipv4Util(address) {
  return typeof address === 'string'
    && /^\d{1,3}(\.\d{1,3}){3}$/.test(address)
    && !address.startsWith('127.')
    && address !== '0.0.0.0';
}

/** IPv4 da máquina. Uma placa vazia no Windows Server não derruba as outras. A placa física vem primeiro. */
function listarIpv4() {
  let nets = {};
  try { nets = os.networkInterfaces() || {}; } catch { nets = {}; }
  const reais = [];
  const virtuais = [];
  for (const name of Object.keys(nets)) {
    for (const net of nets[name] || []) {
      try {
        if (!net || net.internal) continue;
        if (net.family !== 'IPv4' && net.family !== 4) continue;
        if (!ipv4Util(net.address)) continue;
        const item = { interface: name, address: net.address, apipa: net.address.startsWith('169.254.') };
        (placaVirtual(name) ? virtuais : reais).push(item);
      } catch { /* placa ilegível */ }
    }
  }
  const ordem = (a, b) => Number(a.apipa) - Number(b.apipa);
  return [...reais.sort(ordem), ...virtuais.sort(ordem)];
}

function netsh(linha) {
  const exe = `${process.env.SystemRoot || 'C:\\Windows'}\\System32\\netsh.exe`;
  try {
    return spawnSync(exe, linha, { windowsHide: true, timeout: 8000 });
  } catch {
    return null;
  }
}

/**
 * Windows Server pede de novo a autorização dos outros computadores quando a regra
 * some ou aponta para o executável antigo. Atualiza a regra antes de abrir a porta.
 */
function garantirFirewall(port) {
  if (process.platform !== 'win32') return;
  const porta = Number(port);
  if (!porta) return;
  const exe = process.execPath;
  const programa = ['advfirewall', 'firewall', 'set', 'rule', 'name=Gestor Estoque Online programa', 'new', `program=${exe}`, 'dir=in', 'action=allow', 'enable=yes', 'profile=any'];
  const criadoPrograma = netsh(programa);
  if (!criadoPrograma || criadoPrograma.status !== 0) {
    netsh(['advfirewall', 'firewall', 'add', 'rule', 'name=Gestor Estoque Online programa', 'dir=in', 'action=allow', `program=${exe}`, 'enable=yes', 'profile=any']);
  }
  const portaRegra = ['advfirewall', 'firewall', 'set', 'rule', 'name=Gestor Estoque Online', 'new', 'protocol=TCP', `localport=${porta}`, 'dir=in', 'action=allow', 'enable=yes', 'profile=any'];
  const criadaPorta = netsh(portaRegra);
  if (!criadaPorta || criadaPorta.status !== 0) {
    netsh(['advfirewall', 'firewall', 'add', 'rule', 'name=Gestor Estoque Online', 'dir=in', 'action=allow', 'protocol=TCP', `localport=${porta}`, 'enable=yes', 'profile=any']);
  }
}

module.exports = { listarIpv4, garantirFirewall };
