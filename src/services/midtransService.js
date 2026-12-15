const crypto = require('crypto');
const dayjs = require('dayjs');
const utc = require('dayjs/plugin/utc');
const timezone = require('dayjs/plugin/timezone');
dayjs.extend(utc);
dayjs.extend(timezone);

function getCoreApiBase(environment) {
  return environment === 'production'
    ? 'https://api.midtrans.com'
    : 'https://api.sandbox.midtrans.com';
}

function buildAuthHeader(serverKey) {
  return 'Basic ' + Buffer.from(`${String(serverKey || '').trim()}:`).toString('base64');
}

function mapMidtransStatus(rawStatus) {
  const stat = String(rawStatus || '').toLowerCase().trim();
  if (['settlement', 'capture', 'success'].includes(stat)) return 'lunas';
  if (['cancel', 'deny', 'expire', 'failure'].includes(stat)) return 'cancelled';
  return 'pending';
}

function parseMidtransExpiryDate(expiryTimeStr, fallbackMinutes = 5) {
  if (expiryTimeStr) {
    try {
      const parsed = dayjs.tz(String(expiryTimeStr).trim(), 'Asia/Jakarta');
      if (parsed.isValid()) return parsed.toDate();
    } catch (_) {}
  }
  return new Date(Date.now() + Math.max(1, Number(fallbackMinutes) || 5) * 60 * 1000);
}

function isChannelNotActivatedError(resStatus, json = {}) {
  const code = String(json.status_code || resStatus || '');
  const msg = String(json.status_message || '').toLowerCase();
  return (
    code === '402' ||
    msg.includes('not activated') ||
    msg.includes('payment channel') ||
    msg.includes('acquirer')
  );
}

/**
 * Buat transaksi QRIS langsung via Midtrans Core API (/v2/charge).
 * Otomatis mencoba fallback acquirer: QRIS GoPay -> QRIS ShopeePay -> GoPay QR
 * jika salah satu channel belum diaktifkan di akun Midtrans.
 */
async function createQrisCharge({
  serverKey,
  environment = 'sandbox',
  orderId,
  amount,
  packageType = 'strip',
  itemName = 'Photobinc Session',
  expiryMinutes = 5,
}) {
  const cleanKey = String(serverKey || '').trim();
  if (!cleanKey) {
    throw new Error(
      `Server Key Midtrans (${environment === 'production' ? 'Production' : 'Sandbox'}) belum dikonfigurasi di Admin Panel.`
    );
  }

  const safeAmount = Math.max(1, Math.round(Number(amount) || 0));
  const safeExpiry = Math.min(30, Math.max(1, Math.floor(Number(expiryMinutes) || 5)));
  const orderTimeWib = dayjs().tz('Asia/Jakarta').format('YYYY-MM-DD HH:mm:ss +0700');
  const url = `${getCoreApiBase(environment)}/v2/charge`;

  const basePayload = {
    transaction_details: {
      order_id: String(orderId),
      gross_amount: safeAmount,
    },
    item_details: [
      {
        id: String(packageType || 'photobooth').slice(0, 50),
        price: safeAmount,
        quantity: 1,
        name: String(itemName || 'Photobinc Session').slice(0, 50),
      },
    ],
    customer_details: {
      first_name: 'Photobinc',
      last_name: 'Guest',
    },
    custom_expiry: {
      order_time: orderTimeWib,
      expiry_duration: safeExpiry,
      unit: 'minute',
    },
  };

  // Urutan percobaan channel QRIS yang kompatibel dengan Core API Midtrans
  const channelAttempts = [
    {
      label: 'qris_gopay',
      extra: { payment_type: 'qris', qris: { acquirer: 'gopay' } },
    },
    {
      label: 'qris_airpay_shopee',
      extra: { payment_type: 'qris', qris: { acquirer: 'airpay shopee' } },
    },
    {
      label: 'gopay_qr',
      extra: { payment_type: 'gopay' },
    },
  ];

  let lastErrMsg = '';
  let allChannelInactive = true;

  for (const attempt of channelAttempts) {
    const payload = { ...basePayload, ...attempt.extra };

    const res = await fetch(url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json',
        Authorization: buildAuthHeader(cleanKey),
      },
      body: JSON.stringify(payload),
    });

    const json = await res.json().catch(() => ({}));
    const statusCode = String(json.status_code || '');

    if (res.ok && (!statusCode || ['200', '201'].includes(statusCode))) {
      const actions = Array.isArray(json.actions) ? json.actions : [];
      const qrAction =
        actions.find((a) => a && a.name === 'generate-qr-code-v2' && a.url) ||
        actions.find((a) => a && a.name === 'generate-qr-code' && a.url) ||
        null;

      const qrString = String(json.qr_string || '').trim();
      const qrUrl = qrAction ? String(qrAction.url).trim() : '';

      if (qrString || qrUrl) {
        const expiresAt = parseMidtransExpiryDate(json.expiry_time, safeExpiry);
        return {
          transaction_id: String(json.transaction_id || ''),
          order_id: String(json.order_id || orderId),
          status_code: statusCode || '201',
          transaction_status: String(json.transaction_status || 'pending'),
          qr_string: qrString,
          qr_url: qrUrl,
          channel_used: attempt.label,
          expiry_time: String(json.expiry_time || ''),
          expires_at: expiresAt,
          expiry_seconds: safeExpiry * 60,
        };
      }
    }

    lastErrMsg =
      json.status_message ||
      (Array.isArray(json.validation_messages) ? json.validation_messages.join(', ') : '') ||
      `Midtrans QRIS gagal (HTTP ${res.status})`;

    if (isChannelNotActivatedError(res.status, json)) {
      console.warn(
        `[MidtransService] Channel ${attempt.label} tidak aktif di ${environment}, mencoba fallback berikutnya...`
      );
      continue;
    }

    // Jika error bukan karena channel nonaktif (misal auth salah / payload ditolak), hentikan segera
    allChannelInactive = false;
    throw new Error(lastErrMsg);
  }

  if (allChannelInactive) {
    const envLabel = environment === 'production' ? 'Production' : 'Sandbox';
    throw new Error(
      `Channel QRIS / GoPay Core API belum aktif di Midtrans ${envLabel}. Aktifkan QRIS/GoPay di Midtrans Dashboard (${envLabel}) atau hubungi support Midtrans.`
    );
  }

  throw new Error(lastErrMsg || 'Gagal membuat tagihan QRIS Midtrans.');
}

