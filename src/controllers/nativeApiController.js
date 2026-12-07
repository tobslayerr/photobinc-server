const path = require('path');
const dayjs = require('dayjs');
const utc = require('dayjs/plugin/utc');
const timezone = require('dayjs/plugin/timezone');
dayjs.extend(utc);
dayjs.extend(timezone);

const imagekit = require('../config/imagekit');
const Setting = require('../models/Setting');
const Frame = require('../models/Frame');
const Voucher = require('../models/Voucher');
const Transaction = require('../models/Transaction');
const MediaAsset = require('../models/MediaAsset');
const {
  getPrefixByType,
  getSessionAuthPool,
  uploadBufferToImageKit,
} = require('../services/mediaService');
const { createSnapTransaction, checkMidtransStatus } = require('../services/midtransService');
const {
  getActiveEvent,
  resolveEffectiveConfig,
  isPackageAllowedForEvent,
  filterFramesForEvent,
} = require('../services/eventService');

const BULAN_ID = ['Jan', 'Feb', 'Mar', 'Apr', 'Mei', 'Jun', 'Jul', 'Agu', 'Sep', 'Okt', 'Nov', 'Des'];
const MAX_STRIP_SLOTS = (Frame.LIMITS && Frame.LIMITS.strip) || 18;
const MAX_NEWS_SLOTS = (Frame.LIMITS && Frame.LIMITS.news) || 4;
const VALID_MEDIA_TYPES = new Set(['photo', 'video', 'gif', 'raw', 'print']);
const MIN_PRINT_QTY = 1;
const MAX_PRINT_QTY = 10;
const BRIDGE_ONLINE_WINDOW_MS = 18 * 1000;

function toNum(val, fallback = 0) {
  const n = Number(val);
  return Number.isFinite(n) ? n : fallback;
}

function clampPrintQty(val, fallback = 1, maxCap = MAX_PRINT_QTY) {
  const safeMax = Math.min(MAX_PRINT_QTY, Math.max(MIN_PRINT_QTY, Math.floor(Number(maxCap)) || MAX_PRINT_QTY));
  const n = Math.floor(Number(val));
  if (!Number.isFinite(n) || n < MIN_PRINT_QTY) return Math.min(safeMax, fallback);
  return Math.min(safeMax, n);
}

function parseBoolFlag(val) {
  if (val === true || val === 1) return true;
  if (typeof val === 'string') {
    return ['true', 'yes', '1', 'on'].includes(val.trim().toLowerCase());
  }
  return false;
}

function normalizeSlot(slot) {
  return {
    x: toNum(slot?.x, 0),
    y: toNum(slot?.y, 0),
    w: toNum(slot?.w, 0),
    h: toNum(slot?.h, 0),
  };
}

function inferMediaType(explicitType, filename) {
  const cleanType = String(explicitType || '').toLowerCase().trim();
  const lowerName = String(filename || '').toLowerCase();

  // Pastikan file pose HD tidak pernah tersimpan sebagai 'photo' jika pola namanya jelas 'raw'
  if (/(^|[\/_\-])(final_raw_|raw[\-_])/.test(lowerName)) return 'raw';
  if (VALID_MEDIA_TYPES.has(cleanType)) return cleanType;
  if (lowerName.endsWith('.mp4') || /(^|[\/_\-])(final_video_|live[\-_])/.test(lowerName)) return 'video';
  if (lowerName.endsWith('.gif') || /(^|[\/_\-])(final_gif_|slide[\-_])/.test(lowerName)) return 'gif';
  if (/(^|[\/_\-])(final_print_|print[\-_])/.test(lowerName)) return 'print';
  return 'photo';
}

function detectPaperType(packageName, frameInfo = '') {
  const lowPkg = String(packageName || '').toLowerCase();
  const lowFrame = String(frameInfo || '').toLowerCase();
  if (lowPkg.includes('news') || lowFrame.includes('news')) return 'news';
  return 'strip';
}

function isBridgeOnline(setting) {
  const lastSeenMs = setting?.print_bridge_last_seen_at
    ? new Date(setting.print_bridge_last_seen_at).getTime()
    : 0;
  return lastSeenMs > 0 && Date.now() - lastSeenMs <= BRIDGE_ONLINE_WINDOW_MS;
}

function buildTabletPrintMessage(trx, bridgeOnline) {
  const paperLabel = trx.auto_print_paper_type === 'news' ? 'Newspaper A4' : 'Strip 4R';
  if (trx.qr_released) {
    if (trx.auto_print_state === 'completed') return 'Foto selesai dicetak! Silakan scan QR.';
    if (trx.auto_print_state === 'printing') return 'Printer sedang mencetak foto Anda! Silakan scan QR.';
    return 'Siap! Silakan scan QR untuk mengunduh foto.';
  }
  switch (trx.auto_print_state) {
    case 'waiting_paper':
      return `Menunggu operator memasukkan kertas ${paperLabel}...`;
    case 'claimed':
      return `Mengirim foto ke printer ${paperLabel}...`;
    case 'queued':
      return bridgeOnline
        ? `Mengantrekan cetakan ${paperLabel} ke printer...`
        : 'Menghubungkan ke printer otomatis...';
    case 'error':
      return 'Printer perlu bantuan operator sebentar...';
    default:
      return 'Menyiapkan QR Code & cetakan foto...';
  }
}

