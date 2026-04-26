import crypto from "node:crypto";

const ALGO = "aes-256-gcm";
const KEY_LEN = 32;
const IV_LEN = 12;
const TAG_LEN = 16;
const SCRYPT_SALT = "portal-vault-v1";

let cachedKey: Buffer | null = null;

function getKey(): Buffer {
  if (cachedKey) return cachedKey;
  const source = process.env.VAULT_ENCRYPTION_KEY?.trim() || process.env.SESSION_SECRET?.trim();
  if (!source) {
    throw new Error(
      "Vault encryption requires VAULT_ENCRYPTION_KEY or SESSION_SECRET to be set.",
    );
  }
  cachedKey = crypto.scryptSync(source, SCRYPT_SALT, KEY_LEN);
  return cachedKey;
}

export type VaultBody = {
  password?: string;
  username?: string;
  url?: string;
  notes?: string;
};

export function encryptVaultBody(body: VaultBody): string {
  const key = getKey();
  const iv = crypto.randomBytes(IV_LEN);
  const cipher = crypto.createCipheriv(ALGO, key, iv);
  const plaintext = Buffer.from(JSON.stringify(body), "utf8");
  const encrypted = Buffer.concat([cipher.update(plaintext), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `v1:${iv.toString("base64")}:${tag.toString("base64")}:${encrypted.toString("base64")}`;
}

export function decryptVaultBody(stored: string): VaultBody {
  const key = getKey();
  if (!stored.startsWith("v1:")) {
    return { notes: stored };
  }
  const parts = stored.split(":");
  if (parts.length !== 4) throw new Error("Malformed vault payload");
  const iv = Buffer.from(parts[1], "base64");
  const tag = Buffer.from(parts[2], "base64");
  const encrypted = Buffer.from(parts[3], "base64");
  if (iv.length !== IV_LEN || tag.length !== TAG_LEN) {
    throw new Error("Malformed vault payload");
  }
  const decipher = crypto.createDecipheriv(ALGO, key, iv);
  decipher.setAuthTag(tag);
  const plaintext = Buffer.concat([decipher.update(encrypted), decipher.final()]).toString("utf8");
  const parsed = JSON.parse(plaintext) as VaultBody;
  return {
    password: typeof parsed.password === "string" ? parsed.password : undefined,
    username: typeof parsed.username === "string" ? parsed.username : undefined,
    url: typeof parsed.url === "string" ? parsed.url : undefined,
    notes: typeof parsed.notes === "string" ? parsed.notes : undefined,
  };
}

export function previewUsername(stored: string): string | null {
  try {
    const body = decryptVaultBody(stored);
    return body.username?.trim() || null;
  } catch {
    return null;
  }
}
