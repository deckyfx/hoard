/** Marks a string as a Hoard API key. */
export const SECRET_PREFIX = "hk_";

/** Marks a string as a Hoard session token. */
export const SESSION_PREFIX = "hs_";

/** Random bytes in a secret or token. */
const SECRET_BYTES = 32;

/**
 * A new secret: the prefix and 32 random bytes in base64url.
 *
 * @param prefix - {@link SECRET_PREFIX} for keys, {@link SESSION_PREFIX} for sessions.
 */
export const generateSecret = (prefix: string = SECRET_PREFIX): string =>
  prefix + Buffer.from(crypto.getRandomValues(new Uint8Array(SECRET_BYTES))).toString("base64url");

/**
 * What is stored in place of a secret or token. A plain SHA-256 is enough
 * because it is 256 random bits, which cannot be guessed; it also allows lookup
 * by hash.
 */
export const hashSecret = (secret: string): string =>
  new Bun.CryptoHasher("sha256").update(secret).digest("hex");

/** Hashes a password with argon2id, Bun's defaults. */
export const hashPassword = (password: string): Promise<string> =>
  Bun.password.hash(password, { algorithm: "argon2id" });

/** Hashed once: what an unknown username is checked against. */
let dummyHash: Promise<string> | undefined;

/**
 * Prepares the dummy hash ahead of the first login, so that login does not
 * take longer for an unknown username.
 */
export const preparePasswordCheck = (): Promise<string> =>
  (dummyHash ??= hashPassword(generateSecret("")));

/**
 * Checks a password against a stored hash, or against a dummy hash when there
 * is none, so an unknown username costs as much time as a wrong password.
 *
 * @param hash - The account's hash; `null` when the username is unknown.
 * @returns `false` whenever `hash` is `null`.
 */
export const verifyPassword = async (password: string, hash: string | null): Promise<boolean> => {
  const matches = await Bun.password.verify(password, hash ?? (await preparePasswordCheck()));
  return hash !== null && matches;
};
