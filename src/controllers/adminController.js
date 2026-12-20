const dayjs = require('dayjs');
const utc = require('dayjs/plugin/utc');
const timezone = require('dayjs/plugin/timezone');
dayjs.extend(utc);
dayjs.extend(timezone);
const path = require('path');
const mongoose = require('mongoose');

const imagekit = require('../config/imagekit');
const Setting = require('../models/Setting');
const Frame = require('../models/Frame');
const Voucher = require('../models/Voucher');
const EventProfile = require('../models/EventProfile');
const Transaction = require('../models/Transaction');
const MediaAsset = require('../models/MediaAsset');
const {
  getAuthParams,
  findSessionFileIdsByNames,
  deleteFileIds,
  testImageKitAccount,
} = require('../services/mediaService');
const { testMidtransCredentials } = require('../services/midtransService');
const { importFromWordPressJson, exportToWordPressJson } = require('../services/frameMapper');
const { resolveEventEvoucherTheme, getDefaultEvoucherTheme } = require('../services/eventService');

const BULAN_ID = ['Jan', 'Feb', 'Mar', 'Apr', 'Mei', 'Jun', 'Jul', 'Agu', 'Sep', 'Okt', 'Nov', 'Des'];
const MAX_STRIP_SLOTS = (Frame.LIMITS && Frame.LIMITS.strip) || 18;
const MAX_NEWS_SLOTS = (Frame.LIMITS && Frame.LIMITS.news) || 4;
const MAX_BULK_VOUCHER_QTY = 1000;
const VALID_PAYMENT_MODES = Setting.VALID_PAYMENT_MODES || [
  'manual_qris_cash',
  'midtrans_qris',
  'midtrans_qris_cash',
];

function toInt(val, fallback = 0) {
  const n = parseInt(val, 10);
  return Number.isFinite(n) ? n : fallback;
}

function toFloat(val, fallback = 0) {
  if (val === '' || val === null || val === undefined) return fallback;
  const normalized = String(val).trim().replace(',', '.');
  const n = parseFloat(normalized);
  return Number.isFinite(n) ? Math.round(n * 100) / 100 : fallback;
}

function clampSheetQty(val, fallback = 1) {
  const n = Math.floor(Number(val));
  if (!Number.isFinite(n) || n < 1) return fallback;
  return Math.min(10, n);
}

function parseBoolInput(val, fallback = false) {
  if (typeof val === 'boolean') return val;
  if (typeof val === 'number') return val !== 0;
  if (typeof val === 'string') {
    const s = val.trim().toLowerCase();
    if (['true', '1', 'yes', 'on'].includes(s)) return true;
    if (['false', '0', 'no', 'off'].includes(s)) return false;
  }
  return fallback;
}

function maskSecret(str = '') {
  const clean = String(str || '').trim();
  if (!clean) return '(belum diisi)';
  if (clean.length <= 10) return '••••••••';
  return `${clean.slice(0, 8)}••••••${clean.slice(-4)}`;
}

function getBaseUrl(req) {
  if (process.env.BASE_URL) return process.env.BASE_URL.replace(/\/+$/, '');
  const proto = req.headers['x-forwarded-proto'] || req.protocol || 'https';
  return `${proto}://${req.get('host')}`;
}

function normalizeBasePackage(pkgName = '') {
  const low = String(pkgName).toLowerCase().trim();
  if (low.startsWith('brush_snap')) return 'BRUSH_SNAP';
  if (low.startsWith('strip_promo')) return 'STRIP_PROMO';
  if (low.startsWith('news')) return 'NEWS';
  return 'STRIP';
}

function resolveMappedFrame(frameInfo, packageName, frameMap) {
  const info = String(frameInfo || '').trim();
  const basePkg = normalizeBasePackage(packageName);
  const matchNum = /(\d+)/.exec(info);
  const id = matchNum ? parseInt(matchNum[1], 10) : 0;

  let type = '';
  if (info.toLowerCase().includes('strip')) type = 'strip';
  else if (info.toLowerCase().includes('news')) type = 'news';
  else if (id > 0) type = basePkg === 'NEWS' ? 'news' : 'strip';

  if (type && id > 0) {
    const f = frameMap.get(`${type}_${id}`);
    const order = f ? f.order : id;
    const labelType = type === 'news' ? 'News' : 'Strip';
    return {
      key: `${type}_${id}`,
      label: `Desain ${labelType} ${id} (Urutan ${order})`,
      url: f ? f.digital_url || f.url || '' : '',
      original_id: id,
      type,
    };
  }
  return { key: '', label: info || '-', url: '', original_id: 0, type: '' };
}

function buildSalesDateFilter(filter, startDate, endDate) {
  const nowWib = dayjs().tz('Asia/Jakarta');
  const query = { status: 'lunas' };

  if (filter === 'today') {
    const todayStr = nowWib.format('YYYY-MM-DD');
    query.created_at_wib = { $gte: `${todayStr} 00:00:00`, $lte: `${todayStr} 23:59:59` };
  } else if (filter === 'week') {
    const dayOfWeek = nowWib.day(); // 0 = Minggu, 1 = Senin
    const diffToMonday = dayOfWeek === 0 ? 6 : dayOfWeek - 1;
    const monday = nowWib.subtract(diffToMonday, 'day').format('YYYY-MM-DD');
    const sunday = nowWib.add(6 - diffToMonday, 'day').format('YYYY-MM-DD');
    query.created_at_wib = { $gte: `${monday} 00:00:00`, $lte: `${sunday} 23:59:59` };
  } else if (filter === 'range' && startDate && endDate) {
    query.created_at_wib = { $gte: `${startDate} 00:00:00`, $lte: `${endDate} 23:59:59` };
  }

  return query;
}