function getSafeFreePaymentMethod() {
  const enumVals = Transaction.schema?.path('payment_method')?.enumValues || [];
  if (enumVals.length === 0 || enumVals.includes('gratis')) return 'gratis';
  return 'voucher';
}

function formatWibReadable(unixSec) {
  const d = dayjs.unix(unixSec).tz('Asia/Jakarta');
  return `${d.format('DD')} ${BULAN_ID[d.month()]} ${d.format('YYYY, HH:mm')} WIB`;
}

function formatWibSql(unixSec) {
  return dayjs.unix(unixSec).tz('Asia/Jakarta').format('YYYY-MM-DD HH:mm:ss');
}

function getBaseUrl(req) {
  if (process.env.BASE_URL) return process.env.BASE_URL.replace(/\/+$/, '');
  const proto = req.headers['x-forwarded-proto'] || req.protocol || 'https';
  return `${proto}://${req.get('host')}`;
}

// 1. GET /wp-json/photobooth/v1/config (Terintegrasi Event Mode CMS)
exports.getConfig = async (req, res) => {
  try {
    res.set('Cache-Control', 'no-store, no-cache, must-revalidate, max-age=0');
    const setting = await Setting.getGlobal();
    const activeEvent = await getActiveEvent(setting);
    const effective = resolveEffectiveConfig(setting, activeEvent);
    const isFreeMode = effective.isFreeMode;

    const sessionPool = await imagekit.getSessionAccountPool(setting);
    const activeStorage = sessionPool[0] || imagekit.getPrimaryAccount();

    return res.json({
      success: true,
      data: {
        timer: setting.timer,
        prices: {
          strip: isFreeMode ? 0 : effective.prices.strip,
          news: isFreeMode ? 0 : effective.prices.news,
          strip_promo: isFreeMode ? 0 : effective.prices.strip_promo,
        },
        addon_strip_price: isFreeMode ? 0 : effective.prices.addon_strip,
        addon_news_price: isFreeMode ? 0 : effective.prices.addon_news,
        payment: {
          environment: setting.environment,
          client_key: setting.midtrans_client_key,
          use_midtrans: isFreeMode ? 'no' : setting.use_midtrans,
          free_mode: isFreeMode,
          manual_qris_url: effective.qrisUrl,
          qris_url: effective.qrisUrl,
        },
        voucher_config: {
          expiry_iso: setting.global_voucher_expiry_iso,
          expiry_ts: setting.global_voucher_expiry_ts,
          expiry_label: setting.global_voucher_expiry_label,
          allow_vouchers: effective.allowVouchers,
        },
        auto_print: {
          enabled: Boolean(setting.auto_print_enabled),
          mode: setting.auto_print_mode || 'both',
          wait_qr: Boolean(setting.auto_print_wait_qr),
          qr_timeout_sec: toNum(setting.auto_print_qr_timeout_sec, 45),
          bridge_online: isBridgeOnline(setting),
        },
        storage: {
          provider: 'imagekit',
          active_account_id: activeStorage.id || 'primary',
          public_key: activeStorage.publicKey || process.env.IMAGEKIT_PUBLIC_KEY || '',
          url_endpoint: activeStorage.urlEndpoint || process.env.IMAGEKIT_URL_ENDPOINT || '',
          folder: '/photobooth/sessions',
          failover_enabled: sessionPool.length > 1,
          pool_count: sessionPool.length,
        },
        // Payload lengkap Event Mode CMS untuk HomeScreen, Moodboard Tablet, & Filter Paket
        event: effective.eventPayload,
      },
    });
  } catch (err) {
    return res.status(500).json({ success: false, message: err.message });
  }
};

// 2. GET /wp-json/photobooth/v1/frames (Terfilter Otomatis oleh Event Aktif)
exports.getFrames = async (req, res) => {
  try {
    res.set('Cache-Control', 'no-store, no-cache, must-revalidate, max-age=0');
    const [setting, rawStripDocs, rawNewsDocs] = await Promise.all([
      Setting.getGlobal(),
      Frame.find({
        type: 'strip',
        original_id: { $gte: 1, $lte: MAX_STRIP_SLOTS },
        active: true,
        url: { $ne: '' },
      })
        .sort({ order: 1, original_id: 1 })
        .lean(),
      Frame.find({
        type: 'news',
        original_id: { $gte: 1, $lte: MAX_NEWS_SLOTS },
        active: true,
        url: { $ne: '' },
      })
        .sort({ order: 1, original_id: 1 })
        .lean(),
    ]);

    const activeEvent = await getActiveEvent(setting);
    const { stripDocs, newsDocs } = filterFramesForEvent(rawStripDocs, rawNewsDocs, activeEvent);

    const strip = stripDocs.map((f) => ({
      original_id: f.original_id,
      order: f.order,
      url: f.url,
      w: toNum(f.w, 1200),
      h: toNum(f.h, 1800),
      shots: 3,
      slots: {
        p1: normalizeSlot(f.slots?.p1),
        p2: normalizeSlot(f.slots?.p2),
        p3: normalizeSlot(f.slots?.p3),
        p4: normalizeSlot(f.slots?.p4),
        p5: normalizeSlot(f.slots?.p5),
        p6: normalizeSlot(f.slots?.p6),
      },
    }));

    const news = newsDocs.map((f) => ({
      original_id: f.original_id,
      order: f.order,
      url: f.url,
      digital_url: f.digital_url || f.url,
      w: toNum(f.w, 1200),
      h: toNum(f.h, 1600),
      shots: 2,
      slots: {
        p1: normalizeSlot(f.slots?.p1),
        p2: normalizeSlot(f.slots?.p2),
      },
    }));

    return res.json({ success: true, data: { strip, news } });
  } catch (err) {
    return res.status(500).json({ success: false, message: err.message });
  }
};

