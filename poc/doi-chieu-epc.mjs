import { readFileSync } from 'node:fs';

export function chuanHoaEpc(epc) {
  if (typeof epc !== 'string' || !epc.length || /[^0-9a-f]/i.test(epc)) {
    throw new Error('Cần một EPC dạng hex trên mỗi dòng.');
  }
  return epc.toUpperCase();
}

export function doiChieu(mau, luotDoc) {
  const duKien = new Set(mau.map(chuanHoaEpc));
  if (!duKien.size || duKien.size !== mau.length) {
    throw new Error('Danh sách mẫu rỗng hoặc có EPC trùng.');
  }
  return doiChieuTapEpc(duKien, new Set(luotDoc.map(chuanHoaEpc)), luotDoc.length);
}

export function doiChieuTapEpc(duKien, daDoc, soLuotDoc) {
  const thieu = [...duKien].filter(epc => !daDoc.has(epc));
  const ngoaiMau = [...daDoc].filter(epc => !duKien.has(epc));
  return {
    soLuotDoc,
    soEpcKhop: duKien.size - thieu.length,
    soLuotLap: soLuotDoc - daDoc.size,
    thieu,
    ngoaiMau,
  };
}

function docDanhSach(path) {
  return readFileSync(path, 'utf8').split(/\r?\n/).map(line => line.trim()).filter(Boolean);
}

if (import.meta.main) {
  try {
    const paths = process.argv.slice(2);
    if (paths.length !== 2) throw new Error('Cách dùng: node poc/doi-chieu-epc.mjs mau.txt luot-doc.txt');
    const kq = doiChieu(docDanhSach(paths[0]), docDanhSach(paths[1]));
    console.log(JSON.stringify(kq, null, 2));
    if (kq.thieu.length || kq.ngoaiMau.length) process.exitCode = 1;
  } catch (error) {
    console.error(error.message);
    process.exitCode = 2;
  }
}
