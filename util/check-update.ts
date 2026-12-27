// > yarn run check-update

import { basename, extname, join, resolve } from 'path';
import { Octokit } from '@octokit/rest';
import { Packages } from 'apm-schema';
import chalk from 'chalk';
import {
  ensureDirSync,
  existsSync,
  readdirSync,
  readFileSync,
  readJsonSync,
  remove,
  writeFile,
} from 'fs-extra';
import * as yaml from 'js-yaml';
import download from './lib/download';
import generateHash from './lib/generateHash';
import locateArchivePaths from './lib/locateArchivePaths';
import unzip from './lib/unzip';

const { whiteBright, green, yellow, cyanBright, red } = chalk;

// Options
const exclude = [
  // The latest-release API skips prereleases and returns v0.1.3 from 2018
  'oov/PSDToolKit',
  // The repository's latest release is UltimatePlugin, not this package
  'hebiiro/python32',
  // v2 places curve_editor.lua next to exedit.auf, which `files` cannot express
  'mimaraka/curveeditor',
  // From +r18 the AviUtl archive drops logoscan.auf, so stay on +r17
  'rigaya/delogoSIMD',
  // Every release is a prerelease, so the latest-release API returns 404
  'oov/CacheText',
  'oov/ZRamPreview',
]; // IDs that won't be checked
const PACKAGES_DIR_PATH = 'src/packages/'; // Path to packages directory

const octokit = new Octokit({ auth: process.env.GITHUB_TOKEN });
const archiveNamePattern = readJsonSync(
  'util/archive-name-pattern.json',
) as Record<string, string>;

async function checkPackageUpdate(packageItem: Packages['packages'][number]) {
  const result: {
    updateAvailable: boolean;
    failed: boolean;
    message: string[];
  } = {
    updateAvailable: false,
    failed: false,
    message: [],
  };

  const id = packageItem.id;
  const downloadURL = new URL(packageItem.downloadURLs[0]);
  const currentVersion = packageItem.latestVersion;

  const dirs = downloadURL.pathname.split('/');
  dirs.shift();

  if (
    exclude.includes(id) ||
    downloadURL.hostname !== 'github.com' ||
    dirs[2] !== 'releases'
  )
    return result;

  try {
    const res = await octokit.rest.repos.getLatestRelease({
      owner: dirs[0],
      repo: dirs[1],
    });

    let latestTag = res.data.tag_name;

    // only for hebiiro's packages
    if (dirs[0] === 'hebiiro') {
      const versionArray = latestTag
        .split('.')
        .filter((value) => /[0-9]+/.test(value));
      if (versionArray.length >= 1) {
        latestTag = versionArray.join('.');
      } else {
        throw new Error('A version-like string is not found.');
      }
    }

    if (id === 'MrOjii/LSMASHWorks' && packageItem.directURL) {
      const newAsset = res.data.assets.find((asset) =>
        asset.name.includes('Mr-Ojii_Mr-Ojii'),
      )!;
      const newDownloadUrl = newAsset.browser_download_url;
      if (newDownloadUrl && packageItem.directURL !== newDownloadUrl) {
        const archivePath = resolve('util/temp/archive', newAsset.name);
        await download(newDownloadUrl, archivePath);
        const unzippedPath = resolve(
          'util/temp',
          basename(archivePath, extname(archivePath)),
        );
        await unzip(archivePath, unzippedPath);
        const missingFiles = packageItem.files
          .filter((file) => !file.isObsolete && !file.isUninstallOnly)
          .map((file) => join(file.archivePath ?? '', basename(file.filename)))
          .filter((file) => !existsSync(resolve(unzippedPath, file)));
        if (missingFiles.length > 0)
          throw new Error(
            'The directURL was not updated because the new archive lacks: ' +
              missingFiles.join(', '),
          );

        packageItem.directURL = newDownloadUrl;
        result.updateAvailable = true;
        result.message.push(
          whiteBright(id) + ' ' + cyanBright('The directURL has been updated.'),
        );
        return result;
      } else return result;
    }

    if (currentVersion === '最新') {
      return result;
    }

    if (latestTag === currentVersion) {
      result.message.push(whiteBright(id) + ' ' + green(currentVersion));
      return result;
    }

    // Create integrity
    const oldReleaseObj = packageItem?.releases?.[0];
    if (oldReleaseObj) {
      if (oldReleaseObj.version === latestTag)
        throw new Error('The release data of the same version exist.');

      const assets = res.data.assets.filter(
        (asset) => extname(asset.name) === '.zip',
      );
      let archiveData = {
        name: dirs[0] + '-' + dirs[1] + '-' + latestTag + '.zip',
        browser_download_url: `https://github.com/${dirs[0]}/${dirs[1]}/archive/refs/tags/${res.data.tag_name}.zip`,
      };
      if (assets.length === 1) {
        archiveData = assets[0];
      } else if (assets.length >= 2) {
        const temp = assets.find((value) => {
          const matchPattern = new RegExp(
            '^' + archiveNamePattern[id] + '\\.zip$',
          );
          return matchPattern.test(value.name);
        });
        if (temp) {
          archiveData = temp;
        } else {
          throw new Error(
            'No assets are found.\n  ID: ' +
              id +
              '\n  Pattern: ' +
              archiveNamePattern[id],
          );
        }
      } else {
        result.message.push(
          yellow(
            'There seem to be no assets. So use an archive file of the source code.',
          ),
        );
      }

      const url = archiveData.browser_download_url;

      const archivePath = resolve('util/temp/archive', archiveData.name);
      await download(url, archivePath);
      const unzippedPath = resolve(
        'util/temp',
        basename(archivePath, extname(archivePath)),
      );
      await unzip(archivePath, unzippedPath);

      const archiveHash = await generateHash(archivePath);
      const archivePaths = locateArchivePaths(packageItem.files, unzippedPath);

      const oldIntegrityFileArray = oldReleaseObj?.integrity?.file;
      const newIntegrityFileArray = [];
      if (oldIntegrityFileArray) {
        const filesArray = packageItem.files;
        for (const integrityFileData of oldIntegrityFileArray) {
          const targetFilename = integrityFileData.target;
          const targetFileArchivePath =
            (archivePaths.has(targetFilename)
              ? archivePaths.get(targetFilename)
              : filesArray.find((value) => value.filename === targetFilename)
                  ?.archivePath) ?? '';
          const targetPath = resolve(
            unzippedPath,
            targetFileArchivePath,
            basename(targetFilename),
          );

          const fileHash = await generateHash(targetPath);
          newIntegrityFileArray.push({
            target: targetFilename,
            hash: fileHash,
          });
        }
      }

      for (const file of packageItem.files) {
        if (!archivePaths.has(file.filename)) continue;
        const newArchivePath = archivePaths.get(file.filename);
        if (newArchivePath === file.archivePath) continue;
        if (newArchivePath === undefined) delete file.archivePath;
        else file.archivePath = newArchivePath;
        result.message.push(
          whiteBright(id) +
            ' ' +
            cyanBright(
              file.filename + ' archivePath: ' + (newArchivePath ?? '(root)'),
            ),
        );
      }
      packageItem.releases!.unshift({
        version: latestTag,
        integrity: { archive: archiveHash, file: newIntegrityFileArray },
      });
    }

    packageItem.latestVersion = latestTag;
    result.updateAvailable = true;
    result.message.push(
      whiteBright(id) +
        ' ' +
        yellow(currentVersion) +
        ' ' +
        cyanBright(latestTag),
    );
  } catch (e) {
    result.failed = true;
    if (e instanceof Error) {
      if ('status' in e && e.status === 404) {
        result.message.push(
          whiteBright(id) + ' ' + currentVersion + ' ' + red('Not Found'),
        );
      } else {
        result.message.push(red(e.message));
      }
    }
  }

  return result;
}

