import { promises as fs } from "node:fs";
import path from "node:path";

/** Where audio files are kept. Private: only our own server code can read them. */
export type AudioStore = {
  put(pathname: string, data: ArrayBuffer, contentType: string): Promise<void>;
  get(pathname: string): Promise<{ data: ArrayBuffer; contentType: string } | null>;
  remove(pathnames: string[]): Promise<void>;
};

function blobStore(): AudioStore {
  return {
    async put(pathname, data, contentType) {
      const { put } = await import("@vercel/blob");
      await put(pathname, Buffer.from(data), {
        access: "private",
        contentType,
        addRandomSuffix: false,
        allowOverwrite: true,
      });
    },
    async get(pathname) {
      const { get } = await import("@vercel/blob");
      const result = await get(pathname, { access: "private" });
      if (!result || result.statusCode !== 200) return null;
      const data = await new Response(result.stream).arrayBuffer();
      return { data, contentType: result.blob.contentType };
    },
    async remove(pathnames) {
      if (pathnames.length === 0) return;
      const { del } = await import("@vercel/blob");
      for (let index = 0; index < pathnames.length; index += 100) {
        await del(pathnames.slice(index, index + 100));
      }
    },
  };
}

/** Files on local disk, for development and tests. */
export function localStore(root: string): AudioStore {
  const resolve = (pathname: string) => {
    const full = path.resolve(root, pathname);
    if (!full.startsWith(path.resolve(root) + path.sep)) throw new Error("Invalid storage path.");
    return full;
  };
  return {
    async put(pathname, data, contentType) {
      const full = resolve(pathname);
      await fs.mkdir(path.dirname(full), { recursive: true });
      await fs.writeFile(full, Buffer.from(data));
      await fs.writeFile(`${full}.type`, contentType);
    },
    async get(pathname) {
      try {
        const full = resolve(pathname);
        const file = await fs.readFile(full);
        const contentType = await fs.readFile(`${full}.type`, "utf8").catch(() => "application/octet-stream");
        return { data: file.buffer.slice(file.byteOffset, file.byteOffset + file.byteLength) as ArrayBuffer, contentType };
      } catch {
        return null;
      }
    },
    async remove(pathnames) {
      for (const pathname of pathnames) {
        const full = resolve(pathname);
        await fs.rm(full, { force: true });
        await fs.rm(`${full}.type`, { force: true });
      }
    },
  };
}

let cached: AudioStore | undefined;

export function getAudioStore(): AudioStore {
  if (cached) return cached;
  if (process.env.BLOB_READ_WRITE_TOKEN) {
    cached = blobStore();
  } else if (process.env.VERCEL) {
    throw new Error("BLOB_READ_WRITE_TOKEN is not set. Connect the Blob store to this Vercel project.");
  } else {
    const dataDir = process.env.IDEAGURU_DATA_DIR ?? path.join(process.cwd(), ".data");
    cached = localStore(path.join(dataDir, "audio"));
  }
  return cached;
}

export function segmentPath(userId: string, recordingId: string, idx: number, mime: string) {
  const extension = mime.includes("mp4") || mime.includes("m4a") || mime.includes("aac") ? "mp4" : mime.includes("ogg") ? "ogg" : mime.includes("wav") ? "wav" : "webm";
  return `audio/${userId}/${recordingId}/${String(idx).padStart(4, "0")}.${extension}`;
}