// 3. POST /wp-json/photobooth/v1/voucher/validate
exports.validateVoucher = async (req, res) => {
  try {
    const rawCode = String(req.body.code || '').toUpperCase().replace(/[^A-Z0-9-]/g, '');
    const rawPkg = String(req.body.package || 'strip').toLowerCase().trim();
    const clientTs = parseInt(req.body.client_timestamp, 10);
    const nowUnix = clientTs > 1700000000 ? clientTs : Math.floor(Date.now() / 1000);

    const setting = await Setting.getGlobal();
    const activeEvent = await getActiveEvent(setting);
    const effective = resolveEffectiveConfig(setting, activeEvent);

    if (!isPackageAllowedForEvent(rawPkg, effective.allowedPackages)) {
      return res.status(400).json({
        success: false,
        message: 'Paket yang dipilih tidak tersedia pada event aktif saat ini.',
      });
    }

    // Jika Mode Gratis aktif (baik global maupun dari Event Mode), langsung lolos tanpa memakai kuota voucher
    if (effective.isFreeMode) {
      const isNews = rawPkg === 'news' || rawPkg === 'newspaper';
      const origPrice = isNews ? effective.prices.news : effective.prices.strip;
      return res.json({
        success: true,
        data: {
          code: rawCode || 'FREE-MODE',
          voucher_code: rawCode || 'FREE-MODE',
          type: 'free',
          is_free: true,
          original_price: origPrice,
          discount: origPrice,
          discount_amount: origPrice,
          final_price: 0,
          message: 'Mode Gratis sedang aktif! Langsung masuk ke sesi foto tanpa membayar.',
        },
      });
    }

    if (!effective.allowVouchers) {
      return res.status(400).json({
        success: false,
        message: 'Penggunaan kode voucher dinonaktifkan untuk event ini.',
      });
    }

    if (rawPkg === 'strip_promo') {
      return res.status(400).json({
        success: false,
        message: 'Paket Strip Promo tidak dapat digabungkan dengan kode voucher.',
      });
    }

    if (!rawCode) {
      return res.status(400).json({ success: false, message: 'Masukkan kode voucher terlebih dahulu.' });
    }

    const voucher = await Voucher.findOne({ code: rawCode });
    if (!voucher) {
      return res.status(404).json({ success: false, message: 'Kode voucher tidak ditemukan atau tidak valid.' });
    }

    if (voucher.usage_count >= voucher.usage_limit) {
      return res.status(400).json({ success: false, message: 'Maaf, kode voucher ini sudah pernah digunakan.' });
    }

    const expiryTs = voucher.expiry_ts > 0 ? voucher.expiry_ts : setting.global_voucher_expiry_ts;
    if (expiryTs > 0 && nowUnix > expiryTs) {
      return res.status(400).json({ success: false, message: 'Masa berlaku kode voucher ini sudah berakhir.' });
    }

    const isNews = rawPkg === 'news' || rawPkg === 'newspaper';
    const originalPrice = isNews ? effective.prices.news : effective.prices.strip;
    const discountEligible = isNews ? voucher.amount_news : voucher.amount_strip;

    let discount = 0;
    let finalPrice = originalPrice;
    let isFree = false;

    if (voucher.type === 'free') {
      discount = originalPrice;
      finalPrice = 0;
      isFree = true;
    } else if (discountEligible > 0) {
      discount = Math.min(originalPrice, discountEligible);
      finalPrice = Math.max(0, originalPrice - discount);
      if (finalPrice === 0) isFree = true;
    } else {
      return res.status(400).json({
        success: false,
        message: 'Kode voucher ini tidak berlaku untuk paket yang Anda pilih.',
      });
    }

    return res.json({
      success: true,
      data: {
        code: voucher.code,
        voucher_code: voucher.code,
        type: isFree ? 'free' : 'discount',
        is_free: isFree,
        original_price: originalPrice,
        discount,
        discount_amount: discount,
        final_price: finalPrice,
        message: isFree
          ? 'Voucher Gratis 1 lembar valid!'
          : `Voucher valid! Potongan Rp ${discount.toLocaleString('id-ID')} (1x potong)`,
      },
    });
  } catch (err) {
    return res.status(500).json({ success: false, message: err.message });
  }
};

