const dayjs = require('dayjs');
const utc = require('dayjs/plugin/utc');
const timezone = require('dayjs/plugin/timezone');
dayjs.extend(utc);
dayjs.extend(timezone);

const Transaction = require('../models/Transaction');
const MediaAsset = require('../models/MediaAsset');
const Frame = require('../models/Frame');
const { deleteFileIds } = require('../services/mediaService');

const MIN_PRINT_QTY = 1;
const MAX_PRINT_QTY = 10;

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

function detectIsStrip(packageName, frameInfo = '') {
  const lowPkg = String(packageName || '').toLowerCase();
  const lowFrame = String(frameInfo || '').toLowerCase();
  if (lowPkg.includes('news') || lowFrame.includes('news')) return false;
  return true;
}

function buildQtyLabel(qty, isStrip) {
  if (isStrip) {
    return `${qty} Lembar (${qty * 2} Strip)`;
  }
  return `${qty} Lembar Koran`;
}

function normalizePrintedSteps(rawSteps, qty, fallbackPrintedCount = 0) {
  const safeQty = clampPrintQty(qty, 1);
  if (Array.isArray(rawSteps) && rawSteps.length > 0) {
    return Array.from({ length: safeQty }, (_, idx) => Boolean(rawSteps[idx]));
  }
  const doneCount = Math.max(0, Math.min(safeQty, Math.floor(Number(fallbackPrintedCount) || 0)));
  return Array.from({ length: safeQty }, (_, idx) => idx < doneCount);
}

exports.renderDashboard = (req, res) => {
  return res.render('operator/dashboard', { user: req.user });
};

