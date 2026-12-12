import { readFileSync, writeFileSync } from 'node:fs';
import { Data, NtExecutable, NtExecutableResource, Resource } from 'resedit';

const { IconGroupEntry, VersionInfo } = Resource;

export function writeTapeResources(path, ico, version) {
  const exe = NtExecutable.from(readFileSync(path));
  const resources = NtExecutableResource.from(exe);
  const { entries } = resources;
  const images = Data.IconFile.from(ico).icons.map(item => item.data);
  const groups = IconGroupEntry.fromEntries(entries);
  const versions = VersionInfo.fromEntries(entries);
  if (!images.length || !groups.length || !versions.length) throw new Error('Missing Windows icon or version resources.');
  // Replace the existing group so shortcuts using icon index 0 pick up Tape.
  for (const { id, lang } of groups) {
    IconGroupEntry.replaceIconsForResource(entries, id, lang, images);
  }
  for (const info of versions) {
    for (const language of info.getAllLanguagesForStringValues()) {
      info.setFileVersion(version, language.lang);
      info.setProductVersion(version, language.lang);
      info.setStringValues(language, {
        ProductName: 'Tape', FileDescription: 'Tape', InternalName: 'Tape', OriginalFilename: 'Tape.exe',
      });
    }
    info.outputToResourceEntries(entries);
  }
  resources.outputResource(exe);
  writeFileSync(path, Buffer.from(exe.generate()));
}

export function verifyTapeResources(path, ico) {
  const { entries } = NtExecutableResource.from(NtExecutable.from(readFileSync(path)));
  const [group] = IconGroupEntry.fromEntries(entries);
  const count = ico.readUInt16LE(4);
  if (!count || group?.icons.length !== count) throw new Error('Tape icon group missing or incomplete.');
  // Check each image referenced by the default group, including the PNG sizes.
  for (const [i, icon] of group.icons.entries()) {
    const offset = 6 + i * 16;
    const start = ico.readUInt32LE(offset + 12);
    const size = ico.readUInt32LE(offset + 8);
    const image = entries.find(e => e.type === 3 && e.id === icon.iconID && e.lang === group.lang);
    if (!image || !Buffer.from(image.bin).equals(ico.subarray(start, start + size))) {
      throw new Error(`Tape icon mismatch at size ${ico[offset] || 256}.`);
    }
  }
  const [info] = VersionInfo.fromEntries(entries);
  const [language] = info?.getAllLanguagesForStringValues() ?? [];
  if (!language || info.getStringValues(language).ProductName !== 'Tape') throw new Error('Tape product name missing.');
}
