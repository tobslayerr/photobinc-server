const path = require('path');
const imagekit = require('../config/imagekit');
const Transaction = require('../models/Transaction');
const MediaAsset = require('../models/MediaAsset');
const { getDownloadThemeForTransaction } = require('../services/eventService');

const BACKGROUND_UPLOAD_MAX_WAIT_MS = 5 * 60 * 1000;

async function getAllowedImageKitMeta() {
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

  return { endpoints, hostnames };
}

async function isAllowedMediaUrl(rawUrl) {
  try {
    const u = new URL(rawUrl);
    if (u.protocol !== 'https:' && u.protocol !== 'http:') return false;

    const { endpoints, hostnames } = await getAllowedImageKitMeta();
    if (hostnames.has(u.hostname)) return true;
    return endpoints.some((ep) => rawUrl.startsWith(ep));
  } catch {
    return false;
  }
}

function isImageKitHost(hostname, allowedHostnames) {
  if (hostname === 'ik.imagekit.io') return true;
  return Boolean(allowedHostnames && allowedHostnames.has(hostname));
}

// URL asli 100% (tanpa kompresi/transformasi CDN & tanpa header attachment)
function withImageKitOriginal(url, allowedHostnames = null) {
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

// URL Preview khusus layar Retina HP: tajam (1200px), ringan, & paksa JPEG (anti-WebP & anti-blur di Safari iOS)
function withImageKitPreview(url, isImage, allowedHostnames = null) {
  if (!isImage || !url) return url;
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

// URL Direct Download CDN: langsung memicu Download Manager bawaan browser (0 beban Vercel)
function withImageKitDirectDownload(url, allowedHostnames = null) {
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

// URL khusus Galeri iOS (Photos): paksa Baseline JPEG kualitas penuh (pr-false, q-96, f-jpg)
// Mencegah bug blur iOS Photos akibat file WebP/PNG jumbo atau Progressive JPEG
function withImageKitIosSafe(url, isImage, asAttachment = false, allowedHostnames = null) {
  if (!url) return '';
  try {
    const u = new URL(url);
    if (isImageKitHost(u.hostname, allowedHostnames)) {
      if (isImage) {
        u.searchParams.set('tr', 'f-jpg,q-96,pr-false');
      } else {
        u.searchParams.set('tr', 'orig-true');
      }
      if (asAttachment) {
        u.searchParams.set('ik-attachment', 'true');
      } else {
        u.searchParams.delete('ik-attachment');
      }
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

function resolveMimeType(type, ext) {
  const cleanExt = String(ext || '').toLowerCase();
  if (type === 'video' || ['mp4', 'webm', 'mov'].includes(cleanExt)) {
    if (cleanExt === 'webm') return 'video/webm';
    if (cleanExt === 'mov') return 'video/quicktime';
    return 'video/mp4';
  }
  if (type === 'gif' || cleanExt === 'gif') return 'image/gif';
  if (cleanExt === 'png') return 'image/png';
  if (cleanExt === 'webp') return 'image/webp';
  return 'image/jpeg';
}

function replaceExt(filename, newExt) {
  const currentExt = path.extname(filename || '');
  const base = currentExt ? filename.slice(0, -currentExt.length) : filename;
  return `${base}.${newExt}`;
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
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
    .join('-');
}

// =========================================================================
// HELPER WARNA & KONTRAS DINAMIS UNTUK HALAMAN DOWNLOAD PER EVENT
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

function buildDownloadCssTokens(theme) {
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
    surfaceRgba: rgbaFromHex(surfaceColor, isLightSurface ? 0.9 : 0.84, [17, 24, 39]),
    surfaceSoft: isLightSurface ? 'rgba(15, 23, 42, 0.06)' : 'rgba(255, 255, 255, 0.06)',
    border: isLightSurface ? 'rgba(15, 23, 42, 0.14)' : 'rgba(255, 255, 255, 0.12)',
    borderStrong: isLightSurface ? 'rgba(15, 23, 42, 0.24)' : 'rgba(255, 255, 255, 0.2)',
    textMain,
    textMuted: isLightSurface ? '#475569' : '#94a3b8',
    accent1,
    accent1Soft: rgbaFromHex(accent1, 0.2, [255, 153, 200]),
    accent1Border: rgbaFromHex(accent1, 0.48, [255, 153, 200]),
    accent1Text: getContrastText(accent1),
    accent2,
    accent2Soft: rgbaFromHex(accent2, 0.2, [144, 219, 244]),
    ctaColor,
    ctaShadow: rgbaFromHex(ctaColor, 0.36, [34, 197, 94]),
    ctaText: getContrastText(ctaColor),
    glow1: rgbaFromHex(accent1, isLightBg ? 0.26 : 0.22, [255, 153, 200]),
    glow2: rgbaFromHex(accent2, isLightBg ? 0.24 : 0.18, [144, 219, 244]),
    saveAllBg: isLightSurface
      ? `linear-gradient(145deg, ${rgbaFromHex(surfaceColor, 0.96, [255, 255, 255])} 0%, ${rgbaFromHex(accent1, 0.16, [255, 153, 200])} 100%)`
      : `linear-gradient(145deg, ${rgbaFromHex(surfaceColor, 0.95, [30, 41, 82])} 0%, ${rgbaFromHex(accent1, 0.22, [49, 25, 68])} 100%)`,
    saveAllBorder: rgbaFromHex(accent1, 0.65, [129, 140, 248]),
    saveAllGuideBg: isLightSurface ? 'rgba(15, 23, 42, 0.05)' : 'rgba(9, 13, 22, 0.48)',
    captionBg: isLightSurface ? 'rgba(15, 23, 42, 0.05)' : 'rgba(255, 255, 255, 0.05)',
  };
}

async function resolveSessionMedia(req) {
  const oid = String(req.query.oid || '').trim();
  const filesEncoded = String(req.query.f || '').trim();
  let filenames = [];

  if (filesEncoded) {
    try {
      const decoded = Buffer.from(filesEncoded, 'base64').toString('utf8');
      filenames = decoded.split(',').map((s) => s.trim()).filter(Boolean);
    } catch (_) {}
  }

  let trx = null;
  if (oid) {
    trx = await Transaction.findOne({ order_id: oid }).sort({ createdAt: -1 }).lean();
    if (trx) {
      const mergedNames = [];
      if (trx.all_files) {
        trx.all_files.split(',').map((s) => s.trim()).filter(Boolean).forEach((fn) => mergedNames.push(fn));
      }
      if (Array.isArray(trx.media_assets)) {
        trx.media_assets.forEach((a) => {
          if (a && a.filename && String(a.type || '').toLowerCase() !== 'print') {
            const fn = String(a.filename).trim();
            if (fn) mergedNames.push(fn);
          }
        });
      }
      if (mergedNames.length > 0) {
        filenames = [...new Set(mergedNames)];
      }
    }
  } else if (filenames.length > 0) {
    const sample = filenames[0].replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    trx = await Transaction.findOne({ all_files: new RegExp(sample) }).sort({ createdAt: -1 }).lean();
    if (trx && trx.all_files) {
      const dbFiles = trx.all_files.split(',').map((s) => s.trim()).filter(Boolean);
      if (dbFiles.length > filenames.length) filenames = dbFiles;
    }
  }

  // Jika transaksi add-on tidak menyimpan event_id langsung, warisi dari transaksi induknya
  if (trx && !trx.event_id && trx.parent_order_id) {
    const parentTrx = await Transaction.findOne({ order_id: trx.parent_order_id })
      .select('event_id event_slug event_name')
      .lean();
    if (parentTrx && parentTrx.event_id) {
      trx = {
        ...trx,
        event_id: parentTrx.event_id,
        event_slug: parentTrx.event_slug || '',
        event_name: parentTrx.event_name || '',
      };
    }
  }

  const urlMap = new Map();
  const typeMap = new Map();

  if (trx && Array.isArray(trx.media_assets)) {
    trx.media_assets.forEach((a) => {
      if (!a.filename) return;
      const cleanName = path.basename(a.filename.trim());
      if (a.url) urlMap.set(cleanName, a.url);
      if (a.type) typeMap.set(cleanName, String(a.type).toLowerCase());
    });
  }

  const cleanFilenames = [...new Set(filenames.map((fn) => path.basename(fn)).filter(Boolean))];
  const missingNames = cleanFilenames.filter((fn) => !urlMap.has(fn) || !typeMap.has(fn));
  if (missingNames.length > 0) {
    const assetDocs = await MediaAsset.find({ filename: { $in: missingNames } }).lean();
    assetDocs.forEach((a) => {
      if (!a.filename) return;
      const cleanName = path.basename(a.filename.trim());
      if (a.url && !urlMap.has(cleanName)) urlMap.set(cleanName, a.url);
      if (a.type && !typeMap.has(cleanName)) typeMap.set(cleanName, String(a.type).toLowerCase());
    });
  }

  const { hostnames: allowedHostnames } = await getAllowedImageKitMeta();
  const fallbackEndpoint = (process.env.IMAGEKIT_URL_ENDPOINT || '').replace(/\/+$/, '');
  const urlsFrame = [];
  const urlsPrintFallback = [];
  const urlsLive = [];
  const urlsGif = [];
  const urlsRaw = [];
  let isNewspaperHint = Boolean(trx && String(trx.package_name || '').toLowerCase().includes('news'));

  for (const clean of cleanFilenames) {
    const fullUrl = urlMap.get(clean) || (fallbackEndpoint ? `${fallbackEndpoint}/photobooth/sessions/${clean}` : '');
    if (!fullUrl) continue;

    const ext = resolveExtension(clean, fullUrl, '');

    if (
      /^news[-_]/i.test(clean) ||
      clean.toLowerCase().includes('newspaper') ||
      clean.toLowerCase().includes('koran')
    ) {
      isNewspaperHint = true;
    }

    const dbType = typeMap.get(clean) || '';
    const isPrintOnly = dbType === 'print' || /^(final_)?print[-_]/i.test(clean);
    const isRaw = dbType === 'raw' || /^(final_)?raw[-_]/i.test(clean);
    const isLive =
      dbType === 'video' ||
      /^(final_video|live)[-_]/i.test(clean) ||
      ['mp4', 'webm', 'mov'].includes(ext);
    const isSlide =
      dbType === 'gif' ||
      /^(final_gif|slide)[-_]/i.test(clean) ||
      (ext === 'gif' && !isRaw);

    const origUrl = withImageKitOriginal(fullUrl, allowedHostnames);

    if (isLive) urlsLive.push({ file: clean, url: origUrl, ext: ext || 'mp4' });
    else if (isSlide) urlsGif.push({ file: clean, url: origUrl, ext: ext || 'gif' });
    else if (isRaw) urlsRaw.push({ file: clean, url: origUrl, ext: ext || 'jpg' });
    else if (isPrintOnly) urlsPrintFallback.push({ file: clean, url: origUrl, ext: ext || 'jpg' });
    else urlsFrame.push({ file: clean, url: origUrl, ext: ext || 'jpg' });
  }

  // Fallback jika transaksi lama hanya menyimpan file print tanpa file frame digital terpisah
  if (urlsFrame.length === 0 && urlsPrintFallback.length > 0) {
    urlsFrame.push(...urlsPrintFallback);
  }

  const totalFound = urlsFrame.length + urlsLive.length + urlsGif.length + urlsRaw.length;
  const isAddon = Boolean(trx && (trx.is_addon || (trx.parent_order_id && trx.parent_order_id !== trx.order_id)));
  const uploadStatus = String(trx?.media_upload_status || 'completed').toLowerCase();
  const expectedMediaCount = Math.max(0, Math.floor(Number(trx?.expected_media_count || 0)));

  const updatedMs = trx?.updatedAt
    ? new Date(trx.updatedAt).getTime()
    : (trx?.createdAt ? new Date(trx.createdAt).getTime() : 0);
  const isWithinSyncWindow = updatedMs > 0 && Date.now() - updatedMs < BACKGROUND_UPLOAD_MAX_WAIT_MS;

  let isUploadComplete;
  if (uploadStatus === 'pending' || uploadStatus === 'uploading') {
    isUploadComplete = !isWithinSyncWindow;
  } else if (expectedMediaCount > 0 && totalFound < expectedMediaCount) {
    isUploadComplete = !isWithinSyncWindow;
  } else if (isAddon) {
    isUploadComplete = urlsFrame.length > 0;
  } else {
    isUploadComplete = (urlsRaw.length > 0 && urlsFrame.length > 0) || !isWithinSyncWindow;
  }

  return {
    oid,
    trx,
    isAddon,
    filesEncoded,
    filenames: cleanFilenames,
    urlsFrame,
    urlsLive,
    urlsGif,
    urlsRaw,
    uploadStatus,
    expectedMediaCount,
    isUploadComplete,
    isNewspaperHint,
    allowedHostnames,
  };
}

exports.renderDownloadPage = async (req, res) => {
  try {
    res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
    const session = await resolveSessionMedia(req);
    const eventThemeInfo = await getDownloadThemeForTransaction(session.trx);
    const dlTheme = eventThemeInfo.theme;
    const dlTokens = buildDownloadCssTokens(dlTheme);

    const filePrefix = eventThemeInfo.is_event
      ? sanitizeFilePrefix(eventThemeInfo.event_slug || dlTheme.brand_title, 'Photobinc')
      : 'Photobinc';

    const totalPosts =
      session.urlsFrame.length + session.urlsLive.length + session.urlsGif.length + session.urlsRaw.length;

    const nowTs = Math.floor(Date.now() / 1000);
    const mediaItems = [];

    session.urlsFrame.forEach((item, idx) => {
      const ext = item.ext || 'jpg';
      const aliasName = `${filePrefix}-Frame-${nowTs}-${idx + 1}.${ext}`;
      mediaItems.push({
        id: `frame_${idx}`,
        cat: 'frame',
        type: 'image',
        ext,
        mimeType: resolveMimeType('image', ext),
        iosMimeType: 'image/jpeg',
        filename: item.file,
        badge: idx === 0 ? 'FRAME UTAMA' : `FRAME #${idx + 1}`,
        thumbLabel: `Frame ${idx + 1}`,
        caption: 'Cakep banget! Ini dia hasil foto kolase frame kamu.',
        previewUrl: withImageKitPreview(item.url, true, session.allowedHostnames),
        url: item.url,
        downloadUrl: withImageKitDirectDownload(item.url, session.allowedHostnames),
        iosDownloadUrl: withImageKitIosSafe(item.url, true, true, session.allowedHostnames),
        shareUrl: withImageKitIosSafe(item.url, true, false, session.allowedHostnames),
        alias_name: aliasName,
        ios_alias_name: replaceExt(aliasName, 'jpg'),
        accent: dlTheme.accent_primary || '#facc15',
      });
    });

    session.urlsLive.forEach((item, idx) => {
      const ext = item.ext || 'mp4';
      const aliasName = `${filePrefix}-Live-${idx + 1}-${nowTs}.${ext}`;
      const mime = resolveMimeType('video', ext);
      mediaItems.push({
        id: `live_${idx}`,
        cat: 'live',
        type: 'video',
        ext,
        mimeType: mime,
        iosMimeType: mime,
        filename: item.file,
        badge: session.urlsLive.length > 1 ? `LIVE PHOTO #${idx + 1}` : 'LIVE PHOTO',
        thumbLabel: `Live ${idx + 1}`,
        caption: 'Momen di balik layar sebelum jepretan! Ala-ala Apple Live Photo.',
        previewUrl: item.url,
        url: item.url,
        downloadUrl: withImageKitDirectDownload(item.url, session.allowedHostnames),
        iosDownloadUrl: withImageKitDirectDownload(item.url, session.allowedHostnames),
        shareUrl: item.url,
        alias_name: aliasName,
        ios_alias_name: aliasName,
        accent: '#c084fc',
      });
    });

    session.urlsGif.forEach((item, idx) => {
      const ext = item.ext || 'gif';
      const aliasName = `${filePrefix}-GIF-${nowTs}-${idx + 1}.${ext}`;
      mediaItems.push({
        id: `gif_${idx}`,
        cat: 'gif',
        type: 'gif',
        ext,
        mimeType: 'image/gif',
        iosMimeType: 'image/gif',
        filename: item.file,
        badge: 'ANIMASI GIF',
        thumbLabel: `GIF ${idx + 1}`,
        caption: 'Gerak-gerak gemes! Klik "Video IG" biar tajam saat upload ke IG Story.',
        previewUrl: item.url,
        url: item.url,
        downloadUrl: withImageKitDirectDownload(item.url, session.allowedHostnames),
        iosDownloadUrl: withImageKitDirectDownload(item.url, session.allowedHostnames),
        shareUrl: item.url,
        alias_name: aliasName,
        ios_alias_name: aliasName,
        accent: '#f472b6',
      });
    });

    session.urlsRaw.forEach((item, idx) => {
      const ext = item.ext || 'jpg';
      const aliasName = `${filePrefix}-RAW-${idx + 1}-${nowTs}.${ext}`;
      mediaItems.push({
        id: `raw_${idx}`,
        cat: 'raw',
        type: 'image',
        ext,
        mimeType: resolveMimeType('image', ext),
        iosMimeType: 'image/jpeg',
        filename: item.file,
        badge: `MENTAHAN ${idx + 1}`,
        thumbLabel: `Pose ${idx + 1}`,
        caption: 'Foto Full HD asli tanpa bingkai buat diedit suka-suka.',
        previewUrl: withImageKitPreview(item.url, true, session.allowedHostnames),
        url: item.url,
        downloadUrl: withImageKitDirectDownload(item.url, session.allowedHostnames),
        iosDownloadUrl: withImageKitIosSafe(item.url, true, true, session.allowedHostnames),
        shareUrl: withImageKitIosSafe(item.url, true, false, session.allowedHostnames),
        alias_name: aliasName,
        ios_alias_name: replaceExt(aliasName, 'jpg'),
        accent: dlTheme.accent_secondary || '#38bdf8',
      });
    });

    const availableCats = [];
    if (session.urlsFrame.length > 0) availableCats.push({ key: 'frame', label: 'FRAME', count: session.urlsFrame.length, icon: 'ri-image-2-fill', color: dlTheme.accent_primary || '#facc15' });
    if (session.urlsLive.length > 0) availableCats.push({ key: 'live', label: 'LIVE', count: session.urlsLive.length, icon: 'ri-movie-2-fill', color: '#c084fc' });
    if (session.urlsGif.length > 0) availableCats.push({ key: 'gif', label: 'GIF', count: session.urlsGif.length, icon: 'ri-sparkling-fill', color: '#f472b6' });
    if (session.urlsRaw.length > 0) availableCats.push({ key: 'raw', label: 'POSE HD', count: session.urlsRaw.length, icon: 'ri-camera-3-fill', color: dlTheme.accent_secondary || '#38bdf8' });

    let liveArUrl = '';
    if (dlTheme.show_live_ar_banner !== false && session.urlsFrame.length > 0 && session.urlsLive.length > 0) {
      const qs = new URLSearchParams();
      if (session.oid) qs.set('oid', session.oid);
      if (session.filesEncoded) qs.set('f', session.filesEncoded);
      else if (session.filenames.length > 0) {
        qs.set('f', Buffer.from(session.filenames.join(','), 'utf8').toString('base64'));
      }
      liveArUrl = `/live-ar?${qs.toString()}`;
    }

    return res.render('client/download', {
      profileImg:
        dlTheme.avatar_url ||
        process.env.PROFILE_IMG_URL ||
        'https://photobinc.erafmunj.com/wp-content/uploads/2026/09/Insta_Saver_@photobinc_dp_HD-1.jpg',
      oid: session.oid,
      isAddon: session.isAddon,
      totalPosts,
      uploadStatus: session.uploadStatus,
      expectedMediaCount: session.expectedMediaCount,
      isUploadComplete: session.isUploadComplete,
      liveArUrl,
      mediaItems,
      availableCats,
      eventMeta: {
        is_event: Boolean(eventThemeInfo.is_event),
        event_name: eventThemeInfo.event_name || '',
        event_slug: eventThemeInfo.event_slug || '',
      },
      dlTheme,
      dlTokens,
    });
  } catch (err) {
    return res.status(500).send(`Terjadi kesalahan memuat galeri: ${err.message}`);
  }
};

exports.renderLiveArPage = async (req, res) => {
  try {
    const session = await resolveSessionMedia(req);
    const frameUrls = session.urlsFrame.map((x) => `/api/ar-target?url=${encodeURIComponent(x.url)}`);
    const liveUrls = session.urlsLive.map((x) => x.url);

    return res.render('client/live-ar', {
      frameUrls,
      liveUrls,
      previewFrameUrl: frameUrls[0] || '',
      isNewspaperHint: session.isNewspaperHint,
    });
  } catch (err) {
    return res.status(500).send(`Terjadi kesalahan memuat Live AR: ${err.message}`);
  }
};

// DIRECT INSTANT REDIRECT KE CDN IMAGEKIT (0 BUFFER VERCEL, 0 TIMEOUT, BROWSER YANG MENANGGUNG UNDUHAN)
exports.proxyDownload = async (req, res) => {
  try {
    const rawUrl = String(req.query.url || '').trim();
    const isIosPhoto = req.query.ios === '1' && req.query.type === 'image';

    if (!rawUrl || !(await isAllowedMediaUrl(rawUrl))) {
      return res.status(400).send('URL media tidak valid.');
    }

    const { hostnames: allowedHostnames } = await getAllowedImageKitMeta();
    const targetUrl = isIosPhoto
      ? withImageKitIosSafe(rawUrl, true, true, allowedHostnames)
      : withImageKitDirectDownload(rawUrl, allowedHostnames);

    res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate');
    return res.redirect(302, targetUrl);
  } catch (err) {
    return res.status(500).send('Gagal mengarahkan unduhan: ' + err.message);
  }
};

// SAME-ORIGIN PROXY GAMBAR TARGET WEBAR & THUMBNAIL OPERATOR (100% BEBAS CORS & MULTI-ACCOUNT IMAGEKIT)
exports.proxyArTarget = async (req, res) => {
  try {
    const rawUrl = String(req.query.url || '').trim();
    const maxW = Math.min(1200, Math.max(300, parseInt(req.query.w || '900', 10) || 900));

    if (!rawUrl || !(await isAllowedMediaUrl(rawUrl))) {
      return res.status(400).send('URL gambar tidak valid.');
    }

    const { hostnames: allowedHostnames } = await getAllowedImageKitMeta();

    let fetchUrl = rawUrl;
    try {
      const u = new URL(rawUrl);
      if (isImageKitHost(u.hostname, allowedHostnames)) {
        u.searchParams.set('tr', `w-${maxW},q-90,f-jpg,pr-false`);
        u.searchParams.delete('ik-attachment');
        fetchUrl = u.toString();
      }
    } catch (_) {}

    let imgRes = await fetch(fetchUrl);
    if (!imgRes.ok) {
      imgRes = await fetch(withImageKitOriginal(rawUrl, allowedHostnames));
    }
    if (!imgRes.ok) {
      return res.status(imgRes.status).send('Gagal mengambil gambar dari storage.');
    }

    const buf = Buffer.from(await imgRes.arrayBuffer());
    res.setHeader('Content-Type', imgRes.headers.get('content-type') || 'image/jpeg');
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.setHeader('Cache-Control', 'public, max-age=3600');
    return res.send(buf);
  } catch (err) {
    return res.status(500).send('Proxy gambar gagal: ' + err.message);
  }
};