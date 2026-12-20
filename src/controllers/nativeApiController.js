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
const {
  createQrisCharge,
  checkMidtransStatusDetail,
  cancelMidtransTransaction,
  verifyMidtransWebhookSignature,
} = require('../services/midtransService');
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
const HARD_MAX_PRINT_QTY = 100;
const BRIDGE_ONLINE_WINDOW_MS = 18 * 1000;

function toNum(val, fallback = 0) {
  const n = Number(val);
  return Number.isFinite(n) ? n : fallback;
}

function clampPrintQty(val, fallback = 1, maxCap = HARD_MAX_PRINT_QTY) {
  const safeMax = Math.min(
    HARD_MAX_PRINT_QTY,
    Math.max(MIN_PRINT_QTY, Math.floor(Number(maxCap)) || HARD_MAX_PRINT_QTY)
  );
  const n = Math.floor(Number(val));
  if (!Number.isFinite(n) || n < MIN_PRINT_QTY) return Math.min(safeMax, fallback);
  return Math.min(safeMax, n);
}

// Konversi otomatis kelipatan 2 Strip (2, 4, 6, 8...) -> lembar kertas 4R (1, 2, 3, 4...) untuk printer
function resolveRequestedPrintQty(body = {}, packageType = 'strip', fallback = 1, maxCap = HARD_MAX_PRINT_QTY) {
  const isNews = packageType === 'news' || packageType === 'newspaper';
  if (body.print_qty !== undefined && body.print_qty !== null && body.print_qty !== '') {
    return clampPrintQty(body.print_qty, fallback, maxCap);
  }
  if (!isNews && body.strip_count !== undefined && body.strip_count !== null && body.strip_count !== '') {
    const strips = Math.floor(Number(body.strip_count));
    if (Number.isFinite(strips) && strips >= 2) {
      return clampPrintQty(Math.round(strips / 2), fallback, maxCap);
    }
  }
  if (body.qty !== undefined && body.qty !== null && body.qty !== '') {
    return clampPrintQty(body.qty, fallback, maxCap);
  }
  return clampPrintQty(fallback, 1, maxCap);
}

