const crypto = require('crypto');
const dayjs = require('dayjs');
const utc = require('dayjs/plugin/utc');
const timezone = require('dayjs/plugin/timezone');
dayjs.extend(utc);
dayjs.extend(timezone);

const Setting = require('../models/Setting');
const Transaction = require('../models/Transaction');
const Voucher = require('../models/Voucher');
const MediaAsset = require('../models/MediaAsset');
const Frame = require('../models/Frame');
const { deleteFileIds } = require('../services/mediaService');

const MIN_PRINT_QTY = 1;
const MAX_PRINT_QTY = 100;
const BRIDGE_ONLINE_WINDOW_MS = 18 * 1000;
const STALE_CLAIM_MS = 90 * 1000;
const ACTIVE_PREP_WINDOW_MS = 45 * 60 * 1000; // Sesi sedang berfoto (belum kirim foto cetak) max 45 menit terakhir
const UPLOAD_MONITOR_WINDOW_MS = 12 * 60 * 60 * 1000; // Pantauan upload QR 12 jam terakhir
const UPLOAD_STALLED_SEC = 90; // Dianggap koneksi tablet terputus/tertunda jika > 90 detik tanpa progres

function withOrigParam(url) {
  if (!url) return '';
  try {
    const u = new URL(url);
    if (u.hostname === 'ik.imagekit.io') {
      u.searchParams.set('tr', 'orig-true');
      return u.toString();
    }
  } catch (_) {}
  return url;
}

function clampPrintQty(val, fallback = 1) {
  const n = Math.floor(Number(val));
  if (!Number.isFinite(n) || n < MIN_PRINT_QTY) return fallback;
  return Math.min(MAX_PRINT_QTY, n);
}

function clampNumber(val, min, max, fallback = 0) {
  const n = Number(val);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, n));
}

function parseBool(val, fallback = false) {
  if (typeof val === 'boolean') return val;
  if (typeof val === 'number') return val !== 0;
  if (typeof val === 'string') {
    const s = val.trim().toLowerCase();
    if (['true', '1', 'yes', 'on'].includes(s)) return true;
    if (['false', '0', 'no', 'off'].includes(s)) return false;
  }
  return fallback;
}

function detectIsStrip(packageName, frameInfo = '') {
  const lowPkg = String(packageName || '').toLowerCase();
  const lowFrame = String(frameInfo || '').toLowerCase();
  if (lowPkg.includes('news') || lowFrame.includes('news')) return false;
  return true;
}

function buildQtyLabel(qty, isStrip) {
  if (isStrip) {
    return `${qty} Lembar 4R (${qty * 2} Strip)`;
  }
  return `${qty} Lembar Koran A4`;
}

function countGalleryAssets(mediaAssets = []) {
  const arr = Array.isArray(mediaAssets) ? mediaAssets : [];
  const galleryOnly = arr.filter((a) => String(a?.type || '').toLowerCase() !== 'print').length;
  return galleryOnly > 0 ? galleryOnly : arr.length;
}

function computeUploadProgressMeta(item) {
  const status = String(item?.media_upload_status || 'completed').toLowerCase();
  const uploadedCount = countGalleryAssets(item?.media_assets);
  const expectedRaw = Math.max(0, Math.floor(Number(item?.expected_media_count || 0)));
  const expectedCount = expectedRaw > 0 ? Math.max(expectedRaw, uploadedCount) : uploadedCount;

  let percent = 100;
  if (status === 'completed') {
    percent = 100;
  } else if (expectedCount > 0) {
    percent = Math.min(99, Math.round((uploadedCount / expectedCount) * 100));
  } else {
    percent = uploadedCount > 0 ? 50 : 0;
  }

  const lastUpdateDate = item?.media_upload_updated_at || item?.updatedAt || item?.createdAt || null;
  const lastUpdateMs = lastUpdateDate ? new Date(lastUpdateDate).getTime() : 0;
  const stalledSec = lastUpdateMs > 0 ? Math.max(0, Math.floor((Date.now() - lastUpdateMs) / 1000)) : 0;
  const isStalled = status !== 'completed' && stalledSec >= UPLOAD_STALLED_SEC;

  return {
    media_upload_status: status,
    uploaded_media_count: uploadedCount,
    expected_media_count: expectedCount,
    upload_percent: percent,
    upload_stalled_sec: stalledSec,
    is_upload_stalled: isStalled,
    media_upload_updated_at: lastUpdateDate,
  };
}

function normalizePrintedSteps(rawSteps, qty, fallbackPrintedCount = 0) {
  const safeQty = clampPrintQty(qty, 1);
  if (Array.isArray(rawSteps) && rawSteps.length > 0) {
    return Array.from({ length: safeQty }, (_, idx) => Boolean(rawSteps[idx]));
  }
  const doneCount = Math.max(0, Math.min(safeQty, Math.floor(Number(fallbackPrintedCount) || 0)));
  return Array.from({ length: safeQty }, (_, idx) => idx < doneCount);
}

function normalizeLayout(raw, defaultBorderless = true) {
  const fitRaw = String(raw?.fit_mode || 'cover').trim().toLowerCase();
  const fitMode = ['cover', 'contain', 'stretch'].includes(fitRaw) ? fitRaw : 'cover';

  const gapMm = clampNumber(raw?.gap_mm, 0, 40, 0);
  const topMm =
    raw?.margin_top_mm !== undefined && raw?.margin_top_mm !== ''
      ? clampNumber(raw.margin_top_mm, 0, 50, gapMm)
      : gapMm;
  const rightMm =
    raw?.margin_right_mm !== undefined && raw?.margin_right_mm !== ''
      ? clampNumber(raw.margin_right_mm, 0, 50, gapMm)
      : gapMm;
  const bottomMm =
    raw?.margin_bottom_mm !== undefined && raw?.margin_bottom_mm !== ''
      ? clampNumber(raw.margin_bottom_mm, 0, 50, gapMm)
      : gapMm;
  const leftMm =
    raw?.margin_left_mm !== undefined && raw?.margin_left_mm !== ''
      ? clampNumber(raw.margin_left_mm, 0, 50, gapMm)
      : gapMm;

  return {
    borderless: parseBool(raw?.borderless, defaultBorderless),
    fit_mode: fitMode,
    gap_mm: gapMm,
    margin_top_mm: topMm,
    margin_right_mm: rightMm,
    margin_bottom_mm: bottomMm,
    margin_left_mm: leftMm,
    scale_percent: clampNumber(raw?.scale_percent, 50, 130, 100),
    offset_x_mm: clampNumber(raw?.offset_x_mm, -30, 30, 0),
    offset_y_mm: clampNumber(raw?.offset_y_mm, -30, 30, 0),
    updated_at: raw?.updated_at || new Date(),
  };
}

