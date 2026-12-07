// What a shared Sift keeps secret: the GitHub tokens of signed-in people,
// encrypted with a key from the environment, and the session cookie, of which
// only a hash is stored.

import { createCipheriv, createDecipheriv, createHash, randomBytes } from "node:crypto";

const VERSION = "v1";

/** Encrypts and decrypts with AES-256-GCM under one key. */
export class Cipher {
  readonly #key: Buffer;

  /** @param key 32 bytes */
  constructor(key: Buffer) {
    if (key.length !== 32) throw new Error("The encryption key must be 32 bytes.");
    this.#key = key;
  }

  /**
   * @param context bound to the result: decrypting with another context fails,
   *   so a value cannot be moved to another row
   */
  encrypt(plain: string, context: string): string {
    const iv = randomBytes(12);
    const cipher = createCipheriv("aes-256-gcm", this.#key, iv);
    cipher.setAAD(Buffer.from(context, "utf8"));
    const sealed = Buffer.concat([cipher.update(plain, "utf8"), cipher.final()]);
    const tag = cipher.getAuthTag();
    return `${VERSION}:${Buffer.concat([iv, tag, sealed]).toString("base64url")}`;
  }

  /** @throws Error when the value was not made with this key and context */
  decrypt(value: string, context: string): string {
    const [version, data] = value.split(":");
    if (version !== VERSION || !data) throw new Error("Not a value Sift encrypted.");
    const bytes = Buffer.from(data, "base64url");
    const decipher = createDecipheriv("aes-256-gcm", this.#key, bytes.subarray(0, 12));
    decipher.setAAD(Buffer.from(context, "utf8"));
    decipher.setAuthTag(bytes.subarray(12, 28));
    return Buffer.concat([decipher.update(bytes.subarray(28)), decipher.final()]).toString("utf8");
  }
}

/**
 * The encryption key from its text: 32 bytes as base64 (`openssl rand -base64 32`)
 * or as 64 hexadecimal digits. Null when it is neither.
 */
export function parseEncryptionKey(text: string): Buffer | null {
  if (/^[0-9a-fA-F]{64}$/.test(text)) return Buffer.from(text, "hex");
  if (/^[A-Za-z0-9+/_-]{43}=?$/.test(text)) {
    const key = Buffer.from(text, "base64");
    if (key.length === 32) return key;
  }
  return null;
}

/** A value nobody can guess, for a cookie, a state or a PKCE verifier. */
export function randomSecret(bytes = 32): string {
  return randomBytes(bytes).toString("base64url");
}

/** What the database keeps of a session's cookie: its SHA-256. */
export function hashSecret(secret: string): string {
  return createHash("sha256").update(secret, "utf8").digest("hex");
}

/** The PKCE challenge of a verifier (S256). */
export function pkceChallenge(verifier: string): string {
  return createHash("sha256").update(verifier, "ascii").digest("base64url");
}
