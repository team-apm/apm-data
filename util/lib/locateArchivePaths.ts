import { Packages } from 'apm-schema';
import { existsSync, readdirSync } from 'fs-extra';
import { basename, dirname, join, relative, sep } from 'path';

type File = Packages['packages'][number]['files'][number];

function findEntries(root: string, name: string, isDirectory: boolean) {
  const found: string[] = [];
  for (const entry of readdirSync(root, { withFileTypes: true })) {
    const entryPath = join(root, entry.name);
    if (entry.name === name && entry.isDirectory() === isDirectory)
      found.push(entryPath);
    if (entry.isDirectory())
      found.push(...findEntries(entryPath, name, isDirectory));
  }
  return found;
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
    if (file.isObsolete) continue;
    const name = basename(file.filename);
    if (existsSync(join(unzippedPath, file.archivePath ?? '', name))) {
      located.set(file.filename, file.archivePath);
      continue;
    }
    const found = findEntries(unzippedPath, name, !!file.isDirectory);
    if (found.length === 1) {
      const dir = relative(unzippedPath, dirname(found[0]))
        .split(sep)
        .join('/');
      const trailingSlash = file.archivePath?.endsWith('/') ? '/' : '';
      const archivePath = dir === '' ? undefined : dir + trailingSlash;
      located.set(file.filename, archivePath);
      if (file.archivePath !== undefined)
        renamed.set(file.archivePath, archivePath);
    } else if (!file.isUninstallOnly) {
      errors.push(
        `${file.filename} (${found.length === 0 ? 'not found' : `found ${found.length} times`})`,
      );
    }
  }

  // An isUninstallOnly file may be absent from the archive. It follows the other files that shared its archivePath.
  for (const file of files) {
    if (file.isObsolete || located.has(file.filename)) continue;
    located.set(
      file.filename,
      file.archivePath !== undefined && renamed.has(file.archivePath)
        ? renamed.get(file.archivePath)
        : file.archivePath,
    );
  }

  if (errors.length > 0)
    throw new Error(
      'The new archive does not match files: ' + errors.join(', '),
    );
  return located;
}
