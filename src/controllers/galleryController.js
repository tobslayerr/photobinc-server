const path = require('path');
const imagekit = require('../config/imagekit');
const Transaction = require('../models/Transaction');
const EventProfile = require('../models/EventProfile');
const MediaAsset = require('../models/MediaAsset');
const { getDefaultDownloadTheme } = require('../services/eventService');

const DEFAULT_PAGE_SIZE = 18; // Habis dibagi 3 kolom (HP) & 6 kolom (Desktop)
const MAX_PAGE_SIZE = 36;
const VALID_CATS = new Set(['frame', 'live', 'gif', 'raw']);

// =========================================================================
// HELPER TANGGAL WIB & URL IMAGEKIT MULTI-AKUN
// =========================================================================
function getWibTodayStr() {
  const wib = new Date(Date.now() + 7 * 60 * 60 * 1000);
  return wib.toISOString().slice(0, 10);
}

function getWibDateShiftStr(daysDelta) {
  const wib = new Date(Date.now() + 7 * 60 * 60 * 1000 + daysDelta * 86400 * 1000);
  return wib.toISOString().slice(0, 10);
}

function isValidDateStr(str) {
  return /^\d{4}-\d{2}-\d{2}$/.test(String(str || '').trim());
}

async function getAllowedImageKitHostnames() {
  const endpoints = await imagekit.getAllowedUrlEndpoints();
  const hostnames = new Set(['ik.imagekit.io']);

  if (process.env.IMAGEKIT_URL_ENDPOINT) {
    try {
      hostnames.add(new URL(process.env.IMAGEKIT_URL_ENDPOINT).hostname);
    } catch (_) {}
  }
  for (const ep of endpoints) {
    try {
      hostnames.add(new URL(ep).hostname);
    } catch (_) {}
  }
  return hostnames;
}

function isImageKitHost(hostname, allowedHostnames) {
  return hostname === 'ik.imagekit.io' || Boolean(allowedHostnames && allowedHostnames.has(hostname));
}

function withImageKitOriginal(url, allowedHostnames) {
  if (!url) return '';
  try {
    const u = new URL(url);
    if (isImageKitHost(u.hostname, allowedHostnames)) {
      u.searchParams.set('tr', 'orig-true');
      u.searchParams.delete('ik-attachment');
      return u.toString();
    }
  } catch (_) {}
  return url;
}

// Thumbnail ringan khusus grid 3 kolom HP (cepat & hemat kuota)
function withImageKitGridThumb(url, allowedHostnames) {
  if (!url) return '';
  try {
    const u = new URL(url);
    if (isImageKitHost(u.hostname, allowedHostnames)) {
      u.searchParams.set('tr', 'w-480,q-82,f-jpg,pr-false');
      u.searchParams.delete('ik-attachment');
      return u.toString();
    }
  } catch (_) {}
  return url;
}

// Preview tajam saat lightbox fullscreen dibuka
function withImageKitLightboxPreview(url, allowedHostnames) {
  if (!url) return '';
  try {
    const u = new URL(url);
    if (isImageKitHost(u.hostname, allowedHostnames)) {
      u.searchParams.set('tr', 'w-1200,q-90,f-jpg,pr-false');
      u.searchParams.delete('ik-attachment');
      return u.toString();
    }
  } catch (_) {}
  return url;
}

// Poster otomatis untuk video MP4 di ImageKit agar grid Live Photo tidak berat
function withImageKitVideoPoster(url, allowedHostnames) {
  if (!url) return '';
  try {
    const u = new URL(url);
    if (isImageKitHost(u.hostname, allowedHostnames)) {
      const cleanPath = u.pathname.replace(/\/+$/, '');
      return `${u.origin}${cleanPath}/ik-thumbnail.jpg?tr=w-480,q-80,so-1`;
    }
  } catch (_) {}
  return '';
}

function withImageKitDirectDownload(url, allowedHostnames) {
  if (!url) return '';
  try {
    const u = new URL(url);
    if (isImageKitHost(u.hostname, allowedHostnames)) {
      u.searchParams.set('tr', 'orig-true');
      u.searchParams.set('ik-attachment', 'true');
      return u.toString();
    }
  } catch (_) {}
  return url;
}

