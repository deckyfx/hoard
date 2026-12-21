import { Effect, Schema } from "effect";

import { Cookie } from "../../domain/Job.ts";

const Cookies = Schema.fromJsonString(Schema.Array(Cookie));

const encoder = new TextEncoder();

/** AES-GCM nonce length in bytes. */
const IV_BYTES = 12;

/** Stored cookies cannot be read, for example because the secret changed. */
export class CookiesUnreadable extends Schema.TaggedError<CookiesUnreadable>()(
  "CookiesUnreadable",
  {},
) {}

/** Encrypts the cookies of one job. */
export interface CookieCipher {
  /** `nonce || ciphertext`, bound to the job id. */
  seal(jobId: string, cookies: ReadonlyArray<Cookie>): Effect.Effect<Uint8Array>;
  open(jobId: string, sealed: Uint8Array): Effect.Effect<ReadonlyArray<Cookie>, CookiesUnreadable>;
}

/** Derives an AES-256-GCM key from the server secret with HKDF-SHA256. */
export const makeCookieCipher = (secret: string): Effect.Effect<CookieCipher> =>
  Effect.promise(async (): Promise<CookieCipher> => {
    const material = await crypto.subtle.importKey("raw", encoder.encode(secret), "HKDF", false, [
      "deriveKey",
    ]);
    const key = await crypto.subtle.deriveKey(
      {
        name: "HKDF",
        hash: "SHA-256",
        salt: encoder.encode("hoard"),
        info: encoder.encode("job cookies v1"),
      },
      material,
      { name: "AES-GCM", length: 256 },
      false,
      ["encrypt", "decrypt"],
    );
    const algorithm = (jobId: string, iv: Uint8Array<ArrayBuffer>) => ({
      name: "AES-GCM",
      iv,
      additionalData: encoder.encode(jobId),
    });

    return {
      seal: (jobId, cookies) =>
        Schema.encodeEffect(Cookies)(cookies).pipe(
          Effect.orDie,
          Effect.flatMap((json) =>
            Effect.promise(async () => {
              const iv = crypto.getRandomValues(new Uint8Array(IV_BYTES));
              const sealed = await crypto.subtle.encrypt(
                algorithm(jobId, iv),
                key,
                encoder.encode(json),
              );
              return new Uint8Array([...iv, ...new Uint8Array(sealed)]);
            }),
          ),
        ),
      open: (jobId, sealed) =>
        Effect.tryPromise(async () => {
          const bytes = new Uint8Array(sealed);
          const plain = await crypto.subtle.decrypt(
            algorithm(jobId, bytes.slice(0, IV_BYTES)),
            key,
            bytes.slice(IV_BYTES),
          );
          return new TextDecoder().decode(plain);
        }).pipe(
          Effect.flatMap(Schema.decodeUnknownEffect(Cookies)),
          Effect.mapError(() => new CookiesUnreadable()),
        ),
    };
  });