function resolvePrintableUrl(item) {
  let rawPrintUrl = item?.print_url || '';
  if (!rawPrintUrl && Array.isArray(item?.media_assets)) {
    const found =
      item.media_assets.find((a) => a.type === 'print' && a.url) ||
      item.media_assets.find((a) => a.type === 'photo' && a.url) ||
      item.media_assets[0];
    if (found) rawPrintUrl = found.url;
  }
  return rawPrintUrl ? withOrigParam(rawPrintUrl) : '';
}

function serializePrintSettings(setting, includeToken = true) {
  const lastSeenMs = setting.print_bridge_last_seen_at
    ? new Date(setting.print_bridge_last_seen_at).getTime()
    : 0;
  const ageMs = lastSeenMs > 0 ? Math.max(0, Date.now() - lastSeenMs) : null;
  const bridgeOnline = ageMs !== null && ageMs <= BRIDGE_ONLINE_WINDOW_MS;

  const autoPrintEnabled = Boolean(setting.auto_print_enabled);
  const autoPrintWaitQr = Boolean(setting.auto_print_wait_qr);

  const payload = {
    auto_print_enabled: autoPrintEnabled,
    auto_print_mode: ['strip', 'news', 'both'].includes(setting.auto_print_mode)
      ? setting.auto_print_mode
      : 'both',
    auto_print_wait_qr: autoPrintWaitQr,
    skip_auto_print_mode: !autoPrintEnabled && !autoPrintWaitQr,
    auto_print_qr_timeout_sec: clampNumber(setting.auto_print_qr_timeout_sec, 10, 180, 45),
    print_printer_strip: setting.print_printer_strip || 'PHOTOSTRIP',
    print_printer_news: setting.print_printer_news || 'NEWSPAPER',
    print_layout_strip: normalizeLayout(setting.print_layout_strip, true),
    print_layout_news: normalizeLayout(setting.print_layout_news, false),
    bridge: {
      online: bridgeOnline,
      status: bridgeOnline ? (setting.print_bridge_status || 'online') : 'offline',
      message: bridgeOnline
        ? (setting.print_bridge_message || 'Terhubung ke Printer')
        : 'Skrip Python Print Bridge belum terhubung',
      host: setting.print_bridge_host || '',
      last_seen_at: setting.print_bridge_last_seen_at || null,
      last_seen_sec: ageMs !== null ? Math.floor(ageMs / 1000) : null,
    },
  };

  if (includeToken) {
    payload.print_bridge_token = setting.print_bridge_token || '';
  }

  return payload;
}

// Kembalikan kuota voucher jika transaksi pending ditolak oleh operator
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

// Helper untuk melewati antrean auto-print dan langsung membuka QR yang tertahan
async function releasePendingAutoPrintJobs(reasonStatus = 'SKIPPED_BY_OPERATOR', filterOrderIds = null) {
  const filter = {
    status: 'lunas',
    print_status: 0,
    $or: [
      { qr_released: { $ne: true } },
      { auto_print_state: { $in: ['queued', 'claimed', 'waiting_paper', 'error'] } },
    ],
  };

  if (Array.isArray(filterOrderIds) && filterOrderIds.length > 0) {
    filter.order_id = { $in: filterOrderIds };
  }

  const now = new Date();
  const result = await Transaction.updateMany(filter, {
    $set: {
      auto_print_state: 'skipped',
      auto_print_printer_status: reasonStatus,
      auto_print_error: '',
      qr_released: true,
      qr_released_by: 'operator_bypass',
      qr_released_at: now,
    },
  });

  return Number(result?.modifiedCount || 0);
}

// Helper penghapusan aman file print-only (3 lapis pengaman)
async function cleanupPrintOnlyFileIfSafe(trx) {
  let deletedFromImageKit = false;
  let fileIdToDelete = trx.print_file_id || '';

  if (!fileIdToDelete && trx.print_url) {
    const cleanPrintUrl = trx.print_url.split('?')[0];
    const asset = await MediaAsset.findOne({
      $or: [{ url: cleanPrintUrl }, { order_id: trx.order_id, type: 'print' }],
    }).lean();
    if (asset && asset.fileId) {
      fileIdToDelete = asset.fileId;
    }
  }

  if (fileIdToDelete) {
    const clientGalleryFileIds = new Set(
      (trx.media_assets || []).map((a) => a.fileId).filter(Boolean)
    );

    const stillUsedByAnotherOrder = await Transaction.exists({
      _id: { $ne: trx._id },
      print_status: 0,
      $or: [
        { print_file_id: fileIdToDelete },
        { 'media_assets.fileId': fileIdToDelete },
      ],
    });

    const createdMs = trx.createdAt ? new Date(trx.createdAt).getTime() : 0;
    const isVeryRecent = createdMs > 0 && Date.now() - createdMs < 15 * 60 * 1000;

    if (!clientGalleryFileIds.has(fileIdToDelete) && !stillUsedByAnotherOrder && !isVeryRecent) {
      await deleteFileIds([fileIdToDelete]);
      await MediaAsset.updateOne(
        { fileId: fileIdToDelete },
        { $set: { deleted_from_storage: true } }
      );
      deletedFromImageKit = true;
    }
  }

  return deletedFromImageKit;
}

// =========================================================================
// DASHBOARD & ANTREAN PEMBAYARAN OPERATOR
// (HANYA menampilkan transaksi yang wajib ACC operator: QRIS Manual / Cash)
// =========================================================================

exports.renderDashboard = async (req, res) => {
  try {
    const setting = await Setting.getGlobal();
    return res.render('operator/dashboard', {
      user: req.user,
      printSettings: serializePrintSettings(setting, true),
    });
  } catch (err) {
    return res.render('operator/dashboard', {
      user: req.user,
      printSettings: null,
    });
  }
};

