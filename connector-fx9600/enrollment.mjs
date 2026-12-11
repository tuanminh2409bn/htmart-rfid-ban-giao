import { once } from 'node:events';
import { isIP } from 'node:net';
import { connect } from 'node:tls';
import { coMangUsbFx9600, docMacFx9600, fx9600UsbHost, ketNoiFx9600, kiemModelFx9600, thamSoMangFx9600, trangThaiDauDoc } from '../poc/fx9600-llrp.mjs';
import { enrollmentOrigin, hoanTatGhep, hoiTaiBan, xacNhanTaiBan } from '../poc/site-device-setup.mjs';
import { timFx9600Ethernet } from './discovery.mjs';

async function docChungChi(network) {
  // This connection only shows the public certificate for a physically verified setup.
  // A separate connection below performs LLRP with TLS validation and the approved leaf.
  const socket = connect({ ...network, minVersion: 'TLSv1.2', rejectUnauthorized: false });
  socket.setTimeout(5000, () => socket.destroy(Error('FX9600 không phản hồi TLS.')));
  try {
    await once(socket, 'secureConnect');
    const cert = socket.getPeerX509Certificate();
    if (!cert?.fingerprint256) throw Error('FX9600 chưa cung cấp chứng chỉ.');
    return cert;
  } finally { socket.destroy(); }
}

async function docFx9600(reader) {
  const network = thamSoMangFx9600(reader);
  const cert = await docChungChi(network);
  const servername = cert.subject.match(/^CN=([a-z0-9][a-z0-9.-]{0,252})$/im)?.[1];
  if (!servername) throw Error('Chứng chỉ FX9600 thiếu tên đầu đọc hợp lệ.');
  const pem = cert.toString();
  const fingerprint = cert.fingerprint256.replaceAll(':', '').toLowerCase();
  const connection = await ketNoiFx9600({ ...network, ca: pem, servername, fingerprint });
  let macAddress;
  try {
    await kiemModelFx9600(connection);
    macAddress = await docMacFx9600(connection);
    if (!(await trangThaiDauDoc(connection, macAddress)).connected) throw Error('FX9600 báo chưa gắn anten RF 1.');
  } finally { connection.socket.destroy(); }
  return { reader: { ...reader, servername, macAddress, fingerprint }, pem, fingerprint256: cert.fingerprint256 };
}

const ethernet = host => ({ transport: 'ethernet', host, port: 5085 });
const hienMac = mac => mac.toUpperCase().match(/../g).join(':');

export async function chonFx9600TaiBan({ usbReady = coMangUsbFx9600, tim = timFx9600Ethernet,
  thu = docFx9600, hoi = hoiTaiBan, bao = console.log } = {}) {
  const usb = { transport: 'usb', host: fx9600UsbHost, port: 5085 };
  while (true) {
    if (usbReady()) {
      const usbAddress = `${usb.host}:${usb.port}`;
      bao(`Đã nhận USB Client. Đang kiểm tra LLRP TLS tại ${usbAddress}…`);
      try { return await thu(usb); }
      catch (error) {
        if (error.code === 'ECONNREFUSED') {
          bao(`USB Client đã kết nối nhưng đầu đọc tại ${usbAddress} từ chối LLRP TLS.`);
          bao('Trong trang quản trị FX9600, kiểm tra LLRP đang chạy ở chế độ Server, bật Secure Mode và dùng cổng 5085.');
        } else {
          bao(`Chưa xác minh được FX9600 qua USB Client. ${error.message}`);
        }
      }
    }
    bao('Đang tìm FX9600 qua Ethernet…');
    const hosts = await tim();
    const results = await Promise.allSettled(hosts.map(host => thu(ethernet(host))));
    const readers = results.filter(result => result.status === 'fulfilled').map(result => result.value)
      .sort((first, second) => first.reader.macAddress.localeCompare(second.reader.macAddress));
    if (readers.length === 1) return readers[0];
    if (readers.length > 1) {
      const list = readers.map(({ reader }, index) => `${index + 1}. FX9600 · MAC ${hienMac(reader.macAddress)}`).join('\n');
      while (true) {
        const answer = await hoi(`${list}\nChọn số của FX9600 khớp với nhãn trên máy, hoặc gõ Q để dừng.`);
        if (answer.toLowerCase() === 'q') throw Error('Đã dừng ghép FX9600.');
        if (/^[1-9]$/.test(answer) && readers[Number(answer) - 1]) return readers[Number(answer) - 1];
      }
    }
    if (hosts.length) {
      bao('Đã thấy đầu đọc trên mạng. Kiểm tra đầu đọc đã bật LLRP bảo mật và đã gắn anten RF 1.');
      if (hosts.length === 1) bao(results[0].reason.message);
    }
    const answer = (await hoi('Chưa kết nối được FX9600. Kiểm tra nguồn và dây ở cổng USB Client hoặc Ethernet. Nhấn Enter để tìm lại, gõ Q để dừng, hoặc M nếu đã có địa chỉ Ethernet.')).toLowerCase();
    if (answer === 'q') throw Error('Đã dừng ghép FX9600.');
    if (answer !== 'm') continue;
    const host = await hoi('Nhập IP hoặc tên đầu đọc FX9600 qua Ethernet, hoặc nhấn Enter để quay lại.');
    if (!host) continue;
    if (!isIP(host) && !/^[a-z0-9][a-z0-9.-]{0,252}$/i.test(host)) {
      bao('Địa chỉ Ethernet của FX9600 không hợp lệ.');
      continue;
    }
    try { return await thu(ethernet(host)); }
    catch (error) { bao(error.message); }
  }
}

export async function ghepFx9600TaiBan(home, setup) {
  const { reader, pem, fingerprint256 } = await chonFx9600TaiBan();
  await xacNhanTaiBan(`Tìm thấy FX9600 qua ${reader.transport === 'usb' ? 'USB' : 'Ethernet'} cho kho ${setup.warehouseId}. Đối chiếu MAC ${hienMac(reader.macAddress)} với nhãn trên máy. Chỉ xác nhận khi nối trực tiếp hoặc đã đối chiếu vân tay chứng chỉ ${fingerprint256} với nguồn tin cậy.`);
  const assigned = await hoanTatGhep(home, setup, { hardwareId: reader.macAddress, model: 'FX9600', fingerprint: reader.fingerprint });
  return { pem, config: { origin: enrollmentOrigin, tenantId: assigned.customerId, warehouseId: assigned.warehouseId,
    reader } };
}
