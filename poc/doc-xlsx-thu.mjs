import assert from 'node:assert/strict';
import { inflateRawSync } from 'node:zlib';

export function docTrangTinh(buffer) {
  for (let offset = 0; offset + 30 <= buffer.length && buffer.readUInt32LE(offset) === 0x04034b50;) {
    const method = buffer.readUInt16LE(offset + 8);
    const size = buffer.readUInt32LE(offset + 18);
    const nameSize = buffer.readUInt16LE(offset + 26);
    const name = buffer.toString('utf8', offset + 30, offset + 30 + nameSize);
    const data = offset + 30 + nameSize + buffer.readUInt16LE(offset + 28);
    if (name === 'xl/worksheets/sheet1.xml') {
      const entry = buffer.subarray(data, data + size);
      return (method === 8 ? inflateRawSync(entry) : entry).toString('utf8');
    }
    offset = data + size;
  }
  assert.fail('Tệp Excel thiếu trang tính.');
}