function parseNonNegInt(val, fallback = 0) {
  const n = Math.floor(Number(val));
  if (!Number.isFinite(n) || n < 0) return fallback;
  return n;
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

function normalizeAllowedPackage(val) {
  const s = String(val || 'both').toLowerCase().trim();
  if (s === 'brush_snap') return 'strip';
  if (s === 'strip' || s === 'news' || s === 'both') return s;
  return 'both';
}

function intersectAllowedPackages(a, b) {
  const left = normalizeAllowedPackage(a);
  const right = normalizeAllowedPackage(b);
  if (left === 'both') return right;
  if (right === 'both') return left;
  return left === right ? left : null;
}

function isPackageAllowedByVoucher(packageType, voucherAllowed) {
  const v = normalizeAllowedPackage(voucherAllowed);
  const p = String(packageType || 'strip').toLowerCase().trim();
  if (v === 'both') return true;
  if (v === 'strip') return p === 'strip' || p === 'strip_promo' || p === 'brush_snap';
  if (v === 'news') return p === 'news' || p === 'newspaper';
  return true;
}

// Resolve konfigurasi efektif paket Brush & Snap (Mode Event override Mode Reguler)
function resolveBrushSnapConfig(setting, activeEvent, effective) {
  const regPrice = Math.max(0, toNum(setting?.price_brush_snap, 25000));
  const regTimer = Math.min(600, Math.max(0, Math.floor(toNum(setting?.brush_snap_draw_timer_sec, 90))));

  if (activeEvent) {
    const op = activeEvent.operational || {};
    const onlyBrushSnap = op.allowed_packages === 'brush_snap';
    const enabled = Boolean(op.brush_snap_enabled || onlyBrushSnap);
    const isFree = Boolean(effective.isFreeMode || op.brush_snap_free);
    const useCustom = Boolean(op.use_custom_prices);
    const basePrice = useCustom ? Math.max(0, toNum(op.price_brush_snap, regPrice)) : regPrice;
    const baseAddon = useCustom ? Math.max(0, toNum(op.addon_brush_snap_price, basePrice)) : basePrice;
    const drawTimerSec = Math.min(
      600,
      Math.max(0, Math.floor(toNum(op.brush_snap_draw_timer_sec, regTimer)))
    );

    return {
      enabled,
      only_brush_snap: onlyBrushSnap,
      is_free: isFree,
      price: isFree ? 0 : basePrice,
      addon_price: isFree ? 0 : baseAddon,
      draw_timer_sec: drawTimerSec,
      canvas_w: 3750,
      canvas_h: 5625,
      paper_type: 'strip',
      shots: 3,
    };
  }

  const enabled = Boolean(setting?.brush_snap_enabled);
  const isFree = Boolean(effective.isFreeMode || setting?.brush_snap_free);
  return {
    enabled,
    only_brush_snap: false,
    is_free: isFree,
    price: isFree ? 0 : regPrice,
    addon_price: isFree ? 0 : regPrice,
    draw_timer_sec: regTimer,
    canvas_w: 3750,
    canvas_h: 5625,
    paper_type: 'strip',
    shots: 3,
  };
}

function isRequestedPackageAllowed(rawPkg, effective, brushSnapCfg) {
  const p = String(rawPkg || '').toLowerCase().trim();
  if (p === 'brush_snap') {
    return Boolean(brushSnapCfg.enabled);
  }
  if (brushSnapCfg.only_brush_snap) {
    return false;
  }
  return isPackageAllowedForEvent(p, effective.allowedPackages);
}

function formatAllowedPackageLabel(allowedPkg) {
  if (allowedPkg === 'strip') return 'Strip 4R';
  if (allowedPkg === 'news') return 'Newspaper A4';
  return 'Strip 4R & Newspaper A4';
}

function extractVoucherCodes(body = {}) {
  const out = [];
  const pushItem = (val) => {
    if (Array.isArray(val)) {
      val.forEach(pushItem);
    } else if (typeof val === 'string' && val.trim()) {
      val.split(/[\s,;]+/).forEach((part) => {
        const clean = String(part || '').toUpperCase().replace(/[^A-Z0-9-]/g, '').trim();
        if (clean) out.push(clean);
      });
    }
  };

  if (Array.isArray(body.voucher_codes) && body.voucher_codes.length > 0) {
    pushItem(body.voucher_codes);
  } else if (Array.isArray(body.codes) && body.codes.length > 0) {
    pushItem(body.codes);
  } else if (typeof body.voucher_codes === 'string' && body.voucher_codes.trim()) {
    pushItem(body.voucher_codes);
  } else if (typeof body.codes === 'string' && body.codes.trim()) {
    pushItem(body.codes);
  } else if (typeof body.voucher_code === 'string' && body.voucher_code.trim()) {
    pushItem(body.voucher_code);
  } else if (typeof body.code === 'string' && body.code.trim()) {
    pushItem(body.code);
  }

  return out;
}

async function validateVoucherBatch({
  codes,
  rawPkgInput,
  isAutoPkg,
  nowUnix,
  setting,
  activeEvent,
  effective,
}) {
  if (!codes || codes.length === 0) {
    return { ok: false, status: 400, message: 'Masukkan kode voucher terlebih dahulu.' };
  }

  if (codes.length > 1 && !effective.allowMultiVoucher) {
    return {
      ok: false,
      status: 400,
      message: 'Event ini hanya mengizinkan 1 kode voucher per sesi foto.',
    };
  }

  const seen = new Set();
  for (const c of codes) {
    if (seen.has(c)) {
      return {
        ok: false,
        status: 400,
        message: `Kode voucher ${c} sudah dimasukkan di sesi ini (tidak boleh ganda).`,
      };
    }
    seen.add(c);
  }

  const docs = await Voucher.find({ code: { $in: codes } }).lean();
  const docMap = new Map(docs.map((d) => [d.code, d]));

  let combinedAllowedPkg = normalizeAllowedPackage(effective.allowedPackages);
  let totalQtyStrip = 0;
  let totalQtyNews = 0;
  let freeSheetsStrip = 0;
  let freeSheetsNews = 0;
  let discountSumStrip = 0;
  let discountSumNews = 0;
  let hasFreeType = false;
  let hasDiscountType = false;
  const orderedVouchers = [];

  for (const code of codes) {
    const voucher = docMap.get(code);
    if (!voucher) {
      return {
        ok: false,
        status: 404,
        message: `Kode voucher "${code}" tidak ditemukan atau tidak valid.`,
      };
    }

    if (voucher.usage_count >= voucher.usage_limit) {
      return {
        ok: false,
        status: 400,
        message: `Maaf, kode voucher "${code}" sudah pernah digunakan.`,
      };
    }

    const expiryTs = voucher.expiry_ts > 0 ? voucher.expiry_ts : setting.global_voucher_expiry_ts;
    if (expiryTs > 0 && nowUnix > expiryTs) {
      return {
        ok: false,
        status: 400,
        message: `Masa berlaku kode voucher "${code}" sudah berakhir.`,
      };
    }

    if (voucher.event_id) {
      const voucherEvId = String(voucher.event_id);
      const activeEvId = activeEvent ? String(activeEvent._id) : '';
      if (!activeEvId || voucherEvId !== activeEvId) {
        return {
          ok: false,
          status: 400,
          message: voucher.event_name
            ? `Kode voucher "${code}" khusus untuk event "${voucher.event_name}".`
            : `Kode voucher "${code}" tidak berlaku pada event yang sedang aktif.`,
        };
      }
    }

    const vAllowedPkg = normalizeAllowedPackage(voucher.allowed_package);
    const nextCombined = intersectAllowedPackages(combinedAllowedPkg, vAllowedPkg);
    if (!nextCombined) {
      return {
        ok: false,
        status: 400,
        message:
          codes.length > 1
            ? `Kode "${code}" khusus untuk ${formatAllowedPackageLabel(vAllowedPkg)} dan tidak bisa digabung dengan voucher paket lain dalam 1 sesi.`
            : `Voucher "${code}" hanya untuk paket ${formatAllowedPackageLabel(vAllowedPkg)}, tidak cocok dengan paket event aktif.`,
      };
    }
    combinedAllowedPkg = nextCombined;

    if (!isAutoPkg && !isPackageAllowedByVoucher(rawPkgInput, vAllowedPkg)) {
      return {
        ok: false,
        status: 400,
        message: `Kode voucher "${code}" hanya berlaku untuk paket ${formatAllowedPackageLabel(vAllowedPkg)}.`,
      };
    }

    const vQtyStrip = clampPrintQty(voucher.qty_strip, 1, HARD_MAX_PRINT_QTY);
    const vQtyNews = clampPrintQty(voucher.qty_news, 1, HARD_MAX_PRINT_QTY);
    const vAmtStrip = Math.max(0, toNum(voucher.amount_strip, 0));
    const vAmtNews = Math.max(0, toNum(voucher.amount_news, 0));

    totalQtyStrip += vQtyStrip;
    totalQtyNews += vQtyNews;

    if (voucher.type === 'free') {
      hasFreeType = true;
      freeSheetsStrip += vQtyStrip;
      freeSheetsNews += vQtyNews;
    } else {
      hasDiscountType = true;
      discountSumStrip += vAmtStrip;
      discountSumNews += vAmtNews;
    }

    orderedVouchers.push({
      _id: voucher._id,
      code: voucher.code,
      type: voucher.type,
      allowed_package: vAllowedPkg,
      qty_strip: vQtyStrip,
      strip_count: vQtyStrip * 2,
      qty_news: vQtyNews,
      amount_strip: vAmtStrip,
      amount_news: vAmtNews,
      remaining_uses: Math.max(0, (voucher.usage_limit || 1) - (voucher.usage_count || 0)),
    });
  }

  totalQtyStrip = Math.min(HARD_MAX_PRINT_QTY, Math.max(MIN_PRINT_QTY, totalQtyStrip));
  totalQtyNews = Math.min(HARD_MAX_PRINT_QTY, Math.max(MIN_PRINT_QTY, totalQtyNews));

  return {
    ok: true,
    combinedAllowedPkg,
    orderedVouchers,
    totalQtyStrip,
    totalStripCount: totalQtyStrip * 2,
    totalQtyNews,
    freeSheetsStrip: Math.min(HARD_MAX_PRINT_QTY, freeSheetsStrip),
    freeSheetsNews: Math.min(HARD_MAX_PRINT_QTY, freeSheetsNews),
    discountSumStrip,
    discountSumNews,
    hasFreeType,
    hasDiscountType,
  };
}

function inferMediaType(explicitType, filename) {
  const cleanType = String(explicitType || '').toLowerCase().trim();
  const lowerName = String(filename || '').toLowerCase();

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

function isSkipAutoPrintMode(setting) {
  return !Boolean(setting?.auto_print_enabled) && !Boolean(setting?.auto_print_wait_qr);
}

function countGalleryAssets(mediaAssets = []) {
  return (mediaAssets || []).filter((a) => String(a?.type || '').toLowerCase() !== 'print').length;
}

function buildAutoPrintFields(setting, paperType, resolvedQty, hasPrintUrl) {
  const skipAutoMode = isSkipAutoPrintMode(setting);
  const activeMode = setting.auto_print_mode || 'both';
  const matchesActiveMode = activeMode === 'both' || activeMode === paperType;
  const shouldAutoPrint = !skipAutoMode && Boolean(setting.auto_print_enabled) && matchesActiveMode && Boolean(hasPrintUrl);
  const shouldHoldQr = shouldAutoPrint && Boolean(setting.auto_print_wait_qr);

  if (skipAutoMode) {
    return {
      skipAutoMode: true,
      shouldAutoPrint: false,
      shouldHoldQr: false,
      autoPrintFields: {
        auto_print_state: 'skipped',
        auto_print_paper_type: paperType,
        auto_print_current_copy: 0,
        auto_print_copies_remaining: resolvedQty,
        auto_print_attempts: 0,
        auto_print_claimed_by: '',
        auto_print_claimed_at: null,
        auto_print_started_at: null,
        auto_print_completed_at: null,
        auto_print_printer_status: 'SKIPPED_AUTO_MODE',
        auto_print_error: '',
        qr_released: true,
        qr_released_by: 'operator_bypass',
        qr_released_at: new Date(),
      },
    };
  }

  return {
    skipAutoMode: false,
    shouldAutoPrint,
    shouldHoldQr,
    autoPrintFields: {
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
    },
  };
}

function mergeMediaAssets(existingList = [], incomingList = []) {
  const map = new Map();

  for (const item of existingList || []) {
    const fname = String(item?.filename || '').trim();
    if (!fname) continue;
    map.set(fname, {
      filename: fname,
      url: item.url || '',
      fileId: item.fileId || '',
      storage_account_id: item.storage_account_id || 'primary',
      type: inferMediaType(item.type, fname),
    });
  }

  for (const item of incomingList || []) {
    const fname = String(item?.filename || '').trim();
    if (!fname) continue;
    const prev = map.get(fname);
    map.set(fname, {
      filename: fname,
      url: item.url || prev?.url || '',
      fileId: item.fileId || prev?.fileId || '',
      storage_account_id: item.storage_account_id || prev?.storage_account_id || 'primary',
      type: inferMediaType(item.type || prev?.type, fname),
    });
  }

  return Array.from(map.values());
}

function buildTabletPrintMessage(trx, bridgeOnline) {
  const paperLabel = trx.auto_print_paper_type === 'news' ? 'Newspaper A4' : 'Strip 4R';
  if (trx.qr_released) {
    if (trx.auto_print_state === 'completed') return 'Foto selesai dicetak! Silakan scan QR.';
    if (trx.auto_print_state === 'printing') return 'Printer sedang mencetak foto Anda! Silakan scan QR.';
    if (trx.auto_print_state === 'skipped') return 'Mode tanpa cetak otomatis aktif. Silakan scan QR.';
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

async function rollbackClaimedVouchers(claimedDocs, orderId) {
  for (const c of claimedDocs || []) {
    await Voucher.updateOne(
      { _id: c._id, usage_count: { $gt: 0 } },
      {
        $inc: { usage_count: -1 },
        $pull: { used_order_ids: orderId },
      }
    ).catch(() => {});
  }
}

// Kembalikan kuota voucher jika transaksi pending dibatalkan / kedaluwarsa (idempoten)
async function rollbackOrderVouchers(trx) {
  if (!trx || !trx.order_id) return;
  const codes =
    Array.isArray(trx.voucher_codes) && trx.voucher_codes.length > 0
      ? trx.voucher_codes
      : trx.voucher_code
        ? String(trx.voucher_code).split(/[\s,;]+/).map((s) => s.trim()).filter(Boolean)
        : [];
  if (codes.length === 0) return;

  await Voucher.updateMany(
    {
      code: { $in: codes },
      usage_count: { $gt: 0 },
      $or: [{ used_order_ids: trx.order_id }, { used_order_id: trx.order_id }],
    },
    {
      $inc: { usage_count: -1 },
      $pull: { used_order_ids: trx.order_id },
    }
  ).catch(() => {});
}

// 1. GET /wp-json/photobooth/v1/config (Terintegrasi 3 Mode Pembayaran, Event CMS, Multi-Voucher, & Brush & Snap)
exports.getConfig = async (req, res) => {
  try {
    res.set('Cache-Control', 'no-store, no-cache, must-revalidate, max-age=0');
    const setting = await Setting.getGlobal();
    const activeEvent = await getActiveEvent(setting);
    const effective = resolveEffectiveConfig(setting, activeEvent);
    const brushSnapCfg = resolveBrushSnapConfig(setting, activeEvent, effective);
    const isFreeMode = effective.isFreeMode;
    const isVoucherOnlyMode = Boolean(effective.isVoucherOnlyMode);
    const paymentMode = effective.paymentMode || 'manual_qris_cash';
    const usesMidtrans =
      !isFreeMode && !isVoucherOnlyMode && paymentMode !== 'manual_qris_cash';

    const sessionPool = await imagekit.getSessionAccountPool(setting);
    const activeStorage = sessionPool[0] || imagekit.getPrimaryAccount();

    return res.json({
      success: true,
      data: {
        timer: setting.timer,
        strip_step: 2,
        default_strip_count: 2,
        max_print_qty: effective.maxPrintQty,
        prices: {
          strip: isFreeMode ? 0 : effective.prices.strip,
          news: isFreeMode ? 0 : effective.prices.news,
          strip_promo: isFreeMode ? 0 : effective.prices.strip_promo,
          brush_snap: brushSnapCfg.price,
        },
        addon_strip_price: isFreeMode ? 0 : effective.prices.addon_strip,
        addon_news_price: isFreeMode ? 0 : effective.prices.addon_news,
        addon_brush_snap_price: brushSnapCfg.addon_price,
        brush_snap: brushSnapCfg,
        payment: {
          environment: effective.midtransEnvironment,
          payment_mode: paymentMode,
          payment_expiry_minutes: effective.paymentExpiryMinutes,
          midtrans_ready: effective.midtransReady,
          client_key: '',
          use_midtrans: usesMidtrans ? 'yes' : 'no',
          access_mode: effective.accessMode,
          free_mode: isFreeMode,
          voucher_only_mode: isVoucherOnlyMode,
          allow_addon_reprint: effective.allowAddonReprint,
          show_pre_session_qty_hint: effective.showPreSessionQtyHint,
          manual_qris_url: effective.qrisUrl,
          qris_url: effective.qrisUrl,
        },
        voucher_config: {
          expiry_iso: setting.global_voucher_expiry_iso,
          expiry_ts: setting.global_voucher_expiry_ts,
          expiry_label: setting.global_voucher_expiry_label,
          allow_vouchers: effective.allowVouchers,
          allow_multi_voucher: effective.allowMultiVoucher,
          voucher_only_mode: isVoucherOnlyMode,
          voucher_scanner_source: effective.voucherScannerSource,
        },
        auto_print: {
          enabled: Boolean(setting.auto_print_enabled),
          mode: setting.auto_print_mode || 'both',
          wait_qr: Boolean(setting.auto_print_wait_qr),
          skip_auto_print_mode: isSkipAutoPrintMode(setting),
          print_first_enabled: setting.print_first_enabled !== false,
          print_first_supported: true,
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
        event: effective.eventPayload,
      },
    });
  } catch (err) {
    return res.status(500).json({ success: false, message: err.message });
  }
};

// 2. GET /wp-json/photobooth/v1/frames (Terfilter Event Aktif & Dinamis 2–3 Kotak Newspaper)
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

    const news = newsDocs.map((f) => {
      const p1 = normalizeSlot(f.slots?.p1);
      const p2 = normalizeSlot(f.slots?.p2);
      const p3 = normalizeSlot(f.slots?.p3);
      const hasP3 = p3.w > 0 && p3.h > 0;

      return {
        original_id: f.original_id,
        order: f.order,
        url: f.url,
        digital_url: f.digital_url || f.url,
        w: toNum(f.w, 1200),
        h: toNum(f.h, 1600),
        shots: hasP3 ? 3 : 2,
        slots: hasP3 ? { p1, p2, p3 } : { p1, p2 },
      };
    });

    return res.json({ success: true, data: { strip, news } });
  } catch (err) {
    return res.status(500).json({ success: false, message: err.message });
  }
};

// 3. POST /wp-json/photobooth/v1/voucher/validate
exports.validateVoucher = async (req, res) => {
  try {
    const codes = extractVoucherCodes(req.body);
    const rawPkgInput = String(req.body.package || '').toLowerCase().trim();
    const isAutoPkg = !rawPkgInput || rawPkgInput === 'auto' || rawPkgInput === 'both';
    const clientTs = parseInt(req.body.client_timestamp, 10);
    const nowUnix = clientTs > 1700000000 ? clientTs : Math.floor(Date.now() / 1000);

    const setting = await Setting.getGlobal();
    const activeEvent = await getActiveEvent(setting);
    const effective = resolveEffectiveConfig(setting, activeEvent);
    const brushSnapCfg = resolveBrushSnapConfig(setting, activeEvent, effective);
    const isVoucherOnly = Boolean(effective.isVoucherOnlyMode);

    if (!isAutoPkg && !isRequestedPackageAllowed(rawPkgInput, effective, brushSnapCfg)) {
      return res.status(400).json({
        success: false,
        message: 'Paket yang dipilih tidak tersedia saat ini.',
      });
    }

    if (effective.isFreeMode || (rawPkgInput === 'brush_snap' && brushSnapCfg.is_free)) {
      const targetPkg = isAutoPkg
        ? (effective.allowedPackages === 'news' ? 'news' : 'strip')
        : rawPkgInput;
      const isNews = targetPkg === 'news' || targetPkg === 'newspaper';
      const origPrice =
        targetPkg === 'brush_snap'
          ? brushSnapCfg.price
          : isNews
            ? effective.prices.news
            : effective.prices.strip;
      const singleCode = codes[0] || 'FREE-MODE';
      return res.json({
        success: true,
        data: {
          code: singleCode,
          voucher_code: singleCode,
          codes: [singleCode],
          voucher_codes: [singleCode],
          voucher_count: 1,
          vouchers: [],
          type: 'free',
          is_free: true,
          allowed_package: targetPkg === 'brush_snap' ? 'strip' : effective.allowedPackages,
          qty_strip: 1,
          strip_count: 2,
          qty_news: 1,
          locked_qty: false,
          voucher_only_mode: false,
          original_price: origPrice,
          discount: origPrice,
          discount_amount: origPrice,
          final_price: 0,
          message: 'Mode Gratis sedang aktif! Langsung masuk ke sesi foto tanpa membayar.',
        },
      });
    }

    if (!effective.allowVouchers && !isVoucherOnly) {
      return res.status(400).json({
        success: false,
        message: 'Penggunaan kode voucher dinonaktifkan untuk event ini.',
      });
    }

    if (rawPkgInput === 'strip_promo') {
      return res.status(400).json({
        success: false,
        message: 'Paket Strip Promo tidak dapat digabungkan dengan kode voucher.',
      });
    }

    const batch = await validateVoucherBatch({
      codes,
      rawPkgInput,
      isAutoPkg,
      nowUnix,
      setting,
      activeEvent,
      effective,
    });

    if (!batch.ok) {
      return res.status(batch.status).json({ success: false, message: batch.message });
    }

    const {
      combinedAllowedPkg,
      orderedVouchers,
      totalQtyStrip,
      totalStripCount,
      totalQtyNews,
      freeSheetsStrip,
      freeSheetsNews,
      discountSumStrip,
      discountSumNews,
      hasFreeType,
    } = batch;

    const resolvedPkg = !isAutoPkg
      ? (rawPkgInput === 'newspaper' ? 'news' : rawPkgInput)
      : (combinedAllowedPkg === 'news' ? 'news' : 'strip');
    const isNews = resolvedPkg === 'news';
    const unitPrice =
      resolvedPkg === 'brush_snap'
        ? brushSnapCfg.price
        : isNews
          ? effective.prices.news
          : effective.prices.strip;
    const voucherPkgSheets = isNews ? totalQtyNews : totalQtyStrip;

    const requestedQty = isVoucherOnly
      ? voucherPkgSheets
      : resolveRequestedPrintQty(req.body, resolvedPkg, Math.max(1, voucherPkgSheets), HARD_MAX_PRINT_QTY);

    const originalSubtotal = unitPrice * requestedQty;
    let discount = 0;
    let finalPrice = originalSubtotal;
    let isFree = false;

    if (isVoucherOnly) {
      discount = originalSubtotal;
      finalPrice = 0;
      isFree = true;
    } else {
      if (!isAutoPkg) {
        for (const v of orderedVouchers) {
          if (v.type === 'discount') {
            const elig = isNews ? v.amount_news : v.amount_strip;
            if (elig <= 0) {
              return res.status(400).json({
                success: false,
                message: `Kode voucher "${v.code}" tidak memiliki potongan untuk paket yang Anda pilih.`,
              });
            }
          }
        }
      } else if (!hasFreeType && Math.max(discountSumStrip, discountSumNews) <= 0) {
        return res.status(400).json({
          success: false,
          message: 'Kode voucher tidak memiliki potongan nominal yang valid.',
        });
      }

      const coveredFreeSheets = Math.min(requestedQty, isNews ? freeSheetsNews : freeSheetsStrip);
      const freeDiscount = coveredFreeSheets * unitPrice;
      const nominalDiscount =
        isAutoPkg && combinedAllowedPkg === 'both'
          ? Math.max(discountSumStrip, discountSumNews)
          : isNews
            ? discountSumNews
            : discountSumStrip;

      discount = Math.min(originalSubtotal, freeDiscount + nominalDiscount);
      finalPrice = Math.max(0, originalSubtotal - discount);
      isFree = finalPrice === 0;
    }

    const voucherCount = orderedVouchers.length;
    const joinedCodes = orderedVouchers.map((v) => v.code).join(', ');
    const quotaSummary =
      combinedAllowedPkg === 'strip'
        ? `${totalStripCount} Strip (${totalQtyStrip} lbr 4R)`
        : combinedAllowedPkg === 'news'
          ? `${totalQtyNews} Lembar Koran A4`
          : `${totalStripCount} Strip atau ${totalQtyNews} Koran A4`;

    const msg = isVoucherOnly
      ? `${voucherCount} E-Voucher valid! Paket ${formatAllowedPackageLabel(combinedAllowedPkg)} • Total Jatah: ${quotaSummary}.`
      : isFree
        ? `${voucherCount} Voucher Gratis valid! Jatah gratis: ${isNews ? `${totalQtyNews} lbr Koran` : `${totalStripCount} Strip (${totalQtyStrip} lbr 4R)`}.`
        : `${voucherCount} Voucher valid! Total potongan Rp ${discount.toLocaleString('id-ID')}.`;

    return res.json({
      success: true,
      data: {
        code: orderedVouchers[0].code,
        voucher_code: joinedCodes,
        codes: orderedVouchers.map((v) => v.code),
        voucher_codes: orderedVouchers.map((v) => v.code),
        voucher_count: voucherCount,
        vouchers: orderedVouchers.map(({ _id, ...rest }) => rest),
        type: isFree || (hasFreeType && !batch.hasDiscountType) ? 'free' : 'discount',
        voucher_type: hasFreeType && !batch.hasDiscountType ? 'free' : 'discount',
        is_free: isFree,
        allowed_package: combinedAllowedPkg,
        voucher_allowed_package: combinedAllowedPkg,
        recommended_package: combinedAllowedPkg === 'both' ? '' : combinedAllowedPkg,
        qty_strip: totalQtyStrip,
        strip_count: totalStripCount,
        qty_news: totalQtyNews,
        free_sheets_strip: freeSheetsStrip,
        free_sheets_news: freeSheetsNews,
        discount_sum_strip: discountSumStrip,
        discount_sum_news: discountSumNews,
        locked_qty: isVoucherOnly,
        locked_print_qty: isVoucherOnly ? voucherPkgSheets : null,
        free_sheets: isVoucherOnly ? voucherPkgSheets : isNews ? freeSheetsNews : freeSheetsStrip,
        voucher_only_mode: isVoucherOnly,
        allow_multi_voucher: effective.allowMultiVoucher,
        remaining_uses: Math.min(...orderedVouchers.map((v) => v.remaining_uses)),
        original_price: originalSubtotal,
        unit_price: unitPrice,
        discount,
        discount_amount: discount,
        final_price: finalPrice,
        message: msg,
      },
    });
  } catch (err) {
    return res.status(500).json({ success: false, message: err.message });
  }
};

// 4. POST /wp-json/photobooth/v1/transaction/create
//    Mendukung 3 Mode Pembayaran:
//    - manual_qris_cash: QRIS image + Cash -> ACC Operator
//    - midtrans_qris: Midtrans Core API QRIS (auto-fallback Snap QRIS, 5 menit, tanpa ACC Operator)
//    - midtrans_qris_cash: Hybrid (pilihan `payment_channel`: 'cash' -> ACC Operator, 'midtrans_qris' -> auto Midtrans)
exports.createTransaction = async (req, res) => {
  let claimedDocs = [];
  let orderId = '';

  try {
    const setting = await Setting.getGlobal();
    const activeEvent = await getActiveEvent(setting);
    const effective = resolveEffectiveConfig(setting, activeEvent);
    const brushSnapCfg = resolveBrushSnapConfig(setting, activeEvent, effective);
    const isFreeMode = effective.isFreeMode;
    const isVoucherOnlyMode = Boolean(effective.isVoucherOnlyMode);

    const rawPkg = String(req.body.package || 'strip').toLowerCase().trim();
    const requestedChannel = String(req.body.payment_channel || '').toLowerCase().trim();
    const voucherCodes = extractVoucherCodes(req.body);

    const isAddon = parseBoolFlag(req.body.is_addon);
    const parentOrderId = req.body.parent_order_id ? String(req.body.parent_order_id).trim() : null;
    const frameInfo = String(req.body.frame_info || '').trim();

    if (!isRequestedPackageAllowed(rawPkg, effective, brushSnapCfg)) {
      return res.status(400).json({
        success: false,
        message: 'Paket yang dipilih tidak tersedia saat ini.',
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
    } else if (rawPkg === 'brush_snap') {
      packageType = 'brush_snap';
      unitPrice = isAddon ? brushSnapCfg.addon_price : brushSnapCfg.price;
      chosenPackageLabel = 'Brush & Snap 4R';
    }

    const isPkgFreeMode = isFreeMode || (packageType === 'brush_snap' && brushSnapCfg.is_free);

    const rand3 = Math.floor(100 + Math.random() * 900);
    const prefixTag = isAddon ? 'PB-ADDON' : 'PB-APP';
    orderId = `${prefixTag}-${packageType.toUpperCase()}-${nowUnix}${rand3}`;

    let printQty = resolveRequestedPrintQty(req.body, packageType, 1, effective.maxPrintQty);

    if (isVoucherOnlyMode && !isPkgFreeMode && !isAddon && voucherCodes.length === 0) {
      return res.status(400).json({
        success: false,
        message: 'Event ini menggunakan Mode Wajib E-Voucher. Silakan masukkan kode voucher terlebih dahulu.',
      });
    }

    let originalSubtotal = unitPrice * printQty;
    let finalPrice = originalSubtotal;
    let discountAmount = 0;
    let isFree = false;
    let voucherApplied = false;
    let appliedVoucherType = '';
    let claimedCodeList = [];

    if (isPkgFreeMode) {
      finalPrice = 0;
      discountAmount = originalSubtotal;
      isFree = true;
      appliedVoucherType = isFreeMode ? 'free_mode' : 'brush_snap_free';
    } else if (voucherCodes.length > 0 && !isAddon) {
      if (!effective.allowVouchers && !isVoucherOnlyMode) {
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

      const batch = await validateVoucherBatch({
        codes: voucherCodes,
        rawPkgInput: packageType,
        isAutoPkg: false,
        nowUnix,
        setting,
        activeEvent,
        effective,
      });

      if (!batch.ok) {
        return res.status(batch.status).json({ success: false, message: batch.message });
      }

      const isNews = packageType === 'news';
      const totalVoucherSheets = isNews ? batch.totalQtyNews : batch.totalQtyStrip;

      if (isVoucherOnlyMode) {
        printQty = totalVoucherSheets;
        originalSubtotal = unitPrice * printQty;
        discountAmount = originalSubtotal;
        finalPrice = 0;
        isFree = true;
        appliedVoucherType = 'event_voucher';
      } else {
        for (const v of batch.orderedVouchers) {
          if (v.type === 'discount') {
            const elig = isNews ? v.amount_news : v.amount_strip;
            if (elig <= 0) {
              return res.status(400).json({
                success: false,
                message: `Kode voucher "${v.code}" tidak berlaku untuk paket yang Anda pilih.`,
              });
            }
          }
        }

        const requestedMaxCap = Math.max(effective.maxPrintQty, totalVoucherSheets);
        printQty = resolveRequestedPrintQty(req.body, packageType, 1, requestedMaxCap);
        originalSubtotal = unitPrice * printQty;

        const coveredFreeSheets = Math.min(printQty, isNews ? batch.freeSheetsNews : batch.freeSheetsStrip);
        const freeDiscount = coveredFreeSheets * unitPrice;
        const nominalDiscount = isNews ? batch.discountSumNews : batch.discountSumStrip;

        discountAmount = Math.min(originalSubtotal, freeDiscount + nominalDiscount);
        finalPrice = Math.max(0, originalSubtotal - discountAmount);
        isFree = finalPrice === 0;
        appliedVoucherType = batch.hasFreeType && !batch.hasDiscountType ? 'free' : 'discount';
      }

      const usedQtyLabel =
        packageType === 'news'
          ? `${printQty} lbr A4`
          : `${printQty * 2} Strip (${printQty} lbr 4R)`;
      const usedPkgNote =
        batch.orderedVouchers.length > 1
          ? `${chosenPackageLabel} (${usedQtyLabel} • ${batch.orderedVouchers.length} Voucher)`
          : `${chosenPackageLabel} (${usedQtyLabel})`;

      for (const v of batch.orderedVouchers) {
        const claimed = await Voucher.findOneAndUpdate(
          {
            _id: v._id,
            $expr: { $lt: ['$usage_count', '$usage_limit'] },
          },
          {
            $inc: { usage_count: 1 },
            $set: {
              used_package: usedPkgNote,
              used_at: clientDatetimeWib,
              used_order_id: orderId,
            },
            $addToSet: { used_order_ids: orderId },
          },
          { new: true }
        );

        if (!claimed) {
          await rollbackClaimedVouchers(claimedDocs, orderId);
          claimedDocs = [];
          return res.status(400).json({
            success: false,
            message: `Kode voucher "${v.code}" baru saja digunakan. Tidak dapat diklaim dua kali.`,
          });
        }
        claimedDocs.push(claimed);
      }

      claimedCodeList = claimedDocs.map((c) => c.code);
      voucherApplied = true;
    }

    const initialStatus = isFree ? 'lunas' : 'pending';
    const stripCount = packageType === 'news' ? printQty : printQty * 2;
    const joinedVoucherCode = claimedCodeList.join(', ');
    const qtyDisplayText =
      packageType === 'news'
        ? `${printQty} lembar koran`
        : `${stripCount} strip (${printQty} lembar 4R)`;

    const labelParts = [packageType];
    if (isAddon) labelParts.push('(CETAK ULANG)');
    if (packageType !== 'news') {
      labelParts.push(`(${stripCount} Strip / ${printQty}x 4R)`);
    } else if (printQty > 1) {
      labelParts.push(`(${printQty}x)`);
    }
    if (isPkgFreeMode) {
      labelParts.push('(MODE GRATIS)');
    } else if (voucherApplied) {
      const vTag =
        appliedVoucherType === 'event_voucher'
          ? 'E-VOUCHER'
          : appliedVoucherType === 'free'
            ? 'GRATIS'
            : 'DISKON';
      const countPrefix = claimedCodeList.length > 1 ? `${claimedCodeList.length}x ` : '';
      labelParts.push(`(${countPrefix}Voucher ${vTag}: ${joinedVoucherCode})`);
    }
    const dbPackageName = labelParts.join(' ');

    // Tentukan channel & alur pembayaran aktif
    const activePaymentMode = effective.paymentMode || 'manual_qris_cash';
    const expiryMinutes = effective.paymentExpiryMinutes || 5;

    let resolvedPaymentMode = activePaymentMode;
    let resolvedPaymentChannel = 'manual_qris';
    let requiresOperatorApproval = true;
    let paymentMethod = 'qris';

    let midtransEnv = '';
    let midtransTxId = '';
    let midtransQrString = '';
    let midtransQrUrl = '';
    let midtransFlow = 'core_api';
    let snapToken = '';
    let snapRedirectUrl = '';
    let midtransRawStatus = '';
    let paymentExpiresAt = null;
    let expirySeconds = expiryMinutes * 60;

    if (isFree) {
      resolvedPaymentMode = isPkgFreeMode ? 'free' : 'voucher';
      resolvedPaymentChannel = isPkgFreeMode ? 'gratis' : 'voucher';
      requiresOperatorApproval = false;
      paymentMethod = isPkgFreeMode ? getSafeFreePaymentMethod() : 'voucher';
    } else if (activePaymentMode === 'manual_qris_cash') {
      resolvedPaymentChannel = requestedChannel === 'cash' ? 'cash' : 'manual_qris';
      requiresOperatorApproval = true;
      paymentMethod = resolvedPaymentChannel === 'cash' ? 'cash' : 'qris';
    } else if (activePaymentMode === 'midtrans_qris') {
      resolvedPaymentChannel = 'midtrans_qris';
      requiresOperatorApproval = false;
      paymentMethod = 'midtrans_qris';
    } else if (activePaymentMode === 'midtrans_qris_cash') {
      if (requestedChannel === 'cash') {
        resolvedPaymentChannel = 'cash';
        requiresOperatorApproval = true;
        paymentMethod = 'cash';
      } else {
        resolvedPaymentChannel = 'midtrans_qris';
        requiresOperatorApproval = false;
        paymentMethod = 'midtrans_qris';
      }
    }

    // Jika channel adalah Midtrans QRIS -> Charge via Core API dengan auto-fallback Snap API (5 menit)
    if (!isFree && resolvedPaymentChannel === 'midtrans_qris') {
      const creds = setting.getMidtransCredentials(effective.midtransEnvironment);
      if (!creds.hasServerKey) {
        if (claimedDocs.length > 0) {
          await rollbackClaimedVouchers(claimedDocs, orderId);
          claimedDocs = [];
        }
        return res.status(400).json({
          success: false,
          message: `Server Key Midtrans (${creds.environment === 'production' ? 'Production' : 'Sandbox'}) belum diisi di Admin Panel > Pembayaran.`,
        });
      }

      const itemName = `${chosenPackageLabel}${isAddon ? ' Cetak Ulang' : ''} (${
        packageType === 'news' ? `${printQty}x` : `${stripCount} Strip`
      })`;

      let chargeRes;
      try {
        const webhookUrl = `${getBaseUrl(req)}/wp-json/photobooth/v1/midtrans/webhook`;
        chargeRes = await createQrisCharge({
          serverKey: creds.serverKey,
          environment: creds.environment,
          orderId,
          amount: finalPrice,
          packageType,
          itemName,
          expiryMinutes,
          notificationUrl: webhookUrl,
        });
      } catch (midtransErr) {
        if (claimedDocs.length > 0) {
          await rollbackClaimedVouchers(claimedDocs, orderId);
          claimedDocs = [];
        }
        return res.status(400).json({
          success: false,
          message: `Midtrans QRIS: ${midtransErr.message}`,
        });
      }

      midtransEnv = creds.environment;
      midtransFlow = chargeRes.midtrans_flow || 'core_api';
      midtransTxId = chargeRes.transaction_id || '';
      midtransQrString = chargeRes.qr_string || '';
      midtransQrUrl = chargeRes.qr_url || '';
      snapToken = chargeRes.snap_token || '';
      snapRedirectUrl = chargeRes.snap_redirect_url || '';
      midtransRawStatus = chargeRes.transaction_status || 'pending';
      paymentExpiresAt = chargeRes.expires_at;
      expirySeconds = chargeRes.expiry_seconds;
    }

    await Transaction.create({
      order_id: orderId,
      parent_order_id: parentOrderId,
      is_addon: isAddon,
      event_id: activeEvent ? activeEvent._id : null,
      event_slug: activeEvent ? activeEvent.slug : '',
      event_name: activeEvent ? activeEvent.name : '',
      package_name: dbPackageName,
      frame_info: frameInfo,
      unit_price: isPkgFreeMode ? 0 : unitPrice,
      original_amount: isPkgFreeMode ? 0 : originalSubtotal,
      discount_amount: isPkgFreeMode ? 0 : discountAmount,
      voucher_code: voucherApplied ? joinedVoucherCode : '',
      voucher_codes: voucherApplied ? claimedCodeList : [],
      voucher_count: voucherApplied ? claimedCodeList.length : 0,
      amount: finalPrice,
      status: initialStatus,
      payment_method: paymentMethod,
      payment_mode: resolvedPaymentMode,
      payment_channel: resolvedPaymentChannel,
      requires_operator_approval: requiresOperatorApproval,
      midtrans_environment: midtransEnv,
      midtrans_transaction_id: midtransTxId,
      midtrans_qr_string: midtransQrString,
      midtrans_qr_url: midtransQrUrl,
      midtrans_status: midtransRawStatus,
      payment_expires_at: paymentExpiresAt,
      media_upload_status: 'pending',
      media_upload_updated_at: new Date(),
      expected_media_count: 0,
      print_qty: printQty,
      printed_count: 0,
      printed_steps: Array(printQty).fill(false),
      print_status: 0,
      auto_print_state: 'none',
      auto_print_paper_type: packageType === 'news' ? 'news' : 'strip',
      created_at_wib: clientSqlDatetime,
    });

    const isMidtransQris = !isFree && resolvedPaymentChannel === 'midtrans_qris';
    const isCashWaitingAcc = !isFree && resolvedPaymentChannel === 'cash';

    return res.json({
      success: true,
      data: {
        is_manual: !isMidtransQris,
        is_midtrans_qris: isMidtransQris,
        payment_mode: resolvedPaymentMode,
        payment_channel: resolvedPaymentChannel,
        requires_operator_approval: requiresOperatorApproval,
        midtrans_environment: midtransEnv,
        midtrans_flow: midtransFlow,
        qr_string: midtransQrString,
        qr_url: midtransQrUrl,
        snap_token: snapToken,
        snap_redirect_url: snapRedirectUrl,
        qris_url: isFree
          ? ''
          : isMidtransQris
            ? midtransQrUrl
            : isCashWaitingAcc
              ? ''
              : effective.qrisUrl,
        expires_at: paymentExpiresAt ? paymentExpiresAt.toISOString() : null,
        expiry_seconds: isMidtransQris ? expirySeconds : 0,
        free_mode: isPkgFreeMode,
        voucher_only_mode: isVoucherOnlyMode,
        order_id: orderId,
        parent_order_id: parentOrderId,
        is_addon: isAddon,
        package: packageType,
        qty: printQty,
        print_qty: printQty,
        strip_count: stripCount,
        unit_price: isPkgFreeMode ? 0 : unitPrice,
        voucher_code: voucherApplied ? joinedVoucherCode : '',
        voucher_codes: voucherApplied ? claimedCodeList : [],
        voucher_count: voucherApplied ? claimedCodeList.length : 0,
        voucher_type: appliedVoucherType,
        original_price: isPkgFreeMode ? 0 : originalSubtotal,
        discount: isPkgFreeMode ? 0 : discountAmount,
        final_price: finalPrice,
        price: finalPrice,
        is_free: isFree,
        status: initialStatus,
        message: isPkgFreeMode
          ? `Mode Gratis aktif (${qtyDisplayText})! Silakan langsung masuk ke sesi foto.`
          : isFree
            ? `${claimedCodeList.length > 1 ? `${claimedCodeList.length} E-Voucher` : 'E-Voucher'} berhasil diklaim (${qtyDisplayText}). Langsung masuk ke sesi foto!`
            : isMidtransQris
              ? `Silakan scan QRIS dalam ${expiryMinutes} menit. Pembayaran otomatis terverifikasi!`
              : isCashWaitingAcc
                ? `Silakan lakukan pembayaran tunai Rp ${finalPrice.toLocaleString('id-ID')} ke kasir/operator.`
                : voucherApplied
                  ? `Potongan Rp ${discountAmount.toLocaleString('id-ID')} diterapkan. Total bayar (${qtyDisplayText}): Rp ${finalPrice.toLocaleString('id-ID')}`
                  : `Silakan selesaikan pembayaran (${qtyDisplayText}) melalui kasir/QRIS.`,
      },
    });
  } catch (err) {
    if (claimedDocs.length > 0 && orderId) {
      await rollbackClaimedVouchers(claimedDocs, orderId);
    }
    return res.status(500).json({ success: false, message: err.message });
  }
};

// 5. GET /wp-json/photobooth/v1/transaction/check?order_id=...
//    Cek status real-time + auto-expire 5 menit ke Midtrans jika waktu habis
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
      return res.json({
        success: true,
        data: {
          status: 'lunas',
          print_qty: trx.print_qty || 1,
          payment_channel: trx.payment_channel || 'manual_qris',
        },
      });
    }
    if (['cancelled', 'cancel', 'failed'].includes(st)) {
      return res.json({
        success: true,
        data: {
          status: 'cancelled',
          cancelled_by: trx.cancelled_by || '',
          remaining_sec: 0,
        },
      });
    }

    const expiresMs = trx.payment_expires_at ? new Date(trx.payment_expires_at).getTime() : 0;
    const remainingSec = expiresMs > 0 ? Math.max(0, Math.floor((expiresMs - Date.now()) / 1000)) : null;
    const isExpiredLocally = expiresMs > 0 && Date.now() >= expiresMs;

    if (trx.payment_channel === 'midtrans_qris') {
      const setting = await Setting.getGlobal();
      const envToUse = trx.midtrans_environment || setting.environment || 'sandbox';
      const creds = setting.getMidtransCredentials(envToUse);

      if (creds.hasServerKey) {
        const live = await checkMidtransStatusDetail({
          serverKey: creds.serverKey,
          environment: creds.environment,
          orderId,
        });

        if (live.status === 'lunas') {
          await Transaction.updateOne(
            { _id: trx._id, status: 'pending' },
            {
              $set: {
                status: 'lunas',
                midtrans_status: live.rawStatus || 'settlement',
                midtrans_transaction_id: live.transactionId || trx.midtrans_transaction_id,
              },
            }
          );
          return res.json({
            success: true,
            data: {
              status: 'lunas',
              print_qty: trx.print_qty || 1,
              payment_channel: 'midtrans_qris',
            },
          });
        }

        if (live.status === 'cancelled' || isExpiredLocally) {
          let cancelBy = live.rawStatus === 'expire' || isExpiredLocally ? 'expired' : 'midtrans';

          // Jika habis 5 menit di server kita tapi Midtrans masih pending, langsung kirim cancel ke Midtrans
          if (live.status === 'pending' && isExpiredLocally) {
            const cRes = await cancelMidtransTransaction({
              serverKey: creds.serverKey,
              environment: creds.environment,
              orderId,
            });
            if (cRes.alreadySettled) {
              await Transaction.updateOne(
                { _id: trx._id, status: 'pending' },
                { $set: { status: 'lunas', midtrans_status: 'settlement' } }
              );
              return res.json({
                success: true,
                data: {
                  status: 'lunas',
                  print_qty: trx.print_qty || 1,
                  payment_channel: 'midtrans_qris',
                },
              });
            }
          }

          const updated = await Transaction.findOneAndUpdate(
            { _id: trx._id, status: 'pending' },
            {
              $set: {
                status: 'cancelled',
                cancelled_by: cancelBy,
                cancelled_at: new Date(),
                midtrans_status: live.rawStatus || 'expire',
              },
            },
            { new: true }
          );
          if (updated) {
            await rollbackOrderVouchers(updated);
          }

          return res.json({
            success: true,
            data: {
              status: 'cancelled',
              cancelled_by: cancelBy,
              remaining_sec: 0,
            },
          });
        }
      } else if (isExpiredLocally) {
        const updated = await Transaction.findOneAndUpdate(
          { _id: trx._id, status: 'pending' },
          {
            $set: {
              status: 'cancelled',
              cancelled_by: 'expired',
              cancelled_at: new Date(),
              midtrans_status: 'expire',
            },
          },
          { new: true }
        );
        if (updated) await rollbackOrderVouchers(updated);

        return res.json({
          success: true,
          data: { status: 'cancelled', cancelled_by: 'expired', remaining_sec: 0 },
        });
      }
    }

    return res.json({
      success: true,
      data: {
        status: 'pending',
        payment_channel: trx.payment_channel || 'manual_qris',
        requires_operator_approval: Boolean(trx.requires_operator_approval),
        remaining_sec: remainingSec,
        expires_at: trx.payment_expires_at ? new Date(trx.payment_expires_at).toISOString() : null,
      },
    });
  } catch (err) {
    return res.status(500).json({ success: false, message: err.message });
  }
};

// 5B. POST /wp-json/photobooth/v1/transaction/cancel
//     Batalkan transaksi ketika user batal foto / ganti bingkai / waktu 5 menit habis
exports.cancelTransaction = async (req, res) => {
  try {
    const orderId = String(req.body.order_id || '').trim();
    const rawReason = String(req.body.reason || 'user').toLowerCase().trim();
    const cancelBy = rawReason === 'expired' ? 'expired' : 'user';

    if (!orderId) {
      return res.status(400).json({ success: false, message: 'order_id wajib diisi.' });
    }

    const trx = await Transaction.findOne({ order_id: orderId });
    if (!trx) {
      return res.json({
        success: true,
        data: { order_id: orderId, status: 'cancelled', already_cancelled: true },
      });
    }

    if (trx.status === 'lunas') {
      return res.json({
        success: true,
        data: {
          order_id: orderId,
          status: 'lunas',
          already_paid: true,
          print_qty: trx.print_qty || 1,
          message: 'Pembayaran sudah berhasil diterima.',
        },
      });
    }

    if (trx.status === 'cancelled') {
      return res.json({
        success: true,
        data: {
          order_id: orderId,
          status: 'cancelled',
          cancelled_by: trx.cancelled_by || cancelBy,
          already_cancelled: true,
        },
      });
    }

    let finalMidtransStatus = cancelBy === 'expired' ? 'expire' : 'cancel';

    if (trx.payment_channel === 'midtrans_qris') {
      const setting = await Setting.getGlobal();
      const envToUse = trx.midtrans_environment || setting.environment || 'sandbox';
      const creds = setting.getMidtransCredentials(envToUse);

      if (creds.hasServerKey) {
        const cancelRes = await cancelMidtransTransaction({
          serverKey: creds.serverKey,
          environment: creds.environment,
          orderId,
        });

        // Lindungi jika ternyata tamu baru saja menyelesaikan scan QRIS tepat sebelum tombol Batal ditekan
        if (cancelRes.alreadySettled) {
          await Transaction.updateOne(
            { _id: trx._id, status: 'pending' },
            { $set: { status: 'lunas', midtrans_status: cancelRes.rawStatus || 'settlement' } }
          );
          return res.json({
            success: true,
            data: {
              order_id: orderId,
              status: 'lunas',
              already_paid: true,
              print_qty: trx.print_qty || 1,
              message: 'Pembayaran QRIS Anda sudah masuk dan berhasil diverifikasi!',
            },
          });
        }

        if (cancelRes.rawStatus) {
          finalMidtransStatus = cancelRes.rawStatus;
        }
      }
    }

    const updated = await Transaction.findOneAndUpdate(
      { _id: trx._id, status: 'pending' },
      {
        $set: {
          status: 'cancelled',
          cancelled_by: cancelBy,
          cancelled_at: new Date(),
          midtrans_status: trx.payment_channel === 'midtrans_qris' ? finalMidtransStatus : '',
        },
      },
      { new: true }
    );

    if (updated) {
      await rollbackOrderVouchers(updated);
    }

    return res.json({
      success: true,
      data: {
        order_id: orderId,
        status: 'cancelled',
        cancelled_by: cancelBy,
        message:
          cancelBy === 'expired'
            ? 'Waktu pembayaran 5 menit telah habis. Transaksi dibatalkan.'
            : 'Transaksi berhasil dibatalkan.',
      },
    });
  } catch (err) {
    return res.status(500).json({ success: false, message: err.message });
  }
};

// 5C. POST /wp-json/photobooth/v1/midtrans/webhook
//     Webhook Notifikasi Real-Time dari Server Midtrans (Verifikasi SHA-512)
exports.handleMidtransWebhook = async (req, res) => {
  try {
    const body = req.body || {};
    const orderId = String(body.order_id || '').trim();
    const statusCode = String(body.status_code || '').trim();
    const grossAmount = String(body.gross_amount || '').trim();
    const signatureKey = String(body.signature_key || '').trim();
    const txStatus = String(body.transaction_status || '').toLowerCase().trim();
    const fraudStatus = String(body.fraud_status || '').toLowerCase().trim();
    const txId = String(body.transaction_id || '').trim();

    if (!orderId || !signatureKey) {
      return res.status(400).json({ success: false, message: 'Payload webhook tidak lengkap.' });
    }

    const trx = await Transaction.findOne({ order_id: orderId });
    if (!trx) {
      return res.status(200).json({ success: true, ignored: true });
    }

    const setting = await Setting.getGlobal();
    const envToUse = trx.midtrans_environment || setting.environment || 'sandbox';
    const creds = setting.getMidtransCredentials(envToUse);

    const isValidSig = verifyMidtransWebhookSignature({
      orderId,
      statusCode,
      grossAmount,
      signatureKey,
      serverKey: creds.serverKey,
    });

    if (!isValidSig) {
      return res.status(403).json({ success: false, message: 'Invalid Midtrans signature.' });
    }

    if (
      txStatus === 'settlement' ||
      (txStatus === 'capture' && fraudStatus !== 'challenge')
    ) {
      await Transaction.updateOne(
        { _id: trx._id, status: { $ne: 'lunas' } },
        {
          $set: {
            status: 'lunas',
            midtrans_status: txStatus,
            midtrans_transaction_id: txId || trx.midtrans_transaction_id,
          },
        }
      );
    } else if (['cancel', 'deny', 'expire', 'failure'].includes(txStatus)) {
      const updated = await Transaction.findOneAndUpdate(
        { _id: trx._id, status: 'pending' },
        {
          $set: {
            status: 'cancelled',
            cancelled_by: txStatus === 'expire' ? 'expired' : 'midtrans',
            cancelled_at: new Date(),
            midtrans_status: txStatus,
            midtrans_transaction_id: txId || trx.midtrans_transaction_id,
          },
        },
        { new: true }
      );
      if (updated) {
        await rollbackOrderVouchers(updated);
      }
    } else if (txStatus) {
      await Transaction.updateOne(
        { _id: trx._id },
        {
          $set: {
            midtrans_status: txStatus,
            midtrans_transaction_id: txId || trx.midtrans_transaction_id,
          },
        }
      );
    }

    return res.status(200).json({ success: true });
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

// 6B. POST /wp-json/photobooth/v1/media/register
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

// 6C. POST /wp-json/photobooth/v1/media/upload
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

// 7A. POST /wp-json/photobooth/v1/session/queue-print
exports.queuePrintEarly = async (req, res) => {
  try {
    const orderId = String(req.body.order_id || '').trim();
    const parentOrderId = req.body.parent_order_id ? String(req.body.parent_order_id).trim() : null;
    const isAddon = parseBoolFlag(req.body.is_addon) || Boolean(parentOrderId);
    const pkg = String(req.body.package || 'strip').trim();
    const frameInfo = String(req.body.frame_info || '').trim();
    const printFilename = String(req.body.print_filename || '').trim();
    const directPrintUrl = String(req.body.print_url || '').trim();
    const directFileId = String(req.body.print_file_id || req.body.fileId || '').trim();
    const directStorageAccountId = String(req.body.storage_account_id || '').trim();
    const expectedMediaCount = parseNonNegInt(req.body.expected_media_count, 0);
    const uploadComplete = parseBoolFlag(req.body.upload_complete);
    const initialFiles = Array.isArray(req.body.files)
      ? req.body.files.map((f) => String(f).trim()).filter(Boolean)
      : [];

    if (!orderId || (!printFilename && !directPrintUrl)) {
      return res.status(400).json({
        success: false,
        message: 'order_id dan print_filename (atau print_url) wajib diisi.',
      });
    }

    const nowUnix = Math.floor(Date.now() / 1000);
    const clientSqlDatetime = /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/.test(req.body.client_sql_datetime || '')
      ? req.body.client_sql_datetime
      : formatWibSql(nowUnix);

    const [setting, existingOrder, existingPrintAsset] = await Promise.all([
      Setting.getGlobal(),
      Transaction.findOne({ order_id: orderId }),
      printFilename ? MediaAsset.findOne({ filename: printFilename }).lean() : Promise.resolve(null),
    ]);

    const activeEvent = await getActiveEvent(setting);
    const effective = resolveEffectiveConfig(setting, activeEvent);
    const brushSnapCfg = resolveBrushSnapConfig(setting, activeEvent, effective);

    let printUrl = existingPrintAsset?.url || directPrintUrl;
    let printFileId = existingPrintAsset?.fileId || directFileId;
    let printStorageAccountId = existingPrintAsset?.storage_account_id || directStorageAccountId || 'primary';

    if (printFilename && directPrintUrl && !existingPrintAsset) {
      if (!directStorageAccountId) {
        const matched = await imagekit.getAccountByUrl(directPrintUrl);
        printStorageAccountId = matched ? matched.id : 'primary';
      }
      await MediaAsset.findOneAndUpdate(
        { filename: printFilename },
        {
          $set: {
            filename: printFilename,
            url: directPrintUrl,
            fileId: printFileId,
            storage_account_id: printStorageAccountId,
            type: inferMediaType('print', printFilename),
            is_print_source: true,
            ...(!isAddon ? { order_id: orderId } : {}),
          },
        },
        { upsert: true }
      );
    } else if (printFilename) {
      if (!isAddon) {
        await MediaAsset.updateOne({ filename: printFilename }, { $set: { order_id: orderId, is_print_source: true } });
      } else {
        await MediaAsset.updateOne(
          {
            filename: printFilename,
            $or: [{ order_id: { $exists: false } }, { order_id: '' }, { order_id: null }],
          },
          { $set: { order_id: orderId, is_print_source: true } }
        );
      }
    }

    if (!printUrl) {
      return res.status(400).json({
        success: false,
        message: 'URL file cetak belum ditemukan di server. Pastikan file cetak sudah diupload/register.',
      });
    }

    const initialAssetDocs = initialFiles.length > 0
      ? await MediaAsset.find({ filename: { $in: initialFiles } }).lean()
      : [];
    const initialAssetMap = new Map(initialAssetDocs.map((a) => [a.filename, a]));
    const incomingMediaAssets = initialFiles.map((fname) => {
      const found = initialAssetMap.get(fname);
      return {
        filename: fname,
        url: found ? found.url : '',
        fileId: found ? found.fileId : '',
        storage_account_id: found ? (found.storage_account_id || 'primary') : 'primary',
        type: found ? inferMediaType(found.type, fname) : inferMediaType('', fname),
      };
    });

    if (initialFiles.length > 0 && !isAddon) {
      await MediaAsset.updateMany({ filename: { $in: initialFiles } }, { $set: { order_id: orderId } });
    }

    const baseUrl = getBaseUrl(req);
    const stableDownloadUrl = `${baseUrl}/download-foto?oid=${encodeURIComponent(orderId)}`;
    const paperType = detectPaperType(pkg || existingOrder?.package_name, frameInfo || existingOrder?.frame_info);
    const safeMaxCap = Math.max(effective.maxPrintQty, existingOrder?.print_qty || 1);
    const resolvedQty = resolveRequestedPrintQty(
      req.body,
      paperType,
      existingOrder?.print_qty || 1,
      safeMaxCap
    );

    const { autoPrintFields, shouldHoldQr, skipAutoMode } = buildAutoPrintFields(
      setting,
      paperType,
      resolvedQty,
      Boolean(printUrl)
    );

    const alreadyActiveOrDone = Boolean(
      existingOrder &&
      (
        existingOrder.print_status === 1 ||
        ['queued', 'claimed', 'waiting_paper', 'printing', 'completed', 'skipped'].includes(
          String(existingOrder.auto_print_state || 'none')
        )
      )
    );

    let finalState = autoPrintFields.auto_print_state;
    let finalQrReleased = autoPrintFields.qr_released;
    let finalWaitForPrint = shouldHoldQr;
    let finalDownloadUrl = stableDownloadUrl;
    let finalUploadStatus = uploadComplete ? 'completed' : 'uploading';
    let finalExpectedCount = expectedMediaCount;

    if (existingOrder) {
      existingOrder.parent_order_id = parentOrderId || existingOrder.parent_order_id;
      existingOrder.is_addon = Boolean(isAddon || existingOrder.is_addon);
      if (!existingOrder.event_id && activeEvent) {
        existingOrder.event_id = activeEvent._id;
        existingOrder.event_slug = activeEvent.slug || '';
        existingOrder.event_name = activeEvent.name || '';
      }
      if (frameInfo) existingOrder.frame_info = frameInfo;
      existingOrder.status = 'lunas';

      const merged = incomingMediaAssets.length > 0
        ? mergeMediaAssets(existingOrder.media_assets, incomingMediaAssets)
        : (existingOrder.media_assets || []);

      if (incomingMediaAssets.length > 0) {
        existingOrder.media_assets = merged;
        existingOrder.all_files = merged.map((m) => m.filename).join(',');
        existingOrder.markModified('media_assets');
      }
      if (!existingOrder.media_link) {
        existingOrder.media_link = stableDownloadUrl;
      }

      const galleryCount = countGalleryAssets(merged);
      if (expectedMediaCount > 0) {
        existingOrder.expected_media_count = Math.max(
          parseNonNegInt(existingOrder.expected_media_count, 0),
          expectedMediaCount
        );
      }

      const alreadyFinalized =
        existingOrder.media_upload_status === 'completed' &&
        galleryCount > 0 &&
        (!existingOrder.expected_media_count || galleryCount >= existingOrder.expected_media_count);

      if (!alreadyFinalized) {
        existingOrder.media_upload_status =
          uploadComplete || (existingOrder.expected_media_count > 0 && galleryCount >= existingOrder.expected_media_count)
            ? 'completed'
            : 'uploading';
      }
      existingOrder.media_upload_updated_at = new Date();

      if (!alreadyActiveOrDone) {
        existingOrder.print_url = printUrl;
        existingOrder.print_file_id = printFileId;
        existingOrder.print_storage_account_id = printStorageAccountId;
        existingOrder.print_qty = resolvedQty;
        existingOrder.printed_count = 0;
        existingOrder.printed_steps = Array(resolvedQty).fill(false);
        existingOrder.print_status = 0;
        Object.assign(existingOrder, autoPrintFields);
      } else if (skipAutoMode && !existingOrder.qr_released) {
        existingOrder.auto_print_state = 'skipped';
        existingOrder.auto_print_printer_status = 'SKIPPED_AUTO_MODE';
        existingOrder.qr_released = true;
        existingOrder.qr_released_by = 'operator_bypass';
        existingOrder.qr_released_at = new Date();
      }

      await existingOrder.save();

      finalState = existingOrder.auto_print_state || 'none';
      finalQrReleased =
        Boolean(existingOrder.qr_released) ||
        existingOrder.print_status === 1 ||
        skipAutoMode ||
        !setting.auto_print_enabled ||
        !setting.auto_print_wait_qr;
      finalWaitForPrint = !finalQrReleased;
      finalDownloadUrl = existingOrder.media_link || stableDownloadUrl;
      finalUploadStatus = existingOrder.media_upload_status || 'uploading';
      finalExpectedCount = parseNonNegInt(existingOrder.expected_media_count, 0);
    } else {
      const normalizedPkg = pkg.toLowerCase();
      const isFreeMode = effective.isFreeMode || (normalizedPkg === 'brush_snap' && brushSnapCfg.is_free);

      let unitPrice = effective.prices.strip;
      if (normalizedPkg === 'news') unitPrice = effective.prices.news;
      else if (normalizedPkg === 'strip_promo') unitPrice = effective.prices.strip_promo;
      else if (normalizedPkg === 'brush_snap') unitPrice = brushSnapCfg.price;

      const totalAmount = isFreeMode ? 0 : unitPrice * resolvedQty;
      const galleryCount = countGalleryAssets(incomingMediaAssets);
      finalUploadStatus =
        uploadComplete || (expectedMediaCount > 0 && galleryCount >= expectedMediaCount)
          ? 'completed'
          : 'uploading';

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
        voucher_codes: [],
        voucher_count: 0,
        amount: totalAmount,
        status: 'lunas',
        payment_method: isFreeMode ? getSafeFreePaymentMethod() : 'qris',
        payment_mode: isFreeMode ? 'free' : effective.paymentMode,
        payment_channel: isFreeMode ? 'gratis' : 'manual_qris',
        requires_operator_approval: false,
        media_link: stableDownloadUrl,
        all_files: incomingMediaAssets.map((m) => m.filename).join(','),
        media_upload_status: finalUploadStatus,
        media_upload_updated_at: new Date(),
        expected_media_count: expectedMediaCount,
        print_url: printUrl,
        print_file_id: printFileId,
        print_storage_account_id: printStorageAccountId,
        print_qty: resolvedQty,
        printed_count: 0,
        printed_steps: Array(resolvedQty).fill(false),
        print_status: 0,
        created_at_wib: clientSqlDatetime,
        media_assets: incomingMediaAssets,
        ...autoPrintFields,
      });
    }

    return res.json({
      success: true,
      data: {
        message: 'File cetak langsung masuk antrean printer!',
        order_id: orderId,
        download_url: finalDownloadUrl,
        stable_download_url: stableDownloadUrl,
        print_url: printUrl,
        print_qty: resolvedQty,
        media_upload_status: finalUploadStatus,
        expected_media_count: finalExpectedCount,
        auto_print_state: finalState,
        auto_print_paper_type: paperType,
        wait_for_print: finalWaitForPrint,
        qr_released: finalQrReleased,
        skip_auto_print_mode: skipAutoMode,
        qr_timeout_sec: toNum(setting.auto_print_qr_timeout_sec, 45),
        bridge_online: isBridgeOnline(setting),
        already_queued: alreadyActiveOrDone,
        event_id: activeEvent ? String(activeEvent._id) : null,
      },
    });
  } catch (err) {
    return res.status(500).json({ success: false, message: err.message });
  }
};

// 7B. POST /wp-json/photobooth/v1/session/attach-media
exports.attachSessionMedia = async (req, res) => {
  try {
    const orderId = String(req.body.order_id || '').trim();
    const isAddon = parseBoolFlag(req.body.is_addon);
    const isFinal = parseBoolFlag(req.body.is_final) || parseBoolFlag(req.body.upload_complete);
    const expectedMediaCount = parseNonNegInt(req.body.expected_media_count, 0);
    const rawFiles = Array.isArray(req.body.files)
      ? req.body.files.map((f) => String(f).trim()).filter(Boolean)
      : [];
    const rawAssets = Array.isArray(req.body.assets) ? req.body.assets : [];

    if (!orderId || (rawFiles.length === 0 && rawAssets.length === 0)) {
      return res.status(400).json({
        success: false,
        message: 'order_id dan files/assets wajib diisi.',
      });
    }

    const trx = await Transaction.findOne({ order_id: orderId });
    if (!trx) {
      return res.status(404).json({ success: false, message: 'Transaksi tidak ditemukan.' });
    }

    const inlineAssetNames = [];
    for (const item of rawAssets) {
      const fname = String(item?.filename || '').trim();
      const url = String(item?.url || '').trim();
      if (!fname) continue;
      inlineAssetNames.push(fname);

      if (url) {
        let storageAccId = String(item?.storage_account_id || '').trim();
        if (!storageAccId) {
          const matched = await imagekit.getAccountByUrl(url);
          storageAccId = matched ? matched.id : 'primary';
        }
        const resolvedType = inferMediaType(item?.type, fname);
        await MediaAsset.findOneAndUpdate(
          { filename: fname },
          {
            $set: {
              filename: fname,
              url,
              fileId: String(item?.fileId || '').trim(),
              storage_account_id: storageAccId,
              type: resolvedType,
              is_print_source: resolvedType === 'print',
              ...(!isAddon && !trx.is_addon ? { order_id: orderId } : {}),
            },
          },
          { upsert: true }
        );
      }
    }

    const allTargetNames = [...new Set([...rawFiles, ...inlineAssetNames])];
    const assetDocs = await MediaAsset.find({ filename: { $in: allTargetNames } }).lean();
    const assetMap = new Map(assetDocs.map((a) => [a.filename, a]));

    if (!isAddon && !trx.is_addon) {
      await MediaAsset.updateMany({ filename: { $in: allTargetNames } }, { $set: { order_id: orderId } });
    } else {
      await MediaAsset.updateMany(
        {
          filename: { $in: allTargetNames },
          $or: [{ order_id: { $exists: false } }, { order_id: '' }, { order_id: null }],
        },
        { $set: { order_id: orderId } }
      );
    }

    const incomingMediaAssets = allTargetNames.map((fname) => {
      const found = assetMap.get(fname);
      return {
        filename: fname,
        url: found ? found.url : '',
        fileId: found ? found.fileId : '',
        storage_account_id: found ? (found.storage_account_id || 'primary') : 'primary',
        type: found ? inferMediaType(found.type, fname) : inferMediaType('', fname),
      };
    });

    const mergedAssets = mergeMediaAssets(trx.media_assets, incomingMediaAssets);
    const allFilesStr = mergedAssets.map((a) => a.filename).join(',');
    const encodedFiles = Buffer.from(allFilesStr, 'utf8').toString('base64');
    const baseUrl = getBaseUrl(req);
    const masterLink = `${baseUrl}/download-foto?oid=${encodeURIComponent(orderId)}&f=${encodeURIComponent(encodedFiles)}`;

    const galleryCount = countGalleryAssets(mergedAssets);
    if (expectedMediaCount > 0) {
      trx.expected_media_count = Math.max(parseNonNegInt(trx.expected_media_count, 0), expectedMediaCount);
    }

    if (isFinal) {
      trx.media_upload_status = 'completed';
      if (galleryCount > 0) {
        trx.expected_media_count = galleryCount;
      }
    } else if (trx.expected_media_count > 0 && galleryCount >= trx.expected_media_count) {
      trx.media_upload_status = 'completed';
    } else if (trx.media_upload_status !== 'completed') {
      trx.media_upload_status = 'uploading';
    }

    trx.media_assets = mergedAssets;
    trx.all_files = allFilesStr;
    trx.media_link = masterLink;
    trx.media_upload_updated_at = new Date();
    trx.markModified('media_assets');
    await trx.save();

    return res.json({
      success: true,
      data: {
        order_id: trx.order_id,
        total_files: mergedAssets.length,
        gallery_files_count: galleryCount,
        media_upload_status: trx.media_upload_status,
        expected_media_count: parseNonNegInt(trx.expected_media_count, 0),
        download_url: masterLink,
        stable_download_url: `${baseUrl}/download-foto?oid=${encodeURIComponent(orderId)}`,
        auto_print_state: trx.auto_print_state || 'none',
        qr_released: Boolean(trx.qr_released),
      },
    });
  } catch (err) {
    return res.status(500).json({ success: false, message: err.message });
  }
};

// 7. POST /wp-json/photobooth/v1/session/finalize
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
    const brushSnapCfg = resolveBrushSnapConfig(setting, activeEvent, effective);

    const assetMap = new Map(assetDocs.map((a) => [a.filename, a]));

    const incomingMediaAssets = effectiveFiles.map((fname) => {
      const found = assetMap.get(fname);
      return {
        filename: fname,
        url: found ? found.url : '',
        fileId: found ? found.fileId : '',
        storage_account_id: found ? (found.storage_account_id || 'primary') : 'primary',
        type: found ? inferMediaType(found.type, fname) : inferMediaType('', fname),
      };
    });

    const mergedMediaAssets = existingOrder
      ? mergeMediaAssets(existingOrder.media_assets, incomingMediaAssets)
      : incomingMediaAssets;

    const finalGalleryCount = countGalleryAssets(mergedMediaAssets) || mergedMediaAssets.length;

    const fallbackPrintAsset =
      mergedMediaAssets.find((a) => a.type === 'print' && a.url) ||
      mergedMediaAssets.find((a) => a.type === 'photo' && a.url) ||
      mergedMediaAssets[0] ||
      null;
    const printAsset = printFilename ? assetMap.get(printFilename) : null;
    const printUrl = printAsset ? printAsset.url : (fallbackPrintAsset?.url || '');
    const printFileId = printAsset ? printAsset.fileId : (fallbackPrintAsset?.fileId || '');
    const printStorageAccountId = printAsset
      ? (printAsset.storage_account_id || 'primary')
      : (fallbackPrintAsset?.storage_account_id || 'primary');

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

    const allFilesStr = mergedMediaAssets.map((a) => a.filename).join(',');
    const encodedFiles = Buffer.from(allFilesStr, 'utf8').toString('base64');
    const baseUrl = getBaseUrl(req);
    const masterLink = `${baseUrl}/download-foto?oid=${encodeURIComponent(orderId)}&f=${encodeURIComponent(encodedFiles)}`;
    const stableDownloadUrl = `${baseUrl}/download-foto?oid=${encodeURIComponent(orderId)}`;

    const paperType = detectPaperType(pkg || existingOrder?.package_name, frameInfo || existingOrder?.frame_info);
    const safeMaxCap = Math.max(effective.maxPrintQty, existingOrder?.print_qty || 1);
    const resolvedQty = resolveRequestedPrintQty(
      req.body,
      paperType,
      existingOrder?.print_qty || 1,
      safeMaxCap
    );

    const { autoPrintFields, shouldHoldQr, skipAutoMode } = buildAutoPrintFields(
      setting,
      paperType,
      resolvedQty,
      Boolean(printUrl)
    );

    const alreadyQueuedOrPrinted = Boolean(
      existingOrder &&
      (
        existingOrder.print_status === 1 ||
        ['queued', 'claimed', 'waiting_paper', 'printing', 'completed', 'skipped'].includes(
          String(existingOrder.auto_print_state || 'none')
        )
      )
    );

    let responseAutoState = autoPrintFields.auto_print_state;
    let responseWaitForPrint = shouldHoldQr;
    let responseQrReleased = !shouldHoldQr;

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
      existingOrder.media_assets = mergedMediaAssets;
      existingOrder.media_upload_status = 'completed';
      existingOrder.media_upload_updated_at = new Date();
      existingOrder.expected_media_count = finalGalleryCount;
      existingOrder.markModified('media_assets');

      if (!alreadyQueuedOrPrinted) {
        existingOrder.print_url = printUrl;
        existingOrder.print_file_id = printFileId;
        existingOrder.print_storage_account_id = printStorageAccountId;
        existingOrder.print_qty = resolvedQty;
        existingOrder.printed_count = 0;
        existingOrder.printed_steps = Array(resolvedQty).fill(false);
        existingOrder.print_status = 0;
        Object.assign(existingOrder, autoPrintFields);
      } else {
        if (existingOrder.print_status === 0 && !existingOrder.print_url && printUrl) {
          existingOrder.print_url = printUrl;
          existingOrder.print_file_id = printFileId;
          existingOrder.print_storage_account_id = printStorageAccountId;
        }
        if (skipAutoMode && !existingOrder.qr_released) {
          existingOrder.auto_print_state = 'skipped';
          existingOrder.auto_print_printer_status = 'SKIPPED_AUTO_MODE';
          existingOrder.qr_released = true;
          existingOrder.qr_released_by = 'operator_bypass';
          existingOrder.qr_released_at = new Date();
        }
      }

      await existingOrder.save();

      responseAutoState = existingOrder.auto_print_state || 'none';
      responseQrReleased =
        Boolean(existingOrder.qr_released) ||
        existingOrder.print_status === 1 ||
        skipAutoMode ||
        !setting.auto_print_enabled ||
        !setting.auto_print_wait_qr;
      responseWaitForPrint = !responseQrReleased;
    } else {
      const normalizedPkg = pkg.toLowerCase();
      const isFreeMode = effective.isFreeMode || (normalizedPkg === 'brush_snap' && brushSnapCfg.is_free);

      let unitPrice = effective.prices.strip;
      if (normalizedPkg === 'news') unitPrice = effective.prices.news;
      else if (normalizedPkg === 'strip_promo') unitPrice = effective.prices.strip_promo;
      else if (normalizedPkg === 'brush_snap') unitPrice = brushSnapCfg.price;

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
        voucher_codes: [],
        voucher_count: 0,
        amount: totalAmount,
        status: 'lunas',
        payment_method: isFreeMode ? getSafeFreePaymentMethod() : 'qris',
        payment_mode: isFreeMode ? 'free' : effective.paymentMode,
        payment_channel: isFreeMode ? 'gratis' : 'manual_qris',
        requires_operator_approval: false,
        media_link: masterLink,
        all_files: allFilesStr,
        media_upload_status: 'completed',
        media_upload_updated_at: new Date(),
        expected_media_count: finalGalleryCount,
        print_url: printUrl,
        print_file_id: printFileId,
        print_storage_account_id: printStorageAccountId,
        print_qty: resolvedQty,
        printed_count: 0,
        printed_steps: Array(resolvedQty).fill(false),
        print_status: 0,
        created_at_wib: clientSqlDatetime,
        media_assets: mergedMediaAssets,
        ...autoPrintFields,
      });
    }

    return res.json({
      success: true,
      data: {
        message: 'Sesi berhasil disimpan',
        download_url: masterLink,
        stable_download_url: stableDownloadUrl,
        print_qty: resolvedQty,
        media_upload_status: 'completed',
        expected_media_count: finalGalleryCount,
        auto_print_state: responseAutoState,
        auto_print_paper_type: paperType,
        wait_for_print: responseWaitForPrint,
        qr_released: responseQrReleased,
        skip_auto_print_mode: skipAutoMode,
        already_queued: alreadyQueuedOrPrinted,
        qr_timeout_sec: toNum(setting.auto_print_qr_timeout_sec, 45),
        bridge_online: isBridgeOnline(setting),
        event_id: activeEvent ? String(activeEvent._id) : null,
      },
    });
  } catch (err) {
    return res.status(500).json({ success: false, message: err.message });
  }
};