exports.getPaymentQueue = async (req, res) => {
  try {
    res.set('Cache-Control', 'no-store, no-cache, must-revalidate, max-age=0');
    const todayWib = dayjs().tz('Asia/Jakarta').format('YYYY-MM-DD');

    // Transaksi Midtrans QRIS diverifikasi otomatis & TIDAK masuk antrean ACC operator
    const rows = await Transaction.find({
      status: 'pending',
      payment_channel: { $ne: 'midtrans_qris' },
      requires_operator_approval: { $ne: false },
      created_at_wib: { $gte: `${todayWib} 00:00:00`, $lte: `${todayWib} 23:59:59` },
    })
      .select(
        'order_id parent_order_id is_addon package_name frame_info amount unit_price original_amount discount_amount voucher_code voucher_codes voucher_count print_qty payment_method payment_mode payment_channel created_at_wib'
      )
      .sort({ createdAt: 1 })
      .lean();

    const formatted = rows.map((row) => {
      const printQty = clampPrintQty(row.print_qty, 1);
      const isStrip = detectIsStrip(row.package_name, row.frame_info);
      const isAddon = Boolean(row.is_addon || row.parent_order_id);
      const voucherCodes = Array.isArray(row.voucher_codes) && row.voucher_codes.length > 0
        ? row.voucher_codes
        : (row.voucher_code ? [row.voucher_code] : []);
      const channel = String(row.payment_channel || 'manual_qris').toLowerCase();

      return {
        order_id: row.order_id,
        parent_order_id: row.parent_order_id || null,
        is_addon: isAddon,
        package_name: row.package_name,
        frame_info: row.frame_info || '',
        amount: Number(row.amount || 0),
        unit_price: Number(row.unit_price || 0),
        original_amount: Number(row.original_amount || row.amount || 0),
        discount_amount: Number(row.discount_amount || 0),
        voucher_code: row.voucher_code || '',
        voucher_codes: voucherCodes,
        voucher_count: Number(row.voucher_count || voucherCodes.length || 0),
        print_qty: printQty,
        is_strip: isStrip,
        strip_count: isStrip ? printQty * 2 : printQty,
        qty_label: buildQtyLabel(printQty, isStrip),
        payment_mode: row.payment_mode || 'manual_qris_cash',
        payment_channel: channel,
        payment_channel_label: channel === 'cash' ? 'CASH (TUNAI)' : 'QRIS / CASH MANUAL',
        created_at_wib: row.created_at_wib,
      };
    });

    return res.json({ success: true, data: formatted });
  } catch (err) {
    return res.status(500).json({ success: false, message: err.message });
  }
};

exports.admitPayment = async (req, res) => {
  try {
    const orderId = String(req.body.order_id || '').trim();
    const method = String(req.body.payment_method || 'qris').toLowerCase().trim();
    if (!orderId) return res.status(400).json({ success: false, message: 'order_id kosong' });

    const isCash = method === 'cash';
    await Transaction.updateOne(
      { order_id: orderId, status: 'pending' },
      {
        $set: {
          status: 'lunas',
          payment_method: isCash ? 'cash' : 'qris',
          payment_channel: isCash ? 'cash' : 'manual_qris',
          requires_operator_approval: false,
        },
      }
    );
    return res.json({ success: true });
  } catch (err) {
    return res.status(500).json({ success: false, message: err.message });
  }
};

exports.rejectPayment = async (req, res) => {
  try {
    const orderId = String(req.body.order_id || '').trim();
    if (!orderId) return res.status(400).json({ success: false, message: 'order_id kosong' });

    const updated = await Transaction.findOneAndUpdate(
      { order_id: orderId, status: 'pending' },
      {
        $set: {
          status: 'cancelled',
          cancelled_by: 'operator',
          cancelled_at: new Date(),
        },
      },
      { new: true }
    );

    if (updated) {
      await rollbackOrderVouchers(updated);
    }

    return res.json({ success: true });
  } catch (err) {
    return res.status(500).json({ success: false, message: err.message });
  }
};

// =========================================================================
// ANTREAN CETAK OPERATOR + NOTIF "SIAPKAN KERTAS" + PANTAUAN UPLOAD QR
// (Transaksi Midtrans QRIS yang LUNAS langsung masuk ke Notif "SIAPKAN KERTAS")
// =========================================================================

