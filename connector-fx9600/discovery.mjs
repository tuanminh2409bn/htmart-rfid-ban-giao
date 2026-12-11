import { randomInt } from 'node:crypto';
import { createSocket } from 'node:dgram';
import { networkInterfaces } from 'node:os';

const multicast = '224.0.0.251';
const mdnsPort = 5353;
const services = ['_llrp._tcp.local', '_http._tcp.local'];
const limit = 8;

function ptrQuery(service, id) {
  const header = Buffer.alloc(12);
  header.writeUInt16BE(id);
  header.writeUInt16BE(1, 4);
  const labels = service.split('.').map(label => Buffer.concat([Buffer.from([label.length]), Buffer.from(label)]));
  return Buffer.concat([header, ...labels, Buffer.from([0, 0, 12, 0, 1])]);
}

function dnsName(packet, start) {
  const labels = [];
  let offset = start;
  let next;
  while (offset < packet.length) {
    const size = packet[offset];
    if (size === 0) return { name: labels.join('.').toLowerCase(), next: next ?? offset + 1 };
    if (size >= 0xc0 && offset + 1 < packet.length) {
      const target = packet.readUInt16BE(offset) & 0x3fff;
      if (target < 12 || target >= offset) break;
      next ??= offset + 2;
      offset = target;
      continue;
    }
    if (size > 63 || offset + size >= packet.length || labels.length >= 127) break;
    labels.push(packet.toString('utf8', offset + 1, offset + size + 1));
    offset += size + 1;
  }
  throw Error('Tên DNS không hợp lệ.');
}

export function phanHoiFx9600(packet, id, service) {
  if (packet.length < 12 || packet.length > 8192 || packet.readUInt16BE() !== id ||
      (packet.readUInt16BE(2) & 0xfa0f) !== 0x8000) return false;
  const questions = packet.readUInt16BE(4);
  const answers = packet.readUInt16BE(6);
  if (questions > 1 || answers > 128) return false;
  try {
    let offset = questions ? dnsName(packet, 12).next + 4 : 12;
    for (let index = 0; index < answers; index++) {
      const owner = dnsName(packet, offset);
      const start = owner.next;
      const data = start + 10;
      if (data > packet.length) return false;
      offset = data + packet.readUInt16BE(start + 8);
      if (offset > packet.length) return false;
      if (owner.name !== service || packet.readUInt16BE(start) !== 12 ||
          (packet.readUInt16BE(start + 2) & 0x7fff) !== 1 || packet.readUInt32BE(start + 4) === 0) continue;
      const instance = dnsName(packet, data);
      if (instance.next === offset && instance.name.endsWith(`.${service}`) &&
          /^fx9600(?:[0-9a-f]{6})?(?: \(\d+\))?$/.test(instance.name.slice(0, -service.length - 1))) return true;
    }
  } catch { /* Ignore malformed announcements. */ }
  return false;
}

const ipNumber = ip => ip.split('.').reduce((value, octet) => (value << 8) | Number(octet), 0);

function timTrenGiaoDien({ address, netmask }) {
  const mask = ipNumber(netmask);
  const subnet = ipNumber(address) & mask;
  if (!mask || mask === -1) return [];
  const requests = services.map(service => ({ service, id: randomInt(1, 65536) }));
  return new Promise(resolve => {
    // An ephemeral source port requests unicast replies from mDNS responders.
    const socket = createSocket('udp4');
    const hosts = new Set();
    const deadline = setTimeout(finish, 2400);
    function finish() {
      clearTimeout(deadline);
      try { socket.close(); } catch { /* The interface can disappear during bind. */ }
      resolve([...hosts]);
    }
    socket.on('error', finish);
    socket.on('message', (packet, peer) => {
      if (peer.port === mdnsPort && (ipNumber(peer.address) & mask) === subnet && hosts.size < limit &&
          requests.some(({ service, id }) => phanHoiFx9600(packet, id, service))) hosts.add(peer.address);
    });
    socket.bind(0, address, () => {
      try {
        socket.setMulticastInterface(address);
        socket.setMulticastTTL(255);
        for (const { service, id } of requests) socket.send(ptrQuery(service, id), mdnsPort, multicast);
      } catch { finish(); }
    });
  });
}

export async function timFx9600Ethernet() {
  const local = Object.values(networkInterfaces()).flat().filter(entry => entry?.family === 'IPv4' && !entry.internal);
  return [...new Set((await Promise.all(local.map(timTrenGiaoDien))).flat())].slice(0, limit);
}
