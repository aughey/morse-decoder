// Export from this checkout or Cargo's Git checkout without modifying it.
import { cp, mkdir, readFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { resolve } from 'node:path';
export async function exportWeb(destination) {
  const root = new URL('../', import.meta.url);
  const manifest = JSON.parse(await readFile(new URL('vendor/cw-engine/models/deepcw-manifest.json', root), 'utf8'));
  for (const file of manifest.files) {
    const bytes = await readFile(new URL('vendor/cw-engine/' + file.file, root));
    if (bytes.length !== file.bytes || createHash('sha256').update(bytes).digest('hex') !== file.sha256)
      throw new Error('DeepCW integrity check failed: ' + file.file);
  }
  await mkdir(destination, { recursive: true });
  await cp(new URL('vendor/cw-engine/', root), destination, { recursive: true });
  for (const file of ['cw-worker.js', 'mic-worklet.js', 'audio-core.js'])
    await cp(new URL('web/' + file, root), resolve(destination, file));
}
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  if (!process.argv[2]) throw new Error('Usage: node scripts/export-web.mjs <destination>');
  await exportWeb(resolve(process.argv[2]));
}
