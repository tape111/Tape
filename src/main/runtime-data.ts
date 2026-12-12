import { cpSync, existsSync, lstatSync, mkdirSync, unlinkSync, writeFileSync } from 'node:fs';
import { isAbsolute, join, relative } from 'node:path';
import { readJson } from '../core/fsjson';

export function readPackagedProfilePath(appRoot: string): string | undefined {
  const settings = readJson<{ userDataDir?: unknown } | null>(join(appRoot, 'tape-profile.json'), null);
  const path = typeof settings?.userDataDir === 'string' ? settings.userDataDir.trim() : '';
  return isAbsolute(path) ? path : undefined;
}

const LEGACY_ENTRIES = [
  'config.json', 'sessions', 'runs', 'usage', 'usage-daily.json',
  'snapshots', 'artifacts', 'attachments', 'jobs',
];

export function migrateLegacyRuntimeData(
  legacyDir: string,
  dataDir: string,
  onError: (error: unknown) => void,
): void {
  if (relative(legacyDir, dataDir) === '' || !existsSync(legacyDir)) return;

  const pendingPath = join(dataDir, '.legacy-migration-pending');
  try {
    if (!existsSync(pendingPath)) {
      if (existsSync(join(dataDir, 'sessions')) || existsSync(join(dataDir, 'config.json'))) return;
      mkdirSync(dataDir, { recursive: true });
      writeFileSync(pendingPath, '', { flag: 'wx' });
    }

    let complete = true;
    for (const name of LEGACY_ENTRIES) {
      const source = join(legacyDir, name);
      if (!lstatSync(source, { throwIfNoEntry: false })) continue;
      try {
        cpSync(source, join(dataDir, name), {
          recursive: true,
          force: false,
          filter(from, to) {
            const sourceStats = lstatSync(from);
            const destination = lstatSync(to, { throwIfNoEntry: false });
            if (sourceStats.isDirectory()) return !destination || destination.isDirectory();
            return sourceStats.isFile() && !destination;
          },
        });
      } catch (error) {
        complete = false;
        onError(error);
      }
    }

    if (complete) unlinkSync(pendingPath);
  } catch (error) {
    onError(error);
  }
}
