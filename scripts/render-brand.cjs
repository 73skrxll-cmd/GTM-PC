// Optional source asset export. Run with Node 24 and Inkscape 1.x on PATH.
// Each frame uses the SVG directly so the Windows shell can pick its own size.
const fs = require('node:fs');
const {execFileSync} = require('node:child_process');
const path = require('node:path');
const assets = path.resolve(__dirname, '../assets');

function render(size) {
  return execFileSync('inkscape', [
    path.join(assets, 'brand.svg'), '--export-type=png', '--export-filename=-',
    '--export-width=' + size
  ]);
}

const sizes = [16, 20, 24, 32, 40, 48, 64, 96, 128, 256];
const header = Buffer.alloc(6 + 16 * sizes.length);
header.writeUInt16LE(1, 2);
header.writeUInt16LE(sizes.length, 4);
let offset = header.length;
const icons = sizes.map((size, index) => {
  const bytes = render(size);
  const entry = 6 + index * 16;
  // ICO encodes 256 as zero for the width and height bytes.
  header[entry] = header[entry + 1] = size % 256;
  header.writeUInt16LE(1, entry + 4);
  header.writeUInt16LE(32, entry + 6);
  header.writeUInt32LE(bytes.length, entry + 8);
  header.writeUInt32LE(offset, entry + 12);
  offset += bytes.length;
  return bytes;
});

fs.writeFileSync(path.join(assets, 'brand.png'), render(512));
fs.writeFileSync(path.join(assets, 'brand.ico'), Buffer.concat([header, ...icons]));