async function performUpdate(path: string) {
  const packagesJsonPath = path;
  const pkgObj = (await yaml.load(
    readFileSync(packagesJsonPath, 'utf-8'),
  )) as Packages['packages'][number];

  if (!pkgObj.downloadURLs[0].includes('github.com')) {
    return;
  }

  const updateResult = await checkPackageUpdate(pkgObj);
  if (updateResult.updateAvailable) {
    const newYaml = yaml.dump(pkgObj);
    await writeFile(packagesJsonPath, newYaml, 'utf-8');
    console.log(green('Updated ' + packagesJsonPath));
  } else if (updateResult.failed) {
    process.exitCode = 1;
    console.log(red('Failed to update ' + pkgObj.id));
  } else {
    console.log(whiteBright('No updates for ' + pkgObj.id));
  }
  for (const msg of updateResult.message) {
    console.log(msg);
  }
}

async function check() {
  const promisesInWaiting = [];

  if (!existsSync(PACKAGES_DIR_PATH)) {
    ensureDirSync(PACKAGES_DIR_PATH);
  }
  const developerDirs = readdirSync(PACKAGES_DIR_PATH, {
    withFileTypes: true,
  });
  for (const developerDir of developerDirs) {
    if (!developerDir.isDirectory()) continue;
    const developerName = developerDir.name; // use directory name (ASCII)
    const developerPath = `${PACKAGES_DIR_PATH}${developerName}`;
    const packageDirs = readdirSync(developerPath, { withFileTypes: true });
    for (const pkg of packageDirs) {
      if (!pkg.isDirectory()) continue;
      const pkgYamlPath = `${developerPath}/${pkg.name}/package.yaml`;
      if (!existsSync(pkgYamlPath)) continue;
      promisesInWaiting.push(performUpdate(pkgYamlPath));
    }
  }

  await Promise.all(promisesInWaiting);

  try {
    void remove('util/temp');
  } catch (e) {
    console.error(e);
  }

  console.log('Check complete.');
}

void check();