// 4. POST /wp-json/photobooth/v1/transaction/create
exports.createTransaction = async (req, res) => {
  try {
    const setting = await Setting.getGlobal();
    const activeEvent = await getActiveEvent(setting);
    const effective = resolveEffectiveConfig(setting, activeEvent);
    const isFreeMode = effective.isFreeMode;

    const rawPkg = String(req.body.package || 'strip').toLowerCase().trim();
    const voucherCode = String(req.body.voucher_code || '').toUpperCase().replace(/[^A-Z0-9-]/g, '');

    const printQty = clampPrintQty(req.body.print_qty ?? req.body.qty, 1, effective.maxPrintQty);
    const isAddon = parseBoolFlag(req.body.is_addon);
    const parentOrderId = req.body.parent_order_id ? String(req.body.parent_order_id).trim() : null;
    const frameInfo = String(req.body.frame_info || '').trim();

    if (!isPackageAllowedForEvent(rawPkg, effective.allowedPackages)) {
      return res.status(400).json({
        success: false,
        message: 'Paket yang dipilih tidak tersedia pada event aktif saat ini.',
      });
    }

    if (isAddon && !effective.allowAddonReprint) {
      return res.status(400).json({
        success: false,
        message: 'Fitur cetak tambahan dinonaktifkan pada event ini.',
      });
    }

    const clientTs = parseInt(req.body.client_timestamp, 10);
    const nowUnix = clientTs > 1700000000 ? clientTs : Math.floor(Date.now() / 1000);
    const clientDatetimeWib = req.body.client_datetime_wib || formatWibReadable(nowUnix);
    const clientSqlDatetime = /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/.test(req.body.client_sql_datetime || '')
      ? req.body.client_sql_datetime
      : formatWibSql(nowUnix);

    let packageType = 'strip';
    let unitPrice = isAddon ? effective.prices.addon_strip : effective.prices.strip;
    let chosenPackageLabel = 'Classic Strip';

    if (rawPkg === 'news' || rawPkg === 'newspaper') {
      packageType = 'news';
      unitPrice = isAddon ? effective.prices.addon_news : effective.prices.news;
      chosenPackageLabel = 'Newspaper';
    } else if (rawPkg === 'strip_promo') {
      packageType = 'strip_promo';
      unitPrice = isAddon ? effective.prices.addon_strip : effective.prices.strip_promo;
      chosenPackageLabel = 'Photostrip Promo';
    }

    const originalSubtotal = unitPrice * printQty;

    let finalPrice = originalSubtotal;
    let discountAmount = 0;
    let isFree = false;
    let voucherApplied = false;
    let appliedVoucherType = '';

    if (isFreeMode) {
      finalPrice = 0;
      discountAmount = originalSubtotal;
      isFree = true;
      appliedVoucherType = 'free_mode';
    } else if (voucherCode && !isAddon) {
      if (!effective.allowVouchers) {
        return res.status(400).json({
          success: false,
          message: 'Kode voucher tidak berlaku pada event ini.',
        });
      }

      if (packageType === 'strip_promo') {
        return res.status(400).json({
          success: false,
          message: 'Paket Strip Promo tidak dapat digabungkan dengan voucher.',
        });
      }

      const voucher = await Voucher.findOne({ code: voucherCode });
      if (!voucher) {
        return res.status(404).json({ success: false, message: 'Kode voucher tidak ditemukan atau tidak valid.' });
      }

      const expiryTs = voucher.expiry_ts > 0 ? voucher.expiry_ts : setting.global_voucher_expiry_ts;
      if (expiryTs > 0 && nowUnix > expiryTs) {
        return res.status(400).json({ success: false, message: 'Masa berlaku kode voucher ini sudah berakhir.' });
      }

      const discountToApply = packageType === 'news' ? toNum(voucher.amount_news, 0) : toNum(voucher.amount_strip, 0);

      if (voucher.type === 'free') {
        discountAmount = unitPrice;
        finalPrice = Math.max(0, originalSubtotal - unitPrice);
        isFree = finalPrice === 0;
        appliedVoucherType = 'free';
      } else if (voucher.type === 'discount' && discountToApply > 0) {
        discountAmount = Math.min(originalSubtotal, discountToApply);
        finalPrice = Math.max(0, originalSubtotal - discountAmount);
        isFree = finalPrice === 0;
        appliedVoucherType = 'discount';
      } else {
        return res.status(400).json({
          success: false,
          message: 'Kode voucher ini tidak berlaku untuk paket yang Anda pilih.',
        });
      }

      const claimed = await Voucher.findOneAndUpdate(
        {
          _id: voucher._id,
          $expr: { $lt: ['$usage_count', '$usage_limit'] },
        },
        {
          $inc: { usage_count: 1 },
          $set: { used_package: `${chosenPackageLabel} (${printQty}x)`, used_at: clientDatetimeWib },
        },
        { new: true }
      );

      if (!claimed) {
        return res.status(400).json({
          success: false,
          message: 'Kode voucher ini baru saja digunakan. Tidak dapat diklaim dua kali.',
        });
      }
      voucherApplied = true;
    }

    const rand3 = Math.floor(100 + Math.random() * 900);
    const prefixTag = isAddon ? 'PB-ADDON' : 'PB-APP';
    const orderId = `${prefixTag}-${packageType.toUpperCase()}-${nowUnix}${rand3}`;
    const initialStatus = isFree ? 'lunas' : 'pending';

    const labelParts = [packageType];
    if (isAddon) labelParts.push('(CETAK ULANG)');
    if (printQty > 1) labelParts.push(`(${printQty}x)`);
    if (isFreeMode) {
      labelParts.push('(MODE GRATIS)');
    } else if (voucherApplied) {
      labelParts.push(`(Voucher ${appliedVoucherType === 'free' ? 'GRATIS 1x' : 'DISKON'}: ${voucherCode})`);
    }
    const dbPackageName = labelParts.join(' ');

    const paymentMethod = isFreeMode
      ? getSafeFreePaymentMethod()
      : isFree
        ? 'voucher'
        : 'qris';

    await Transaction.create({
      order_id: orderId,
      parent_order_id: parentOrderId,
      is_addon: isAddon,
      event_id: activeEvent ? activeEvent._id : null,
      event_slug: activeEvent ? activeEvent.slug : '',
      event_name: activeEvent ? activeEvent.name : '',
      package_name: dbPackageName,
      frame_info: frameInfo,
      unit_price: isFreeMode ? 0 : unitPrice,
      original_amount: isFreeMode ? 0 : originalSubtotal,
      discount_amount: isFreeMode ? 0 : discountAmount,
      voucher_code: voucherApplied ? voucherCode : '',
      amount: finalPrice,
      status: initialStatus,
      payment_method: paymentMethod,
      print_qty: printQty,
      printed_count: 0,
      printed_steps: Array(printQty).fill(false),
      print_status: 0,
      auto_print_state: 'none',
      auto_print_paper_type: packageType === 'news' ? 'news' : 'strip',
      created_at_wib: clientSqlDatetime,
    });

    if (!isFree && setting.use_midtrans === 'yes' && setting.midtrans_server_key) {
      const token = await createSnapTransaction({
        serverKey: setting.midtrans_server_key,
        environment: setting.environment,
        orderId,
        amount: finalPrice,
        packageType,
        itemName: `${chosenPackageLabel}${isAddon ? ' Cetak Ulang' : ''} (${printQty}x)`,
      });

      return res.json({
        success: true,
        data: {
          is_manual: false,
          free_mode: false,
          token,
          order_id: orderId,
          parent_order_id: parentOrderId,
          is_addon: isAddon,
          package: packageType,
          qty: printQty,
          print_qty: printQty,
          unit_price: unitPrice,
          voucher_code: voucherApplied ? voucherCode : '',
          voucher_type: appliedVoucherType,
          original_price: originalSubtotal,
          discount: discountAmount,
          final_price: finalPrice,
          price: finalPrice,
          is_free: false,
          status: initialStatus,
          message: 'Silakan selesaikan pembayaran melalui Midtrans.',
        },
      });
    }

    return res.json({
      success: true,
      data: {
        is_manual: true,
        free_mode: isFreeMode,
        qris_url: isFreeMode ? '' : effective.qrisUrl,
        order_id: orderId,
        parent_order_id: parentOrderId,
        is_addon: isAddon,
        package: packageType,
        qty: printQty,
        print_qty: printQty,
        unit_price: isFreeMode ? 0 : unitPrice,
        voucher_code: voucherApplied ? voucherCode : '',
        voucher_type: appliedVoucherType,
        original_price: isFreeMode ? 0 : originalSubtotal,
        discount: isFreeMode ? 0 : discountAmount,
        final_price: finalPrice,
        price: finalPrice,
        is_free: isFree,
        status: initialStatus,
        message: isFreeMode
          ? 'Mode Gratis aktif! Silakan langsung masuk ke sesi foto tanpa perlu membayar!'
          : isFree
            ? 'Selamat! Voucher Gratis 1 lembar berhasil diklaim. Langsung masuk ke sesi foto!'
            : voucherApplied
              ? `Potongan Rp ${discountAmount.toLocaleString('id-ID')} diterapkan. Total bayar (${printQty} lembar): Rp ${finalPrice.toLocaleString('id-ID')}`
              : `Silakan selesaikan pembayaran (${printQty} lembar) melalui kasir/QRIS.`,
      },
    });
  } catch (err) {
    return res.status(500).json({ success: false, message: err.message });
  }
};