function withImageKitIosSafe(url, isImage, asAttachment, allowedHostnames) {
  if (!url) return '';
  try {
    const u = new URL(url);
    if (isImageKitHost(u.hostname, allowedHostnames)) {
      u.searchParams.set('tr', isImage ? 'f-jpg,q-96,pr-false' : 'orig-true');
      if (asAttachment) u.searchParams.set('ik-attachment', 'true');
      else u.searchParams.delete('ik-attachment');
      return u.toString();
    }
  } catch (_) {}
  return url;
}

function resolveExtension(filename, rawUrl, fallback = 'jpg') {
  let ext = path.extname(filename || '').replace('.', '').toLowerCase();
  if (!ext && rawUrl) {
    try {
      ext = path.extname(new URL(rawUrl).pathname).replace('.', '').toLowerCase();
    } catch (_) {}
  }
  if (ext === 'jpeg') ext = 'jpg';
  return ext || fallback;
}

function resolveMimeType(cat, ext) {
  const cleanExt = String(ext || '').toLowerCase();
  if (cat === 'live' || ['mp4', 'webm', 'mov'].includes(cleanExt)) {
    if (cleanExt === 'webm') return 'video/webm';
    if (cleanExt === 'mov') return 'video/quicktime';
    return 'video/mp4';
  }
  if (cat === 'gif' || cleanExt === 'gif') return 'image/gif';
  if (cleanExt === 'png') return 'image/png';
  if (cleanExt === 'webp') return 'image/webp';
  return 'image/jpeg';
}

