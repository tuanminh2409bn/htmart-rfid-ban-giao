import { createSocket } from 'node:dgram';
import { networkInterfaces } from 'node:os';

const discoveryPort = 4201;
const discoveryRequest = Buffer.from('2e2c3a010000', 'hex');

export function serialTrongPhanHoiZebra(packet, serial) {
  if (!/^[A-Z0-9]{1,64}$/.test(serial ?? '') || packet.length > 8192 || packet.subarray(0, 3).toString() !== ':,.') return false;
  return new RegExp(`(^|[^A-Za-z0-9])${serial}([^A-Za-z0-9]|$)`).test(packet.toString('latin1'));
}

function ipv4Number(ip) {
  return ip.split('.').reduce((value, octet) => (value << 8) | Number(octet), 0);
}

function discoveryOnInterface({ address, netmask }, serial) {
  const mask = ipv4Number(netmask);
  if (mask === -1 || mask === -2 || mask === 0) return [];
  const subnet = ipv4Number(address) & mask;
  const broadcast = [24, 16, 8, 0].map(bit => ((subnet | ~mask) >>> bit) & 255).join('.');
  return new Promise(resolve => {
    const socket = createSocket('udp4');
    const results = new Set();
    let finished = false;
    const deadline = setTimeout(finish, 1500);
    function finish() {
      if (finished) return;
      finished = true;
      clearTimeout(deadline);
      try { socket.close(); } catch { /* An interface can disappear during bind. */ }
      resolve([...results]);
    }
    socket.on('message', (packet, peer) => {
      const matches = serial === undefined ? packet.length >= 20 && packet.length <= 8192 && packet.subarray(0, 3).toString() === ':,.' :
        serialTrongPhanHoiZebra(packet, serial);
      if ((ipv4Number(peer.address) & mask) === subnet && matches && results.size < 8) results.add(peer.address);
    });
    socket.on('error', finish);
    socket.bind(0, address, () => {
      try {
        socket.setBroadcast(true);
        socket.send(discoveryRequest, discoveryPort, broadcast);
      } catch { finish(); }
    });
  });
}

export async function timMayInZebra(serial) {
  const local = Object.values(networkInterfaces()).flat().filter(entry => entry?.family === 'IPv4' && !entry.internal);
  return [...new Set((await Promise.all(local.map(entry => discoveryOnInterface(entry, serial)))).flat())];
}
