const crypto = require('crypto');

const CIPHER_PREFIX = 'enc:v1:';
const ALGO = 'aes-256-gcm';
const IV_BYTES = 12;

function getMasterSecretSource() {
  return (
    process.env.CREDENTIAL_ENCRYPTION_KEY ||
    process.env.SESSION_SECRET ||
    process.env.JWT_SECRET ||
    process.env.MONGODB_URI ||
    'photobinc-fallback-local-vault-key'
  );
}

function deriveAesKey() {
  const secret = String(getMasterSecretSource()).trim();
  return crypto.createHash('sha256').update(`photobinc-vault-v1:${secret}`).digest();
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

function decryptSecret(stored) {
  const clean = String(stored || '').trim();
  if (!clean) return '';
  if (!isEncryptedValue(clean)) {
    // Kompatibilitas mundur jika masih ada data plaintext lama sebelum migrasi
    return clean;
  }

  try {
    const payload = clean.slice(CIPHER_PREFIX.length);
    const parts = payload.split(':');
    if (parts.length !== 3) return '';

    const [ivHex, tagHex, dataHex] = parts;
    const iv = Buffer.from(ivHex, 'hex');
    const authTag = Buffer.from(tagHex, 'hex');
    const encrypted = Buffer.from(dataHex, 'hex');

    const key = deriveAesKey();
    const decipher = crypto.createDecipheriv(ALGO, key, iv);
    decipher.setAuthTag(authTag);
    const decrypted = Buffer.concat([decipher.update(encrypted), decipher.final()]);
    return decrypted.toString('utf8');
  } catch (err) {
    console.error('[CryptoUtil] Gagal dekripsi kredensial (cek CREDENTIAL_ENCRYPTION_KEY):', err.message);
    return '';
  }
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
  maskSecret,
};