exports.getPrintQueue = async (req, res) => {
  try {
    res.set('Cache-Control', 'no-store, no-cache, must-revalidate, max-age=0');
    const prepCutoff = new Date(Date.now() - ACTIVE_PREP_WINDOW_MS);
    const uploadMonitorCutoff = new Date(Date.now() - UPLOAD_MONITOR_WINDOW_MS);

    const [rows, prepRows, uploadRows, allFrames, setting] = await Promise.all([
      // 1. Antrean cetak aktif (sudah ada foto cetak & print_status === 0)
      Transaction.find({
        status: 'lunas',
        print_status: 0,
        $or: [
          { print_url: { $exists: true, $nin: ['', null] } },
          { 'media_assets.0': { $exists: true } },
        ],
      })
        .select(
          'order_id parent_order_id is_addon package_name frame_info payment_method payment_channel midtrans_environment voucher_code voucher_codes voucher_count print_url print_qty printed_count printed_steps media_assets media_link media_upload_status media_upload_updated_at expected_media_count created_at_wib createdAt updatedAt auto_print_state auto_print_paper_type auto_print_current_copy auto_print_copies_remaining auto_print_printer_status auto_print_error qr_released qr_released_by'
        )
        .sort({ createdAt: 1 })
        .lean(),

      // 2. Sesi BARU MULAI BERFOTO (termasuk Midtrans QRIS lunas otomatis, Cash/QRIS ACC, Voucher, Gratis -> Notif "SIAPKAN KERTAS")
      Transaction.find({
        status: 'lunas',
        print_status: 0,
        is_addon: { $ne: true },
        createdAt: { $gte: prepCutoff },
        $and: [
          { $or: [{ print_url: { $exists: false } }, { print_url: '' }, { print_url: null }] },
          { 'media_assets.0': { $exists: false } },
        ],
      })
        .select(
          'order_id package_name frame_info event_name payment_method payment_channel midtrans_environment voucher_code voucher_codes voucher_count print_qty created_at_wib createdAt'
        )
        .sort({ createdAt: -1 })
        .limit(8)
        .lean(),

      // 3. Pantauan Upload Galeri QR di balik layar
      Transaction.find({
        status: 'lunas',
        createdAt: { $gte: uploadMonitorCutoff },
        $or: [
          { media_upload_status: 'uploading' },
          {
            media_upload_status: 'completed',
            expected_media_count: { $gt: 0 },
          },
        ],
      })
        .select(
          'order_id package_name frame_info print_qty print_status media_link media_assets media_upload_status media_upload_updated_at expected_media_count created_at_wib createdAt updatedAt'
        )
        .sort({ updatedAt: -1 })
        .limit(18)
        .lean(),

      Frame.find({}).select('type original_id order').lean(),
      Setting.getGlobal(),
    ]);

    const frameOrderMap = new Map(allFrames.map((f) => [`${f.type}_${f.original_id}`, f.order]));
    const printSettings = serializePrintSettings(setting, false);

    // Fail-safe Mode Skip Cetak Otomatis
    if (printSettings.skip_auto_print_mode && rows.length > 0) {
      const stuckRows = rows.filter(
        (r) => !r.qr_released || ['queued', 'claimed', 'waiting_paper'].includes(r.auto_print_state)
      );
      if (stuckRows.length > 0) {
        const stuckIds = stuckRows.map((r) => r.order_id);
        await releasePendingAutoPrintJobs('SKIPPED_AUTO_MODE', stuckIds);
        stuckRows.forEach((r) => {
          r.auto_print_state = 'skipped';
          r.auto_print_printer_status = 'SKIPPED_AUTO_MODE';
          r.auto_print_error = '';
          r.qr_released = true;
          r.qr_released_by = 'operator_bypass';
        });
      }
    }

    const formatted = rows
      .map((item) => {
        const origUrl = resolvePrintableUrl(item);
        if (!origUrl) return null;

        const isStrip = detectIsStrip(item.package_name, item.frame_info);
        const paperType = item.auto_print_paper_type || (isStrip ? 'strip' : 'news');
        const isAddon = Boolean(item.is_addon || item.parent_order_id);
        const printQty = clampPrintQty(item.print_qty, 1);
        const printedSteps = normalizePrintedSteps(item.printed_steps, printQty, item.printed_count);
        const printedCount = printedSteps.filter(Boolean).length;
        const uploadMeta = computeUploadProgressMeta(item);
        const voucherCodes = Array.isArray(item.voucher_codes) && item.voucher_codes.length > 0
          ? item.voucher_codes
          : (item.voucher_code ? [item.voucher_code] : []);

        let frameLabel = item.frame_info || '-';
        const lowInfo = frameLabel.toLowerCase();
        const m = /(\d+)/.exec(frameLabel);
        const id = m ? parseInt(m[1], 10) : 0;

        if (id > 0) {
          if (isStrip) {
            const ord = frameOrderMap.get(`strip_${id}`) || id;
            frameLabel = `Desain Strip ${id} (Urutan ${ord})`;
          } else {
            const ord = frameOrderMap.get(`news_${id}`) || id;
            frameLabel = `Desain News ${id} (Urutan ${ord})`;
          }
          if (isAddon || lowInfo.includes('cetak ulang')) {
            frameLabel += ' • Cetak Ulang';
          }
        }

        const autoState = item.auto_print_state || 'none';
        const needsPaperPrompt =
          printSettings.auto_print_mode === 'both'
            ? ['queued', 'claimed', 'waiting_paper'].includes(autoState)
            : autoState === 'waiting_paper';

        return {
          order_id: item.order_id,
          parent_order_id: item.parent_order_id || null,
          is_addon: isAddon,
          is_strip: isStrip,
          paper_type: paperType,
          paper_label: isStrip ? 'KERTAS 4R STRIP (GLOSSY)' : 'KERTAS A4 NEWSPAPER (PLAIN)',
          package_name: item.package_name,
          frame_info: frameLabel,
          payment_method: String(item.payment_method || '').toLowerCase(),
          payment_channel: String(item.payment_channel || '').toLowerCase(),
          midtrans_environment: item.midtrans_environment || '',
          voucher_code: item.voucher_code || '',
          voucher_codes: voucherCodes,
          voucher_count: Number(item.voucher_count || voucherCodes.length || 0),
          print_qty: printQty,
          strip_count: isStrip ? printQty * 2 : printQty,
          qty_label: buildQtyLabel(printQty, isStrip),
          printed_count: printedCount,
          remaining_count: Math.max(0, printQty - printedCount),
          printed_steps: printedSteps,
          print_url: origUrl,
          thumb_url: `/api/ar-target?url=${encodeURIComponent(origUrl)}&w=600`,
          media_link: item.media_link || `/download-foto?oid=${encodeURIComponent(item.order_id)}`,
          created_at: item.created_at_wib,

          // Status Auto-Print & QR
          auto_print_state: autoState,
          auto_print_current_copy: Number(item.auto_print_current_copy || 0),
          auto_print_copies_remaining: Number(item.auto_print_copies_remaining || Math.max(0, printQty - printedCount)),
          auto_print_printer_status: item.auto_print_printer_status || '',
          auto_print_error: item.auto_print_error || '',
          needs_paper_prompt: needsPaperPrompt,
          qr_released: Boolean(item.qr_released),
          qr_released_by: item.qr_released_by || '',

          // Progres Upload Galeri QR
          ...uploadMeta,
        };
      })
      .filter(Boolean);

    // Format daftar sesi yang sedang berfoto -> notifikasi "SIAPKAN KERTAS" di Operator
    const activePrepSessions = prepRows.map((p) => {
      const isStrip = detectIsStrip(p.package_name, p.frame_info);
      const printQty = clampPrintQty(p.print_qty, 1);
      const voucherCodes = Array.isArray(p.voucher_codes) && p.voucher_codes.length > 0
        ? p.voucher_codes
        : (p.voucher_code ? [p.voucher_code] : []);
      const createdMs = p.createdAt ? new Date(p.createdAt).getTime() : Date.now();
      const ageSec = Math.max(0, Math.floor((Date.now() - createdMs) / 1000));

      return {
        order_id: p.order_id,
        package_name: p.package_name,
        event_name: p.event_name || '',
        payment_method: String(p.payment_method || '').toLowerCase(),
        payment_channel: String(p.payment_channel || '').toLowerCase(),
        midtrans_environment: p.midtrans_environment || '',
        is_strip: isStrip,
        paper_type: isStrip ? 'strip' : 'news',
        paper_label: isStrip ? 'KERTAS 4R STRIP (GLOSSY)' : 'KERTAS A4 NEWSPAPER (PLAIN)',
        print_qty: printQty,
        strip_count: isStrip ? printQty * 2 : printQty,
        qty_label: buildQtyLabel(printQty, isStrip),
        voucher_code: p.voucher_code || '',
        voucher_codes: voucherCodes,
        voucher_count: Number(p.voucher_count || voucherCodes.length || 0),
        created_at_wib: p.created_at_wib,
        age_sec: ageSec,
      };
    });

    // Format daftar pantauan Upload Background QR
    const uploadingOnly = [];
    const recentDone = [];
    for (const u of uploadRows) {
      const isStrip = detectIsStrip(u.package_name, u.frame_info);
      const printQty = clampPrintQty(u.print_qty, 1);
      const meta = computeUploadProgressMeta(u);
      const entry = {
        order_id: u.order_id,
        package_name: u.package_name,
        is_strip: isStrip,
        qty_label: buildQtyLabel(printQty, isStrip),
        print_done: Number(u.print_status || 0) === 1,
        media_link: u.media_link || `/download-foto?oid=${encodeURIComponent(u.order_id)}`,
        created_at_wib: u.created_at_wib,
        ...meta,
      };
      if (meta.media_upload_status !== 'completed') {
        uploadingOnly.push(entry);
      } else if (recentDone.length < 4) {
        recentDone.push(entry);
      }
    }
    const uploadMonitors = [...uploadingOnly, ...recentDone];

    const activeJob =
      formatted.find((j) => j.auto_print_state === 'waiting_paper') ||
      formatted.find((j) => j.auto_print_state === 'error') ||
      formatted.find((j) => j.auto_print_state === 'printing') ||
      formatted.find((j) => j.auto_print_state === 'claimed') ||
      formatted.find((j) => j.auto_print_state === 'queued') ||
      null;

    return res.json({
      success: true,
      data: formatted,
      meta: {
        ...printSettings,
        active_job: activeJob,
        active_prep_sessions: activePrepSessions,
        upload_monitors: uploadMonitors,
        pending_uploads_count: uploadingOnly.length,
        stalled_uploads_count: uploadingOnly.filter((x) => x.is_upload_stalled).length,
      },
    });
  } catch (err) {
    return res.status(500).json({ success: false, message: err.message });
  }
};

