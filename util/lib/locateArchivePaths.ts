import { Packages } from 'apm-schema';
import { existsSync, readdirSync } from 'fs-extra';
import { basename, dirname, join, relative, sep } from 'path';

type File = Packages['packages'][number]['files'][number];

function findEntries(root: string, name: string, isDirectory: boolean) {
  const found: string[] = [];
  for (const entry of readdirSync(root, { withFileTypes: true })) {
    const entryPath = join(root, entry.name);
    if (
      entry.name.toLowerCase() === name.toLowerCase() &&
      entry.isDirectory() === isDirectory
    )
      found.push(entryPath);
    if (entry.isDirectory())
      found.push(...findEntries(entryPath, name, isDirectory));
  }
  return found;
}

function segments(path: string) {
  return path.split('/').filter((s) => s !== '');
}

function sameSegments(a: string[], b: string[]) {
  return a.length === b.length && a.every((s, i) => s === b[i]);
}

// Only the top folder may change: renamed, dropped, or added in front.
function isTopFolderChange(oldPath: string, newPath: string) {
  const o = segments(oldPath);
  const n = segments(newPath);
  return (
    (o.length >= 1 &&
      n.length === o.length &&
      sameSegments(n.slice(1), o.slice(1))) ||
    sameSegments(n, o.slice(1)) ||
    sameSegments(n.slice(1), o)
  );
}

/**
 * Finds where each file of `files` is in the unzipped archive.
 * @param {File[]} files - The files of a package.
 * @param {string} unzippedPath - The directory the archive was extracted to.
 * @returns {Map<string, string | undefined>} The archivePath of each filename. undefined means the archive root.
 */
export default function locateArchivePaths(
  files: File[],
  unzippedPath: string,
) {
  const located = new Map<string, string | undefined>();
  const renamed = new Map<string, string | undefined>();
  const errors: string[] = [];

  for (const file of files) {
    if (file.isObsolete || file.isUninstallOnly) continue;
    const oldPath = file.archivePath ?? '';
    const name = basename(file.filename);
    if (existsSync(join(unzippedPath, oldPath, name))) {
      located.set(file.filename, file.archivePath);
      continue;
    }
    const found = findEntries(unzippedPath, name, !!file.isDirectory)
      .map((p) => relative(unzippedPath, dirname(p)).split(sep).join('/'))
      .filter((dir) => isTopFolderChange(oldPath, dir));
    if (found.length !== 1) {
      errors.push(
        `${file.filename} (${found.length === 0 ? 'not found' : `found ${found.length} times`})`,
      );
      continue;
    }
    const trailingSlash = oldPath.endsWith('/') ? '/' : '';
    const newPath = found[0] === '' ? undefined : found[0] + trailingSlash;
    if (renamed.has(oldPath) && renamed.get(oldPath) !== newPath)
      errors.push(
        `${file.filename} (moved apart from the others in ${oldPath})`,
      );
    renamed.set(oldPath, newPath);
    located.set(file.filename, newPath);
  }

  // isUninstallOnly files may be absent from the archive, so they are not searched. They follow the files that shared their archivePath.
  for (const file of files) {
    if (file.isObsolete || !file.isUninstallOnly) continue;
    const oldPath = file.archivePath ?? '';
    located.set(
      file.filename,
      renamed.has(oldPath) ? renamed.get(oldPath) : file.archivePath,
    );
  }

  if (errors.length > 0)
    throw new Error(
      'The new archive does not match files: ' + errors.join(', '),
    );
  return located;
}
