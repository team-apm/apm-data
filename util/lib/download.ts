import { createWriteStream, ensureDir } from 'fs-extra';
import { dirname } from 'path';
import { Readable } from 'stream';
import { pipeline } from 'stream/promises';

export default async function download(url: string, archivePath: string) {
  const res = await fetch(url);
  if (!res.ok || !res.body) {
    throw new Error(`Failed to download ${url}: HTTP ${res.status}`);
  }
  await ensureDir(dirname(archivePath));
  await pipeline(Readable.fromWeb(res.body), createWriteStream(archivePath));
}
