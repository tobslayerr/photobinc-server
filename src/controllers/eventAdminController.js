const EventProfile = require('../models/EventProfile');
const Setting = require('../models/Setting');
const Frame = require('../models/Frame');
const Transaction = require('../models/Transaction');
const {
  AVAILABLE_APP_FONTS,
  THEME_PRESETS,
  resolveVoucherScannerSource,
  buildDefaultCanvasElements,
  getDefaultHomeScreen,
  getDefaultTabletTheme,
  getDefaultDownloadTheme,
  getDefaultEvoucherTheme,
  resolveEventAccessMode,
} = require('../services/eventService');

const VALID_CANVAS_TYPES = new Set([
  'badge',
  'logo',
  'title',
  'subtitle',
  'cta_button',
  'mirror_button',
  'footer',
  'custom_text',
  'custom_image',
]);

const VALID_FONTS = new Set(AVAILABLE_APP_FONTS.map((f) => f.value));

function toInt(val, fallback = 0) {
  const n = parseInt(val, 10);
  return Number.isFinite(n) ? n : fallback;
}

function toFloat(val, fallback = 0) {
  const n = parseFloat(String(val ?? '').replace(',', '.'));
  return Number.isFinite(n) ? n : fallback;
}

function clamp(val, min, max, fallback) {
  const n = toFloat(val, fallback);
  return Math.round(Math.min(max, Math.max(min, n)) * 100) / 100;
}

function toBool(val) {
  return val === true || val === 'true' || val === '1' || val === 'on' || val === 'yes';
}

function resolveSyncedAutoPrintMode(op = {}) {
  const pkg = String(op.allowed_packages || 'both').toLowerCase();
  const hasBrushSnap = Boolean(op.brush_snap_enabled || pkg === 'brush_snap');
  if (pkg === 'brush_snap') return 'strip';
  if (pkg === 'news' && hasBrushSnap) return 'both';
  if (pkg === 'strip' || pkg === 'news' || pkg === 'both') return pkg;
  return 'both';
}

