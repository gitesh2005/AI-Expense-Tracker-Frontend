// Spring Boot limits the entire multipart request to 5 MiB.
const MAX_RECEIPT_BYTES = 5 * 1024 * 1024 - 4096;
const MAX_EDGE = 8192;
const MAX_PIXELS = 24_000_000;
const EXTENSIONS = new Map([
  ['image/png', /\.png$/i],
  ['image/jpeg', /\.jpe?g$/i],
  ['image/webp', /\.webp$/i],
]);

function pngDimensions(bytes) {
  if (bytes.byteLength >= 24 && bytes.getUint32(0) === 0x89504e47
    && bytes.getUint32(4) === 0x0d0a1a0a && bytes.getUint32(8) === 13
    && bytes.getUint32(12) === 0x49484452) {
    return [bytes.getUint32(16), bytes.getUint32(20)];
  }
}

function jpegDimensions(bytes) {
  if (bytes.getUint16(0) !== 0xffd8) return;
  let offset = 2;
  while (offset + 3 < bytes.byteLength && bytes.getUint8(offset) === 0xff) {
    while (offset < bytes.byteLength && bytes.getUint8(offset) === 0xff) offset += 1;
    if (offset + 2 >= bytes.byteLength) return;
    const marker = bytes.getUint8(offset);
    offset += 1;
    if (marker === 0xda || marker === 0xd9) return;
    const size = bytes.getUint16(offset);
    if (size < 2 || offset + size > bytes.byteLength) return;
    if (marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker)) {
      if (size < 8) return;
      return [bytes.getUint16(offset + 5), bytes.getUint16(offset + 3)];
    }
    offset += size;
  }
}

function webpDimensions(bytes) {
  if (bytes.byteLength < 25 || bytes.getUint32(0) !== 0x52494646 || bytes.getUint32(8) !== 0x57454250) return;
  const kind = bytes.getUint32(12);
  const shortEdge = (offset) => bytes.getUint16(offset, true) & 0x3fff;
  const longEdge = (offset) => (bytes.getUint16(offset, true) | (bytes.getUint8(offset + 2) << 16)) + 1;
  if (bytes.byteLength >= 30 && kind === 0x56503858) { // VP8X
    return [longEdge(24), longEdge(27)];
  }
  if (kind === 0x5650384c && bytes.getUint8(20) === 0x2f) { // VP8L
    const dimensions = bytes.getUint32(21, true);
    return [(dimensions & 0x3fff) + 1, ((dimensions >>> 14) & 0x3fff) + 1];
  }
  if (bytes.byteLength >= 30 && kind === 0x56503820 && (bytes.getUint8(20) & 1) === 0
    && bytes.getUint8(23) === 0x9d && bytes.getUint16(24) === 0x012a) { // VP8
    return [shortEdge(26), shortEdge(28)];
  }
}

const readDimensions = new Map([
  ['image/png', pngDimensions],
  ['image/jpeg', jpegDimensions],
  ['image/webp', webpDimensions],
]);

function allowedDimensions([width, height]) {
  return width > 0 && height > 0 && width <= MAX_EDGE && height <= MAX_EDGE && width * height <= MAX_PIXELS;
}

export async function validateReceipt(file, signal) {
  if (file.size === 0) return 'The receipt is empty. Choose another image.';
  if (file.size > MAX_RECEIPT_BYTES) return 'Choose a receipt smaller than 5 MiB to leave room for the upload headers.';
  if (file.name.length > 255 || !EXTENSIONS.get(file.type)?.test(file.name)) {
    return 'Choose a PNG, JPEG (.jpg or .jpeg), or WebP file with a matching file type and extension.';
  }
  const unreadable = 'This receipt is damaged or does not match its image format. Choose another image.';
  const tooLarge = 'Choose an image with at most 8192 pixels per side and 24 million pixels total.';
  try {
    const bytes = new DataView(await file.arrayBuffer());
    if (signal.aborted) return;
    const dimensions = readDimensions.get(file.type)(bytes);
    if (!dimensions) return unreadable;
    if (!allowedDimensions(dimensions)) return tooLarge;

    const bitmap = await createImageBitmap(file);
    try {
      if (!allowedDimensions([bitmap.width, bitmap.height])) return tooLarge;
    } finally {
      bitmap.close();
    }
  } catch {
    return unreadable;
  }
}
