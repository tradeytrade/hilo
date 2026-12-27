import { HiloError } from "@hilo/engine";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

export const MAX_IMAGE_BYTES = 2 * 1024 * 1024;

const TYPES = {
  png: "image/png",
  jpg: "image/jpeg",
  gif: "image/gif",
  webp: "image/webp",
  json: "application/json",
} as const;
type Extension = keyof typeof TYPES;

/**
 * A stored file: the start of its SHA-256, and its kind. A name never points outside the folder, and
 * is short because creating a token on a launchpad leaves few bytes for its address.
 */
const FILE_NAME = /^[0-9a-f]{32}\.(png|jpg|gif|webp|json)$/;
const IMAGE_NAME = /^[0-9a-f]{32}\.(png|jpg|gif|webp)$/;

function startsWith(data: Uint8Array, bytes: readonly number[], at = 0): boolean {
  return bytes.every((byte, i) => data[at + i] === byte);
}

const ascii = (text: string): number[] => Array.from(text, (char) => char.charCodeAt(0));

/** The image's real kind, from its first bytes. Only bitmaps: an SVG can carry scripts. */
function imageKind(data: Uint8Array): Extension | undefined {
  if (startsWith(data, [0x89, ...ascii("PNG"), 0x0d, 0x0a, 0x1a, 0x0a])) {
    return "png";
  }
  if (startsWith(data, [0xff, 0xd8, 0xff])) {
    return "jpg";
  }
  if (startsWith(data, ascii("GIF87a")) || startsWith(data, ascii("GIF89a"))) {
    return "gif";
  }
  return startsWith(data, ascii("RIFF")) && startsWith(data, ascii("WEBP"), 8) ? "webp" : undefined;
}

export interface TokenMetadataFile {
  readonly name: string;
  readonly symbol: string;
  readonly description: string;
  /** The file name of a stored image, or empty. */
  readonly image: string;
}

/**
 * Token images and metadata files, kept in the runner's data folder and served on loopback only
 * (ADR-0023 §5): nothing is uploaded anywhere. Files are named by their content, so the same one is
 * stored once and never changes.
 */
export class MetadataStore {
  readonly #dir: string;

  constructor(
    dataDir: string,
    /** Where the runner serves them, e.g. `http://127.0.0.1:4317/meta`. */
    private readonly baseUrl: string,
  ) {
    this.#dir = join(dataDir, "token-metadata");
  }

  /** Stores an image and returns its file name. */
  saveImage(data: Uint8Array): string {
    if (data.length > MAX_IMAGE_BYTES) {
      throw new HiloError("bad-value", "The image is larger than 2 MB. Use a smaller one.");
    }
    const kind = imageKind(data);
    if (kind === undefined) {
      throw new HiloError("bad-value", "Use a PNG, JPEG, GIF or WebP image.");
    }
    return this.#save(data, kind);
  }

  /** Stores the metadata file wallets read, and returns its address. */
  saveMetadata({ name, symbol, description, image }: TokenMetadataFile): string {
    if (image !== "" && (!IMAGE_NAME.test(image) || this.read(image) === undefined)) {
      throw new HiloError(
        "bad-value",
        "The token's image is not stored in this runner. Choose it again in the block's settings.",
      );
    }
    const file = {
      name,
      symbol,
      description,
      ...(image === "" ? {} : { image: this.urlOf(image) }),
    };
    return this.urlOf(this.#save(Buffer.from(JSON.stringify(file)), "json"));
  }

  urlOf(file: string): string {
    return `${this.baseUrl}/${file}`;
  }

  read(file: string): { readonly data: Buffer; readonly type: string } | undefined {
    const extension = FILE_NAME.exec(file)?.[1] as Extension | undefined;
    if (extension === undefined) {
      return undefined;
    }
    const path = join(this.#dir, file);
    return existsSync(path) ? { data: readFileSync(path), type: TYPES[extension] } : undefined;
  }

  #save(data: Uint8Array, kind: Extension): string {
    const file = `${createHash("sha256").update(data).digest("hex").slice(0, 32)}.${kind}`;
    mkdirSync(this.#dir, { recursive: true, mode: 0o700 });
    writeFileSync(join(this.#dir, file), data, { mode: 0o600 });
    return file;
  }
}