// 5. GET /wp-json/photobooth/v1/transaction/check?order_id=...
exports.checkPayment = async (req, res) => {
  try {
    res.set('Cache-Control', 'no-store, no-cache, must-revalidate, max-age=0');
    const orderId = String(req.query.order_id || '').trim();
    if (!orderId) {
      return res.json({ success: true, data: { status: 'pending' } });
    }

    const trx = await Transaction.findOne({ order_id: orderId });
    if (!trx) {
      return res.json({ success: true, data: { status: 'pending' } });
    }

    const st = String(trx.status || '').toLowerCase();
    if (['lunas', 'success', 'settlement', 'capture'].includes(st)) {
      return res.json({ success: true, data: { status: 'lunas', print_qty: trx.print_qty || 1 } });
    }
    if (['cancelled', 'cancel', 'failed'].includes(st)) {
      return res.json({ success: true, data: { status: 'cancelled' } });
    }

    const setting = await Setting.getGlobal();
    if (setting.use_midtrans === 'yes' && setting.midtrans_server_key) {
      const liveStatus = await checkMidtransStatus({
        serverKey: setting.midtrans_server_key,
        environment: setting.environment,
        orderId,
      });
      if (liveStatus === 'lunas' || liveStatus === 'cancelled') {
        trx.status = liveStatus;
        await trx.save();
        return res.json({ success: true, data: { status: liveStatus, print_qty: trx.print_qty || 1 } });
      }
    }

    return res.json({ success: true, data: { status: 'pending' } });
  } catch (err) {
    return res.status(500).json({ success: false, message: err.message });
  }
};

