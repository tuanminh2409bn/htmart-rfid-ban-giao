// ISO QR Code Model 2, version 3-L. This profile fits HTMART: + a 43-character pairing code in one block.
const size = 29;
const dataCodewords = 55;
const errorCodewords = 15;

function multiply(left: number, right: number) {
  let product = 0;
  while (right) {
    if (right & 1) product ^= left;
    right >>>= 1;
    left = (left << 1) ^ ((left & 0x80) ? 0x11d : 0);
  }
  return product;
}

function reedSolomon(data: number[]) {
  const divisor = Array<number>(errorCodewords).fill(0);
  divisor[errorCodewords - 1] = 1;
  let root = 1;
  for (let i = 0; i < errorCodewords; i++) {
    for (let j = 0; j < errorCodewords; j++) {
      divisor[j] = multiply(divisor[j], root) ^ (divisor[j + 1] ?? 0);
    }
    root = multiply(root, 2);
  }
  const remainder = Array<number>(errorCodewords).fill(0);
  for (const value of data) {
    const factor = remainder.shift()! ^ value;
    remainder.push(0);
    for (let i = 0; i < errorCodewords; i++) remainder[i] ^= multiply(divisor[i], factor);
  }
  return remainder;
}

function codewords(text: string) {
  const bits: number[] = [];
  function append(value: number, length: number) {
    for (let i = length - 1; i >= 0; i--) bits.push((value >>> i) & 1);
  }
  append(4, 4); // Byte mode
  append(text.length, 8);
  for (const character of text) append(character.charCodeAt(0), 8);
  append(0, 4);
  const data: number[] = [];
  for (let i = 0; i < bits.length; i += 8) {
    data.push(bits.slice(i, i + 8).reduce((value, digit) => (value << 1) | digit, 0));
  }
  for (let pad = 0xec; data.length < dataCodewords; pad ^= 0xec ^ 0x11) data.push(pad);
  return [...data, ...reedSolomon(data)];
}

export function pairingQrPath(code: string, purpose: 'device' | 'receipt' = 'device') {
  if (!/^[A-Za-z0-9_-]{43}$/.test(code)) throw new Error('Mã ghép thiết bị không hợp lệ.');
  const grid = Array.from({ length: size }, () => Array<boolean | undefined>(size));
  const set = (x: number, y: number, dark: boolean) => { grid[y][x] = dark; };

  for (const [cx, cy] of [[3, 3], [size - 4, 3], [3, size - 4]]) {
    for (let y = -4; y <= 4; y++) for (let x = -4; x <= 4; x++) {
      if (cx + x < 0 || cx + x >= size || cy + y < 0 || cy + y >= size) continue;
      const radius = Math.max(Math.abs(x), Math.abs(y));
      set(cx + x, cy + y, radius !== 2 && radius !== 4);
    }
  }
  for (let i = 8; i < size - 8; i++) {
    set(6, i, i % 2 === 0);
    set(i, 6, i % 2 === 0);
  }
  for (let y = -2; y <= 2; y++) for (let x = -2; x <= 2; x++) {
    set(22 + x, 22 + y, Math.max(Math.abs(x), Math.abs(y)) !== 1);
  }

  // Format information for error correction L and mask 0.
  const format = 0x77c4;
  const flag = (i: number) => !!((format >>> i) & 1);
  for (let i = 0; i <= 5; i++) set(8, i, flag(i));
  set(8, 7, flag(6));
  set(8, 8, flag(7));
  set(7, 8, flag(8));
  for (let i = 9; i < 15; i++) set(14 - i, 8, flag(i));
  for (let i = 0; i < 8; i++) set(size - 1 - i, 8, flag(i));
  for (let i = 8; i < 15; i++) set(8, size - 15 + i, flag(i));
  set(8, size - 8, true);

  const words = codewords(`${purpose === 'receipt' ? 'HTWORK' : 'HTMART'}:${code}`);
  let bit = 0;
  for (let right = size - 1; right > 0; right -= 2) {
    if (right === 6) right--;
    const upwards = ((right + 1) & 2) === 0;
    for (let row = 0; row < size; row++) {
      const y = upwards ? size - 1 - row : row;
      for (const x of [right, right - 1]) {
        if (grid[y][x] !== undefined) continue;
        const dark = !!(((words[bit >>> 3] ?? 0) >>> (7 - (bit & 7))) & 1);
        set(x, y, dark !== ((x + y) % 2 === 0));
        bit++;
      }
    }
  }

  // The view box includes the required four-module quiet zone.
  return grid.flatMap((row, y) => row.map((dark, x) => dark ? `M${x + 4} ${y + 4}h1v1h-1z` : '')).join('');
}