async function checkMidtransStatusDetail({ serverKey, environment = 'sandbox', orderId }) {
  const cleanKey = String(serverKey || '').trim();
  if (!cleanKey || !orderId) {
    return { status: 'pending', rawStatus: '', statusCode: '', transactionId: '' };
  }

  const url = `${getCoreApiBase(environment)}/v2/${encodeURIComponent(orderId)}/status`;
  const res = await fetch(url, {
    headers: { Accept: 'application/json', Authorization: buildAuthHeader(cleanKey) },
  });

  const json = await res.json().catch(() => ({}));
  const statusCode = String(json.status_code || res.status || '');

  if (statusCode === '404' || !res.ok) {
    return { status: 'pending', rawStatus: 'not_found', statusCode, transactionId: '' };
  }

  const rawStatus = String(json.transaction_status || '').toLowerCase().trim();
  return {
    status: mapMidtransStatus(rawStatus),
    rawStatus,
    statusCode,
    transactionId: String(json.transaction_id || ''),
    expiryTime: String(json.expiry_time || ''),
  };
}

async function checkMidtransStatus(params) {
  const detail = await checkMidtransStatusDetail(params);
  return detail.status;
}

async function cancelMidtransTransaction({ serverKey, environment = 'sandbox', orderId }) {
  const cleanKey = String(serverKey || '').trim();
  if (!cleanKey || !orderId) {
    return { ok: true, alreadySettled: false, rawStatus: 'no_key' };
  }

  const url = `${getCoreApiBase(environment)}/v2/${encodeURIComponent(orderId)}/cancel`;
  try {
    const res = await fetch(url, {
      method: 'POST',
      headers: { Accept: 'application/json', Authorization: buildAuthHeader(cleanKey) },
    });
    const json = await res.json().catch(() => ({}));
    const statusCode = String(json.status_code || res.status || '');
    const rawStatus = String(json.transaction_status || '').toLowerCase().trim();

    if (statusCode === '200' || rawStatus === 'cancel') {
      return { ok: true, alreadySettled: false, rawStatus: 'cancel', statusCode };
    }

    if (statusCode === '412') {
      const live = await checkMidtransStatusDetail({ serverKey: cleanKey, environment, orderId });
      if (live.status === 'lunas') {
        return { ok: false, alreadySettled: true, rawStatus: live.rawStatus, statusCode };
      }
      return { ok: true, alreadySettled: false, rawStatus: live.rawStatus || 'cancelled', statusCode };
    }

    if (statusCode === '404') {
      return { ok: true, alreadySettled: false, rawStatus: 'not_found', statusCode };
    }

    return {
      ok: false,
      alreadySettled: false,
      rawStatus: rawStatus || 'unknown',
      statusCode,
      message: json.status_message || `Cancel gagal (HTTP ${res.status})`,
    };
  } catch (err) {
    return { ok: false, alreadySettled: false, rawStatus: 'network_error', message: err.message };
  }
}

function verifyMidtransWebhookSignature({ orderId, statusCode, grossAmount, signatureKey, serverKey }) {
  const cleanKey = String(serverKey || '').trim();
  const received = String(signatureKey || '').trim().toLowerCase();
  if (!cleanKey || !received || !orderId) return false;

  const expected = crypto
    .createHash('sha512')
    .update(`${orderId}${statusCode}${grossAmount}${cleanKey}`)
    .digest('hex')
    .toLowerCase();

  try {
    const bufA = Buffer.from(received, 'utf8');
    const bufB = Buffer.from(expected, 'utf8');
    if (bufA.length !== bufB.length) return false;
    return crypto.timingSafeEqual(bufA, bufB);
  } catch (_) {
    return false;
  }
}

async function testMidtransCredentials({ serverKey, environment = 'sandbox' }) {
  const cleanKey = String(serverKey || '').trim();
  if (!cleanKey) {
    throw new Error('Server Key belum diisi.');
  }

  const url = `${getCoreApiBase(environment)}/v2/PB-CREDENTIAL-PING/status`;
  const res = await fetch(url, {
    headers: { Accept: 'application/json', Authorization: buildAuthHeader(cleanKey) },
  });
  const json = await res.json().catch(() => ({}));
  const statusCode = String(json.status_code || res.status || '');

  if (res.status === 401 || statusCode === '401') {
    throw new Error(
      `Server Key ${environment === 'production' ? 'Production' : 'Sandbox'} ditolak oleh Midtrans (401 Unauthorized).`
    );
  }

  if (statusCode === '404' || statusCode === '200') {
    return {
      ok: true,
      environment,
      message: `Kredensial Midtrans ${environment === 'production' ? 'Production' : 'Sandbox'} valid & terhubung!`,
    };
  }

  throw new Error(json.status_message || `Respon Midtrans tidak terduga (HTTP ${res.status}).`);
}

module.exports = {
  createQrisCharge,
  checkMidtransStatus,
  checkMidtransStatusDetail,
  cancelMidtransTransaction,
  verifyMidtransWebhookSignature,
  testMidtransCredentials,
};