// 6A. GET /wp-json/photobooth/v1/media/imagekit-auth (Pool Signature Multi-Account Direct Upload)
exports.getImageKitAuth = async (req, res) => {
  try {
    res.set('Cache-Control', 'no-store, no-cache, must-revalidate, max-age=0');
    const accounts = await getSessionAuthPool();
    if (!accounts.length) {
      return res.status(500).json({
        success: false,
        message: 'Tidak ada akun ImageKit aktif yang terkonfigurasi.',
      });
    }

    const first = accounts[0];
    return res.json({
      success: true,
      data: {
        accountId: first.id,
        label: first.label,
        token: first.token,
        expire: first.expire,
        signature: first.signature,
        publicKey: first.publicKey,
        urlEndpoint: first.urlEndpoint,
        folder: first.folder,
        accounts,
      },
    });
  } catch (err) {
    return res.status(500).json({ success: false, message: err.message });
  }
};

// 6B. POST /wp-json/photobooth/v1/media/register (Catat URL + fileId + storage_account_id ke MongoDB)
exports.registerUploadedMedia = async (req, res) => {
  try {
    const { filename, url, fileId, type, storage_account_id } = req.body;
    if (!filename || !url) {
      return res.status(400).json({ success: false, message: 'filename dan url wajib diisi.' });
    }

    let resolvedAccountId = String(storage_account_id || '').trim();
    if (!resolvedAccountId) {
      const matched = await imagekit.getAccountByUrl(url);
      resolvedAccountId = matched ? matched.id : 'primary';
    }

    const resolvedType = inferMediaType(type, filename);

    const asset = await MediaAsset.findOneAndUpdate(
      { filename },
      {
        $set: {
          filename,
          url,
          fileId: fileId || '',
          storage_account_id: resolvedAccountId,
          type: resolvedType,
          is_print_source: resolvedType === 'print',
        },
      },
      { upsert: true, new: true }
    );

    return res.json({
      success: true,
      data: {
        filename: asset.filename,
        url: asset.url,
        fileId: asset.fileId,
        storage_account_id: asset.storage_account_id,
      },
    });
  } catch (err) {
    return res.status(500).json({ success: false, message: err.message });
  }
};

// 6C. POST /wp-json/photobooth/v1/media/upload (Fallback Multipart + Auto-Failover Multi-ImageKit)
exports.uploadMediaFallback = async (req, res) => {
  try {
    if (!req.file) {
      return res.status(400).json({ success: false, message: 'Tidak ada file media yang dikirim.' });
    }

    const fileType = String(req.body.file_type || 'photo').toLowerCase();
    const ext = (path.extname(req.file.originalname || '').replace('.', '') || 'jpg').toLowerCase();
    const prefix = getPrefixByType(fileType);
    const filename = `${prefix}${Math.floor(Date.now() / 1000)}-${Math.floor(1000 + Math.random() * 9000)}.${ext}`;

    const uploaded = await uploadBufferToImageKit(req.file.buffer, filename, '/photobooth/sessions');
    const resolvedType = inferMediaType(fileType, uploaded.filename);

    await MediaAsset.findOneAndUpdate(
      { filename: uploaded.filename },
      {
        $set: {
          filename: uploaded.filename,
          url: uploaded.url,
          fileId: uploaded.fileId,
          storage_account_id: uploaded.storage_account_id || 'primary',
          type: resolvedType,
          is_print_source: resolvedType === 'print',
        },
      },
      { upsert: true }
    );

    return res.json({
      success: true,
      data: {
        url: uploaded.url,
        filename: uploaded.filename,
        storage_account_id: uploaded.storage_account_id || 'primary',
      },
    });
  } catch (err) {
    return res.status(500).json({ success: false, message: err.message });
  }
};