function sanitizeFilePrefix(rawSlug, fallback = 'Photobinc') {
  const clean = String(rawSlug || '')
    .trim()
    .replace(/[^a-zA-Z0-9-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 28);
  if (!clean) return fallback;
  return clean
    .split('-')
    .filter(Boolean)
    .map((p) => p.charAt(0).toUpperCase() + p.slice(1))
    .join('-');
}

// =========================================================================
// TOKEN WARNA DINAMIS (MEWARISI DOWNLOAD_THEME EVENT PROFILE)
// =========================================================================
function parseHexRgb(hex, fallbackRgb = [17, 24, 39]) {
  const raw = String(hex || '').trim().replace('#', '');
  if (!/^[0-9a-fA-F]{6}$/.test(raw)) return fallbackRgb;
  return [
    parseInt(raw.slice(0, 2), 16),
    parseInt(raw.slice(2, 4), 16),
    parseInt(raw.slice(4, 6), 16),
  ];
}

function rgbaFromHex(hex, alpha, fallbackRgb = [17, 24, 39]) {
  const [r, g, b] = parseHexRgb(hex, fallbackRgb);
  return `rgba(${r}, ${g}, ${b}, ${alpha})`;
}

function getRelativeLuminance(hex) {
  const [r, g, b] = parseHexRgb(hex, [15, 23, 42]).map((c) => {
    const s = c / 255;
    return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

function getContrastText(hex) {
  return getRelativeLuminance(hex) > 0.42 ? '#090d16' : '#ffffff';
}

function buildGalleryCssTokens(theme) {
  const bgBase = theme.bg_base || '#090d16';
  const surfaceColor = theme.surface_color || '#111827';
  const accent1 = theme.accent_primary || '#ff99c8';
  const accent2 = theme.accent_secondary || '#90dbf4';
  const ctaColor = theme.cta_color || '#22c55e';
  const textMain = theme.text_main || '#f8fafc';

  const isLightBg = getRelativeLuminance(bgBase) > 0.5;
  const isLightSurface = getRelativeLuminance(surfaceColor) > 0.5;

  return {
    isLightBg,
    isLightSurface,
    bgBase,
    surfaceSolid: surfaceColor,
    surfaceRgba: rgbaFromHex(surfaceColor, isLightSurface ? 0.92 : 0.86, [17, 24, 39]),
    surfaceSoft: isLightSurface ? 'rgba(15, 23, 42, 0.06)' : 'rgba(255, 255, 255, 0.06)',
    border: isLightSurface ? 'rgba(15, 23, 42, 0.14)' : 'rgba(255, 255, 255, 0.12)',
    borderStrong: isLightSurface ? 'rgba(15, 23, 42, 0.24)' : 'rgba(255, 255, 255, 0.22)',
    textMain,
    textMuted: isLightSurface ? '#475569' : '#94a3b8',
    accent1,
    accent1Soft: rgbaFromHex(accent1, 0.2, [255, 153, 200]),
    accent1Border: rgbaFromHex(accent1, 0.52, [255, 153, 200]),
    accent1Text: getContrastText(accent1),
    accent2,
    accent2Soft: rgbaFromHex(accent2, 0.2, [144, 219, 244]),
    ctaColor,
    ctaShadow: rgbaFromHex(ctaColor, 0.36, [34, 197, 94]),
    ctaText: getContrastText(ctaColor),
    glow1: rgbaFromHex(accent1, isLightBg ? 0.24 : 0.2, [255, 153, 200]),
    glow2: rgbaFromHex(accent2, isLightBg ? 0.22 : 0.18, [144, 219, 244]),
  };
}

// =========================================================================
// SCOPE RESOLVER (PER EVENT /:slug ATAU REKAP KESELURUHAN /all)
// =========================================================================
async function resolveGalleryScope(rawScope, query = {}) {
  const scope = String(rawScope || 'all').trim().toLowerCase();
  const baseTheme = getDefaultDownloadTheme();

  const filterMode = ['all', 'today', 'week', 'range'].includes(String(query.filter || '').toLowerCase())
    ? String(query.filter).toLowerCase()
    : 'all';
  const startDate = isValidDateStr(query.start_date) ? String(query.start_date).trim() : '';
  const endDate = isValidDateStr(query.end_date) ? String(query.end_date).trim() : '';
  const eventFilterSlug = String(query.event || '').trim().toLowerCase();

  let mongoFilter = { status: 'lunas' };
  let scopeMeta = {
    scope: 'all',
    isEvent: false,
    title: 'Rekap Galeri Photobinc',
    subtitle: 'Semua Sesi Photo Booth',
    eventDate: '',
    clientName: '',
    slug: 'all',
    filePrefix: 'Photobinc',
    theme: baseTheme,
  };

  if (scope !== 'all') {
    const eventDoc = await EventProfile.findOne({ slug: scope }).lean();
    if (!eventDoc) {
      return { notFound: true, scope };
    }

    mongoFilter.$or = [{ event_id: eventDoc._id }, { event_slug: eventDoc.slug }];
    const dt = eventDoc.download_theme || {};
    const mergedTheme = {
      ...baseTheme,
      ...dt,
      avatar_url: dt.avatar_url || baseTheme.avatar_url,
    };

    scopeMeta = {
      scope: eventDoc.slug,
      isEvent: true,
      eventId: String(eventDoc._id),
      title: eventDoc.name || mergedTheme.brand_title || 'Event Gallery',
      subtitle:
        [eventDoc.client_name, eventDoc.event_date].filter(Boolean).join(' • ') ||
        mergedTheme.brand_subtitle ||
        'Event Digital Gallery',
      eventDate: eventDoc.event_date || '',
      clientName: eventDoc.client_name || '',
      slug: eventDoc.slug,
      filePrefix: sanitizeFilePrefix(eventDoc.slug || eventDoc.name, 'Photobinc'),
      theme: mergedTheme,
    };
  } else if (eventFilterSlug && eventFilterSlug !== 'all') {
    const ev = await EventProfile.findOne({ slug: eventFilterSlug }).select('_id name slug event_date').lean();
    if (ev) {
      mongoFilter.$or = [{ event_id: ev._id }, { event_slug: ev.slug }];
      scopeMeta.subtitle = `Filter Event: ${ev.name}`;
    }
  }

  // Filter rentang tanggal WIB (mendukung link rekap dari halaman Sales Admin)
  let dateLabel = '';
  if (filterMode === 'today') {
    const today = getWibTodayStr();
    mongoFilter.created_at_wib = { $gte: `${today} 00:00:00`, $lte: `${today} 23:59:59` };
    dateLabel = `Hari Ini (${today})`;
  } else if (filterMode === 'week') {
    const weekStart = getWibDateShiftStr(-6);
    const today = getWibTodayStr();
    mongoFilter.created_at_wib = { $gte: `${weekStart} 00:00:00`, $lte: `${today} 23:59:59` };
    dateLabel = `7 Hari Terakhir (${weekStart} s/d ${today})`;
  } else if (filterMode === 'range' && (startDate || endDate)) {
    const rangeCond = {};
    if (startDate) rangeCond.$gte = `${startDate} 00:00:00`;
    if (endDate) rangeCond.$lte = `${endDate} 23:59:59`;
    mongoFilter.created_at_wib = rangeCond;
    dateLabel = startDate && endDate ? `${startDate} s/d ${endDate}` : startDate || endDate;
  } else if (startDate || endDate) {
    const rangeCond = {};
    if (startDate) rangeCond.$gte = `${startDate} 00:00:00`;
    if (endDate) rangeCond.$lte = `${endDate} 23:59:59`;
    mongoFilter.created_at_wib = rangeCond;
    dateLabel = startDate && endDate ? `${startDate} s/d ${endDate}` : startDate || endDate;
  }

  return {
    notFound: false,
    mongoFilter,
    scopeMeta,
    activeFilters: {
      filter: filterMode,
      start_date: startDate,
      end_date: endDate,
      event: eventFilterSlug,
      dateLabel,
    },
  };
}

// =========================================================================
// PENGUMPULAN & KLASIFIKASI MEDIA (FRAME | LIVE | GIF | RAW)
// =========================================================================
function classifyMediaType(filename, ext, dbType) {
  const t = String(dbType || '').toLowerCase();
  if (t === 'print' || /^(final_)?print[-_]/i.test(filename)) return 'print';
  if (t === 'video' || /^(final_video|live)[-_]/i.test(filename) || ['mp4', 'webm', 'mov'].includes(ext)) {
    return 'live';
  }
  if (t === 'gif' || /^(final_gif|slide)[-_]/i.test(filename) || (ext === 'gif' && t !== 'raw')) {
    return 'gif';
  }
  if (t === 'raw' || /^(final_)?raw[-_]/i.test(filename)) return 'raw';
  return 'frame';
}

function buildPublicMediaItem({
  cat,
  filename,
  rawUrl,
  ext,
  trx,
  filePrefix,
  allowedHostnames,
  indexInSession,
}) {
  const isImage = cat === 'frame' || cat === 'raw';
  const origUrl = withImageKitOriginal(rawUrl, allowedHostnames);
  const safeExt = ext || (cat === 'live' ? 'mp4' : cat === 'gif' ? 'gif' : 'jpg');
  const mimeType = resolveMimeType(cat, safeExt);
  const sessionId = trx.parent_order_id || trx.order_id;
  const shortCode = String(sessionId || '').slice(-6).toUpperCase();
  const timeWib = String(trx.created_at_wib || '');
  const hourStr = timeWib.length >= 13 ? timeWib.slice(11, 13) : '';
  const hhmm = timeWib.length >= 16 ? timeWib.slice(11, 16) : '';
  const dateOnly = timeWib.length >= 10 ? timeWib.slice(0, 10) : '';

  const catTag =
    cat === 'frame' ? 'Frame' : cat === 'live' ? 'Live' : cat === 'gif' ? 'GIF' : 'Raw';
  const aliasName = `${filePrefix}-${catTag}-${shortCode}-${indexInSession}.${safeExt}`;
  const iosAliasName = isImage ? aliasName.replace(/\.[^.]+$/, '.jpg') : aliasName;

  return {
    id: `${cat}_${filename}`,
    cat,
    filename,
    order_id: trx.order_id,
    session_id: sessionId,
    short_code: shortCode,
    package_name: trx.package_name || '',
    event_name: trx.event_name || '',
    created_at_wib: timeWib,
    date_wib: dateOnly,
    time_hm: hhmm,
    hour_wib: hourStr,
    ext: safeExt,
    mimeType,
    iosMimeType: isImage ? 'image/jpeg' : mimeType,
    thumbUrl: isImage
      ? withImageKitGridThumb(origUrl, allowedHostnames)
      : cat === 'live'
        ? withImageKitVideoPoster(origUrl, allowedHostnames)
        : origUrl,
    previewUrl: isImage ? withImageKitLightboxPreview(origUrl, allowedHostnames) : origUrl,
    url: origUrl,
    downloadUrl: withImageKitDirectDownload(origUrl, allowedHostnames),
    iosDownloadUrl: withImageKitIosSafe(origUrl, isImage, true, allowedHostnames),
    shareUrl: withImageKitIosSafe(origUrl, isImage, false, allowedHostnames),
    alias_name: aliasName,
    ios_alias_name: iosAliasName,
  };
}

async function loadScopedGalleryData(scopeResult, options = {}) {
  const {
    sort = 'newest',
    hour = '',
    q = '',
  } = options;

  const sortDir = sort === 'oldest' ? 1 : -1;

  const transactions = await Transaction.find(scopeResult.mongoFilter)
    .select(
      'order_id parent_order_id is_addon event_id event_slug event_name package_name created_at_wib createdAt all_files media_assets'
    )
    .sort({ createdAt: sortDir })
    .lean();

  // Kumpulkan semua nama file untuk 1x batch lookup ke MediaAsset (cek deleted_from_storage & URL hilang)
  const allFilenamesSet = new Set();
  const trxFileEntries = new Map();

  for (const trx of transactions) {
    const entries = [];
    const seenInTrx = new Set();

    if (Array.isArray(trx.media_assets)) {
      for (const a of trx.media_assets) {
        if (!a || !a.filename) continue;
        const clean = path.basename(String(a.filename).trim());
        if (!clean || seenInTrx.has(clean)) continue;
        seenInTrx.add(clean);
        allFilenamesSet.add(clean);
        entries.push({
          filename: clean,
          url: String(a.url || '').trim(),
          type: String(a.type || '').toLowerCase(),
        });
      }
    }

    if (trx.all_files) {
      const parts = String(trx.all_files).split(',').map((s) => s.trim()).filter(Boolean);
      for (const fn of parts) {
        const clean = path.basename(fn);
        if (!clean || seenInTrx.has(clean)) continue;
        seenInTrx.add(clean);
        allFilenamesSet.add(clean);
        entries.push({ filename: clean, url: '', type: '' });
      }
    }

    trxFileEntries.set(trx.order_id, entries);
  }

  const allFilenames = Array.from(allFilenamesSet);
  const assetMetaMap = new Map();

  if (allFilenames.length > 0) {
    const docs = await MediaAsset.find({ filename: { $in: allFilenames } })
      .select('filename url type deleted_from_storage')
      .lean();
    for (const d of docs) {
      if (!d || !d.filename) continue;
      assetMetaMap.set(path.basename(d.filename.trim()), d);
    }
  }

  const allowedHostnames = await getAllowedImageKitHostnames();
  const fallbackEndpoint = (process.env.IMAGEKIT_URL_ENDPOINT || '').replace(/\/+$/, '');
  const filePrefix = scopeResult.scopeMeta.filePrefix || 'Photobinc';

  const hoursSet = new Set();
  const sessionsSet = new Set();
  const buckets = { frame: [], live: [], gif: [], raw: [] };
  const globalSeenFiles = new Set();

  const cleanHour = /^\d{2}$/.test(String(hour || '').trim()) ? String(hour).trim() : '';
  const cleanQ = String(q || '').trim().toLowerCase();

  for (const trx of transactions) {
    const timeWib = String(trx.created_at_wib || '');
    const trxHour = timeWib.length >= 13 ? timeWib.slice(11, 13) : '';
    const entries = trxFileEntries.get(trx.order_id) || [];
    if (entries.length === 0) continue;

    if (trxHour) hoursSet.add(trxHour);

    // Filter jam & pencarian teks
    if (cleanHour && trxHour !== cleanHour) continue;
    if (cleanQ) {
      const hay = [
        trx.order_id,
        trx.parent_order_id,
        trx.event_name,
        trx.package_name,
        timeWib,
      ]
        .filter(Boolean)
        .join(' ')
        .toLowerCase();
      if (!hay.includes(cleanQ)) continue;
    }

    const sessionId = trx.parent_order_id || trx.order_id;
    const perCatIdx = { frame: 0, live: 0, gif: 0, raw: 0 };
    const printFallback = [];
    let hasFrameInTrx = false;
    let addedAnyInTrx = false;

    for (const entry of entries) {
      const clean = entry.filename;
      if (globalSeenFiles.has(clean)) continue;

      const assetDoc = assetMetaMap.get(clean);
      if (assetDoc && assetDoc.deleted_from_storage) continue;

      const rawUrl =
        entry.url ||
        (assetDoc && assetDoc.url) ||
        (fallbackEndpoint ? `${fallbackEndpoint}/photobooth/sessions/${clean}` : '');
      if (!rawUrl) continue;

      const ext = resolveExtension(clean, rawUrl, '');
      const dbType = entry.type || (assetDoc && assetDoc.type) || '';
      const cat = classifyMediaType(clean, ext, dbType);

      if (cat === 'print') {
        printFallback.push({ clean, rawUrl, ext });
        continue;
      }

      globalSeenFiles.add(clean);
      perCatIdx[cat] += 1;
      if (cat === 'frame') hasFrameInTrx = true;
      addedAnyInTrx = true;

      buckets[cat].push(
        buildPublicMediaItem({
          cat,
          filename: clean,
          rawUrl,
          ext,
          trx,
          filePrefix,
          allowedHostnames,
          indexInSession: perCatIdx[cat],
        })
      );
    }

    // Fallback bila sesi lama hanya menyimpan file print tanpa frame digital
    if (!hasFrameInTrx && printFallback.length > 0) {
      for (const pf of printFallback) {
        if (globalSeenFiles.has(pf.clean)) continue;
        globalSeenFiles.add(pf.clean);
        perCatIdx.frame += 1;
        addedAnyInTrx = true;
        buckets.frame.push(
          buildPublicMediaItem({
            cat: 'frame',
            filename: pf.clean,
            rawUrl: pf.rawUrl,
            ext: pf.ext,
            trx,
            filePrefix,
            allowedHostnames,
            indexInSession: perCatIdx.frame,
          })
        );
      }
    }

    if (addedAnyInTrx) {
      sessionsSet.add(sessionId);
    }
  }

  return {
    buckets,
    counts: {
      frame: buckets.frame.length,
      live: buckets.live.length,
      gif: buckets.gif.length,
      raw: buckets.raw.length,
    },
    totalSessions: sessionsSet.size,
    availableHours: Array.from(hoursSet).sort(),
  };
}

function paginateItems(list, rawPage, rawLimit) {
  const limit = Math.min(MAX_PAGE_SIZE, Math.max(6, parseInt(rawLimit, 10) || DEFAULT_PAGE_SIZE));
  const totalItems = list.length;
  const totalPages = Math.max(1, Math.ceil(totalItems / limit));
  const page = Math.min(totalPages, Math.max(1, parseInt(rawPage, 10) || 1));
  const start = (page - 1) * limit;
  const items = list.slice(start, start + limit);

  return {
    items,
    page,
    limit,
    totalItems,
    totalPages,
    hasPrev: page > 1,
    hasNext: page < totalPages,
  };
}

function resolveInitialCategory(requestedCat, counts) {
  const clean = String(requestedCat || '').trim().toLowerCase();
  if (VALID_CATS.has(clean)) return clean;
  if (counts.frame > 0) return 'frame';
  if (counts.live > 0) return 'live';
  if (counts.gif > 0) return 'gif';
  if (counts.raw > 0) return 'raw';
  return 'frame';
}

// =========================================================================
// 1. RENDER HALAMAN HTML GALERI (/gallery/all & /gallery/:slug)
// =========================================================================
exports.renderGalleryPage = async (req, res) => {
  try {
    const rawScope = req.params.slug || 'all';
    const scopeResult = await resolveGalleryScope(rawScope, req.query);

    if (scopeResult.notFound) {
      return res.status(404).send(`
        <!DOCTYPE html>
        <html lang="id"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
        <title>Galeri Tidak Ditemukan</title>
        <style>body{margin:0;min-height:100vh;display:flex;align-items:center;justify-content:center;background:#090d16;color:#f8fafc;font-family:system-ui,sans-serif;padding:20px;text-align:center;}
        .box{max-width:420px;background:#111827;border:1px solid rgba(255,255,255,.12);border-radius:18px;padding:28px;}
        h1{margin:0 0 8px;font-size:20px;}p{margin:0;color:#94a3b8;font-size:14px;line-height:1.5;}</style></head>
        <body><div class="box"><h1>Galeri Event Tidak Ditemukan</h1>
        <p>Link galeri yang kamu buka tidak terdaftar atau slug event telah berubah. Silakan hubungi panitia atau admin Photobinc.</p></div></body></html>
      `);
    }

    const sort = req.query.sort === 'oldest' ? 'oldest' : 'newest';
    const hour = String(req.query.hour || '').trim();
    const q = String(req.query.q || '').trim();

    const data = await loadScopedGalleryData(scopeResult, { sort, hour, q });
    const activeCat = resolveInitialCategory(req.query.cat, data.counts);
    const pagination = paginateItems(data.buckets[activeCat] || [], req.query.page, req.query.limit);

    const dlTheme = scopeResult.scopeMeta.theme;
    const dlTokens = buildGalleryCssTokens(dlTheme);

    // Daftar event untuk dropdown filter cepat khusus di /gallery/all
    let eventOptions = [];
    if (!scopeResult.scopeMeta.isEvent) {
      eventOptions = await EventProfile.find({})
        .select('name slug event_date')
        .sort({ createdAt: -1 })
        .limit(60)
        .lean();
    }

    return res.render('client/gallery', {
      scopeMeta: scopeResult.scopeMeta,
      activeFilters: {
        ...scopeResult.activeFilters,
        sort,
        hour,
        q,
      },
      activeCat,
      counts: data.counts,
      totalSessions: data.totalSessions,
      availableHours: data.availableHours,
      initialPage: pagination,
      eventOptions,
      dlTheme,
      dlTokens,
    });
  } catch (err) {
    console.error('[Gallery] renderGalleryPage error:', err);
    return res.status(500).send(`Gagal memuat galeri: ${err.message}`);
  }
};

// =========================================================================
// 2. API JSON PAGINATION (/api/gallery/:scope/items)
// =========================================================================
exports.getGalleryItemsApi = async (req, res) => {
  try {
    const rawScope = req.params.scope || 'all';
    const scopeResult = await resolveGalleryScope(rawScope, req.query);
    if (scopeResult.notFound) {
      return res.status(404).json({ success: false, message: 'Galeri event tidak ditemukan.' });
    }

    const sort = req.query.sort === 'oldest' ? 'oldest' : 'newest';
    const hour = String(req.query.hour || '').trim();
    const q = String(req.query.q || '').trim();

    const data = await loadScopedGalleryData(scopeResult, { sort, hour, q });
    const cat = resolveInitialCategory(req.query.cat, data.counts);
    const pagination = paginateItems(data.buckets[cat] || [], req.query.page, req.query.limit);

    return res.json({
      success: true,
      cat,
      counts: data.counts,
      totalSessions: data.totalSessions,
      availableHours: data.availableHours,
      ...pagination,
    });
  } catch (err) {
    console.error('[Gallery] getGalleryItemsApi error:', err);
    return res.status(500).json({ success: false, message: err.message });
  }
};

// =========================================================================
// 3. API HYBRID PAKET SESI (/api/gallery/:scope/session/:orderId)
//    Menampilkan seluruh Frame + Live Photo + GIF + Foto Asli dari 1 sesi
// =========================================================================
exports.getGallerySessionBundleApi = async (req, res) => {
  try {
    const rawScope = req.params.scope || 'all';
    const targetOrderId = String(req.params.orderId || '').trim();
    if (!targetOrderId) {
      return res.status(400).json({ success: false, message: 'Order ID wajib diisi.' });
    }

    const scopeResult = await resolveGalleryScope(rawScope, {});
    if (scopeResult.notFound) {
      return res.status(404).json({ success: false, message: 'Galeri event tidak ditemukan.' });
    }

    // Pastikan transaksi memang berada dalam scope event tersebut (menjaga privasi antar-event)
    const sessionQuery = {
      ...scopeResult.mongoFilter,
      $and: [
        {
          $or: [
            { order_id: targetOrderId },
            { parent_order_id: targetOrderId },
          ],
        },
      ],
    };

    let relatedTrxs = await Transaction.find(sessionQuery)
      .select(
        'order_id parent_order_id is_addon event_id event_slug event_name package_name created_at_wib createdAt all_files media_assets'
      )
      .sort({ createdAt: 1 })
      .lean();

    // Bila yang dikirim adalah order_id milik add-on, tarik induk & saudaranya juga
    if (relatedTrxs.length > 0 && relatedTrxs[0].parent_order_id && relatedTrxs[0].parent_order_id !== targetOrderId) {
      const rootId = relatedTrxs[0].parent_order_id;
      relatedTrxs = await Transaction.find({
        ...scopeResult.mongoFilter,
        $and: [{ $or: [{ order_id: rootId }, { parent_order_id: rootId }] }],
      })
        .select(
          'order_id parent_order_id is_addon event_id event_slug event_name package_name created_at_wib createdAt all_files media_assets'
        )
        .sort({ createdAt: 1 })
        .lean();
    }

    if (relatedTrxs.length === 0) {
      return res.status(404).json({ success: false, message: 'Sesi tidak ditemukan pada galeri ini.' });
    }

    const allNames = [];
    const seen = new Set();
    const entriesByTrx = [];

    for (const trx of relatedTrxs) {
      const entries = [];
      if (Array.isArray(trx.media_assets)) {
        for (const a of trx.media_assets) {
          if (!a || !a.filename) continue;
          const clean = path.basename(String(a.filename).trim());
          if (!clean) continue;
          allNames.push(clean);
          entries.push({ filename: clean, url: String(a.url || '').trim(), type: String(a.type || '').toLowerCase() });
        }
      }
      if (trx.all_files) {
        for (const fn of String(trx.all_files).split(',').map((s) => s.trim()).filter(Boolean)) {
          const clean = path.basename(fn);
          if (!clean) continue;
          allNames.push(clean);
          entries.push({ filename: clean, url: '', type: '' });
        }
      }
      entriesByTrx.push({ trx, entries });
    }

    const assetDocs = allNames.length
      ? await MediaAsset.find({ filename: { $in: [...new Set(allNames)] } })
          .select('filename url type deleted_from_storage')
          .lean()
      : [];
    const assetMap = new Map(assetDocs.map((d) => [path.basename(d.filename.trim()), d]));

    const allowedHostnames = await getAllowedImageKitHostnames();
    const fallbackEndpoint = (process.env.IMAGEKIT_URL_ENDPOINT || '').replace(/\/+$/, '');
    const filePrefix = scopeResult.scopeMeta.filePrefix || 'Photobinc';

    const bundle = { frame: [], live: [], gif: [], raw: [] };
    const printFallback = [];

    for (const { trx, entries } of entriesByTrx) {
      for (const entry of entries) {
        if (seen.has(entry.filename)) continue;
        const assetDoc = assetMap.get(entry.filename);
        if (assetDoc && assetDoc.deleted_from_storage) continue;

        const rawUrl =
          entry.url ||
          (assetDoc && assetDoc.url) ||
          (fallbackEndpoint ? `${fallbackEndpoint}/photobooth/sessions/${entry.filename}` : '');
        if (!rawUrl) continue;

        const ext = resolveExtension(entry.filename, rawUrl, '');
        const dbType = entry.type || (assetDoc && assetDoc.type) || '';
        const cat = classifyMediaType(entry.filename, ext, dbType);

        if (cat === 'print') {
          printFallback.push({ trx, clean: entry.filename, rawUrl, ext });
          continue;
        }

        seen.add(entry.filename);
        bundle[cat].push(
          buildPublicMediaItem({
            cat,
            filename: entry.filename,
            rawUrl,
            ext,
            trx,
            filePrefix,
            allowedHostnames,
            indexInSession: bundle[cat].length + 1,
          })
        );
      }
    }

    if (bundle.frame.length === 0 && printFallback.length > 0) {
      for (const pf of printFallback) {
        if (seen.has(pf.clean)) continue;
        seen.add(pf.clean);
        bundle.frame.push(
          buildPublicMediaItem({
            cat: 'frame',
            filename: pf.clean,
            rawUrl: pf.rawUrl,
            ext: pf.ext,
            trx: pf.trx,
            filePrefix,
            allowedHostnames,
            indexInSession: bundle.frame.length + 1,
          })
        );
      }
    }

    const mainTrx = relatedTrxs.find((t) => !t.is_addon) || relatedTrxs[0];
    return res.json({
      success: true,
      session: {
        order_id: mainTrx.order_id,
        short_code: String(mainTrx.order_id || '').slice(-6).toUpperCase(),
        package_name: mainTrx.package_name || '',
        event_name: mainTrx.event_name || scopeResult.scopeMeta.title,
        created_at_wib: mainTrx.created_at_wib || '',
        download_page_url: `/download-foto?oid=${encodeURIComponent(mainTrx.order_id)}`,
      },
      bundle,
      totalFiles:
        bundle.frame.length + bundle.live.length + bundle.gif.length + bundle.raw.length,
    });
  } catch (err) {
    console.error('[Gallery] getGallerySessionBundleApi error:', err);
    return res.status(500).json({ success: false, message: err.message });
  }
};