// =========================================================================
// 1. REKAP PENJUALAN (/admin/sales)
// =========================================================================
exports.getSalesPage = async (req, res) => {
  try {
    const filter = String(req.query.filter || 'all');
    const startDate = String(req.query.start_date || '');
    const endDate = String(req.query.end_date || '');

    const query = buildSalesDateFilter(filter, startDate, endDate);
    const [transactions, allFrames, allLunasFrames] = await Promise.all([
      Transaction.find(query).sort({ created_at_wib: 1 }).lean(),
      Frame.find({}).lean(),
      Transaction.find({ status: 'lunas', frame_info: { $ne: '' } }).select('frame_info package_name print_qty').lean(),
    ]);

    const frameMap = new Map(allFrames.map((f) => [`${f.type}_${f.original_id}`, f]));
    const groupedMap = new Map();

    let totalRevenue = 0;
    const chartPackages = { STRIP: 0, NEWS: 0, STRIP_PROMO: 0, BRUSH_SNAP: 0 };
    const chartAddons = { STRIP: 0, NEWS: 0, STRIP_PROMO: 0, BRUSH_SNAP: 0 };
    const chartFrames = {};

    for (const row of transactions) {
      const parentId = row.parent_order_id || row.order_id;
      if (!groupedMap.has(parentId)) {
        groupedMap.set(parentId, {
          order_id: parentId,
          date: row.created_at_wib,
          items: [],
          total: 0,
        });
      }

      const isAddon = Boolean(
        row.is_addon || (row.parent_order_id && row.parent_order_id !== row.order_id)
      );
      const printQty = Math.max(1, toInt(row.print_qty, 1));
      const basePkg = normalizeBasePackage(row.package_name);
      const mapped = resolveMappedFrame(row.frame_info, row.package_name, frameMap);

      const group = groupedMap.get(parentId);
      group.items.push({
        id: row.order_id,
        name: String(row.package_name || '').toUpperCase(),
        frame: mapped.label,
        link: row.media_link || '',
        files: row.all_files ? row.all_files.split(',').map((s) => s.trim()).filter(Boolean) : [],
        is_addon: isAddon,
        print_qty: printQty,
        printed_count: toInt(row.printed_count, 0),
        print_status: row.print_status || 0,
        unit_price: Number(row.unit_price || 0),
        discount_amount: Number(row.discount_amount || 0),
        voucher_code: row.voucher_code || '',
        amount: Number(row.amount || 0),
        payment_method: String(row.payment_method || 'QRIS').toUpperCase(),
      });
      group.total += Number(row.amount || 0);
      totalRevenue += Number(row.amount || 0);

      if (isAddon) {
        if (chartAddons[basePkg] !== undefined) chartAddons[basePkg] += printQty;
      } else {
        if (chartPackages[basePkg] !== undefined) chartPackages[basePkg] += printQty;
      }

      if (row.frame_info) {
        const fKey = mapped.label.toUpperCase();
        chartFrames[fKey] = (chartFrames[fKey] || 0) + printQty;
      }
    }

    const groupedList = Array.from(groupedMap.values()).reverse();

    const favMap = new Map();
    for (const row of allLunasFrames) {
      const mapped = resolveMappedFrame(row.frame_info, row.package_name, frameMap);
      if (!mapped.key) continue;
      if (!favMap.has(mapped.key)) {
        favMap.set(mapped.key, { label: mapped.label, url: mapped.url, qty: 0 });
      }
      favMap.get(mapped.key).qty += Math.max(1, toInt(row.print_qty, 1));
    }
    const favoriteFrames = Array.from(favMap.values()).sort((a, b) => b.qty - a.qty);

    return res.render('admin/sales', {
      pageTitle: 'Rekap Penjualan',
      activeMenu: 'sales',
      filter,
      startDate,
      endDate,
      totalRevenue,
      groupedList,
      chartPackages,
      chartAddons,
      chartFrames,
      favoriteFrames,
    });
  } catch (err) {
    return res.status(500).send(`Error memuat rekap penjualan: ${err.message}`);
  }
};