// 7. POST /wp-json/photobooth/v1/session/finalize (Sekaligus mendaftarkan ke antrean Auto-Print, Gerbang QR, & Kunci Event)
exports.finalizeSession = async (req, res) => {
  try {
    const orderId = String(req.body.order_id || '').trim();
    const parentOrderId = req.body.parent_order_id ? String(req.body.parent_order_id).trim() : null;
    const isAddon = parseBoolFlag(req.body.is_addon) || Boolean(parentOrderId);
    const pkg = String(req.body.package || 'strip').trim();
    const frameInfo = String(req.body.frame_info || '').trim();
    const filesArray = Array.isArray(req.body.files)
      ? req.body.files.map((f) => String(f).trim()).filter(Boolean)
      : [];
    const printFilename = String(req.body.print_filename || '').trim();

    if (!orderId || (filesArray.length === 0 && !printFilename)) {
      return res.status(400).json({ success: false, message: 'Data order_id atau files tidak lengkap.' });
    }

    const nowUnix = Math.floor(Date.now() / 1000);
    const clientSqlDatetime = /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/.test(req.body.client_sql_datetime || '')
      ? req.body.client_sql_datetime
      : formatWibSql(nowUnix);

    const effectiveFiles = filesArray.length > 0 ? filesArray : [printFilename];
    const allLookupNames = printFilename ? [...new Set([...effectiveFiles, printFilename])] : [...effectiveFiles];

    const [assetDocs, setting, existingOrder] = await Promise.all([
      MediaAsset.find({ filename: { $in: allLookupNames } }).lean(),
      Setting.getGlobal(),
      Transaction.findOne({ order_id: orderId }),
    ]);

    const activeEvent = await getActiveEvent(setting);
    const effective = resolveEffectiveConfig(setting, activeEvent);

    const assetMap = new Map(assetDocs.map((a) => [a.filename, a]));

    const mediaAssets = effectiveFiles.map((fname) => {
      const found = assetMap.get(fname);
      return {
        filename: fname,
        url: found ? found.url : '',
        fileId: found ? found.fileId : '',
        storage_account_id: found ? (found.storage_account_id || 'primary') : 'primary',
        type: found ? inferMediaType(found.type, fname) : inferMediaType('', fname),
      };
    });

    // Tentukan file sumber cetak (prioritas print_filename, fallback ke asset print/photo)
    const fallbackPrintAsset =
      mediaAssets.find((a) => a.type === 'print' && a.url) ||
      mediaAssets.find((a) => a.type === 'photo' && a.url) ||
      mediaAssets[0] ||
      null;
    const printAsset = printFilename ? assetMap.get(printFilename) : null;
    const printUrl = printAsset ? printAsset.url : (fallbackPrintAsset?.url || '');
    const printFileId = printAsset ? printAsset.fileId : (fallbackPrintAsset?.fileId || '');
    const printStorageAccountId = printAsset
      ? (printAsset.storage_account_id || 'primary')
      : (fallbackPrintAsset?.storage_account_id || 'primary');

    // Jangan timpa order_id MediaAsset milik transaksi induk ketika ini adalah add-on cetak ulang
    if (!isAddon) {
      await MediaAsset.updateMany({ filename: { $in: allLookupNames } }, { $set: { order_id: orderId } });
    } else {
      await MediaAsset.updateMany(
        {
          filename: { $in: allLookupNames },
          $or: [{ order_id: { $exists: false } }, { order_id: '' }, { order_id: null }],
        },
        { $set: { order_id: orderId } }
      );
    }

    const allFilesStr = effectiveFiles.join(',');
    const encodedFiles = Buffer.from(allFilesStr, 'utf8').toString('base64');
    const baseUrl = getBaseUrl(req);
    const masterLink = `${baseUrl}/download-foto?oid=${encodeURIComponent(orderId)}&f=${encodeURIComponent(encodedFiles)}`;

    const resolvedQty = clampPrintQty(
      req.body.print_qty ?? req.body.qty ?? existingOrder?.print_qty,
      1,
      effective.maxPrintQty
    );

    // Tentukan status antrean Auto-Print & apakah QR ditahan sampai printer mencetak
    const paperType = detectPaperType(pkg || existingOrder?.package_name, frameInfo || existingOrder?.frame_info);
    const activeMode = setting.auto_print_mode || 'both';
    const matchesActiveMode = activeMode === 'both' || activeMode === paperType;
    const shouldAutoPrint = Boolean(setting.auto_print_enabled) && matchesActiveMode && Boolean(printUrl);
    const shouldHoldQr = shouldAutoPrint && Boolean(setting.auto_print_wait_qr);

    const autoPrintFields = {
      auto_print_state: shouldAutoPrint ? 'queued' : 'none',
      auto_print_paper_type: paperType,
      auto_print_current_copy: 0,
      auto_print_copies_remaining: shouldAutoPrint ? resolvedQty : 0,
      auto_print_attempts: 0,
      auto_print_claimed_by: '',
      auto_print_claimed_at: null,
      auto_print_started_at: null,
      auto_print_completed_at: null,
      auto_print_printer_status: shouldAutoPrint ? 'QUEUED' : 'MANUAL',
      auto_print_error: '',
      qr_released: !shouldHoldQr,
      qr_released_by: shouldHoldQr ? '' : 'auto_disabled',
      qr_released_at: shouldHoldQr ? null : new Date(),
    };

    if (existingOrder) {
      existingOrder.parent_order_id = parentOrderId || existingOrder.parent_order_id;
      existingOrder.is_addon = Boolean(isAddon || existingOrder.is_addon);
      if (!existingOrder.event_id && activeEvent) {
        existingOrder.event_id = activeEvent._id;
        existingOrder.event_slug = activeEvent.slug || '';
        existingOrder.event_name = activeEvent.name || '';
      }
      existingOrder.frame_info = frameInfo || existingOrder.frame_info;
      existingOrder.status = 'lunas';
      existingOrder.media_link = masterLink;
      existingOrder.all_files = allFilesStr;
      existingOrder.print_url = printUrl;
      existingOrder.print_file_id = printFileId;
      existingOrder.print_storage_account_id = printStorageAccountId;
      existingOrder.print_qty = resolvedQty;
      existingOrder.printed_count = 0;
      existingOrder.printed_steps = Array(resolvedQty).fill(false);
      existingOrder.print_status = 0;
      existingOrder.media_assets = mediaAssets;
      Object.assign(existingOrder, autoPrintFields);
      await existingOrder.save();
    } else {
      const isFreeMode = effective.isFreeMode;

      let unitPrice = effective.prices.strip;
      if (pkg === 'news') unitPrice = effective.prices.news;
      else if (pkg === 'strip_promo') unitPrice = effective.prices.strip_promo;

      const totalAmount = isFreeMode ? 0 : unitPrice * resolvedQty;

      await Transaction.create({
        order_id: orderId,
        parent_order_id: parentOrderId,
        is_addon: isAddon,
        event_id: activeEvent ? activeEvent._id : null,
        event_slug: activeEvent ? activeEvent.slug : '',
        event_name: activeEvent ? activeEvent.name : '',
        package_name: `${pkg}${isAddon ? ' (CETAK ULANG)' : ''}${resolvedQty > 1 ? ` (${resolvedQty}x)` : ''}${isFreeMode ? ' (MODE GRATIS)' : ''}`,
        frame_info: frameInfo,
        unit_price: isFreeMode ? 0 : unitPrice,
        original_amount: totalAmount,
        discount_amount: 0,
        voucher_code: '',
        amount: totalAmount,
        status: 'lunas',
        payment_method: isFreeMode ? getSafeFreePaymentMethod() : 'qris',
        media_link: masterLink,
        all_files: allFilesStr,
        print_url: printUrl,
        print_file_id: printFileId,
        print_storage_account_id: printStorageAccountId,
        print_qty: resolvedQty,
        printed_count: 0,
        printed_steps: Array(resolvedQty).fill(false),
        print_status: 0,
        created_at_wib: clientSqlDatetime,
        media_assets: mediaAssets,
        ...autoPrintFields,
      });
    }

    return res.json({
      success: true,
      data: {
        message: 'Sesi berhasil disimpan',
        download_url: masterLink,
        print_qty: resolvedQty,
        auto_print_state: autoPrintFields.auto_print_state,
        auto_print_paper_type: paperType,
        wait_for_print: shouldHoldQr,
        qr_released: !shouldHoldQr,
        qr_timeout_sec: toNum(setting.auto_print_qr_timeout_sec, 45),
        bridge_online: isBridgeOnline(setting),
        event_id: activeEvent ? String(activeEvent._id) : null,
      },
    });
  } catch (err) {
    return res.status(500).json({ success: false, message: err.message });
  }
};

