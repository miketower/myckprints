import { mkdir, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

const mib = 1024 * 1024;
export const artworkRequestLimit = 25 * mib;

export function printSideKeys(printSides) {
  return printSides === 'ambos' ? ['frente', 'reverso'] : [printSides];
}

const pngHeader = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
const formats = {
  'image/png': { ext: 'png', matches: (data) => data.length >= 33 && data.subarray(0, 8).equals(pngHeader) && data.toString('ascii', 12, 16) === 'IHDR' },
  'image/jpeg': { ext: 'jpg', matches: (data) => data.length >= 4 && data[0] === 255 && data[1] === 216 && data[2] === 255 },
  'image/webp': { ext: 'webp', matches: (data) => data.length >= 16 && data.toString('ascii', 0, 4) === 'RIFF' && data.toString('ascii', 8, 12) === 'WEBP' },
};

async function readImage(file, max, preview = false) {
  if (!(file instanceof File) || file.size === 0 || file.size > max ||
      !Object.hasOwn(formats, file.type) || (preview && file.type !== 'image/png')) return null;
  const data = Buffer.from(await file.arrayBuffer());
  const { ext, matches } = formats[file.type];
  if (!matches(data) || (preview && (data.readUInt32BE(16) !== 600 || data.readUInt32BE(20) !== 600))) return null;
  return { ext, data, mime: file.type };
}

export async function readArtwork(form, printSides, prefix = '') {
  const designs = [];
  for (const side of printSideKeys(printSides)) {
    const key = prefix + side;
    const originals = form.getAll(`original-${key}`);
    const previews = form.getAll(`preview-${key}`);
    if (originals.length !== 1 || previews.length !== 1) return null;
    const original = await readImage(originals[0], 10 * mib);
    const preview = await readImage(previews[0], 2 * mib, true);
    if (!original || !preview) return null;
    designs.push({ side: key, original, preview });
  }
  return designs;
}

export function artworkPath(directory, id, side, kind, ext) {
  return join(directory, 'designs', id, `${side}-${kind}.${ext}`);
}

export async function saveArtwork(directory, id, designs) {
  const root = join(directory, 'designs');
  await mkdir(root, { recursive: true, mode: 0o700 });
  const orderDirectory = join(root, id);
  await mkdir(orderDirectory, { mode: 0o700 });
  try {
    const manifest = {};
    for (const { side, original, preview } of designs) {
      for (const [kind, file] of Object.entries({ original, preview })) {
        await writeFile(artworkPath(directory, id, side, kind, file.ext), file.data, { flag: 'wx', mode: 0o600 });
      }
      manifest[side] = { ext: original.ext, mime: original.mime };
    }
    return manifest;
  } catch (error) {
    await rm(orderDirectory, { recursive: true, force: true });
    throw error;
  }
}

export async function removeArtwork(directory, id) {
  await rm(join(directory, 'designs', id), { recursive: true, force: true });
}