exports.exportSalesExcel = async (req, res) => {
  try {
    const filter = String(req.query.filter || 'all');
    const startDate = String(req.query.start_date || '');
    const endDate = String(req.query.end_date || '');

    const query = buildSalesDateFilter(filter, startDate, endDate);
    const [transactions, allFrames] = await Promise.all([
      Transaction.find(query).sort({ created_at_wib: 1 }).lean(),
      Frame.find({}).lean(),
    ]);
    const frameMap = new Map(allFrames.map((f) => [`${f.type}_${f.original_id}`, f]));

    const tsName = dayjs().tz('Asia/Jakarta').format('YYYYMMDD_HHmm');
    res.setHeader('Content-Type', 'application/vnd.ms-excel; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename=Rekap_Photobooth_${tsName}.xls`);

    let html =
      '<html xmlns:x="urn:schemas-microsoft-com:office:excel"><head><meta charset="utf-8"></head><body>' +
      '<table border="1" style="font-family: Arial, sans-serif; font-size: 12px;">' +
      '<tr style="background-color:#1e293b; color:#ffffff; font-weight:bold; text-align:center;">' +
      '<th>TANGGAL & WAKTU (WIB)</th><th>INVOICE ID</th><th>TIPE ORDER</th><th>PAKET</th><th>QTY CETAK</th>' +
      '<th>METODE BAYAR</th><th>FRAME DIPILIH</th><th>DISKON</th><th>HARGA TOTAL</th><th>LINK ALBUM</th><th>DAFTAR FILE MEDIA</th></tr>';

    for (const row of transactions) {
      const isAddon = Boolean(
        row.is_addon || (row.parent_order_id && row.parent_order_id !== row.order_id)
      );
      const printQty = Math.max(1, toInt(row.print_qty, 1));
      const bg = isAddon ? '#fef08a' : '#f8fafc';
      const mapped = resolveMappedFrame(row.frame_info, row.package_name, frameMap);
      const method = String(row.payment_method || 'QRIS').toUpperCase();
      html += `<tr style="background-color:${bg};">
        <td>${row.created_at_wib}</td>
        <td>${row.order_id}</td>
        <td>${isAddon ? 'Addon Cetak Ulang' : 'Utama'}</td>
        <td>${String(row.package_name || '').toUpperCase()}</td>
        <td style="text-align:center;">${printQty}</td>
        <td>${method}</td>
        <td>${mapped.label}</td>
        <td>${Number(row.discount_amount || 0)}</td>
        <td>${row.amount}</td>
        <td>${row.media_link || ''}</td>
        <td>${String(row.all_files || '').replace(/,/g, ', ')}</td>
      </tr>`;
    }

    html += '</table></body></html>';
    return res.send(html);
  } catch (err) {
    return res.status(500).send(`Gagal export Excel: ${err.message}`);
  }
};

exports.deleteInvoice = async (req, res) => {
  try {
    const orderId = String(req.params.orderId || '').trim();
    if (!orderId) return res.status(400).json({ success: false, message: 'Order ID kosong.' });

    const rows = await Transaction.find({
      $or: [{ order_id: orderId }, { parent_order_id: orderId }],
    }).lean();

    if (rows.length === 0) {
      return res.status(404).json({ success: false, message: 'Invoice tidak ditemukan.' });
    }

    const orderIds = rows.map((r) => r.order_id);

    const otherTransactions = await Transaction.find({
      order_id: { $nin: orderIds },
    })
      .select('print_file_id print_url all_files media_assets')
      .lean();

    const protectedFileIds = new Set();
    const protectedFilenames = new Set();

    const collectProtectedUrlName = (rawUrl) => {
      if (!rawUrl) return;
      try {
        const base = path.basename(new URL(rawUrl).pathname).trim();
        if (base) protectedFilenames.add(base);
      } catch (_) {
        const base = path.basename(String(rawUrl).split('?')[0]).trim();
        if (base) protectedFilenames.add(base);
      }
    };

    for (const ot of otherTransactions) {
      if (ot.print_file_id) protectedFileIds.add(String(ot.print_file_id).trim());
      if (ot.print_url) collectProtectedUrlName(ot.print_url);
      if (ot.all_files) {
        ot.all_files.split(',').forEach((f) => {
          const clean = path.basename(f.trim());
          if (clean) protectedFilenames.add(clean);
        });
      }
      if (Array.isArray(ot.media_assets)) {
        ot.media_assets.forEach((a) => {
          if (a.fileId) protectedFileIds.add(String(a.fileId).trim());
          if (a.filename) protectedFilenames.add(path.basename(a.filename.trim()));
          if (a.url) collectProtectedUrlName(a.url);
        });
      }
    }

    const fileItemsToDelete = [];
    const filenameSet = new Set();

    const pushDeleteCandidate = (fileId, storageAccountId = '', url = '') => {
      const cleanId = String(fileId || '').trim();
      if (!cleanId || protectedFileIds.has(cleanId)) return;
      fileItemsToDelete.push({
        fileId: cleanId,
        storage_account_id: String(storageAccountId || '').trim(),
        url: String(url || '').trim(),
      });
    };

    const addFilenameFromUrl = (rawUrl) => {
      if (!rawUrl) return;
      try {
        const u = new URL(rawUrl);
        const base = path.basename(u.pathname).trim();
        if (base && !protectedFilenames.has(base)) filenameSet.add(base);
      } catch (_) {
        const base = path.basename(String(rawUrl).split('?')[0]).trim();
        if (base && !protectedFilenames.has(base)) filenameSet.add(base);
      }
    };

    for (const r of rows) {
      if (r.print_file_id) {
        pushDeleteCandidate(r.print_file_id, r.print_storage_account_id, r.print_url);
      }
      if (r.print_url) addFilenameFromUrl(r.print_url);

      if (Array.isArray(r.media_assets)) {
        for (const a of r.media_assets) {
          if (a.fileId) pushDeleteCandidate(a.fileId, a.storage_account_id, a.url);
          if (a.filename) {
            const clean = path.basename(a.filename.trim());
            if (clean && !protectedFilenames.has(clean)) filenameSet.add(clean);
          }
          if (a.url) addFilenameFromUrl(a.url);
        }
      }

      if (r.all_files) {
        r.all_files.split(',').forEach((f) => {
          const clean = path.basename(f.trim());
          if (clean && !protectedFilenames.has(clean)) filenameSet.add(clean);
        });
      }

      if (r.media_link) {
        try {
          const fParam = new URL(r.media_link).searchParams.get('f');
          if (fParam) {
            Buffer.from(fParam, 'base64')
              .toString('utf8')
              .split(',')
              .forEach((f) => {
                const clean = path.basename(f.trim());
                if (clean && !protectedFilenames.has(clean)) filenameSet.add(clean);
              });
          }
        } catch (_) {}
      }
    }

    const filenames = Array.from(filenameSet);

    if (filenames.length > 0 || orderIds.length > 0) {
      const assets = await MediaAsset.find({
        $or: [{ filename: { $in: filenames } }, { order_id: { $in: orderIds } }],
      }).lean();
      assets.forEach((a) => {
        const cleanName = a.filename ? path.basename(a.filename.trim()) : '';
        if (cleanName && protectedFilenames.has(cleanName)) return;
        if (a.fileId) pushDeleteCandidate(a.fileId, a.storage_account_id, a.url);
        if (cleanName) filenameSet.add(cleanName);
      });
    }

    const setting = await Setting.getGlobal();
    const safeFilenamesToPurge = Array.from(filenameSet).filter((fn) => !protectedFilenames.has(fn));
    const resolvedFromIk =
      safeFilenamesToPurge.length > 0
        ? await findSessionFileIdsByNames(safeFilenamesToPurge, setting)
        : [];

    resolvedFromIk.forEach((item) => {
      if (typeof item === 'string') pushDeleteCandidate(item, 'primary', '');
      else if (item && item.fileId) pushDeleteCandidate(item.fileId, item.storage_account_id, '');
    });

    const deleteResult =
      fileItemsToDelete.length > 0
        ? await deleteFileIds(fileItemsToDelete, setting)
        : { deleted: 0, failed: [] };

    await Promise.all([
      Transaction.deleteMany({ $or: [{ order_id: orderId }, { parent_order_id: orderId }] }),
      safeFilenamesToPurge.length > 0
        ? MediaAsset.deleteMany({
            filename: { $in: safeFilenamesToPurge },
          })
        : Promise.resolve(),
    ]);

    return res.json({
      success: true,
      deletedFiles: deleteResult.deleted,
      failedCount: deleteResult.failed.length,
    });
  } catch (err) {
    return res.status(500).json({ success: false, message: err.message });
  }
};

// =========================================================================
// 2. SETTING FRAME, HARGA, DESIMAL & DRAG-DROP URUTAN (/admin/frames)
//    Mendukung 18 Strip (6 kotak) & 4 Newspaper (2–3 kotak dinamis)
// =========================================================================
exports.getFramesPage = async (req, res) => {
  try {
    const [setting, existingFrames] = await Promise.all([
      Setting.getGlobal(),
      Frame.find({}).lean(),
    ]);
    const frameMap = new Map(existingFrames.map((f) => [`${f.type}_${f.original_id}`, f]));

    const stripFrames = [];
    for (let i = 1; i <= MAX_STRIP_SLOTS; i++) {
      const f = frameMap.get(`strip_${i}`);
      const defaultSlots = {};
      for (let p = 1; p <= 6; p++) {
        const s = f?.slots?.[`p${p}`];
        defaultSlots[`p${p}`] = s
          ? {
              x: toFloat(s.x, 0),
              y: toFloat(s.y, 0),
              w: toFloat(s.w, 0),
              h: toFloat(s.h, 0),
            }
          : {
              x: p <= 3 ? 80 : 680,
              y: 120 + (p <= 3 ? p - 1 : p - 4) * 390,
              w: 440,
              h: 330,
            };
      }
      stripFrames.push({
        original_id: i,
        active: f ? Boolean(f.active) : false,
        order: f ? toInt(f.order, i) : i,
        url: f ? f.url || '' : '',
        w: f && Number.isFinite(Number(f.w)) && Number(f.w) > 0 ? toFloat(f.w, 1200) : 1200,
        h: f && Number.isFinite(Number(f.h)) && Number(f.h) > 0 ? toFloat(f.h, 1800) : 1800,
        slots: defaultSlots,
      });
    }

    stripFrames.sort((a, b) => a.order - b.order || a.original_id - b.original_id);

    const newsFrames = [];
    for (let i = 1; i <= MAX_NEWS_SLOTS; i++) {
      const f = frameMap.get(`news_${i}`);
      const s1 = f?.slots?.p1;
      const s2 = f?.slots?.p2;
      const s3 = f?.slots?.p3;
      const defaultSlots = {
        p1: s1
          ? {
              x: toFloat(s1.x, 0),
              y: toFloat(s1.y, 0),
              w: toFloat(s1.w, 0),
              h: toFloat(s1.h, 0),
            }
          : { x: 100, y: 300, w: 1000, h: 800 },
        p2: s2
          ? {
              x: toFloat(s2.x, 0),
              y: toFloat(s2.y, 0),
              w: toFloat(s2.w, 0),
              h: toFloat(s2.h, 0),
            }
          : { x: 100, y: 1150, w: 400, h: 300 },
        p3: s3
          ? {
              x: toFloat(s3.x, 0),
              y: toFloat(s3.y, 0),
              w: toFloat(s3.w, 0),
              h: toFloat(s3.h, 0),
            }
          : { x: 0, y: 0, w: 0, h: 0 },
      };
      newsFrames.push({
        original_id: i,
        active: f ? Boolean(f.active) : false,
        order: f ? toInt(f.order, i) : i,
        url: f ? f.url || '' : '',
        digital_url: f ? f.digital_url || '' : '',
        w: f && Number.isFinite(Number(f.w)) && Number(f.w) > 0 ? toFloat(f.w, 1200) : 1200,
        h: f && Number.isFinite(Number(f.h)) && Number(f.h) > 0 ? toFloat(f.h, 1600) : 1600,
        slots: defaultSlots,
      });
    }

    newsFrames.sort((a, b) => a.order - b.order || a.original_id - b.original_id);

    return res.render('admin/frames', {
      pageTitle: 'Pengaturan Frame & Harga',
      activeMenu: 'frames',
      setting,
      stripFrames,
      newsFrames,
      flashMsg: req.query.msg || '',
      flashErr: req.query.err || '',
    });
  } catch (err) {
    return res.status(500).send(`Error memuat halaman frame: ${err.message}`);
  }
};

exports.saveFramesAndSettings = async (req, res) => {
  try {
    const b = req.body;
    const setting = await Setting.getGlobal();

    if (b.environment === 'production' || b.environment === 'sandbox') {
      setting.environment = b.environment;
    }

    // Jika masih ada input key legacy di halaman frames, enkripsi aman tanpa pernah menghapus key yang sudah tersimpan
    const legacyServerKey = String(b.server_key || '').trim();
    const legacyClientKey = String(b.client_key || '').trim();
    if (legacyServerKey || legacyClientKey) {
      const targetEnv = legacyServerKey.startsWith('SB-')
        ? 'sandbox'
        : legacyServerKey.startsWith('Mid-server-')
          ? 'production'
          : setting.environment;
      setting.setMidtransCredentials(targetEnv, {
        serverKey: legacyServerKey,
        clientKey: legacyClientKey,
      });
    }

    setting.price_strip = toInt(b.price_strip, 15000);
    setting.price_news = toInt(b.price_news, 20000);
    setting.price_strip_promo = toInt(b.price_strip_promo, 12000);
    setting.timer = toInt(b.timer, 6);
    if (b.brush_snap_config_submitted === '1' || b.price_brush_snap !== undefined) {
      setting.brush_snap_enabled = parseBoolInput(b.brush_snap_enabled, false);
      setting.brush_snap_free = parseBoolInput(b.brush_snap_free, false);
      setting.price_brush_snap = Math.max(0, toInt(b.price_brush_snap, 25000));
      setting.brush_snap_draw_timer_sec = Math.min(
        600,
        Math.max(0, toInt(b.brush_snap_draw_timer_sec, 90))
      );
    }

    await setting.save();

    const bulkOps = [];

    for (let i = 1; i <= MAX_STRIP_SLOTS; i++) {
      const slots = {};
      for (let j = 1; j <= 6; j++) {
        slots[`p${j}`] = {
          x: toFloat(b[`strip_f${i}_p${j}_x`], 0),
          y: toFloat(b[`strip_f${i}_p${j}_y`], 0),
          w: toFloat(b[`strip_f${i}_p${j}_w`], 0),
          h: toFloat(b[`strip_f${i}_p${j}_h`], 0),
        };
      }
      bulkOps.push({
        updateOne: {
          filter: { type: 'strip', original_id: i },
          update: {
            $set: {
              type: 'strip',
              original_id: i,
              active: Boolean(b[`strip_f${i}_active`]),
              order: Math.max(1, toInt(b[`strip_f${i}_order`], i)),
              url: String(b[`strip_f${i}_url`] || '').trim(),
              w: toFloat(b[`strip_f${i}_w`], 1200),
              h: toFloat(b[`strip_f${i}_h`], 1800),
              shots: 3,
              slots,
            },
          },
          upsert: true,
        },
      });
    }

    for (let i = 1; i <= MAX_NEWS_SLOTS; i++) {
      const slots = {};
      for (let j = 1; j <= 3; j++) {
        slots[`p${j}`] = {
          x: toFloat(b[`news_f${i}_p${j}_x`], 0),
          y: toFloat(b[`news_f${i}_p${j}_y`], 0),
          w: toFloat(b[`news_f${i}_p${j}_w`], 0),
          h: toFloat(b[`news_f${i}_p${j}_h`], 0),
        };
      }
      const printUrl = String(b[`news_f${i}_url`] || '').trim();
      const digitalUrl = String(b[`news_f${i}_digital_url`] || '').trim();
      const hasP3 = slots.p3.w > 0 && slots.p3.h > 0;

      bulkOps.push({
        updateOne: {
          filter: { type: 'news', original_id: i },
          update: {
            $set: {
              type: 'news',
              original_id: i,
              active: Boolean(b[`news_f${i}_active`]),
              order: Math.max(1, toInt(b[`news_f${i}_order`], i)),
              url: printUrl,
              digital_url: digitalUrl || printUrl,
              w: toFloat(b[`news_f${i}_w`], 1200),
              h: toFloat(b[`news_f${i}_h`], 1600),
              shots: hasP3 ? 3 : 2,
              slots,
            },
          },
          upsert: true,
        },
      });
    }

    await Frame.bulkWrite(bulkOps);
    return res.redirect(
      '/admin/frames?msg=' +
        encodeURIComponent('Semua pengaturan frame, koordinat desimal, urutan, dan harga berhasil disimpan!')
    );
  } catch (err) {
    return res.redirect('/admin/frames?err=' + encodeURIComponent(`Gagal menyimpan: ${err.message}`));
  }
};

exports.reorderFrames = async (req, res) => {
  try {
    const type = String(req.body.type || '').trim();
    const orderList = Array.isArray(req.body.order) ? req.body.order : [];
    if (!['strip', 'news'].includes(type) || orderList.length === 0) {
      return res.status(400).json({ success: false, message: 'Parameter urutan tidak valid.' });
    }
    await Frame.reorderGroup(type, orderList);
    return res.json({ success: true });
  } catch (err) {
    return res.status(500).json({ success: false, message: err.message });
  }
};

exports.exportFramesJson = async (req, res) => {
  try {
    const jsonData = await exportToWordPressJson();
    const rawJsTs = req.query.js_ts ? String(req.query.js_ts).replace(/[^0-9_-]/g, '') : '';
    const ts = rawJsTs || dayjs().tz('Asia/Jakarta').format('YYYY-MM-DD_HH-mm-ss');
    res.setHeader('Content-Disposition', `attachment; filename=photobooth-frame-settings-${ts}.json`);
    res.setHeader('Content-Type', 'application/json');
    return res.send(JSON.stringify(jsonData, null, 2));
  } catch (err) {
    return res.status(500).send(`Gagal export JSON: ${err.message}`);
  }
};

exports.importFramesJson = async (req, res) => {
  try {
    if (!req.file || !req.file.buffer) {
      return res.redirect('/admin/frames?err=' + encodeURIComponent('Harap pilih file .json terlebih dahulu.'));
    }
    const parsed = JSON.parse(req.file.buffer.toString('utf8'));
    const mirrorImages = req.body.mirror_images === '1';

    const result = await importFromWordPressJson(parsed, { mirrorImages });
    const msg = `Import JSON berhasil! (${result.importedStrips} Strip, ${result.importedNews} News, ${result.mirroredImages} gambar disalin ke ImageKit.io)`;
    return res.redirect('/admin/frames?msg=' + encodeURIComponent(msg));
  } catch (err) {
    return res.redirect('/admin/frames?err=' + encodeURIComponent(`Format JSON tidak valid atau gagal import: ${err.message}`));
  }
};

// =========================================================================
// 3. SETTING 3 MODE PEMBAYARAN + MIDTRANS TERENKRIPSI (/admin/payment)
// =========================================================================
exports.getPaymentPage = async (req, res) => {
  try {
    const setting = await Setting.getGlobal();
    const primary = imagekit.getPrimaryAccount();

    const backups = (Array.isArray(setting.imagekit_backups) ? setting.imagekit_backups : [])
      .map((b) => ({
        id: b.id,
        label: b.label || b.id,
        public_key: b.public_key || '',
        private_key_masked: maskSecret(b.private_key),
        url_endpoint: b.url_endpoint || '',
        active: b.active !== false,
        priority: toInt(b.priority, 1),
      }))
      .sort((a, b) => a.priority - b.priority);

    const counts = await MediaAsset.aggregate([
      { $group: { _id: { $ifNull: ['$storage_account_id', 'primary'] }, total: { $sum: 1 } } },
    ]);
    const fileCountMap = {};
    counts.forEach((c) => {
      fileCountMap[c._id || 'primary'] = c.total;
    });

    const activePool = await imagekit.getSessionAccountPool(setting);
    const effectivePaymentMode = setting.getEffectivePaymentMode();
    const midtransSummary = setting.getMaskedMidtransSummary();
    const webhookUrl = `${getBaseUrl(req)}/wp-json/photobooth/v1/midtrans/webhook`;

    return res.render('admin/payment', {
      pageTitle: 'Setting Pembayaran & Storage',
      activeMenu: 'payment',
      setting,
      effectivePaymentMode,
      midtransSummary,
      webhookUrl,
      primaryInfo: {
        id: primary.id,
        label: primary.label,
        public_key: primary.publicKey || '(belum diisi di .env)',
        private_key_masked: maskSecret(primary.privateKey),
        url_endpoint: primary.urlEndpoint || '(belum diisi di .env)',
        active: primary.active,
        fileCount: fileCountMap.primary || 0,
      },
      backups: backups.map((b) => ({
        ...b,
        fileCount: fileCountMap[b.id] || 0,
      })),
      activePoolOrder: activePool.map((a) => ({ id: a.id, label: a.label, isPrimary: a.isPrimary })),
      flashMsg: req.query.msg || '',
      flashErr: req.query.err || '',
    });
  } catch (err) {
    return res.status(500).send(`Error: ${err.message}`);
  }
};

exports.savePaymentSettings = async (req, res) => {
  try {
    const b = req.body || {};
    const setting = await Setting.getGlobal();

    const freeMode = b.ef_pb_free_mode === 'yes' ? 'yes' : 'no';
    const rawPayMode = String(b.payment_mode || '').trim();
    const paymentMode = VALID_PAYMENT_MODES.includes(rawPayMode)
      ? rawPayMode
      : b.ef_pb_use_midtrans === 'yes'
        ? 'midtrans_qris'
        : 'manual_qris_cash';

    const envMode = b.midtrans_environment === 'production' ? 'production' : 'sandbox';
    const expiryMinutes = Math.min(30, Math.max(1, toInt(b.payment_expiry_minutes, 5)));

    // Validasi kewarasan prefix Server Key agar key Sandbox & Production tidak tertukar
    const sbServerInput = String(b.midtrans_sandbox_server_key || '').trim();
    const sbClientInput = String(b.midtrans_sandbox_client_key || '').trim();
    const prodServerInput = String(b.midtrans_prod_server_key || '').trim();
    const prodClientInput = String(b.midtrans_prod_client_key || '').trim();

    if (sbServerInput && /^Mid-server-/i.test(sbServerInput) && !/^SB-/i.test(sbServerInput)) {
      return res.redirect(
        '/admin/payment?err=' +
          encodeURIComponent(
            'Server Key yang Anda masukkan di kolom SANDBOX terlihat seperti key PRODUCTION (tidak diawali SB-). Harap periksa kembali!'
          )
      );
    }

    if (prodServerInput && /^SB-/i.test(prodServerInput)) {
      return res.redirect(
        '/admin/payment?err=' +
          encodeURIComponent(
            'Server Key yang Anda masukkan di kolom PRODUCTION diawali SB- (key Sandbox). Harap masukkan Server Key Production yang benar!'
          )
      );
    }

    setting.free_mode = freeMode;
    setting.payment_mode = paymentMode;
    setting.use_midtrans = paymentMode === 'manual_qris_cash' ? 'no' : 'yes';
    setting.environment = envMode;
    setting.payment_expiry_minutes = expiryMinutes;

    setting.manual_qris_url = String(b.ef_pb_manual_qris_url || '').trim();
    if (b.manual_qris_file_id !== undefined) {
      setting.manual_qris_file_id = String(b.manual_qris_file_id || '').trim();
    }

    // Simpan kredensial terenkripsi AES-256-GCM (jika input kosong & tidak dicentang hapus -> pertahankan key lama)
    setting.setMidtransCredentials('sandbox', {
      serverKey: sbServerInput,
      clientKey: sbClientInput,
      clearServer: b.clear_sandbox_server_key === '1',
      clearClient: b.clear_sandbox_client_key === '1',
    });

    setting.setMidtransCredentials('production', {
      serverKey: prodServerInput,
      clientKey: prodClientInput,
      clearServer: b.clear_prod_server_key === '1',
      clearClient: b.clear_prod_client_key === '1',
    });

    await setting.save();

    const modeLabels = {
      manual_qris_cash: 'QRIS Manual & Cash (ACC Operator)',
      midtrans_qris: `Midtrans QRIS Otomatis (${envMode.toUpperCase()} • ${expiryMinutes} Menit)`,
      midtrans_qris_cash: `Midtrans QRIS + Cash Hybrid (${envMode.toUpperCase()} • ${expiryMinutes} Menit)`,
    };

    if (freeMode === 'yes') {
      return res.redirect(
        '/admin/payment?msg=' +
          encodeURIComponent('Pengaturan Disimpan! MODE GRATIS AKTIF (Semua sesi langsung Rp 0).')
      );
    }

    const activeCreds = setting.getMidtransCredentials(envMode);
    if (paymentMode !== 'manual_qris_cash' && !activeCreds.hasServerKey) {
      return res.redirect(
        '/admin/payment?err=' +
          encodeURIComponent(
            `Mode "${modeLabels[paymentMode]}" tersimpan, namun Server Key Midtrans ${envMode.toUpperCase()} belum diisi!`
          )
      );
    }

    return res.redirect(
      '/admin/payment?msg=' +
        encodeURIComponent(`Pengaturan Pembayaran tersimpan! Mode aktif: ${modeLabels[paymentMode]}.`)
    );
  } catch (err) {
    return res.redirect('/admin/payment?err=' + encodeURIComponent(`Gagal menyimpan payment: ${err.message}`));
  }
};

exports.testMidtransConnection = async (req, res) => {
  try {
    const env = req.body.environment === 'production' ? 'production' : 'sandbox';
    const typedServerKey = String(req.body.server_key || '').trim();

    let serverKeyToTest = typedServerKey;
    if (!serverKeyToTest) {
      const setting = await Setting.getGlobal();
      const savedCreds = setting.getMidtransCredentials(env);
      serverKeyToTest = savedCreds.serverKey;
    }

    if (!serverKeyToTest) {
      return res.status(400).json({
        success: false,
        message: `Server Key Midtrans ${env === 'production' ? 'Production' : 'Sandbox'} belum diisi atau belum tersimpan.`,
      });
    }

    const result = await testMidtransCredentials({
      serverKey: serverKeyToTest,
      environment: env,
    });
    return res.json({ success: true, message: result.message });
  } catch (err) {
    return res.status(400).json({ success: false, message: err.message || 'Koneksi Midtrans gagal.' });
  }
};

// =========================================================================
// 4. STORAGE / CADANGAN API IMAGEKIT.IO
// =========================================================================
exports.getStoragePage = (req, res) => {
  return res.redirect('/admin/payment#storage-section');
};

exports.saveStorageActiveMode = async (req, res) => {
  try {
    const selected = String(req.body.active_session_account || 'auto').trim();
    const setting = await Setting.getGlobal();

    if (selected === 'auto' || selected === 'primary') {
      setting.imagekit_active_session_account = selected;
    } else {
      const exists = (setting.imagekit_backups || []).find(
        (b) => b.id === selected && b.active !== false
      );
      if (!exists) {
        return res.redirect(
          '/admin/payment?err=' +
            encodeURIComponent('Akun cadangan yang dipilih tidak ditemukan atau sedang nonaktif.') +
            '#storage-section'
        );
      }
      setting.imagekit_active_session_account = selected;
    }

    await setting.save();
    return res.redirect(
      '/admin/payment?msg=' +
        encodeURIComponent('Prioritas akun upload sesi berhasil diperbarui! (Aset Frame tetap terkunci di Utama)') +
        '#storage-section'
    );
  } catch (err) {
    return res.redirect('/admin/payment?err=' + encodeURIComponent(err.message) + '#storage-section');
  }
};

exports.addImageKitBackup = async (req, res) => {
  try {
    const label = String(req.body.label || '').trim() || 'Cadangan ImageKit';
    const publicKey = String(req.body.public_key || '').trim();
    const privateKey = String(req.body.private_key || '').trim();
    const urlEndpoint = imagekit.normalizeEndpoint(req.body.url_endpoint || '');
    const priority = Math.max(1, toInt(req.body.priority, 1));

    if (!publicKey || !privateKey || !urlEndpoint) {
      return res.redirect(
        '/admin/payment?err=' +
          encodeURIComponent('Public Key, Private Key, dan URL Endpoint wajib diisi lengkap.') +
          '#storage-section'
      );
    }
    if (!urlEndpoint.startsWith('https://')) {
      return res.redirect(
        '/admin/payment?err=' +
          encodeURIComponent('URL Endpoint harus diawali https:// (contoh: https://ik.imagekit.io/namakamu).') +
          '#storage-section'
      );
    }

    await testImageKitAccount({ publicKey, privateKey, urlEndpoint });

    const setting = await Setting.getGlobal();
    const existing = Array.isArray(setting.imagekit_backups) ? setting.imagekit_backups : [];

    const primaryEndpoint = imagekit.getPrimaryAccount().urlEndpoint;
    if (
      urlEndpoint === primaryEndpoint ||
      existing.some((b) => imagekit.normalizeEndpoint(b.url_endpoint) === urlEndpoint)
    ) {
      return res.redirect(
        '/admin/payment?err=' +
          encodeURIComponent('URL Endpoint ImageKit tersebut sudah terdaftar.') +
          '#storage-section'
      );
    }

    const newId = `ik_backup_${Date.now()}`;
    setting.imagekit_backups.push({
      id: newId,
      label,
      public_key: publicKey,
      private_key: privateKey,
      url_endpoint: urlEndpoint,
      active: true,
      priority,
    });
    await setting.save();

    return res.redirect(
      '/admin/payment?msg=' +
        encodeURIComponent(`Akun cadangan "${label}" berhasil diverifikasi & ditambahkan!`) +
        '#storage-section'
    );
  } catch (err) {
    return res.redirect(
      '/admin/payment?err=' +
        encodeURIComponent(`Gagal menambah akun cadangan (cek key/endpoint): ${err.message}`) +
        '#storage-section'
    );
  }
};

exports.toggleImageKitBackup = async (req, res) => {
  try {
    const id = String(req.params.id || '').trim();
    const setting = await Setting.getGlobal();
    const target = (setting.imagekit_backups || []).find((b) => b.id === id);

    if (!target) {
      return res.redirect(
        '/admin/payment?err=' + encodeURIComponent('Akun cadangan tidak ditemukan.') + '#storage-section'
      );
    }

    target.active = !target.active;
    if (!target.active && setting.imagekit_active_session_account === id) {
      setting.imagekit_active_session_account = 'auto';
    }
    await setting.save();

    const msg = `Akun "${target.label}" sekarang ${target.active ? 'AKTIF' : 'NONAKTIF'}.`;
    return res.redirect('/admin/payment?msg=' + encodeURIComponent(msg) + '#storage-section');
  } catch (err) {
    return res.redirect('/admin/payment?err=' + encodeURIComponent(err.message) + '#storage-section');
  }
};

exports.updateImageKitBackupPriority = async (req, res) => {
  try {
    const id = String(req.params.id || '').trim();
    const priority = Math.max(1, toInt(req.body.priority, 1));
    const setting = await Setting.getGlobal();
    const target = (setting.imagekit_backups || []).find((b) => b.id === id);

    if (!target) {
      return res.redirect(
        '/admin/payment?err=' + encodeURIComponent('Akun cadangan tidak ditemukan.') + '#storage-section'
      );
    }

    target.priority = priority;
    await setting.save();
    return res.redirect(
      '/admin/payment?msg=' +
        encodeURIComponent(`Prioritas akun "${target.label}" diubah ke #${priority}.`) +
        '#storage-section'
    );
  } catch (err) {
    return res.redirect('/admin/payment?err=' + encodeURIComponent(err.message) + '#storage-section');
  }
};

exports.deleteImageKitBackup = async (req, res) => {
  try {
    const id = String(req.params.id || '').trim();
    const setting = await Setting.getGlobal();
    const beforeLen = (setting.imagekit_backups || []).length;
    setting.imagekit_backups = (setting.imagekit_backups || []).filter((b) => b.id !== id);

    if (setting.imagekit_backups.length === beforeLen) {
      return res.status(404).json({ success: false, message: 'Akun cadangan tidak ditemukan.' });
    }

    if (setting.imagekit_active_session_account === id) {
      setting.imagekit_active_session_account = 'auto';
    }
    await setting.save();
    return res.json({ success: true });
  } catch (err) {
    return res.status(500).json({ success: false, message: err.message });
  }
};

exports.testImageKitConnection = async (req, res) => {
  try {
    const accountId = String(req.body.account_id || '').trim();
    if (accountId) {
      const acc = await imagekit.getAccountById(accountId);
      if (!acc) {
        return res.status(404).json({ success: false, message: 'Akun tidak ditemukan.' });
      }
      await testImageKitAccount({
        publicKey: acc.publicKey,
        privateKey: acc.privateKey,
        urlEndpoint: acc.urlEndpoint,
      });
      return res.json({ success: true, message: `Koneksi ke "${acc.label}" berhasil!` });
    }

    await testImageKitAccount({
      publicKey: req.body.public_key,
      privateKey: req.body.private_key,
      urlEndpoint: req.body.url_endpoint,
    });
    return res.json({ success: true, message: 'Kredensial ImageKit valid & terhubung!' });
  } catch (err) {
    return res.status(400).json({ success: false, message: err.message || 'Koneksi gagal.' });
  }
};

// =========================================================================
// 5. KELOLA VOUCHER, BULK 100+ & STUDIO E-VOUCHER (/admin/vouchers)
// =========================================================================
function generateRandomCode(len = 5) {
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  let out = '';
  for (let i = 0; i < len; i++) {
    out += chars[Math.floor(Math.random() * chars.length)];
  }
  return out;
}

function buildVoucherQuery(q = {}) {
  const filter = {};
  const eventFilter = String(q.event_id || '').trim();
  const batchFilter = String(q.batch_id || '').trim();
  const pkgFilter = String(q.allowed_package || '').trim().toLowerCase();
  const statusFilter = String(q.status || '').trim().toLowerCase();

  if (eventFilter === 'reguler') {
    filter.event_id = null;
  } else if (eventFilter && mongoose.Types.ObjectId.isValid(eventFilter)) {
    filter.event_id = new mongoose.Types.ObjectId(eventFilter);
  }

  if (batchFilter) {
    filter.batch_id = batchFilter;
  }

  if (['strip', 'news', 'both'].includes(pkgFilter)) {
    filter.allowed_package = pkgFilter;
  }

  if (statusFilter === 'available') {
    filter.$expr = { $lt: ['$usage_count', '$usage_limit'] };
  } else if (statusFilter === 'used') {
    filter.$expr = { $gte: ['$usage_count', '$usage_limit'] };
  }

  return filter;
}

function serializeVoucherForClient(v, globalExpiryTs = 0, globalExpiryLabel = '') {
  const qtyStrip = clampSheetQty(v.qty_strip, 1);
  const qtyNews = clampSheetQty(v.qty_news, 1);
  const allowedPkg = ['strip', 'news', 'both'].includes(v.allowed_package) ? v.allowed_package : 'both';
  const effectiveExpiryTs = Number(v.expiry_ts) > 0 ? Number(v.expiry_ts) : Number(globalExpiryTs) || 0;
  let expiryLabel = globalExpiryLabel || 'Tidak ada batas';
  if (Number(v.expiry_ts) > 0) {
    const dt = dayjs.unix(Number(v.expiry_ts)).tz('Asia/Jakarta');
    expiryLabel = `${dt.format('DD')} ${BULAN_ID[dt.month()]} ${dt.format('YYYY, HH:mm')} WIB`;
  }

  return {
    _id: String(v._id),
    code: v.code,
    type: v.type === 'free' ? 'free' : 'discount',
    allowed_package: allowedPkg,
    amount_strip: Number(v.amount_strip || 0),
    amount_news: Number(v.amount_news || 0),
    qty_strip: qtyStrip,
    strip_count: qtyStrip * 2,
    qty_news: qtyNews,
    event_id: v.event_id ? String(v.event_id) : '',
    event_name: v.event_name || '',
    batch_id: v.batch_id || '',
    batch_label: v.batch_label || '',
    usage_limit: Number(v.usage_limit || 1),
    usage_count: Number(v.usage_count || 0),
    expiry_ts: effectiveExpiryTs,
    expiry_label: expiryLabel,
    used_package: v.used_package || '',
    used_at: v.used_at || '',
    notes: v.notes || '',
  };
}

exports.getVouchersPage = async (req, res) => {
  try {
    const filter = buildVoucherQuery(req.query);
    const [setting, vouchersRaw, eventsRaw, batchStats] = await Promise.all([
      Setting.getGlobal(),
      Voucher.find(filter).sort({ createdAt: -1 }).limit(1500).lean(),
      EventProfile.find({}).sort({ is_active: -1, updatedAt: -1 }).lean(),
      Voucher.aggregate([
        { $match: { batch_id: { $nin: ['', null] } } },
        {
          $group: {
            _id: '$batch_id',
            batch_label: { $first: '$batch_label' },
            event_id: { $first: '$event_id' },
            event_name: { $first: '$event_name' },
            allowed_package: { $first: '$allowed_package' },
            type: { $first: '$type' },
            qty_strip: { $first: '$qty_strip' },
            qty_news: { $first: '$qty_news' },
            total: { $sum: 1 },
            used: {
              $sum: { $cond: [{ $gte: ['$usage_count', '$usage_limit'] }, 1, 0] },
            },
            createdAt: { $max: '$createdAt' },
          },
        },
        { $sort: { createdAt: -1 } },
        { $limit: 50 },
      ]),
    ]);

    const nowUnix = Math.floor(Date.now() / 1000);
    const vouchers = vouchersRaw.map((v) =>
      serializeVoucherForClient(v, setting.global_voucher_expiry_ts, setting.global_voucher_expiry_label)
    );

    const events = eventsRaw.map((ev) => ({
      _id: String(ev._id),
      name: ev.name,
      slug: ev.slug,
      is_active: Boolean(ev.is_active),
      client_name: ev.client_name || '',
      event_date: ev.event_date || '',
      access_mode: ev.operational?.access_mode || (ev.operational?.voucher_only_mode ? 'voucher_only' : ev.operational?.free_mode ? 'free' : 'paid'),
      allowed_packages: ev.operational?.allowed_packages || 'both',
      evoucher_theme: resolveEventEvoucherTheme(ev),
    }));

    return res.render('admin/vouchers', {
      pageTitle: 'Kelola Voucher & E-Voucher',
      activeMenu: 'vouchers',
      setting,
      vouchers,
      events,
      defaultEvoucherTheme: getDefaultEvoucherTheme(),
      batches: batchStats.map((b) => ({
        batch_id: b._id,
        batch_label: b.batch_label || b._id,
        event_id: b.event_id ? String(b.event_id) : '',
        event_name: b.event_name || 'Reguler',
        allowed_package: b.allowed_package || 'both',
        type: b.type || 'discount',
        qty_strip: clampSheetQty(b.qty_strip, 1),
        strip_count: clampSheetQty(b.qty_strip, 1) * 2,
        qty_news: clampSheetQty(b.qty_news, 1),
        total: b.total,
        used: b.used,
      })),
      filters: {
        event_id: String(req.query.event_id || ''),
        batch_id: String(req.query.batch_id || ''),
        allowed_package: String(req.query.allowed_package || ''),
        status: String(req.query.status || ''),
      },
      nowUnix,
      flashMsg: req.query.msg || '',
      flashErr: req.query.err || '',
    });
  } catch (err) {
    return res.status(500).send(`Error memuat voucher: ${err.message}`);
  }
};

exports.getVouchersJson = async (req, res) => {
  try {
    const filter = buildVoucherQuery(req.query);
    const [setting, vouchersRaw] = await Promise.all([
      Setting.getGlobal(),
      Voucher.find(filter).sort({ createdAt: -1 }).limit(1500).lean(),
    ]);
    const data = vouchersRaw.map((v) =>
      serializeVoucherForClient(v, setting.global_voucher_expiry_ts, setting.global_voucher_expiry_label)
    );
    return res.json({ success: true, total: data.length, data });
  } catch (err) {
    return res.status(500).json({ success: false, message: err.message });
  }
};

exports.saveGlobalVoucherExpiry = async (req, res) => {
  try {
    const iso = String(req.body.expiry_iso || '').trim();
    if (!iso) return res.redirect('/admin/vouchers?err=' + encodeURIComponent('Tanggal kedaluwarsa tidak valid.'));

    const dt = dayjs.tz(iso, 'Asia/Jakarta');
    const ts = dt.unix();
    const label = `${dt.format('DD')} ${BULAN_ID[dt.month()]} ${dt.format('YYYY, HH:mm')} WIB`;

    const setting = await Setting.getGlobal();
    setting.global_voucher_expiry_iso = iso;
    setting.global_voucher_expiry_ts = ts;
    setting.global_voucher_expiry_label = label;
    await setting.save();

    return res.redirect('/admin/vouchers?msg=' + encodeURIComponent(`Masa berlaku global diperbarui ke ${label}`));
  } catch (err) {
    return res.redirect('/admin/vouchers?err=' + encodeURIComponent(err.message));
  }
};

exports.createVouchers = async (req, res) => {
  try {
    const mode = req.body.mode === 'bulk' ? 'bulk' : 'single';
    const type = req.body.type === 'free' ? 'free' : 'discount';
    const rawAllowedPkg = String(req.body.allowed_package || 'both').trim().toLowerCase();
    const allowedPackage = ['strip', 'news', 'both'].includes(rawAllowedPkg) ? rawAllowedPkg : 'both';

    let qtyStrip = clampSheetQty(req.body.qty_strip, 1);
    if (req.body.strip_count !== undefined && req.body.strip_count !== '') {
      const sc = toInt(req.body.strip_count, 2);
      qtyStrip = clampSheetQty(Math.round(sc / 2), 1);
    }
    const qtyNews = clampSheetQty(req.body.qty_news, 1);

    let amountStrip = type === 'free' ? 0 : Math.max(0, toInt(req.body.amount_strip, 5000));
    let amountNews = type === 'free' ? 0 : Math.max(0, toInt(req.body.amount_news, 5000));
    if (allowedPackage === 'strip') amountNews = 0;
    if (allowedPackage === 'news') amountStrip = 0;

    const usageLimit = Math.max(1, toInt(req.body.usage_limit, 1));
    const notes = String(req.body.notes || '').trim();
    const batchLabelInput = String(req.body.batch_label || '').trim();

    let eventId = null;
    let eventName = '';
    const rawEventId = String(req.body.event_id || '').trim();
    if (rawEventId && rawEventId !== 'reguler' && mongoose.Types.ObjectId.isValid(rawEventId)) {
      const ev = await EventProfile.findById(rawEventId).select('name').lean();
      if (ev) {
        eventId = ev._id;
        eventName = ev.name || '';
      }
    }

    let customExpiryTs = 0;
    if (req.body.custom_expiry_iso) {
      customExpiryTs = dayjs.tz(String(req.body.custom_expiry_iso), 'Asia/Jakarta').unix();
    }

    if (mode === 'single') {
      const code = String(req.body.code || '').toUpperCase().replace(/[^A-Z0-9-]/g, '');
      if (code.length < 3) {
        return res.redirect('/admin/vouchers?err=' + encodeURIComponent('Kode voucher minimal 3 karakter.'));
      }
      await Voucher.create({
        code,
        type,
        allowed_package: allowedPackage,
        amount_strip: amountStrip,
        amount_news: amountNews,
        qty_strip: qtyStrip,
        qty_news: qtyNews,
        event_id: eventId,
        event_name: eventName,
        batch_id: '',
        batch_label: batchLabelInput,
        usage_limit: usageLimit,
        expiry_ts: customExpiryTs,
        notes,
      });
      return res.redirect('/admin/vouchers?msg=' + encodeURIComponent(`Voucher ${code} berhasil dibuat!`));
    }

    const qty = Math.min(MAX_BULK_VOUCHER_QTY, Math.max(1, toInt(req.body.qty, 100)));
    const prefix = String(req.body.prefix || '').toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 6);
    const batchId = `B${dayjs().tz('Asia/Jakarta').format('YYMMDDHHmmss')}`;
    const batchLabel =
      batchLabelInput ||
      `${eventName || 'Reguler'} • ${allowedPackage.toUpperCase()} (${qty}x)`;

    const randomLen = prefix ? (qty > 300 ? 5 : 4) : (qty > 300 ? 6 : 5);
    const uniqueCandidates = new Set();
    const docsToInsert = [];

    for (let round = 0; round < 6 && docsToInsert.length < qty; round++) {
      const needed = qty - docsToInsert.length;
      const roundSet = new Set();
      let safety = 0;
      while (roundSet.size < needed + 25 && safety < (needed + 25) * 6) {
        safety++;
        const rawRand = generateRandomCode(randomLen);
        const code = prefix ? `${prefix}-${rawRand}` : rawRand;
        if (!uniqueCandidates.has(code)) {
          roundSet.add(code);
        }
      }

      const candidateList = Array.from(roundSet);
      if (candidateList.length === 0) break;

      const existingDocs = await Voucher.find({ code: { $in: candidateList } }).select('code').lean();
      const existingSet = new Set(existingDocs.map((d) => d.code));

      for (const code of candidateList) {
        if (docsToInsert.length >= qty) break;
        if (existingSet.has(code) || uniqueCandidates.has(code)) continue;
        uniqueCandidates.add(code);
        docsToInsert.push({
          code,
          type,
          allowed_package: allowedPackage,
          amount_strip: amountStrip,
          amount_news: amountNews,
          qty_strip: qtyStrip,
          qty_news: qtyNews,
          event_id: eventId,
          event_name: eventName,
          batch_id: batchId,
          batch_label: batchLabel,
          usage_limit: usageLimit,
          usage_count: 0,
          expiry_ts: customExpiryTs,
          notes,
        });
      }
    }

    let insertedCount = 0;
    if (docsToInsert.length > 0) {
      try {
        const inserted = await Voucher.insertMany(docsToInsert, { ordered: false });
        insertedCount = inserted.length;
      } catch (bulkErr) {
        insertedCount = Array.isArray(bulkErr?.insertedDocs)
          ? bulkErr.insertedDocs.length
          : docsToInsert.length;
      }
    }

    const qs = new URLSearchParams({
      batch_id: batchId,
      msg: `${insertedCount} kode E-Voucher (${batchLabel}) berhasil digenerate! Siap didesain & diexport.`,
    });
    if (eventId) qs.set('event_id', String(eventId));

    return res.redirect(`/admin/vouchers?${qs.toString()}`);
  } catch (err) {
    return res.redirect('/admin/vouchers?err=' + encodeURIComponent(`Gagal membuat voucher: ${err.message}`));
  }
};