// 8. GET /wp-json/photobooth/v1/session/print-status?order_id=... (Polling layar loading QR tablet)
exports.getPrintStatus = async (req, res) => {
  try {
    res.set('Cache-Control', 'no-store, no-cache, must-revalidate, max-age=0');
    const orderId = String(req.query.order_id || '').trim();
    if (!orderId) {
      return res.status(400).json({ success: false, message: 'order_id wajib diisi.' });
    }

    const [trx, setting] = await Promise.all([
      Transaction.findOne({ order_id: orderId })
        .select(
          'order_id media_link print_qty printed_count print_status auto_print_state auto_print_paper_type auto_print_current_copy auto_print_printer_status auto_print_error qr_released qr_released_by'
        )
        .lean(),
      Setting.getGlobal(),
    ]);

    if (!trx) {
      return res.status(404).json({ success: false, message: 'Transaksi tidak ditemukan.' });
    }

    const bridgeOnline = isBridgeOnline(setting);
    const qrReleased =
      Boolean(trx.qr_released) ||
      trx.print_status === 1 ||
      ['printing', 'completed', 'skipped', 'none'].includes(trx.auto_print_state || 'none') ||
      !setting.auto_print_enabled ||
      !setting.auto_print_wait_qr;

    return res.json({
      success: true,
      data: {
        order_id: trx.order_id,
        auto_print_state: trx.auto_print_state || 'none',
        paper_type: trx.auto_print_paper_type || 'strip',
        print_qty: trx.print_qty || 1,
        printed_count: trx.printed_count || 0,
        current_copy: trx.auto_print_current_copy || 0,
        printer_status: trx.auto_print_printer_status || '',
        error: trx.auto_print_error || '',
        qr_released: qrReleased,
        qr_released_by: trx.qr_released_by || (qrReleased ? 'printer' : ''),
        download_url: trx.media_link || '',
        bridge_online: bridgeOnline,
        qr_timeout_sec: toNum(setting.auto_print_qr_timeout_sec, 45),
        message: buildTabletPrintMessage({ ...trx, qr_released: qrReleased }, bridgeOnline),
      },
    });
  } catch (err) {
    return res.status(500).json({ success: false, message: err.message });
  }
};

// 9. POST /wp-json/photobooth/v1/session/release-qr-timeout (Pengaman batas waktu di tablet)
exports.releaseQrOnTimeout = async (req, res) => {
  try {
    const orderId = String(req.body.order_id || '').trim();
    if (!orderId) {
      return res.status(400).json({ success: false, message: 'order_id wajib diisi.' });
    }

    const trx = await Transaction.findOne({ order_id: orderId });
    if (!trx) {
      return res.status(404).json({ success: false, message: 'Transaksi tidak ditemukan.' });
    }

    if (!trx.qr_released) {
      trx.qr_released = true;
      trx.qr_released_by = 'timeout';
      trx.qr_released_at = new Date();
      await trx.save();
    }

    return res.json({
      success: true,
      data: {
        order_id: trx.order_id,
        qr_released: true,
        qr_released_by: trx.qr_released_by,
        download_url: trx.media_link || '',
      },
    });
  } catch (err) {
    return res.status(500).json({ success: false, message: err.message });
  }
};