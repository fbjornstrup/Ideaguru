/**
 * iPhones record MP4 audio, which goes by two file names: .mp4 and .m4a.
 * Speech-to-text services sometimes accept a recording under one name and
 * not the other, so when a file is refused we try once more under the other.
 * Returns undefined for formats that have only one name.
 */
export function otherNameForSameAudio(filename: string): string | undefined {
  const match = /^(.*)\.(mp4|m4a)$/i.exec(filename);
  if (!match) return undefined;
  return `${match[1]}.${match[2].toLowerCase() === "mp4" ? "m4a" : "mp4"}`;
}
