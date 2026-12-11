import { crc32, deflateRawSync } from 'node:zlib';
import { LoiNhapKho } from './nhap-kho.mjs';

const spreadsheetXml = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main';
const packageRels = 'http://schemas.openxmlformats.org/package/2006/relationships';
const officeRels = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const spreadsheetMime = 'application/vnd.openxmlformats-officedocument.spreadsheetml';
export const xlsxMime = `${spreadsheetMime}.sheet`;

// ZIP local file headers, central directory and end record (PKWARE APPNOTE 4.3).
function dongGoiZip(files) {
  const contents = [];
  const directory = [];
  let offset = 0;
  for (const [path, source] of files) {
    const filename = Buffer.from(path);
    const data = Buffer.from(source);
    const compressed = deflateRawSync(data);
    const header = Buffer.alloc(30);
    header.writeUInt32LE(0x04034b50, 0);
    header.writeUInt16LE(20, 4); // ZIP version required by Deflate.
    header.writeUInt16LE(8, 8); // Compression method.
    header.writeUInt16LE(33, 12); // DOS date 1980-01-01 for reproducible exports.
    header.writeUInt32LE(crc32(data), 14);
    header.writeUInt32LE(compressed.length, 18);
    header.writeUInt32LE(data.length, 22);
    header.writeUInt16LE(filename.length, 26);

    const centralHeader = Buffer.alloc(46);
    centralHeader.writeUInt32LE(0x02014b50, 0);
    centralHeader.writeUInt16LE(20, 4);
    header.copy(centralHeader, 6, 4);
    centralHeader.writeUInt32LE(offset, 42);
    directory.push(centralHeader, filename);
    contents.push(header, filename, compressed);
    offset += header.length + filename.length + compressed.length;
  }
  const centralDirectory = Buffer.concat(directory);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(files.length, 8);
  end.writeUInt16LE(files.length, 10);
  end.writeUInt32LE(centralDirectory.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...contents, centralDirectory, end]);
}

function vanBanXml(value) {
  return value.replace(/_(?=x[0-9a-f]{4}_)/gi, '_x005F_')
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\uD800-\uDFFF\uFFFE\uFFFF]/gu, '\uFFFD')
    .replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');
}

function dongXml(values, index) {
  const row = index + 1;
  const cells = values.map((value, column) => {
    const ref = String.fromCharCode(65 + column) + row;
    if (value === null) return '';
    if (typeof value === 'number') return `<c r="${ref}"><v>${value}</v></c>`;
    // Inline strings keep leading zeros and prevent spreadsheet formula evaluation.
    return `<c r="${ref}" t="inlineStr"><is><t xml:space="preserve">${vanBanXml(value)}</t></is></c>`;
  });
  return `<row r="${row}">${cells.join('')}</row>`;
}

export function xuatXlsxLichSuQuet({ warehouseId, sessionId, deviceId, rows }) {
  if (rows.length >= 1_048_576) throw new LoiNhapKho('REPORT_TOO_MANY_ROWS', 422);
  const header = ['Kho quét', 'Mã phiên', 'Thiết bị', 'EPC', 'Mã cá thể', 'SKU', 'Tên sản phẩm', 'Đối chiếu', 'Số lượt đọc'];
  const columns = [14, 24, 20, 34, 22, 16, 36, 23, 14].map((width, index) =>
    `<col min="${index + 1}" max="${index + 1}" width="${width}" customWidth="1"/>`).join('');
  const records = rows.map(({ epc, itemId, sku, productName, status, readCount }) => [
    warehouseId, sessionId, deviceId, epc, itemId, sku, productName,
    status === 'matched' ? 'Khớp danh sách' : 'Ngoài danh sách', readCount,
  ]);
  return dongGoiZip([
    ['[Content_Types].xml', `<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
      <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
      <Default Extension="xml" ContentType="application/xml"/>
      <Override PartName="/xl/workbook.xml" ContentType="${spreadsheetMime}.sheet.main+xml"/>
      <Override PartName="/xl/worksheets/sheet1.xml" ContentType="${spreadsheetMime}.worksheet+xml"/>
    </Types>`],
    ['_rels/.rels', `<Relationships xmlns="${packageRels}"><Relationship Id="rId1" Type="${officeRels}/officeDocument" Target="xl/workbook.xml"/></Relationships>`],
    ['xl/workbook.xml', `<workbook xmlns="${spreadsheetXml}" xmlns:r="${officeRels}"><bookViews><workbookView/></bookViews>
      <sheets><sheet name="Danh sách tem" sheetId="1" r:id="rId1"/></sheets></workbook>`],
    ['xl/_rels/workbook.xml.rels', `<Relationships xmlns="${packageRels}"><Relationship Id="rId1" Type="${officeRels}/worksheet" Target="worksheets/sheet1.xml"/></Relationships>`],
    ['xl/worksheets/sheet1.xml', `<worksheet xmlns="${spreadsheetXml}">
      <sheetViews><sheetView workbookViewId="0"><pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/></sheetView></sheetViews>
      <cols>${columns}</cols><sheetData>${[header, ...records].map(dongXml).join('')}</sheetData>
      <autoFilter ref="A1:I${records.length + 1}"/></worksheet>`],
  ]);
}
