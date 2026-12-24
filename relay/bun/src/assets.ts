import { createHash } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { join, relative, sep } from "node:path";
import { promisify } from "node:util";
import { brotliCompress, constants, gzip } from "node:zlib";
import type { Assets } from "@contrail/relay-core";

type Encoding = "br" | "gzip";

interface File {
  readonly type: string;
  readonly etag: string;
  readonly plain: Uint8Array<ArrayBuffer>;
  readonly encoded: Map<Encoding, Uint8Array<ArrayBuffer>>;
}

const COMPRESSIBLE = /^(text\/|application\/(javascript|json|wasm|manifest\+json|xml)|image\/svg)/;

/**
 * The web sender, held in memory. It is a few megabytes, and a request can then
 * only ever name something that was in the folder when the relay started.
 */
export class MemoryAssets implements Assets {
  readonly #files = new Map<string, File>();
  /** Settles when smaller copies are ready. Until then files go out as they are. */
  readonly compressed: Promise<void>;

  constructor(folder: string) {
    for (const entry of readdirSync(folder, { recursive: true, withFileTypes: true })) {
      const path = relative(folder, join(entry.parentPath, entry.name));
      if (!entry.isFile() || path.split(sep).some((part) => part.startsWith("."))) continue;
      const plain = new Uint8Array(readFileSync(join(folder, path)));
      this.#files.set(`/${path.replaceAll(sep, "/")}`, {
        type: path.endsWith(".webmanifest") ? "application/manifest+json" : Bun.file(path).type,
        etag: `W/"${createHash("sha256").update(plain).digest("base64url").slice(0, 22)}"`,
        plain,
        encoded: new Map(),
      });
    }
    this.compressed = this.#compress();
  }

  get(path: string, request: Request): Response | null {
    const file = this.#files.get(path);
    if (!file) return null;
    const headers = new Headers({ ETag: file.etag, "Content-Type": file.type });
    if (COMPRESSIBLE.test(file.type)) headers.set("Vary", "Accept-Encoding");
    const known = (request.headers.get("If-None-Match") ?? "").split(",").map((tag) => tag.trim());
    if (known.includes(file.etag) || known.includes("*")) return new Response(null, { status: 304, headers });

    const accepted = (request.headers.get("Accept-Encoding") ?? "").split(",").map((part) => part.trim());
    for (const [encoding, bytes] of file.encoded) {
      if (!accepted.some((part) => part === encoding || (part.startsWith(`${encoding};`) && !/;\s*q=0(\.0*)?$/.test(part)))) continue;
      headers.set("Content-Encoding", encoding);
      return new Response(bytes, { headers });
    }
    return new Response(file.plain, { headers });
  }

  async #compress(): Promise<void> {
    for (const { type, plain, encoded } of this.#files.values()) {
      if (plain.length < 1024 || !COMPRESSIBLE.test(type)) continue;
      const options = { params: { [constants.BROTLI_PARAM_QUALITY]: 10, [constants.BROTLI_PARAM_SIZE_HINT]: plain.length } };
      const small = await promisify(brotliCompress)(plain, options);
      const zipped = await promisify(gzip)(plain, { level: 9 });
      if (small.length < plain.length) encoded.set("br", new Uint8Array(small));
      if (zipped.length < plain.length) encoded.set("gzip", new Uint8Array(zipped));
    }
  }
}
