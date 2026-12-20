/** Marks a string as a Hoard API key. */
export const SECRET_PREFIX = "hk_";

/** Random bytes in a secret. */
const SECRET_BYTES = 32;

/** A new API key secret: the prefix and 32 random bytes in base64url. */
export const generateSecret = (): string =>
  SECRET_PREFIX +
  Buffer.from(crypto.getRandomValues(new Uint8Array(SECRET_BYTES))).toString("base64url");

/**
 * What is stored in place of a secret. A plain SHA-256 is enough because the
 * secret is 256 random bits, which cannot be guessed; it also allows lookup by
 * hash.
 */
export const hashSecret = (secret: string): string =>
  new Bun.CryptoHasher("sha256").update(secret).digest("hex");
