// Generates a valid 32x32 32-bit BGRA Windows .ico file (governance.ico) with zero external dependencies.
const fs = require('node:fs');
const path = require('node:path');

const SIZE = 32;
const header = Buffer.alloc(6);
header.writeUInt16LE(0, 0); // Reserved
header.writeUInt16LE(1, 2); // Type: 1 = ICO
header.writeUInt16LE(1, 4); // Count: 1 image

const pixelBytes = SIZE * SIZE * 4;
const maskRowBytes = Math.ceil(SIZE / 32) * 4;
const maskBytes = maskRowBytes * SIZE;
const dibHeaderSize = 40;
const imageSize = dibHeaderSize + pixelBytes + maskBytes;

const entry = Buffer.alloc(16);
entry.writeUInt8(SIZE, 0); // Width
entry.writeUInt8(SIZE, 1); // Height
entry.writeUInt8(0, 2); // ColorCount
entry.writeUInt8(0, 3); // Reserved
entry.writeUInt16LE(1, 4); // Planes
entry.writeUInt16LE(32, 6); // BitCount
entry.writeUInt32LE(imageSize, 8); // BytesInRes
entry.writeUInt32LE(22, 12); // ImageOffset

const dib = Buffer.alloc(dibHeaderSize);
dib.writeUInt32LE(dibHeaderSize, 0);
dib.writeInt32LE(SIZE, 4);
dib.writeInt32LE(SIZE * 2, 8); // Height * 2 (XOR + AND)
dib.writeUInt16LE(1, 12);
dib.writeUInt16LE(32, 14);
dib.writeUInt32LE(0, 16); // BI_RGB
dib.writeUInt32LE(pixelBytes, 20);

const pixels = Buffer.alloc(pixelBytes);
for (let y = 0; y < SIZE; y += 1) {
  for (let x = 0; x < SIZE; x += 1) {
    // BMP rows are bottom-up
    const row = SIZE - 1 - y;
    const idx = (row * SIZE + x) * 4;
    const dx = x - 15.5;
    const dy = y - 15.5;
    const dist = Math.sqrt(dx * dx + dy * dy);

    let b = 0, g = 0, r = 0, a = 0;
    if (dist <= 14.2) {
      // Governance Navy (#0F4C81) badge
      r = 15; g = 76; b = 129; a = 255;
      // Subtle outer ring (#1E6FB8)
      if (dist >= 12.2) {
        r = 30; g = 111; b = 184;
      }
      // White stylized 'G' / shield core
      const inRing = dist >= 5.5 && dist <= 8.5;
      const isCutout = x > 16 && y >= 11 && y <= 15;
      const isBar = y >= 15 && y <= 17 && x >= 15 && x <= 23;
      if ((inRing && !isCutout) || isBar) {
        r = 255; g = 255; b = 255;
      }
    }
    pixels[idx] = b;
    pixels[idx + 1] = g;
    pixels[idx + 2] = r;
    pixels[idx + 3] = a;
  }
}

const mask = Buffer.alloc(maskBytes, 0);
const outPath = path.join(__dirname, 'governance.ico');
fs.writeFileSync(outPath, Buffer.concat([header, entry, dib, pixels, mask]));
console.log(`Generated ${outPath} (${header.length + entry.length + imageSize} bytes)`);
