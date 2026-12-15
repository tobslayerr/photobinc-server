const crypto = require('crypto');

const CIPHER_PREFIX = 'enc:v1:';
const ALGO = 'aes-256-gcm';
const IV_BYTES = 12;

function getCandidateSecretSources() {
  const candidates = [
    process.env.CREDENTIAL_ENCRYPTION_KEY,
    process.env.SESSION_SECRET,
    process.env.JWT_SECRET,
    process.env.MONGODB_URI,
    'photobinc-fallback-local-vault-key',
  ];

  const seen = new Set();
  const unique = [];
  for (const raw of candidates) {
    const clean = String(raw || '').trim();
    if (clean && !seen.has(clean)) {
      seen.add(clean);
      unique.push(clean);
    }
  }
  return unique;
}

function deriveAesKeyFromSecret(secret) {
  return crypto.createHash('sha256').update(`photobinc-vault-v1:${secret}`).digest();
}

function deriveAesKey() {
  const sources = getCandidateSecretSources();
  return deriveAesKeyFromSecret(sources[0] || 'photobinc-fallback-local-vault-key');
}

function hasDedicatedEncryptionKey() {
  return Boolean(
    process.env.CREDENTIAL_ENCRYPTION_KEY &&
      String(process.env.CREDENTIAL_ENCRYPTION_KEY).trim().length >= 16
  );
}

function isEncryptedValue(val) {
  return typeof val === 'string' && val.startsWith(CIPHER_PREFIX);
}

function encryptSecret(plaintext) {
  const clean = String(plaintext || '').trim();
  if (!clean) return '';
  if (isEncryptedValue(clean)) return clean;

  const key = deriveAesKey();
  const iv = crypto.randomBytes(IV_BYTES);
  const cipher = crypto.createCipheriv(ALGO, key, iv);
  const encrypted = Buffer.concat([cipher.update(clean, 'utf8'), cipher.final()]);
  const authTag = cipher.getAuthTag();

  return `${CIPHER_PREFIX}${iv.toString('hex')}:${authTag.toString('hex')}:${encrypted.toString('hex')}`;
}

function tryDecryptWithKey(iv, authTag, encrypted, aesKey) {
  const decipher = crypto.createDecipheriv(ALGO, aesKey, iv);
  decipher.setAuthTag(authTag);
  const decrypted = Buffer.concat([decipher.update(encrypted), decipher.final()]);
  return decrypted.toString('utf8');
}

function decryptSecretWithMeta(stored) {
  const clean = String(stored || '').trim();
  if (!clean) {
    return { value: '', decryptedWithFallback: false, corrupted: false };
  }
  if (!isEncryptedValue(clean)) {
    // Plaintext lama -> tandai agar otomatis dienkripsi ulang
    return { value: clean, decryptedWithFallback: true, corrupted: false };
  }

  const payload = clean.slice(CIPHER_PREFIX.length);
  const parts = payload.split(':');
  if (parts.length !== 3) {
    return { value: '', decryptedWithFallback: false, corrupted: true };
  }

  let iv;
  let authTag;
  let encrypted;
  try {
    iv = Buffer.from(parts[0], 'hex');
    authTag = Buffer.from(parts[1], 'hex');
    encrypted = Buffer.from(parts[2], 'hex');
    if (iv.length !== IV_BYTES || authTag.length !== 16) {
      return { value: '', decryptedWithFallback: false, corrupted: true };
    }
  } catch {
    return { value: '', decryptedWithFallback: false, corrupted: true };
  }

  const sources = getCandidateSecretSources();
  for (let i = 0; i < sources.length; i++) {
    try {
      const value = tryDecryptWithKey(iv, authTag, encrypted, deriveAesKeyFromSecret(sources[i]));
      return { value, decryptedWithFallback: i > 0, corrupted: false };
    } catch {
      // Lanjut coba kandidat secret berikutnya
    }
  }

  return { value: '', decryptedWithFallback: false, corrupted: true };
}

function decryptSecret(stored) {
  const res = decryptSecretWithMeta(stored);
  if (res.corrupted) {
    console.warn(
      '[CryptoUtil] Ciphertext kredensial tidak cocok dengan key aktif (perlu simpan ulang di /admin/payment).'
    );
  }
  return res.value;
}

function maskSecret(plaintext) {
  const clean = String(plaintext || '').trim();
  if (!clean) return '';
  if (clean.length <= 10) return '••••••••';
  return `${clean.slice(0, 8)}••••••${clean.slice(-4)}`;
}

module.exports = {
  CIPHER_PREFIX,
  hasDedicatedEncryptionKey,
  isEncryptedValue,
  encryptSecret,
  decryptSecret,
  decryptSecretWithMeta,
  maskSecret,
};