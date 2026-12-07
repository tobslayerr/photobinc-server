const EventProfile = require('../models/EventProfile');
const Setting = require('../models/Setting');
const Frame = require('../models/Frame');
const Transaction = require('../models/Transaction');
const {
  THEME_PRESETS,
  getDefaultHomeScreen,
  getDefaultTabletTheme,
  getDefaultDownloadTheme,
} = require('../services/eventService');

function toInt(val, fallback = 0) {
  const n = parseInt(val, 10);
  return Number.isFinite(n) ? n : fallback;
}

function toFloat(val, fallback = 0) {
  const n = parseFloat(String(val ?? '').replace(',', '.'));
  return Number.isFinite(n) ? n : fallback;
}

function toBool(val) {
  return val === true || val === 'true' || val === '1' || val === 'on' || val === 'yes';
}

function sanitizeHex(val, fallback) {
  const raw = String(val || '').trim();
  if (/^#[0-9a-fA-F]{6}$/.test(raw)) return raw;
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

function buildEmptyDraft(setting) {
  return {
    _id: '',
    name: '',
    slug: '',
    client_name: '',
    event_date: '',
    notes: '',
    is_active: false,
    operational: {
      free_mode: false,
      allowed_packages: 'both',
      sync_auto_print_mode: true,
      use_custom_prices: false,
      price_strip: toInt(setting?.price_strip, 15000),
      price_strip_promo: toInt(setting?.price_strip_promo, 12000),
      price_news: toInt(setting?.price_news, 20000),
      addon_strip_price: toInt(setting?.price_strip, 15000),
      addon_news_price: toInt(setting?.price_news, 20000),
      max_print_qty: 10,
      custom_qris_url: '',
      allow_vouchers: true,
      allow_addon_reprint: true,
    },
    frames_config: {
      mode: 'all',
      selected_frame_ids: [],
    },
    home_screen: getDefaultHomeScreen(),
    tablet_theme: getDefaultTabletTheme(),
    download_theme: getDefaultDownloadTheme(),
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

    const enrichedEvents = events.map((ev) => ({
      ...ev,
      stats: statsMap[String(ev._id)] || { sessions: 0, revenue: 0 },
    }));

    const activeEvent = enrichedEvents.find((ev) => ev.is_active) || null;

    const editId = String(req.query.edit || '').trim();
    const editingEvent = editId
      ? enrichedEvents.find((ev) => String(ev._id) === editId) || null
      : null;

    const baseDraft = buildEmptyDraft(setting);
    const formEvent = editingEvent
      ? {
          ...baseDraft,
          ...editingEvent,
          operational: { ...baseDraft.operational, ...(editingEvent.operational || {}) },
          frames_config: { ...baseDraft.frames_config, ...(editingEvent.frames_config || {}) },
          home_screen: { ...baseDraft.home_screen, ...(editingEvent.home_screen || {}) },
          tablet_theme: { ...baseDraft.tablet_theme, ...(editingEvent.tablet_theme || {}) },
          download_theme: { ...baseDraft.download_theme, ...(editingEvent.download_theme || {}) },
        }
      : baseDraft;

    const stripFrames = allFrames.filter((f) => f.type === 'strip');
    const newsFrames = allFrames.filter((f) => f.type === 'news');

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
      themePresets: THEME_PRESETS,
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

    const allowedPackages = ['strip', 'news', 'both'].includes(b.allowed_packages)
      ? b.allowed_packages
      : 'both';
    const framesMode = b.frames_mode === 'selected' ? 'selected' : 'all';

    if (framesMode === 'selected' && selectedFrameIds.length === 0) {
      return res.redirect(
        `/admin/events${eventId ? '?edit=' + encodeURIComponent(eventId) + '&' : '?'}err=` +
          encodeURIComponent('Pilih minimal 1 frame jika menggunakan mode "Frame Khusus Terpilih".')
      );
    }

    const uniqueSlug = await ensureUniqueSlug(b.slug || name, eventId || null);

    const defaultHome = getDefaultHomeScreen();
    const defaultTablet = getDefaultTabletTheme();
    const defaultDl = getDefaultDownloadTheme();

    const payload = {
      name,
      slug: uniqueSlug,
      client_name: String(b.client_name || '').trim(),
      event_date: String(b.event_date || '').trim(),
      notes: String(b.notes || '').trim(),

      operational: {
        free_mode: toBool(b.free_mode),
        allowed_packages: allowedPackages,
        sync_auto_print_mode: toBool(b.sync_auto_print_mode),
        use_custom_prices: toBool(b.use_custom_prices),
        price_strip: Math.max(0, toInt(b.price_strip, 15000)),
        price_strip_promo: Math.max(0, toInt(b.price_strip_promo, 12000)),
        price_news: Math.max(0, toInt(b.price_news, 20000)),
        addon_strip_price: Math.max(0, toInt(b.addon_strip_price, 15000)),
        addon_news_price: Math.max(0, toInt(b.addon_news_price, 20000)),
        max_print_qty: Math.min(10, Math.max(1, toInt(b.max_print_qty, 10))),
        custom_qris_url: String(b.custom_qris_url || '').trim(),
        allow_vouchers: toBool(b.allow_vouchers),
        allow_addon_reprint: toBool(b.allow_addon_reprint),
      },

      frames_config: {
        mode: framesMode,
        selected_frame_ids: selectedFrameIds,
      },

      home_screen: {
        layout_preset: ['classic', 'centered_hero', 'minimal_poster'].includes(b.home_layout_preset)
          ? b.home_layout_preset
          : 'classic',
        logo_url: String(b.home_logo_url || '').trim(),
        background_type: ['color', 'gradient', 'image'].includes(b.home_bg_type)
          ? b.home_bg_type
          : 'color',
        background_image_url: String(b.home_bg_image_url || '').trim(),
        background_overlay_opacity: Math.min(0.9, Math.max(0, toFloat(b.home_bg_overlay, 0.35))),
        badge_text: String(b.home_badge_text || '').trim() || defaultHome.badge_text,
        title_text: String(b.home_title_text || '').trim() || defaultHome.title_text,
        subtitle_text: String(b.home_subtitle_text || '').trim() || defaultHome.subtitle_text,
        cta_button_text: String(b.home_cta_text || '').trim() || defaultHome.cta_button_text,
        footer_text: String(b.home_footer_text || '').trim(),
        show_event_badge: toBool(b.home_show_event_badge),
      },

      tablet_theme: {
        preset_key: ['photobinc_default', 'wedding_cream', 'minimal_mono', 'festival_neon', 'retro_y2k', 'custom'].includes(b.tablet_preset_key)
          ? b.tablet_preset_key
          : 'custom',
        font_preset: ['playful', 'elegant', 'minimal', 'festival', 'retro'].includes(b.tablet_font_preset)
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
        setting.auto_print_mode = savedDoc.operational.allowed_packages || 'both';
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
      setting.auto_print_mode = target.operational.allowed_packages || 'both';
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