function sanitizeHex(val, fallback) {
  const raw = String(val || '').trim();
  if (/^#[0-9a-fA-F]{6}$/.test(raw)) return raw;
  return fallback;
}

function sanitizeColorOrTransparent(val, fallback = 'transparent') {
  const raw = String(val || '').trim();
  if (!raw || raw.toLowerCase() === 'transparent') return 'transparent';
  if (/^#[0-9a-fA-F]{6}$/.test(raw) || /^#[0-9a-fA-F]{8}$/.test(raw)) return raw;
  if (/^rgba?\(\s*\d{1,3}\s*,\s*\d{1,3}\s*,\s*\d{1,3}(\s*,\s*(0|1|0?\.\d+))?\s*\)$/i.test(raw)) {
    return raw;
  }
  return fallback;
}

function slugify(str) {
  const base = String(str || '')
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
  return base || `event-${Date.now()}`;
}

async function ensureUniqueSlug(desiredSlug, excludeId = null) {
  let candidate = slugify(desiredSlug);
  let suffix = 2;
  while (true) {
    const query = { slug: candidate };
    if (excludeId) query._id = { $ne: excludeId };
    const exists = await EventProfile.findOne(query).select('_id').lean();
    if (!exists) return candidate;
    candidate = `${slugify(desiredSlug)}-${suffix++}`;
  }
}

function sanitizeCanvasElements(rawJsonString) {
  if (!rawJsonString) return [];
  let parsed;
  try {
    parsed = typeof rawJsonString === 'string' ? JSON.parse(rawJsonString) : rawJsonString;
  } catch (_) {
    return [];
  }
  if (!Array.isArray(parsed)) return [];

  const seenIds = new Set();
  const out = [];

  for (let i = 0; i < Math.min(parsed.length, 30); i++) {
    const item = parsed[i];
    if (!item || typeof item !== 'object') continue;
    const type = VALID_CANVAS_TYPES.has(item.type) ? item.type : 'custom_text';
    let id = String(item.id || `el_${type}_${i}`).replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 40);
    if (!id || seenIds.has(id)) id = `el_${type}_${i}_${Date.now().toString(36).slice(-3)}`;
    seenIds.add(id);

    const fontFamily = VALID_FONTS.has(item.font_family)
      ? item.font_family
      : 'Outfit-VariableFont_wght';
    const textAlign = ['left', 'center', 'right'].includes(item.text_align)
      ? item.text_align
      : 'center';

    out.push({
      id,
      type,
      visible: item.visible !== false,
      x: clamp(item.x, -20, 100, 10),
      y: clamp(item.y, -20, 100, 10),
      w: clamp(item.w, 4, 100, 40),
      h: clamp(item.h, 3, 100, 12),
      rotation: clamp(item.rotation, -45, 45, 0),
      zIndex: Math.round(clamp(item.zIndex, 1, 99, i + 10)),
      text: String(item.text ?? '').slice(0, 240),
      image_url: String(item.image_url ?? '').trim().slice(0, 600),
      font_family: fontFamily,
      font_size: Math.round(clamp(item.font_size, 10, 140, 28)),
      color: sanitizeColorOrTransparent(item.color, '#FFFFFF'),
      bg_color: sanitizeColorOrTransparent(item.bg_color, 'transparent'),
      border_color: sanitizeColorOrTransparent(item.border_color, 'transparent'),
      border_width: Math.round(clamp(item.border_width, 0, 12, 0)),
      border_radius: Math.round(clamp(item.border_radius, 0, 99, 16)),
      text_align: textAlign,
      opacity: clamp(item.opacity, 0.05, 1, 1),
    });
  }

  return out;
}

function buildEmptyDraft(setting) {
  const defaultHome = getDefaultHomeScreen();
  const defaultTablet = getDefaultTabletTheme();
  return {
    _id: '',
    name: '',
    slug: '',
    client_name: '',
    event_date: '',
    notes: '',
    is_active: false,
    operational: {
      access_mode: 'paid',
      free_mode: false,
      voucher_only_mode: false,
      allowed_packages: 'both',
      sync_auto_print_mode: true,
      use_custom_prices: false,
      price_strip: toInt(setting?.price_strip, 15000),
      price_strip_promo: toInt(setting?.price_strip_promo, 12000),
      price_news: toInt(setting?.price_news, 20000),
      addon_strip_price: toInt(setting?.price_strip, 15000),
      addon_news_price: toInt(setting?.price_news, 20000),
      brush_snap_enabled: false,
      brush_snap_free: false,
      price_brush_snap: toInt(setting?.price_brush_snap, 25000),
      addon_brush_snap_price: toInt(setting?.price_brush_snap, 25000),
      brush_snap_draw_timer_sec: Math.min(
        600,
        Math.max(0, toInt(setting?.brush_snap_draw_timer_sec, 90))
      ),
      max_print_qty: 10,
      custom_qris_url: '',
      allow_vouchers: true,
      allow_multi_voucher: true,
      voucher_scanner_source: resolveVoucherScannerSource(setting?.voucher_scanner_source, 'off'),
      allow_addon_reprint: true,
    },
    frames_config: {
      mode: 'all',
      selected_frame_ids: [],
    },
    home_screen: {
      ...defaultHome,
      canvas_elements: buildDefaultCanvasElements(defaultHome, defaultTablet),
    },
    tablet_theme: defaultTablet,
    download_theme: getDefaultDownloadTheme(),
    evoucher_theme: getDefaultEvoucherTheme(),
  };
}

// GET /admin/events
exports.getEventsPage = async (req, res) => {
  try {
    const [setting, events, allFrames, trxCounts] = await Promise.all([
      Setting.getGlobal(),
      EventProfile.find({}).sort({ is_active: -1, updatedAt: -1 }).lean(),
      Frame.find({ url: { $ne: '' } }).sort({ order: 1, original_id: 1 }).lean(),
      Transaction.aggregate([
        { $match: { status: 'lunas', event_id: { $ne: null } } },
        {
          $group: {
            _id: '$event_id',
            sessions: { $sum: 1 },
            revenue: { $sum: '$amount' },
          },
        },
      ]),
    ]);

    const statsMap = {};
    trxCounts.forEach((row) => {
      statsMap[String(row._id)] = {
        sessions: row.sessions || 0,
        revenue: row.revenue || 0,
      };
    });

    const globalScanner = resolveVoucherScannerSource(setting?.voucher_scanner_source, 'off');
    const regBrushSnapPrice = Math.max(0, toInt(setting?.price_brush_snap, 25000));
    const regBrushSnapTimer = Math.min(
      600,
      Math.max(0, toInt(setting?.brush_snap_draw_timer_sec, 90))
    );

    const enrichedEvents = events.map((ev) => {
      const op = ev.operational || {};
      const accessMode = resolveEventAccessMode(op);
      const isFree = accessMode === 'free';
      const isVoucherOnly = accessMode === 'voucher_only';
      const brushPrice = Math.max(0, toInt(op.price_brush_snap, regBrushSnapPrice));

      return {
        ...ev,
        operational: {
          ...op,
          access_mode: accessMode,
          free_mode: isFree,
          voucher_only_mode: isVoucherOnly,
          brush_snap_enabled: Boolean(op.brush_snap_enabled || op.allowed_packages === 'brush_snap'),
          brush_snap_free: isFree ? true : Boolean(op.brush_snap_free),
          price_brush_snap: brushPrice,
          addon_brush_snap_price: Math.max(0, toInt(op.addon_brush_snap_price, brushPrice)),
          brush_snap_draw_timer_sec: Math.min(
            600,
            Math.max(0, toInt(op.brush_snap_draw_timer_sec, regBrushSnapTimer))
          ),
          allow_multi_voucher: op.allow_multi_voucher !== false,
          voucher_scanner_source: resolveVoucherScannerSource(
            op.voucher_scanner_source,
            globalScanner
          ),
          allow_addon_reprint: isFree || isVoucherOnly ? false : op.allow_addon_reprint !== false,
        },
        stats: statsMap[String(ev._id)] || { sessions: 0, revenue: 0 },
      };
    });

    const activeEvent = enrichedEvents.find((ev) => ev.is_active) || null;
    const editId = String(req.query.edit || '').trim();
    const editingEvent = editId
      ? enrichedEvents.find((ev) => String(ev._id) === editId) || null
      : null;

    const baseDraft = buildEmptyDraft(setting);
    let formEvent = baseDraft;

    if (editingEvent) {
      const mergedTheme = { ...baseDraft.tablet_theme, ...(editingEvent.tablet_theme || {}) };
      const mergedHome = { ...baseDraft.home_screen, ...(editingEvent.home_screen || {}) };
      if (!Array.isArray(mergedHome.canvas_elements) || mergedHome.canvas_elements.length === 0) {
        mergedHome.canvas_elements = buildDefaultCanvasElements(mergedHome, mergedTheme);
      }

      const op = editingEvent.operational || {};
      const accessMode = resolveEventAccessMode(op);
      const isFree = accessMode === 'free';
      const isVoucherOnly = accessMode === 'voucher_only';
      const brushPrice = Math.max(0, toInt(op.price_brush_snap, regBrushSnapPrice));

      formEvent = {
        ...baseDraft,
        ...editingEvent,
        operational: {
          ...baseDraft.operational,
          ...op,
          access_mode: accessMode,
          free_mode: isFree,
          voucher_only_mode: isVoucherOnly,
          brush_snap_enabled: Boolean(op.brush_snap_enabled || op.allowed_packages === 'brush_snap'),
          brush_snap_free: isFree ? true : Boolean(op.brush_snap_free),
          price_brush_snap: brushPrice,
          addon_brush_snap_price: Math.max(0, toInt(op.addon_brush_snap_price, brushPrice)),
          brush_snap_draw_timer_sec: Math.min(
            600,
            Math.max(0, toInt(op.brush_snap_draw_timer_sec, regBrushSnapTimer))
          ),
          allow_multi_voucher: op.allow_multi_voucher !== false,
          voucher_scanner_source: resolveVoucherScannerSource(
            op.voucher_scanner_source,
            globalScanner
          ),
          allow_addon_reprint: isFree || isVoucherOnly ? false : op.allow_addon_reprint !== false,
        },
        frames_config: { ...baseDraft.frames_config, ...(editingEvent.frames_config || {}) },
        home_screen: mergedHome,
        tablet_theme: mergedTheme,
        download_theme: { ...baseDraft.download_theme, ...(editingEvent.download_theme || {}) },
        evoucher_theme: { ...baseDraft.evoucher_theme, ...(editingEvent.evoucher_theme || {}) },
      };
    }

    const stripFrames = allFrames.filter((f) => f.type === 'strip');
    const newsFrames = allFrames.filter((f) => f.type === 'news');
    const activeStripCount = stripFrames.filter((f) => f.active).length;
    const activeNewsCount = newsFrames.filter((f) => f.active).length;

    return res.render('admin/events', {
      pageTitle: 'Event Mode CMS',
      activeMenu: 'events',
      setting,
      events: enrichedEvents,
      activeEvent,
      formEvent,
      isEditing: Boolean(editingEvent),
      stripFrames,
      newsFrames,
      activeStripCount,
      activeNewsCount,
      themePresets: THEME_PRESETS,
      availableFonts: AVAILABLE_APP_FONTS,
      flashMsg: req.query.msg || '',
      flashErr: req.query.err || '',
    });
  } catch (err) {
    return res.status(500).send(`Gagal memuat halaman Event Mode CMS: ${err.message}`);
  }
};

// POST /admin/events/save
exports.saveEventProfile = async (req, res) => {
  try {
    const b = req.body;
    const eventId = String(b.event_id || '').trim();
    const name = String(b.name || '').trim();

    if (!name) {
      return res.redirect('/admin/events?err=' + encodeURIComponent('Nama Event wajib diisi.'));
    }

    const rawSelectedFrames = b.selected_frame_ids;
    const selectedFrameIds = (
      Array.isArray(rawSelectedFrames)
        ? rawSelectedFrames
        : rawSelectedFrames
          ? [rawSelectedFrames]
          : []
    )
      .map((s) => String(s || '').trim())
      .filter(Boolean);

    const allowedPackages = ['strip', 'news', 'both', 'brush_snap'].includes(b.allowed_packages)
      ? b.allowed_packages
      : 'both';
    const framesMode = b.frames_mode === 'selected' ? 'selected' : 'all';

    if (framesMode === 'selected' && allowedPackages !== 'brush_snap' && selectedFrameIds.length === 0) {
      return res.redirect(
        `/admin/events${eventId ? '?edit=' + encodeURIComponent(eventId) + '&' : '?'}err=` +
          encodeURIComponent('Pilih minimal 1 frame jika menggunakan mode "Frame Khusus Terpilih".')
      );
    }

    const rawAccessMode = String(b.access_mode || '').trim().toLowerCase();
    const accessMode = ['paid', 'free', 'voucher_only'].includes(rawAccessMode)
      ? rawAccessMode
      : toBool(b.free_mode)
        ? 'free'
        : 'paid';
    const isFreeMode = accessMode === 'free';
    const isVoucherOnlyMode = accessMode === 'voucher_only';
    const allowVouchers = isVoucherOnlyMode ? true : isFreeMode ? false : toBool(b.allow_vouchers);
    const allowMultiVoucher = allowVouchers ? toBool(b.allow_multi_voucher) : false;
    const voucherScannerSource = resolveVoucherScannerSource(b.voucher_scanner_source, 'off');
    // Event Gratis & Wajib E-Voucher: sembunyikan Add-on di halaman Result (input cetak penuh di awal)
    const allowAddonReprint =
      isFreeMode || isVoucherOnlyMode ? false : toBool(b.allow_addon_reprint);

    // Pengaturan Brush & Snap khusus Event
    const brushSnapEnabled = allowedPackages === 'brush_snap' ? true : toBool(b.brush_snap_enabled);
    const brushSnapFree = isFreeMode ? true : toBool(b.brush_snap_free);
    const priceBrushSnap = Math.max(0, toInt(b.price_brush_snap, 25000));
    const addonBrushSnapPrice = Math.max(0, toInt(b.addon_brush_snap_price, priceBrushSnap));
    const brushSnapDrawTimerSec = Math.min(600, Math.max(0, toInt(b.brush_snap_draw_timer_sec, 90)));

    const uniqueSlug = await ensureUniqueSlug(b.slug || name, eventId || null);

    const defaultHome = getDefaultHomeScreen();
    const defaultTablet = getDefaultTabletTheme();
    const defaultDl = getDefaultDownloadTheme();

    const layoutPreset = ['classic', 'centered_hero', 'minimal_poster', 'custom_canvas'].includes(
      b.home_layout_preset
    )
      ? b.home_layout_preset
      : 'classic';

    const bgType = ['color', 'gradient', 'image', 'video', 'gif', 'live_camera'].includes(
      b.home_bg_type
    )
      ? b.home_bg_type
      : 'color';

    const sanitizedCanvasElements = sanitizeCanvasElements(b.home_canvas_elements_json);

    const payload = {
      name,
      slug: uniqueSlug,
      client_name: String(b.client_name || '').trim(),
      event_date: String(b.event_date || '').trim(),
      notes: String(b.notes || '').trim(),

      operational: {
        access_mode: accessMode,
        free_mode: isFreeMode,
        voucher_only_mode: isVoucherOnlyMode,
        allowed_packages: allowedPackages,
        sync_auto_print_mode: toBool(b.sync_auto_print_mode),
        use_custom_prices: toBool(b.use_custom_prices),
        price_strip: Math.max(0, toInt(b.price_strip, 15000)),
        price_strip_promo: Math.max(0, toInt(b.price_strip_promo, 12000)),
        price_news: Math.max(0, toInt(b.price_news, 20000)),
        addon_strip_price: Math.max(0, toInt(b.addon_strip_price, 15000)),
        addon_news_price: Math.max(0, toInt(b.addon_news_price, 20000)),
        brush_snap_enabled: brushSnapEnabled,
        brush_snap_free: brushSnapFree,
        price_brush_snap: priceBrushSnap,
        addon_brush_snap_price: addonBrushSnapPrice,
        brush_snap_draw_timer_sec: brushSnapDrawTimerSec,
        max_print_qty: Math.min(50, Math.max(1, toInt(b.max_print_qty, 10))),
        custom_qris_url: String(b.custom_qris_url || '').trim(),
        allow_vouchers: allowVouchers,
        allow_multi_voucher: allowMultiVoucher,
        voucher_scanner_source: voucherScannerSource,
        allow_addon_reprint: allowAddonReprint,
      },

      frames_config: {
        mode: framesMode,
        selected_frame_ids: selectedFrameIds,
      },

      home_screen: {
        layout_preset: layoutPreset,
        logo_url: String(b.home_logo_url || '').trim(),
        background_type: bgType,
        background_image_url: String(b.home_bg_image_url || '').trim(),
        background_video_url: String(b.home_bg_video_url || '').trim(),
        live_camera_mirrored: toBool(b.home_live_camera_mirrored),
        background_overlay_opacity: Math.min(0.9, Math.max(0, toFloat(b.home_bg_overlay, 0.35))),
        badge_text: String(b.home_badge_text || '').trim() || defaultHome.badge_text,
        title_text: String(b.home_title_text || '').trim() || defaultHome.title_text,
        subtitle_text: String(b.home_subtitle_text || '').trim() || defaultHome.subtitle_text,
        cta_button_text: String(b.home_cta_text || '').trim() || defaultHome.cta_button_text,
        mirror_button_text:
          String(b.home_mirror_btn_text || '').trim() || defaultHome.mirror_button_text,
        footer_text: String(b.home_footer_text || '').trim(),
        show_event_badge: toBool(b.home_show_event_badge),
        show_mirror_button: toBool(b.home_show_mirror_btn),
        canvas_elements: sanitizedCanvasElements,
      },

      tablet_theme: {
        preset_key: [
          'photobinc_default',
          'wedding_cream',
          'minimal_mono',
          'festival_neon',
          'retro_y2k',
          'custom',
        ].includes(b.tablet_preset_key)
          ? b.tablet_preset_key
          : 'custom',
        font_preset: ['playful', 'elegant', 'minimal', 'festival', 'retro'].includes(
          b.tablet_font_preset
        )
          ? b.tablet_font_preset
          : 'playful',
        bg_primary: sanitizeHex(b.tablet_bg_primary, defaultTablet.bg_primary),
        bg_secondary: sanitizeHex(b.tablet_bg_secondary, defaultTablet.bg_secondary),
        surface_card: sanitizeHex(b.tablet_surface_card, defaultTablet.surface_card),
        text_on_dark: sanitizeHex(b.tablet_text_on_dark, defaultTablet.text_on_dark),
        text_on_surface: sanitizeHex(b.tablet_text_on_surface, defaultTablet.text_on_surface),
        text_muted: sanitizeHex(b.tablet_text_muted, defaultTablet.text_muted),
        accent_primary: sanitizeHex(b.tablet_accent_primary, defaultTablet.accent_primary),
        accent_secondary: sanitizeHex(b.tablet_accent_secondary, defaultTablet.accent_secondary),
        accent_success: sanitizeHex(b.tablet_accent_success, defaultTablet.accent_success),
        border_color: sanitizeHex(b.tablet_border_color, defaultTablet.border_color),
        button_radius: Math.min(36, Math.max(4, toInt(b.tablet_button_radius, 24))),
        card_radius: Math.min(36, Math.max(4, toInt(b.tablet_card_radius, 28))),
        global_bg_image_url: String(b.tablet_global_bg_image_url || '').trim(),
      },

      download_theme: {
        brand_title: String(b.dl_brand_title || '').trim() || defaultDl.brand_title,
        brand_subtitle: String(b.dl_brand_subtitle || '').trim() || defaultDl.brand_subtitle,
        avatar_url: String(b.dl_avatar_url || '').trim(),
        instagram_handle: String(b.dl_instagram_handle || '').trim(),
        instagram_url: String(b.dl_instagram_url || '').trim(),
        hashtag_text: String(b.dl_hashtag_text || '').trim() || defaultDl.hashtag_text,
        footer_note: String(b.dl_footer_note || '').trim(),
        bg_base: sanitizeHex(b.dl_bg_base, defaultDl.bg_base),
        surface_color: sanitizeHex(b.dl_surface_color, defaultDl.surface_color),
        accent_primary: sanitizeHex(b.dl_accent_primary, defaultDl.accent_primary),
        accent_secondary: sanitizeHex(b.dl_accent_secondary, defaultDl.accent_secondary),
        cta_color: sanitizeHex(b.dl_cta_color, defaultDl.cta_color),
        text_main: sanitizeHex(b.dl_text_main, defaultDl.text_main),
        show_live_ar_banner: toBool(b.dl_show_live_ar_banner),
        show_instagram_btn: toBool(b.dl_show_instagram_btn),
        custom_welcome_text: String(b.dl_custom_welcome_text || '').trim(),
      },
    };

    let savedDoc;
    if (eventId) {
      savedDoc = await EventProfile.findByIdAndUpdate(
        eventId,
        { $set: payload },
        { new: true, runValidators: true }
      );
      if (!savedDoc) {
        return res.redirect('/admin/events?err=' + encodeURIComponent('Profil event tidak ditemukan.'));
      }
    } else {
      savedDoc = await EventProfile.create({ ...payload, is_active: false });
    }

    const activateNow = toBool(b.activate_now);
    if (activateNow || savedDoc.is_active) {
      await EventProfile.updateMany({ _id: { $ne: savedDoc._id } }, { $set: { is_active: false } });
      if (!savedDoc.is_active) {
        savedDoc.is_active = true;
        await savedDoc.save();
      }

      const setting = await Setting.getGlobal();
      setting.active_event_id = savedDoc._id;
      if (savedDoc.operational?.sync_auto_print_mode) {
        setting.auto_print_mode = resolveSyncedAutoPrintMode(savedDoc.operational);
      }
      await setting.save();
    }

    const msg = activateNow
      ? `Event "${savedDoc.name}" berhasil disimpan & LANGSUNG DIAKTIFKAN!`
      : `Profil Event "${savedDoc.name}" berhasil disimpan!`;

    return res.redirect(`/admin/events?edit=${savedDoc._id}&msg=${encodeURIComponent(msg)}`);
  } catch (err) {
    return res.redirect('/admin/events?err=' + encodeURIComponent(`Gagal menyimpan event: ${err.message}`));
  }
};

// POST /admin/events/:id/activate
exports.activateEventProfile = async (req, res) => {
  try {
    const id = String(req.params.id || '').trim();
    const target = await EventProfile.findById(id);
    if (!target) {
      return res.redirect('/admin/events?err=' + encodeURIComponent('Event tidak ditemukan.'));
    }

    await EventProfile.updateMany({ _id: { $ne: target._id } }, { $set: { is_active: false } });
    target.is_active = true;
    await target.save();

    const setting = await Setting.getGlobal();
    setting.active_event_id = target._id;
    let printSyncNote = '';
    if (target.operational?.sync_auto_print_mode) {
      setting.auto_print_mode = resolveSyncedAutoPrintMode(target.operational);
      printSyncNote = ` (Mode Auto-Print Epson otomatis diset ke: ${setting.auto_print_mode.toUpperCase()})`;
    }
    await setting.save();

    return res.redirect(
      '/admin/events?msg=' +
        encodeURIComponent(`EVENT AKTIF: "${target.name}" sekarang berjalan di Tablet & Galeri!${printSyncNote}`)
    );
  } catch (err) {
    return res.redirect('/admin/events?err=' + encodeURIComponent(err.message));
  }
};

// POST /admin/events/deactivate
exports.deactivateAllEvents = async (req, res) => {
  try {
    await EventProfile.updateMany({}, { $set: { is_active: false } });
    const setting = await Setting.getGlobal();
    setting.active_event_id = null;
    await setting.save();

    return res.redirect(
      '/admin/events?msg=' +
        encodeURIComponent('Event Mode dinonaktifkan. Sistem kembali ke Mode Reguler Photobinc (Global).')
    );
  } catch (err) {
    return res.redirect('/admin/events?err=' + encodeURIComponent(err.message));
  }
};

// POST /admin/events/:id/duplicate
exports.duplicateEventProfile = async (req, res) => {
  try {
    const id = String(req.params.id || '').trim();
    const source = await EventProfile.findById(id).lean();
    if (!source) {
      return res.redirect('/admin/events?err=' + encodeURIComponent('Event sumber tidak ditemukan.'));
    }

    delete source._id;
    delete source.createdAt;
    delete source.updatedAt;
    delete source.__v;

    const newName = `${source.name} (Salinan)`;
    const newSlug = await ensureUniqueSlug(`${source.slug}-copy`);

    const cloned = await EventProfile.create({
      ...source,
      name: newName,
      slug: newSlug,
      is_active: false,
    });

    return res.redirect(
      `/admin/events?edit=${cloned._id}&msg=${encodeURIComponent(`Event berhasil diduplikasi menjadi "${newName}".`)}`
    );
  } catch (err) {
    return res.redirect('/admin/events?err=' + encodeURIComponent(err.message));
  }
};

// DELETE /admin/events/:id
exports.deleteEventProfile = async (req, res) => {
  try {
    const id = String(req.params.id || '').trim();
    const doc = await EventProfile.findByIdAndDelete(id);
    if (!doc) {
      return res.status(404).json({ success: false, message: 'Event tidak ditemukan.' });
    }

    const setting = await Setting.getGlobal();
    if (setting.active_event_id && String(setting.active_event_id) === String(doc._id)) {
      setting.active_event_id = null;
      await setting.save();
    }

    return res.json({ success: true });
  } catch (err) {
    return res.status(500).json({ success: false, message: err.message });
  }
};