// Tandai selesai per cetakan atau selesaikan semua sekaligus
exports.markPrinted = async (req, res) => {
  try {
    const orderId = String(req.body.order_id || '').trim();
    if (!orderId) return res.status(400).json({ success: false, message: 'order_id kosong' });

    const trx = await Transaction.findOne({ order_id: orderId });
    if (!trx) return res.status(404).json({ success: false, message: 'Transaksi tidak ditemukan.' });

    const printQty = clampPrintQty(trx.print_qty, 1);
    const steps = normalizePrintedSteps(trx.printed_steps, printQty, trx.printed_count);

    const hasStepIndex =
      req.body.step_index !== undefined && req.body.step_index !== null && req.body.step_index !== '';
    const hasStepNumber =
      req.body.step_number !== undefined && req.body.step_number !== null && req.body.step_number !== '';

    if (hasStepIndex || hasStepNumber) {
      const idx = hasStepIndex
        ? parseInt(req.body.step_index, 10)
        : parseInt(req.body.step_number, 10) - 1;

      if (!Number.isInteger(idx) || idx < 0 || idx >= printQty) {
        return res.status(400).json({
          success: false,
          message: `Nomor cetakan tidak valid (harus antara 1 s/d ${printQty}).`,
        });
      }

      if (typeof req.body.completed === 'boolean') {
        steps[idx] = req.body.completed;
      } else {
        steps[idx] = !steps[idx];
      }
    } else {
      for (let i = 0; i < printQty; i++) {
        steps[i] = true;
      }
    }

    const printedCount = steps.filter(Boolean).length;
    const allCompleted = printedCount >= printQty;

    trx.print_qty = printQty;
    trx.printed_steps = steps;
    trx.printed_count = printedCount;
    trx.auto_print_copies_remaining = Math.max(0, printQty - printedCount);
    trx.markModified('printed_steps');

    if (printedCount > 0 && !trx.qr_released) {
      trx.qr_released = true;
      trx.qr_released_by = 'operator_bypass';
      trx.qr_released_at = new Date();
    }

    let deletedFromImageKit = false;

    if (allCompleted) {
      deletedFromImageKit = await cleanupPrintOnlyFileIfSafe(trx);
      trx.print_status = 1;
      trx.print_url = '';
      trx.print_file_id = '';
      trx.auto_print_state = 'completed';
      trx.auto_print_completed_at = new Date();
      trx.auto_print_error = '';
    } else {
      trx.print_status = 0;
    }

    await trx.save();

    return res.json({
      success: true,
      allCompleted,
      print_qty: printQty,
      printed_count: printedCount,
      remaining_count: Math.max(0, printQty - printedCount),
      printed_steps: steps,
      deletedFromImageKit,
    });
  } catch (err) {
    return res.status(500).json({ success: false, message: err.message });
  }
};

// =========================================================================
// PENGATURAN 3 MODE PRINTER & MARGIN/GAP BORDERLESS (OPERATOR WEB)
// =========================================================================

exports.getPrintSettings = async (req, res) => {
  try {
    const setting = await Setting.getGlobal();
    return res.json({
      success: true,
      data: serializePrintSettings(setting, true),
    });
  } catch (err) {
    return res.status(500).json({ success: false, message: err.message });
  }
};