exports.deleteVoucher = async (req, res) => {
  try {
    await Voucher.findByIdAndDelete(req.params.id);
    return res.json({ success: true });
  } catch (err) {
    return res.status(500).json({ success: false, message: err.message });
  }
};

exports.deleteVoucherBatch = async (req, res) => {
  try {
    const batchId = String(req.body.batch_id || '').trim();
    const ids = Array.isArray(req.body.ids) ? req.body.ids.filter((id) => mongoose.Types.ObjectId.isValid(id)) : [];

    if (!batchId && ids.length === 0) {
      return res.status(400).json({ success: false, message: 'Pilih batch atau voucher yang ingin dihapus.' });
    }

    const filter = batchId ? { batch_id: batchId } : { _id: { $in: ids } };
    const result = await Voucher.deleteMany(filter);
    return res.json({
      success: true,
      deletedCount: Number(result?.deletedCount || 0),
    });
  } catch (err) {
    return res.status(500).json({ success: false, message: err.message });
  }
};

exports.saveEvoucherTheme = async (req, res) => {
  try {
    const eventId = String(req.body.event_id || '').trim();
    if (!eventId || !mongoose.Types.ObjectId.isValid(eventId)) {
      return res.status(400).json({
        success: false,
        message: 'Pilih Event terlebih dahulu untuk menyimpan tema E-Voucher ke database.',
      });
    }

    const ev = await EventProfile.findById(eventId);
    if (!ev) {
      return res.status(404).json({ success: false, message: 'Event tidak ditemukan.' });
    }

    const b = req.body.evoucher_theme || req.body || {};
    const layoutStyle = ['ticket_stub', 'minimal_card', 'neon_pass', 'elegant_invite'].includes(b.layout_style)
      ? b.layout_style
      : 'ticket_stub';

    ev.evoucher_theme = {
      layout_style: layoutStyle,
      headline: String(b.headline || '').trim(),
      subheadline: String(b.subheadline || '').trim(),
      badge_text: String(b.badge_text || '').trim(),
      footer_text: String(b.footer_text || '').trim(),
      bg_color: String(b.bg_color || '').trim(),
      card_color: String(b.card_color || '').trim(),
      accent_color: String(b.accent_color || '').trim(),
      secondary_accent: String(b.secondary_accent || '').trim(),
      text_color: String(b.text_color || '').trim(),
      bg_image_url: String(b.bg_image_url || '').trim(),
      bg_overlay_opacity: Math.min(0.9, Math.max(0, toFloat(b.bg_overlay_opacity, 0.45))),
      logo_url: String(b.logo_url || '').trim(),
      show_qr: parseBoolInput(b.show_qr, true),
      show_package_badge: parseBoolInput(b.show_package_badge, true),
      show_qty_badge: parseBoolInput(b.show_qty_badge, true),
      show_expiry: parseBoolInput(b.show_expiry, true),
    };
    ev.markModified('evoucher_theme');
    await ev.save();

    return res.json({
      success: true,
      message: `Desain E-Voucher untuk event "${ev.name}" tersimpan!`,
      data: resolveEventEvoucherTheme(ev.toObject()),
    });
  } catch (err) {
    return res.status(500).json({ success: false, message: err.message });
  }
};

// =========================================================================
// 6. IMAGEKIT DIRECT UPLOAD AUTH UNTUK ADMIN BROWSER (TERKUNCI DI PRIMARY .env)
// =========================================================================
exports.getAdminImageKitAuth = (req, res) => {
  try {
    const auth = getAuthParams();
    return res.json({
      success: true,
      data: {
        ...auth,
        publicKey: process.env.IMAGEKIT_PUBLIC_KEY || '',
      },
    });
  } catch (err) {
    return res.status(500).json({ success: false, message: err.message });
  }
};