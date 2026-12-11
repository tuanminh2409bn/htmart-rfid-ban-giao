const tvLengths = new Map([
  [1, 2], [2, 8], [3, 8], [4, 8], [5, 8], [6, 1], [7, 2], [8, 2], [9, 4],
  [10, 2], [11, 2], [12, 2], [13, 12], [14, 2], [15, 2], [16, 4], [17, 2],
]);
const tagReportData = 240;
const epcData = 241;
const tagFields = new Set([1, 6, 8, 9, 13, epcData]);

export class LoiBaoCaoLlrp extends Error {}

export function* docThamSo(data, allowTv = false) {
  let offset = 0;
  while (offset < data.length) {
    if (data[offset] & 0x80) {
      const type = data[offset] & 0x7f;
      const size = tvLengths.get(type);
      if (!allowTv || size === undefined || offset + 1 + size > data.length) {
        throw new LoiBaoCaoLlrp(`Tham số TV LLRP không hợp lệ hoặc chưa hỗ trợ (${type}).`);
      }
      yield [type, data.subarray(offset + 1, offset + 1 + size)];
      offset += 1 + size;
      continue;
    }

    if (offset + 4 > data.length) throw new LoiBaoCaoLlrp('Thiếu phần đầu tham số TLV LLRP.');
    const type = data.readUInt16BE(offset);
    const size = data.readUInt16BE(offset + 2);
    if (type < 128 || type > 1023 || size < 4 || offset + size > data.length) {
      throw new LoiBaoCaoLlrp(`Tham số TLV LLRP không hợp lệ (${type}).`);
    }
    yield [type, data.subarray(offset + 4, offset + size)];
    offset += size;
  }
}

function docEpcData(data) {
  if (data.length < 2) throw new LoiBaoCaoLlrp('Thiếu độ dài EPCData.');
  const bits = data.readUInt16BE();
  if (!bits || bits % 8 !== 0 || data.length !== 2 + bits / 8) {
    throw new LoiBaoCaoLlrp('EPCData cần EPC có độ dài theo byte và khớp số bit khai báo.');
  }
  return data.subarray(2);
}

function docThe(data) {
  const fields = new Map();
  for (const [type, value] of docThamSo(data, true)) {
    if (!tagFields.has(type)) continue;
    if (fields.has(type)) throw new LoiBaoCaoLlrp(`Trùng tham số TagReportData (${type}).`);
    fields.set(type, value);
  }
  const epc96 = fields.get(13);
  const variableEpc = fields.get(epcData);
  if (Boolean(epc96) === Boolean(variableEpc)) throw new LoiBaoCaoLlrp('TagReportData cần đúng một EPC.');
  const roSpecId = fields.get(9)?.readUInt32BE();
  if (!roSpecId) throw new LoiBaoCaoLlrp('TagReportData thiếu ROSpecID hợp lệ.');

  return {
    runId: String(roSpecId),
    epc: (epc96 ?? docEpcData(variableEpc)).toString('hex').toUpperCase(),
    antenna: fields.get(1)?.readUInt16BE(),
    rssi: fields.get(6)?.readInt8(),
    readCount: fields.get(8)?.readUInt16BE(),
  };
}

export function docBaoCaoFx9600(hex) {
  if (typeof hex !== 'string' || hex.length % 2 || /[^0-9a-f]/i.test(hex)) {
    throw new LoiBaoCaoLlrp('RO_ACCESS_REPORT cần thân gói dạng hex.');
  }
  const observations = [];
  for (const [type, data] of docThamSo(Buffer.from(hex, 'hex'))) {
    if (type === tagReportData) observations.push(docThe(data));
  }
  return observations;
}