exports.updatePrintSettings = async (req, res) => {
  try {
    const setting = await Setting.getGlobal();
    const body = req.body || {};

    if (body.auto_print_enabled !== undefined) {
      setting.auto_print_enabled = parseBool(body.auto_print_enabled, true);
    }

    if (body.auto_print_mode !== undefined) {
      const mode = String(body.auto_print_mode).trim().toLowerCase();
      if (!['strip', 'news', 'both'].includes(mode)) {
        return res.status(400).json({
          success: false,
          message: 'Mode printer harus salah satu dari: strip, news, atau both.',
        });
      }
      setting.auto_print_mode = mode;
    }

    if (body.auto_print_wait_qr !== undefined) {
      setting.auto_print_wait_qr = parseBool(body.auto_print_wait_qr, true);
    }

    if (body.auto_print_qr_timeout_sec !== undefined) {
      setting.auto_print_qr_timeout_sec = clampNumber(body.auto_print_qr_timeout_sec, 10, 180, 45);
    }

    if (body.print_printer_strip !== undefined) {
      const name = String(body.print_printer_strip || '').trim();
      if (name) setting.print_printer_strip = name;
    }

    if (body.print_printer_news !== undefined) {
      const name = String(body.print_printer_news || '').trim();
      if (name) setting.print_printer_news = name;
    }

    if (body.print_layout_strip && typeof body.print_layout_strip === 'object') {
      const current = setting.print_layout_strip ? setting.print_layout_strip.toObject() : {};
      setting.print_layout_strip = normalizeLayout(
        { ...current, ...body.print_layout_strip, updated_at: new Date() },
        true
      );
      setting.markModified('print_layout_strip');
    }

    if (body.print_layout_news && typeof body.print_layout_news === 'object') {
      const current = setting.print_layout_news ? setting.print_layout_news.toObject() : {};
      setting.print_layout_news = normalizeLayout(
        { ...current, ...body.print_layout_news, updated_at: new Date() },
        false
      );
      setting.markModified('print_layout_news');
    }

    await setting.save();

    if (!setting.auto_print_enabled && !setting.auto_print_wait_qr) {
      await releasePendingAutoPrintJobs('SKIPPED_AUTO_MODE');
    }

    return res.json({
      success: true,
      message: 'Pengaturan cetak & margin borderless tersimpan dan otomatis tersinkron ke Python Bridge.',
      data: serializePrintSettings(setting, true),
    });
  } catch (err) {
    return res.status(500).json({ success: false, message: err.message });
  }
};

exports.toggleSkipAutoPrintMode = async (req, res) => {
  try {
    const setting = await Setting.getGlobal();
    const currentlySkipped = !setting.auto_print_enabled && !setting.auto_print_wait_qr;
    const nextSkipMode =
      req.body && req.body.enabled !== undefined
        ? parseBool(req.body.enabled, !currentlySkipped)
        : !currentlySkipped;

    let releasedCount = 0;

    if (nextSkipMode) {
      setting.auto_print_enabled = false;
      setting.auto_print_wait_qr = false;
      await setting.save();
      releasedCount = await releasePendingAutoPrintJobs('SKIPPED_AUTO_MODE');
    } else {
      setting.auto_print_enabled = true;
      setting.auto_print_wait_qr = true;
      await setting.save();
    }

    return res.json({
      success: true,
      skip_auto_print_mode: nextSkipMode,
      released_count: releasedCount,
      message: nextSkipMode
        ? `Mode Skip Cetak Otomatis AKTIF (${releasedCount} antrean tertahan langsung dibuka QR-nya).`
        : 'Auto-Print & Tahan QR kembali diaktifkan.',
      data: serializePrintSettings(setting, true),
    });
  } catch (err) {
    return res.status(500).json({ success: false, message: err.message });
  }
};

exports.regenerateBridgeToken = async (req, res) => {
  try {
    const setting = await Setting.getGlobal();
    setting.print_bridge_token = crypto.randomBytes(16).toString('hex');
    await setting.save();
    return res.json({
      success: true,
      data: { print_bridge_token: setting.print_bridge_token },
    });
  } catch (err) {
    return res.status(500).json({ success: false, message: err.message });
  }
};

// =========================================================================
// KONTROL MANUAL OPERATOR ATAS JOB AUTO-PRINT (REQUEUE / BYPASS QR / SKIP)
// =========================================================================

exports.requeuePrintJob = async (req, res) => {
  try {
    const orderId = String(req.body.order_id || '').trim();
    if (!orderId) return res.status(400).json({ success: false, message: 'order_id kosong' });

    const trx = await Transaction.findOne({ order_id: orderId });
    if (!trx) return res.status(404).json({ success: false, message: 'Transaksi tidak ditemukan.' });

    const printableUrl = resolvePrintableUrl(trx);
    if (!printableUrl) {
      return res.status(400).json({
        success: false,
        message: 'File foto cetak tidak tersedia untuk transaksi ini.',
      });
    }

    const printQty = clampPrintQty(trx.print_qty, 1);
    const steps = normalizePrintedSteps(trx.printed_steps, printQty, trx.printed_count);
    const remaining = Math.max(1, steps.filter((s) => !s).length);
    const isStrip = detectIsStrip(trx.package_name, trx.frame_info);

    trx.print_status = 0;
    trx.auto_print_state = 'queued';
    trx.auto_print_paper_type = isStrip ? 'strip' : 'news';
    trx.auto_print_copies_remaining = remaining;
    trx.auto_print_claimed_by = '';
    trx.auto_print_claimed_at = null;
    trx.auto_print_error = '';
    trx.auto_print_printer_status = 'QUEUED_BY_OPERATOR';
    await trx.save();

    return res.json({
      success: true,
      message: `Job ${orderId} dimasukkan ulang ke antrean Python Bridge (${remaining} lembar).`,
    });
  } catch (err) {
    return res.status(500).json({ success: false, message: err.message });
  }
};

exports.bypassQrRelease = async (req, res) => {
  try {
    const orderId = String(req.body.order_id || '').trim();
    if (!orderId) return res.status(400).json({ success: false, message: 'order_id kosong' });

    const trx = await Transaction.findOneAndUpdate(
      { order_id: orderId },
      {
        $set: {
          qr_released: true,
          qr_released_by: 'operator_bypass',
          qr_released_at: new Date(),
        },
      },
      { new: true }
    );

    if (!trx) return res.status(404).json({ success: false, message: 'Transaksi tidak ditemukan.' });

    return res.json({
      success: true,
      message: `QR Code untuk ${orderId} langsung ditampilkan di tablet pelanggan.`,
    });
  } catch (err) {
    return res.status(500).json({ success: false, message: err.message });
  }
};