// 8. GET /wp-json/photobooth/v1/session/print-status?order_id=...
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
          'order_id media_link media_assets media_upload_status expected_media_count print_qty printed_count print_status auto_print_state auto_print_paper_type auto_print_current_copy auto_print_printer_status auto_print_error qr_released qr_released_by'
        )
        .lean(),
      Setting.getGlobal(),
    ]);

    if (!trx) {
      return res.status(404).json({ success: false, message: 'Transaksi tidak ditemukan.' });
    }

    const bridgeOnline = isBridgeOnline(setting);
    const skipAutoMode = isSkipAutoPrintMode(setting);

    let currentState = trx.auto_print_state || 'none';
    let currentQrReleasedBy = trx.qr_released_by || '';
    if (
      skipAutoMode &&
      (!trx.qr_released || ['queued', 'claimed', 'waiting_paper'].includes(currentState))
    ) {
      currentState = 'skipped';
      currentQrReleasedBy = 'operator_bypass';
      await Transaction.updateOne(
        { order_id: orderId },
        {
          $set: {
            auto_print_state: 'skipped',
            auto_print_printer_status: 'SKIPPED_AUTO_MODE',
            auto_print_error: '',
            qr_released: true,
            qr_released_by: 'operator_bypass',
            qr_released_at: new Date(),
          },
        }
      );
    }

    const qrReleased =
      Boolean(trx.qr_released) ||
      skipAutoMode ||
      trx.print_status === 1 ||
      ['printing', 'completed', 'skipped', 'none'].includes(currentState) ||
      !setting.auto_print_enabled ||
      !setting.auto_print_wait_qr;

    const baseUrl = getBaseUrl(req);
    const fallbackUrl = `${baseUrl}/download-foto?oid=${encodeURIComponent(trx.order_id)}`;

    return res.json({
      success: true,
      data: {
        order_id: trx.order_id,
        auto_print_state: currentState,
        paper_type: trx.auto_print_paper_type || 'strip',
        print_qty: trx.print_qty || 1,
        printed_count: trx.printed_count || 0,
        current_copy: trx.auto_print_current_copy || 0,
        printer_status: trx.auto_print_printer_status || '',
        error: trx.auto_print_error || '',
        qr_released: qrReleased,
        qr_released_by: currentQrReleasedBy || (qrReleased ? 'printer' : ''),
        skip_auto_print_mode: skipAutoMode,
        media_upload_status: trx.media_upload_status || 'completed',
        expected_media_count: parseNonNegInt(trx.expected_media_count, 0),
        download_url: trx.media_link || fallbackUrl,
        stable_download_url: fallbackUrl,
        uploaded_media_count: Array.isArray(trx.media_assets) ? trx.media_assets.length : 0,
        bridge_online: bridgeOnline,
        qr_timeout_sec: toNum(setting.auto_print_qr_timeout_sec, 45),
        message: buildTabletPrintMessage(
          { ...trx, auto_print_state: currentState, qr_released: qrReleased },
          bridgeOnline
        ),
      },
    });
  } catch (err) {
    return res.status(500).json({ success: false, message: err.message });
  }
};

// 9. POST /wp-json/photobooth/v1/session/release-qr-timeout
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

    const baseUrl = getBaseUrl(req);
    const fallbackUrl = `${baseUrl}/download-foto?oid=${encodeURIComponent(trx.order_id)}`;

    return res.json({
      success: true,
      data: {
        order_id: trx.order_id,
        qr_released: true,
        qr_released_by: trx.qr_released_by,
        download_url: trx.media_link || fallbackUrl,
      },
    });
  } catch (err) {
    return res.status(500).json({ success: false, message: err.message });
  }
};