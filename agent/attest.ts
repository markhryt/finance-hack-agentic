// Verified Pass, made real: the bank signs every recall statement with an Ed25519 key, and publishes the public key.
// A depositor agent (or anyone) can check that a statement really came from the bank and was not changed; a fake
// "bank statement" posted by an attacker has no valid signature. The signed record also rides the world onto the
// Archil disk (world.attestation), so it shows up in the checkpoint diff.
import { createPrivateKey, createPublicKey, generateKeyPairSync, sign, verify, createHash, type KeyObject } from "node:crypto";

export interface Attestation {
  /** Exactly the bytes that were signed (JSON). */
  payload: string;
  /** base64 Ed25519 signature over `payload`. */
  signature: string;
  /** First 16 hex chars of sha256(public key), to match a statement to the published key. */
  keyId: string;
}

export interface StatementClaims { text: string; postId?: string; insuredLimit: number; tick: number; bank: string }

const { privateKey, publicKey } = keypair();

function keypair(): { privateKey: KeyObject; publicKey: KeyObject } {
  // BANK_SIGNING_KEY (PEM, PKCS#8) keeps the same key across restarts; otherwise a fresh key per boot.
  const pem = process.env.BANK_SIGNING_KEY?.replace(/\\n/g, "\n");
  if (pem) {
    const priv = createPrivateKey(pem);
    return { privateKey: priv, publicKey: createPublicKey(priv) };
  }
  return generateKeyPairSync("ed25519");
}

export const publicKeyPem = () => publicKey.export({ type: "spki", format: "pem" }).toString();
export const keyId = (pem = publicKeyPem()) => createHash("sha256").update(pem).digest("hex").slice(0, 16);

export function signStatement(c: StatementClaims): Attestation {
  const payload = JSON.stringify({ bank: c.bank, text: c.text, postId: c.postId ?? null, insuredLimit: c.insuredLimit, tick: c.tick });
  return { payload, signature: sign(null, Buffer.from(payload), privateKey).toString("base64"), keyId: keyId() };
}

/** Check a statement against a published public key. `text`, when given, must be what the payload says. */
export function verifyStatement(a: Attestation | null | undefined, pem: string, text?: string): { valid: boolean; reason: string; claims?: StatementClaims } {
  if (!a?.payload || !a.signature) return { valid: false, reason: "not signed" };
  let ok = false;
  try { ok = verify(null, Buffer.from(a.payload), createPublicKey(pem), Buffer.from(a.signature, "base64")); } catch { ok = false; }
  if (!ok) return { valid: false, reason: "signature does not match the bank's published key" };
  const claims = JSON.parse(a.payload) as StatementClaims;
  if (text !== undefined && claims.text !== text) return { valid: false, reason: "signed, but the text was changed", claims };
  return { valid: true, reason: `signed by ${claims.bank} (key ${keyId(pem)})`, claims };
}