exports.skipPrintJob = async (req, res) => {
  try {
    const orderId = String(req.body.order_id || '').trim();
    if (!orderId) return res.status(400).json({ success: false, message: 'order_id kosong' });

    const trx = await Transaction.findOne({ order_id: orderId });
    if (!trx) return res.status(404).json({ success: false, message: 'Transaksi tidak ditemukan.' });

    trx.auto_print_state = 'skipped';
    trx.auto_print_printer_status = 'SKIPPED_BY_OPERATOR';
    trx.auto_print_error = '';
    if (!trx.qr_released) {
      trx.qr_released = true;
      trx.qr_released_by = 'operator_bypass';
      trx.qr_released_at = new Date();
    }
    await trx.save();

    return res.json({
      success: true,
      message: `Auto-print untuk ${orderId} dilewati (QR tetap terbuka, operator bisa cetak manual bila perlu).`,
    });
  } catch (err) {
    return res.status(500).json({ success: false, message: err.message });
  }
};

exports.skipAllPrintJobs = async (req, res) => {
  try {
    const releasedCount = await releasePendingAutoPrintJobs('SKIPPED_BY_OPERATOR');
    return res.json({
      success: true,
      released_count: releasedCount,
      message:
        releasedCount > 0
          ? `${releasedCount} antrean cetak otomatis dilewati & QR langsung dibuka.`
          : 'Tidak ada antrean cetak otomatis yang sedang tertahan.',
    });
  } catch (err) {
    return res.status(500).json({ success: false, message: err.message });
  }
};

// =========================================================================
// API KHUSUS SKRIP PYTHON PRINT BRIDGE LOKAL (/operator/api/bridge/*)
// =========================================================================

exports.bridgeGetConfig = async (req, res) => {
  try {
    const setting = req.bridgeSetting || (await Setting.getGlobal());
    return res.json({
      success: true,
      data: serializePrintSettings(setting, false),
    });
  } catch (err) {
    return res.status(500).json({ success: false, message: err.message });
  }
};

exports.bridgeHeartbeat = async (req, res) => {
  try {
    const setting = req.bridgeSetting || (await Setting.getGlobal());
    const status = String(req.body.status || 'online').trim().toLowerCase();
    const message = String(req.body.message || '').trim().slice(0, 200);
    const host = String(req.body.host || '').trim().slice(0, 80);

    setting.print_bridge_last_seen_at = new Date();
    setting.print_bridge_status = status || 'online';
    setting.print_bridge_message = message;
    if (host) setting.print_bridge_host = host;
    await setting.save();

    return res.json({
      success: true,
      data: serializePrintSettings(setting, false),
    });
  } catch (err) {
    return res.status(500).json({ success: false, message: err.message });
  }
};

exports.bridgeClaimNext = async (req, res) => {
  try {
    const setting = req.bridgeSetting || (await Setting.getGlobal());
    const bridgeId = String(req.body.bridge_id || req.body.host || 'python-epson-l1100').trim().slice(0, 80);
    const now = new Date();

    setting.print_bridge_last_seen_at = now;
    if (!['printing', 'paper_out'].includes(setting.print_bridge_status)) {
      setting.print_bridge_status = 'online';
    }
    if (bridgeId) setting.print_bridge_host = bridgeId;
    await setting.save();

    const configPayload = serializePrintSettings(setting, false);

    if (!setting.auto_print_enabled) {
      return res.json({
        success: true,
        job: null,
        config: configPayload,
        reason: 'auto_print_disabled',
      });
    }

    const staleCutoff = new Date(Date.now() - STALE_CLAIM_MS);
    await Transaction.updateMany(
      {
        status: 'lunas',
        print_status: 0,
        auto_print_state: 'claimed',
        auto_print_claimed_at: { $lt: staleCutoff },
        auto_print_attempts: { $lt: 5 },
      },
      {
        $set: {
          auto_print_state: 'queued',
          auto_print_claimed_by: '',
          auto_print_printer_status: 'REQUEUED_AFTER_TIMEOUT',
        },
      }
    );

    const query = {
      status: 'lunas',
      print_status: 0,
      auto_print_state: 'queued',
    };

    if (setting.auto_print_mode === 'strip') {
      query.auto_print_paper_type = 'strip';
    } else if (setting.auto_print_mode === 'news') {
      query.auto_print_paper_type = 'news';
    }

    const claimed = await Transaction.findOneAndUpdate(
      query,
      {
        $set: {
          auto_print_state: 'claimed',
          auto_print_claimed_by: bridgeId,
          auto_print_claimed_at: now,
          auto_print_printer_status: 'CLAIMED_BY_BRIDGE',
          auto_print_error: '',
        },
        $inc: { auto_print_attempts: 1 },
      },
      {
        sort: { createdAt: 1 },
        new: true,
      }
    );

    if (!claimed) {
      return res.json({
        success: true,
        job: null,
        config: configPayload,
      });
    }

    const printUrl = resolvePrintableUrl(claimed);
    if (!printUrl) {
      claimed.auto_print_state = 'error';
      claimed.auto_print_error = 'URL file cetak kosong di database.';
      await claimed.save();
      return res.json({
        success: true,
        job: null,
        config: configPayload,
      });
    }

    const isStrip =
      claimed.auto_print_paper_type === 'news'
        ? false
        : claimed.auto_print_paper_type === 'strip'
          ? true
          : detectIsStrip(claimed.package_name, claimed.frame_info);

    const paperType = isStrip ? 'strip' : 'news';
    const printQty = clampPrintQty(claimed.print_qty, 1);
    const steps = normalizePrintedSteps(claimed.printed_steps, printQty, claimed.printed_count);
    const remainingCopies = Math.max(1, steps.filter((s) => !s).length);

    return res.json({
      success: true,
      config: configPayload,
      job: {
        order_id: claimed.order_id,
        package_name: claimed.package_name,
        frame_info: claimed.frame_info || '',
        paper_type: paperType,
        printer_name: isStrip ? configPayload.print_printer_strip : configPayload.print_printer_news,
        layout: isStrip ? configPayload.print_layout_strip : configPayload.print_layout_news,
        print_url: printUrl,
        print_qty: printQty,
        printed_count: steps.filter(Boolean).length,
        copies_to_print: remainingCopies,
        auto_print_mode: configPayload.auto_print_mode,
        require_paper_alert: configPayload.auto_print_mode === 'both',
        created_at_wib: claimed.created_at_wib,
      },
    });
  } catch (err) {
    return res.status(500).json({ success: false, message: err.message });
  }
};

