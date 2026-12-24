// Unlocking with a passkey. It can give the same secret each time someone proves it's them (WebAuthn's PRF extension), and
// that secret locks the vault's key. It opens everything except secret phrases.
import { random } from "./kept";

export type Passkey = { id: Uint8Array<ArrayBuffer>; salt: Uint8Array<ArrayBuffer> };
const NO = "We couldn't check that it's you. Try again.";
const CANT = "This device can't open Vault with a passkey yet. Update your browser and system, then try again.";

export const canLock = () => window.PublicKeyCredential?.isUserVerifyingPlatformAuthenticatorAvailable?.().catch(() => false) ?? Promise.resolve(false);

const secretOf = (made: Credential | null) => {
  const secret = (made as PublicKeyCredential | null)?.getClientExtensionResults().prf?.results?.first;
  return secret ? new Uint8Array(secret as ArrayBuffer) : null;
};

export async function makePasskey(name: string): Promise<Passkey & { secret: Uint8Array<ArrayBuffer> }> {
  const salt = random(32);
  const made = (await navigator.credentials.create({
    publicKey: {
      rp: { name: "Envi Vault" },
      user: { id: random(16), name, displayName: name },
      challenge: random(32),
      pubKeyCredParams: [{ type: "public-key", alg: -7 }, { type: "public-key", alg: -257 }],
      authenticatorSelection: { authenticatorAttachment: "platform", residentKey: "preferred", userVerification: "required" },
      extensions: { prf: { eval: { first: salt } } },
    },
  }).catch(() => { throw NO; })) as PublicKeyCredential;
  if (!made.getClientExtensionResults().prf?.enabled) throw CANT;
  const id = new Uint8Array(made.rawId);
  // Some systems give the secret only when the passkey is used, not when it is made.
  return { id, salt, secret: secretOf(made) ?? (await usePasskey({ id, salt })) };
}

export async function usePasskey({ id, salt }: Passkey): Promise<Uint8Array<ArrayBuffer>> {
  const used = await navigator.credentials.get({
    publicKey: {
      challenge: random(32),
      allowCredentials: [{ type: "public-key", id }],
      userVerification: "required",
      extensions: { prf: { eval: { first: salt } } },
    },
  }).catch(() => { throw NO; });
  const secret = secretOf(used);
  if (!secret) throw CANT;
  return secret;
}