exports.getPaymentQueue = async (req, res) => {
  try {
    res.set('Cache-Control', 'no-store, no-cache, must-revalidate, max-age=0');
    const todayWib = dayjs().tz('Asia/Jakarta').format('YYYY-MM-DD');

    const rows = await Transaction.find({
      status: 'pending',
      created_at_wib: { $gte: `${todayWib} 00:00:00`, $lte: `${todayWib} 23:59:59` },
    })
      .select(
        'order_id parent_order_id is_addon package_name frame_info amount unit_price original_amount discount_amount voucher_code print_qty created_at_wib'
      )
      .sort({ createdAt: 1 })
      .lean();

    const formatted = rows.map((row) => {
      const printQty = clampPrintQty(row.print_qty, 1);
      const isStrip = detectIsStrip(row.package_name, row.frame_info);
      const isAddon = Boolean(row.is_addon || row.parent_order_id);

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
        print_qty: printQty,
        is_strip: isStrip,
        strip_count: isStrip ? printQty * 2 : printQty,
        qty_label: buildQtyLabel(printQty, isStrip),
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

    await Transaction.updateOne(
      { order_id: orderId },
      { $set: { status: 'lunas', payment_method: method === 'cash' ? 'cash' : 'qris' } }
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

    await Transaction.updateOne({ order_id: orderId }, { $set: { status: 'cancelled' } });
    return res.json({ success: true });
  } catch (err) {
    return res.status(500).json({ success: false, message: err.message });
  }
};

exports.getPrintQueue = async (req, res) => {
  try {
    res.set('Cache-Control', 'no-store, no-cache, must-revalidate, max-age=0');
    const [rows, allFrames] = await Promise.all([
      Transaction.find({
        status: 'lunas',
        print_status: 0,
        $or: [
          { print_url: { $exists: true, $nin: ['', null] } },
          { 'media_assets.0': { $exists: true } },
        ],
      })
        .select(
          'order_id parent_order_id is_addon package_name frame_info print_url print_qty printed_count printed_steps media_assets created_at_wib'
        )
        .sort({ createdAt: 1 })
        .lean(),
      Frame.find({}).select('type original_id order').lean(),
    ]);

    const frameOrderMap = new Map(allFrames.map((f) => [`${f.type}_${f.original_id}`, f.order]));

    const formatted = rows
      .map((item) => {
        let rawPrintUrl = item.print_url || '';
        if (!rawPrintUrl && Array.isArray(item.media_assets)) {
          const found =
            item.media_assets.find((a) => a.type === 'print' && a.url) ||
            item.media_assets.find((a) => a.type === 'photo' && a.url) ||
            item.media_assets[0];
          if (found) rawPrintUrl = found.url;
        }
        if (!rawPrintUrl) return null;

        const isStrip = detectIsStrip(item.package_name, item.frame_info);
        const isAddon = Boolean(item.is_addon || item.parent_order_id);
        const printQty = clampPrintQty(item.print_qty, 1);
        const printedSteps = normalizePrintedSteps(item.printed_steps, printQty, item.printed_count);
        const printedCount = printedSteps.filter(Boolean).length;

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

        const origUrl = withOrigParam(rawPrintUrl);
        return {
          order_id: item.order_id,
          parent_order_id: item.parent_order_id || null,
          is_addon: isAddon,
          is_strip: isStrip,
          package_name: item.package_name,
          frame_info: frameLabel,
          print_qty: printQty,
          strip_count: isStrip ? printQty * 2 : printQty,
          qty_label: buildQtyLabel(printQty, isStrip),
          printed_count: printedCount,
          remaining_count: Math.max(0, printQty - printedCount),
          printed_steps: printedSteps,
          print_url: origUrl,
          thumb_url: `/api/ar-target?url=${encodeURIComponent(origUrl)}&w=600`,
          created_at: item.created_at_wib,
        };
      })
      .filter(Boolean);

    return res.json({ success: true, data: formatted });
  } catch (err) {
    return res.status(500).json({ success: false, message: err.message });
  }
};

// Tandai selesai per cetakan (step_index 0-based / step_number 1-based) atau selesaikan semua sekaligus
// Jika seluruh qty sudah selesai dicetak -> print_status = 1 + hapus file cetak khusus (non-galeri) dari ImageKit
exports.markPrinted = async (req, res) => {
  try {
    const orderId = String(req.body.order_id || '').trim();
    if (!orderId) return res.status(400).json({ success: false, message: 'order_id kosong' });

    const trx = await Transaction.findOne({ order_id: orderId });
    if (!trx) return res.status(404).json({ success: false, message: 'Transaksi tidak ditemukan.' });

    const printQty = clampPrintQty(trx.print_qty, 1);
    const steps = normalizePrintedSteps(trx.printed_steps, printQty, trx.printed_count);

    const hasStepIndex = req.body.step_index !== undefined && req.body.step_index !== null && req.body.step_index !== '';
    const hasStepNumber = req.body.step_number !== undefined && req.body.step_number !== null && req.body.step_number !== '';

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

      // Jika client mengirim completed (true/false), pakai nilai tersebut; jika tidak, toggle status cetakan ke-(idx+1)
      if (typeof req.body.completed === 'boolean') {
        steps[idx] = req.body.completed;
      } else {
        steps[idx] = !steps[idx];
      }
    } else {
      // Tidak mengirim step_index -> tandai seluruh lembar cetak selesai sekaligus
      for (let i = 0; i < printQty; i++) {
        steps[i] = true;
      }
    }

    const printedCount = steps.filter(Boolean).length;
    const allCompleted = printedCount >= printQty;

    trx.print_qty = printQty;
    trx.printed_steps = steps;
    trx.printed_count = printedCount;
    trx.markModified('printed_steps');

    let deletedFromImageKit = false;

    if (allCompleted) {
      let fileIdToDelete = trx.print_file_id || '';

      // Fallback: jika print_file_id kosong tapi print_url ada, cari di koleksi MediaAsset
      if (!fileIdToDelete && trx.print_url) {
        const cleanPrintUrl = trx.print_url.split('?')[0];
        const asset = await MediaAsset.findOne({
          $or: [{ url: cleanPrintUrl }, { order_id: orderId, type: 'print' }],
        }).lean();
        if (asset && asset.fileId) {
          fileIdToDelete = asset.fileId;
        }
      }

      if (fileIdToDelete) {
        // Pengaman 1: jangan hapus jika file dipakai bersama di galeri download/QR client (seperti paket Strip 1 file)
        const clientGalleryFileIds = new Set(
          (trx.media_assets || []).map((a) => a.fileId).filter(Boolean)
        );

        // Pengaman 2: jangan hapus jika file masih dipakai oleh transaksi lain yang belum selesai dicetak (mis. add-on cetak ulang)
        const stillUsedByAnotherOrder = await Transaction.exists({
          _id: { $ne: trx._id },
          print_status: 0,
          $or: [
            { print_file_id: fileIdToDelete },
            { 'media_assets.fileId': fileIdToDelete },
          ],
        });

        // Pengaman 3: jangan hapus jika ini order baru (< 15 menit) pada paket Newspaper agar Add-on cetak ulang langsung tetap punya file putihnya
        // File print-only yang tidak terhapus tetap akan dibersihkan oleh cron cleanup-old-media harian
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

      trx.print_status = 1;
      trx.print_url = '';
      trx.print_file_id = '';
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