exports.bridgeUpdateJobStatus = async (req, res) => {
  try {
    const setting = req.bridgeSetting || (await Setting.getGlobal());
    const orderId = String(req.body.order_id || '').trim();
    const state = String(req.body.state || '').trim().toLowerCase();
    const printerStatus = String(req.body.printer_status || '').trim().slice(0, 120);
    const errorMessage = String(req.body.error || req.body.message || '').trim().slice(0, 250);
    const currentCopy = Math.max(0, parseInt(req.body.current_copy, 10) || 0);
    const now = new Date();

    if (!orderId || !state) {
      return res.status(400).json({ success: false, message: 'order_id dan state wajib diisi.' });
    }

    const trx = await Transaction.findOne({ order_id: orderId });
    if (!trx) {
      return res.status(404).json({ success: false, message: 'Transaksi tidak ditemukan.' });
    }

    const printQty = clampPrintQty(trx.print_qty, 1);
    const steps = normalizePrintedSteps(trx.printed_steps, printQty, trx.printed_count);
    let deletedFromImageKit = false;

    if (state === 'waiting_paper') {
      trx.auto_print_state = 'waiting_paper';
      trx.auto_print_printer_status = printerStatus || 'PAPER_OUT';
      trx.auto_print_error = '';
      if (currentCopy > 0) trx.auto_print_current_copy = currentCopy;

      setting.print_bridge_last_seen_at = now;
      setting.print_bridge_status = 'paper_out';
      setting.print_bridge_message =
        errorMessage ||
        `Menunggu kertas ${trx.auto_print_paper_type === 'news' ? 'A4 Newspaper' : '4R Strip'} (${orderId})`;
    } else if (state === 'printing') {
      trx.auto_print_state = 'printing';
      trx.auto_print_printer_status = printerStatus || 'PRINTING';
      trx.auto_print_error = '';
      if (!trx.auto_print_started_at) trx.auto_print_started_at = now;
      trx.auto_print_current_copy = currentCopy > 0 ? currentCopy : Math.max(1, trx.printed_count + 1);

      if (!trx.qr_released) {
        trx.qr_released = true;
        trx.qr_released_by = 'printer';
        trx.qr_released_at = now;
      }

      setting.print_bridge_last_seen_at = now;
      setting.print_bridge_status = 'printing';
      setting.print_bridge_message = `Sedang mencetak ${orderId} (lembar ${trx.auto_print_current_copy}/${printQty})`;
    } else if (state === 'copy_done') {
      const nextIdx = steps.findIndex((done) => !done);
      if (nextIdx >= 0) {
        steps[nextIdx] = true;
      }
      const printedCount = steps.filter(Boolean).length;
      const allCompleted = printedCount >= printQty;

      trx.printed_steps = steps;
      trx.printed_count = printedCount;
      trx.auto_print_copies_remaining = Math.max(0, printQty - printedCount);
      trx.auto_print_printer_status = printerStatus || 'COPY_DONE';
      trx.markModified('printed_steps');

      if (!trx.qr_released) {
        trx.qr_released = true;
        trx.qr_released_by = 'printer';
        trx.qr_released_at = now;
      }

      if (allCompleted) {
        deletedFromImageKit = await cleanupPrintOnlyFileIfSafe(trx);
        trx.print_status = 1;
        trx.print_url = '';
        trx.print_file_id = '';
        trx.auto_print_state = 'completed';
        trx.auto_print_completed_at = now;
        trx.auto_print_error = '';

        setting.print_bridge_status = 'online';
        setting.print_bridge_message = `Selesai mencetak ${orderId}`;
      } else {
        trx.auto_print_state = 'printing';
        setting.print_bridge_status = 'printing';
        setting.print_bridge_message = `Lembar ${printedCount}/${printQty} selesai (${orderId})`;
      }
      setting.print_bridge_last_seen_at = now;
    } else if (state === 'completed') {
      for (let i = 0; i < printQty; i++) steps[i] = true;
      trx.printed_steps = steps;
      trx.printed_count = printQty;
      trx.auto_print_copies_remaining = 0;
      trx.auto_print_current_copy = printQty;
      trx.auto_print_state = 'completed';
      trx.auto_print_completed_at = now;
      trx.auto_print_printer_status = printerStatus || 'COMPLETED';
      trx.auto_print_error = '';
      trx.markModified('printed_steps');

      if (!trx.qr_released) {
        trx.qr_released = true;
        trx.qr_released_by = 'printer';
        trx.qr_released_at = now;
      }

      deletedFromImageKit = await cleanupPrintOnlyFileIfSafe(trx);
      trx.print_status = 1;
      trx.print_url = '';
      trx.print_file_id = '';

      setting.print_bridge_last_seen_at = now;
      setting.print_bridge_status = 'online';
      setting.print_bridge_message = `Selesai mencetak ${orderId} (${printQty} lembar)`;
    } else if (state === 'error') {
      trx.auto_print_state = 'error';
      trx.auto_print_printer_status = printerStatus || 'ERROR';
      trx.auto_print_error = errorMessage || 'Terjadi kendala saat mencetak ke Epson L1100.';

      setting.print_bridge_last_seen_at = now;
      setting.print_bridge_status = 'error';
      setting.print_bridge_message = trx.auto_print_error;
    } else if (state === 'queued') {
      trx.auto_print_state = 'queued';
      trx.auto_print_claimed_by = '';
      trx.auto_print_claimed_at = null;
      trx.auto_print_printer_status = printerStatus || 'REQUEUED';
      setting.print_bridge_last_seen_at = now;
      setting.print_bridge_status = 'online';
    } else {
      return res.status(400).json({ success: false, message: `State tidak dikenal: ${state}` });
    }

    await Promise.all([trx.save(), setting.save()]);

    return res.json({
      success: true,
      data: {
        order_id: trx.order_id,
        auto_print_state: trx.auto_print_state,
        qr_released: trx.qr_released,
        printed_count: trx.printed_count,
        print_qty: printQty,
        all_completed: trx.print_status === 1,
        deletedFromImageKit,
      },
    });
  } catch (err) {
    return res.status(500).json({ success: false, message: err.message });
  }
};