const EventProfile = require('../models/EventProfile');

// Daftar font yang tertanam di APK React Native (android/app/src/main/assets/fonts/)
const AVAILABLE_APP_FONTS = [
  { value: 'PermanentMarker-Regular', label: 'Permanent Marker (Display)', css: "'Permanent Marker', cursive" },
  { value: 'Outfit-VariableFont_wght', label: 'Outfit (Modern Sans)', css: "'Outfit', sans-serif" },
  { value: 'PlusJakartaSans-VariableFont_wght', label: 'Plus Jakarta Sans (Clean)', css: "'Plus Jakarta Sans', sans-serif" },
  { value: 'Kalam-Bold', label: 'Kalam Bold (Handwriting)', css: "'Kalam', cursive" },
  { value: 'Kalam-Regular', label: 'Kalam Regular (Handwriting)', css: "'Kalam', cursive" },
  { value: 'serif', label: 'Classic Serif (Wedding)', css: "Georgia, 'Times New Roman', serif" },
  { value: 'monospace', label: 'Monospace (Retro Y2K)', css: "'Space Mono', monospace" },
];

const VALID_VOUCHER_SCANNER_SOURCES = new Set(['off', 'tablet_front', 'tablet_back', 'dslr']);
const VALID_PAYMENT_MODES = new Set(['manual_qris_cash', 'midtrans_qris', 'midtrans_qris_cash']);
const VALID_ALLOWED_PACKAGES = new Set(['strip', 'news', 'both', 'brush_snap']);

const THEME_PRESETS = {
  photobinc_default: {
    label: 'Photobinc Default (Studio Gelap)',
    font_preset: 'playful',
    tablet_theme: {
      bg_primary: '#0B1020',
      bg_secondary: '#131B2E',
      surface_card: '#FFFDF9',
      text_on_dark: '#F8FAFC',
      text_on_surface: '#0F172A',
      text_muted: '#64748B',
      accent_primary: '#6366F1',
      accent_secondary: '#FF4D6D',
      accent_success: '#10B981',
      border_color: '#CBD5E1',
      button_radius: 24,
      card_radius: 28,
    },
    download_theme: {
      bg_base: '#090d16',
      surface_color: '#111827',
      accent_primary: '#ff99c8',
      accent_secondary: '#90dbf4',
      cta_color: '#22c55e',
      text_main: '#f8fafc',
    },
  },
  wedding_cream: {
    label: 'Wedding Cream & Gold',
    font_preset: 'elegant',
    tablet_theme: {
      bg_primary: '#2B2118',
      bg_secondary: '#3D2F22',
      surface_card: '#FBF7F0',
      text_on_dark: '#FAF6F0',
      text_on_surface: '#2B2118',
      text_muted: '#7C6A58',
      accent_primary: '#B08968',
      accent_secondary: '#D4A373',
      accent_success: '#6B8E6E',
      border_color: '#E6D5C3',
      button_radius: 16,
      card_radius: 20,
    },
    download_theme: {
      bg_base: '#1F1812',
      surface_color: '#2E241C',
      accent_primary: '#E6CCB2',
      accent_secondary: '#DDB892',
      cta_color: '#B08968',
      text_main: '#FAF6F0',
    },
  },
  minimal_mono: {
    label: 'Minimalist Monochrome',
    font_preset: 'minimal',
    tablet_theme: {
      bg_primary: '#0A0A0A',
      bg_secondary: '#171717',
      surface_card: '#FFFFFF',
      text_on_dark: '#FAFAFA',
      text_on_surface: '#0A0A0A',
      text_muted: '#737373',
      accent_primary: '#171717',
      accent_secondary: '#525252',
      accent_success: '#16A34A',
      border_color: '#D4D4D4',
      button_radius: 10,
      card_radius: 14,
    },
    download_theme: {
      bg_base: '#09090B',
      surface_color: '#18181B',
      accent_primary: '#F4F4F5',
      accent_secondary: '#A1A1AA',
      cta_color: '#22C55E',
      text_main: '#FAFAFA',
    },
  },
  festival_neon: {
    label: 'Festival Neon Pop',
    font_preset: 'festival',
    tablet_theme: {
      bg_primary: '#120826',
      bg_secondary: '#1F103F',
      surface_card: '#FFFDF7',
      text_on_dark: '#FFFFFF',
      text_on_surface: '#120826',
      text_muted: '#6D5B8E',
      accent_primary: '#EC4899',
      accent_secondary: '#06B6D4',
      accent_success: '#22C55E',
      border_color: '#C084FC',
      button_radius: 28,
      card_radius: 28,
    },
    download_theme: {
      bg_base: '#100622',
      surface_color: '#1D0F38',
      accent_primary: '#F472B6',
      accent_secondary: '#22D3EE',
      cta_color: '#A855F7',
      text_main: '#FFFFFF',
    },
  },
  retro_y2k: {
    label: 'Retro Y2K Pastel',
    font_preset: 'retro',
    tablet_theme: {
      bg_primary: '#1E1B4B',
      bg_secondary: '#312E81',
      surface_card: '#FEFCE8',
      text_on_dark: '#FEF9C3',
      text_on_surface: '#1E1B4B',
      text_muted: '#6366F1',
      accent_primary: '#F43F5E',
      accent_secondary: '#38BDF8',
      accent_success: '#10B981',
      border_color: '#A5B4FC',
      button_radius: 18,
      card_radius: 22,
    },
    download_theme: {
      bg_base: '#17153B',
      surface_color: '#2E236C',
      accent_primary: '#FF8FB1',
      accent_secondary: '#7BD3EA',
      cta_color: '#34D399',
      text_main: '#FEFCE8',
    },
  },
};

function toNum(val, fallback = 0) {
  const n = Number(val);
  return Number.isFinite(n) ? n : fallback;
}

function resolveVoucherScannerSource(val, fallback = 'off') {
  const clean = String(val || '').trim().toLowerCase();
  if (VALID_VOUCHER_SCANNER_SOURCES.has(clean)) return clean;
  return VALID_VOUCHER_SCANNER_SOURCES.has(fallback) ? fallback : 'off';
}

function resolveSettingPaymentMeta(setting = {}) {
  const rawMode =
    typeof setting.getEffectivePaymentMode === 'function'
      ? setting.getEffectivePaymentMode()
      : VALID_PAYMENT_MODES.has(setting.payment_mode)
        ? setting.payment_mode
        : setting.use_midtrans === 'yes'
          ? 'midtrans_qris'
          : 'manual_qris_cash';

  const midtransEnvironment = setting.environment === 'production' ? 'production' : 'sandbox';
  const creds =
    typeof setting.getMidtransCredentials === 'function'
      ? setting.getMidtransCredentials(midtransEnvironment)
      : { hasServerKey: Boolean(setting.midtrans_server_key) };

  const paymentExpiryMinutes = Math.min(
    30,
    Math.max(1, Math.floor(toNum(setting.payment_expiry_minutes, 5)))
  );

  return {
    paymentMode: rawMode,
    paymentExpiryMinutes,
    midtransEnvironment,
    midtransReady: Boolean(creds?.hasServerKey),
  };
}

function resolveBrushSnapConfig(setting = {}, activeEvent = null, isGlobalFree = false) {
  const regPrice = Math.max(0, toNum(setting?.price_brush_snap, 25000));
  const regTimer = Math.min(
    600,
    Math.max(0, Math.floor(toNum(setting?.brush_snap_draw_timer_sec, 90)))
  );

  if (activeEvent) {
    const op = activeEvent.operational || {};
    const onlyBrushSnap = op.allowed_packages === 'brush_snap';
    const enabled = Boolean(op.brush_snap_enabled || onlyBrushSnap);
    const isFree = Boolean(isGlobalFree || op.brush_snap_free);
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
  const isFree = Boolean(isGlobalFree || setting?.brush_snap_free);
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

function buildDefaultCanvasElements(home = {}, theme = {}) {
  const accentPrimary = theme.accent_primary || '#6366F1';
  const accentSecondary = theme.accent_secondary || '#FF4D6D';
  const textOnDark = theme.text_on_dark || '#F8FAFC';

  return [
    {
      id: 'el_badge',
      type: 'badge',
      visible: Boolean(home.show_event_badge),
      x: 34,
      y: 7,
      w: 32,
      h: 7,
      rotation: 0,
      zIndex: 10,
      text: home.badge_text || 'SELF PHOTO BOOTH',
      image_url: '',
      font_family: 'Outfit-VariableFont_wght',
      font_size: 16,
      color: '#FFFFFF',
      bg_color: accentSecondary,
      border_color: 'transparent',
      border_width: 0,
      border_radius: 99,
      text_align: 'center',
      opacity: 1,
    },
    {
      id: 'el_logo',
      type: 'logo',
      visible: Boolean(home.logo_url),
      x: 35,
      y: 16,
      w: 30,
      h: 16,
      rotation: 0,
      zIndex: 12,
      text: '',
      image_url: home.logo_url || '',
      font_family: 'Outfit-VariableFont_wght',
      font_size: 20,
      color: '#FFFFFF',
      bg_color: 'transparent',
      border_color: 'transparent',
      border_width: 0,
      border_radius: 0,
      text_align: 'center',
      opacity: 1,
    },
    {
      id: 'el_title',
      type: 'title',
      visible: true,
      x: 12,
      y: 33,
      w: 76,
      h: 17,
      rotation: 0,
      zIndex: 14,
      text: home.title_text || 'PHOTOBINC',
      image_url: '',
      font_family: 'PermanentMarker-Regular',
      font_size: 68,
      color: textOnDark,
      bg_color: 'transparent',
      border_color: 'transparent',
      border_width: 0,
      border_radius: 0,
      text_align: 'center',
      opacity: 1,
    },
    {
      id: 'el_subtitle',
      type: 'subtitle',
      visible: true,
      x: 18,
      y: 51,
      w: 64,
      h: 9,
      rotation: 0,
      zIndex: 15,
      text: home.subtitle_text || 'Ketuk layar untuk mulai berfoto',
      image_url: '',
      font_family: 'PlusJakartaSans-VariableFont_wght',
      font_size: 22,
      color: textOnDark,
      bg_color: 'transparent',
      border_color: 'transparent',
      border_width: 0,
      border_radius: 0,
      text_align: 'center',
      opacity: 0.92,
    },
    {
      id: 'el_cta',
      type: 'cta_button',
      visible: true,
      x: 26,
      y: 65,
      w: 48,
      h: 13,
      rotation: 0,
      zIndex: 20,
      text: home.cta_button_text || '📸 MULAI FOTO',
      image_url: '',
      font_family: 'PermanentMarker-Regular',
      font_size: 28,
      color: '#FFFFFF',
      bg_color: accentPrimary,
      border_color: accentSecondary,
      border_width: 3,
      border_radius: 99,
      text_align: 'center',
      opacity: 1,
    },
    {
      id: 'el_mirror',
      type: 'mirror_button',
      visible: home.show_mirror_button !== false,
      x: 34,
      y: 81,
      w: 32,
      h: 8,
      rotation: 0,
      zIndex: 19,
      text: home.mirror_button_text || '🪞 CERMIN SEBELUM FOTO',
      image_url: '',
      font_family: 'Outfit-VariableFont_wght',
      font_size: 16,
      color: textOnDark,
      bg_color: 'rgba(15, 23, 42, 0.55)',
      border_color: accentSecondary,
      border_width: 2,
      border_radius: 99,
      text_align: 'center',
      opacity: 1,
    },
    {
      id: 'el_footer',
      type: 'footer',
      visible: Boolean(home.footer_text),
      x: 25,
      y: 91,
      w: 50,
      h: 6,
      rotation: 0,
      zIndex: 11,
      text: home.footer_text || '@photobinc',
      image_url: '',
      font_family: 'PlusJakartaSans-VariableFont_wght',
      font_size: 15,
      color: textOnDark,
      bg_color: 'transparent',
      border_color: 'transparent',
      border_width: 0,
      border_radius: 0,
      text_align: 'center',
      opacity: 0.85,
    },
  ];
}

function getDefaultHomeScreen() {
  return {
    layout_preset: 'classic',
    logo_url: '',
    background_type: 'color',
    background_image_url: '',
    background_video_url: '',
    live_camera_mirrored: true,
    background_overlay_opacity: 0.35,
    badge_text: 'SELF PHOTO BOOTH',
    title_text: 'PHOTOBINC',
    subtitle_text: 'Ketuk layar untuk mulai berfoto',
    cta_button_text: 'MULAI FOTO',
    mirror_button_text: '🪞 CERMIN SEBELUM FOTO',
    footer_text: '@photobinc',
    show_event_badge: false,
    show_mirror_button: true,
    canvas_elements: [],
  };
}

function getDefaultTabletTheme() {
  return {
    preset_key: 'photobinc_default',
    font_preset: 'playful',
    ...THEME_PRESETS.photobinc_default.tablet_theme,
    global_bg_image_url: '',
  };
}

function getDefaultDownloadTheme() {
  return {
    brand_title: 'PHOTOBINC',
    brand_subtitle: 'Digital Gallery',
    avatar_url:
      process.env.PROFILE_IMG_URL ||
      'https://photobinc.erafmunj.com/wp-content/uploads/2026/09/Insta_Saver_@photobinc_dp_HD-1.jpg',
    instagram_handle: '@photobinc',
    instagram_url: 'https://www.instagram.com/photobinc',
    hashtag_text: '#Photobinc',
    footer_note: 'Tag @photobinc di Story kamu!',
    ...THEME_PRESETS.photobinc_default.download_theme,
    show_live_ar_banner: true,
    show_instagram_btn: true,
    custom_welcome_text: '',
  };
}

function getDefaultEvoucherTheme() {
  return {
    layout_style: 'ticket_stub',
    headline: 'PHOTOBINC',
    subheadline: 'OFFICIAL PHOTO BOOTH PASS',
    badge_text: 'E-VOUCHER',
    footer_text: 'Masukkan kode ini di layar Photo Booth • @photobinc',
    bg_color: '#0B1020',
    card_color: '#131B2E',
    accent_color: '#6366F1',
    secondary_accent: '#FF4D6D',
    text_color: '#F8FAFC',
    bg_image_url: '',
    bg_overlay_opacity: 0.45,
    logo_url: '',
    show_qr: true,
    show_package_badge: true,
    show_qty_badge: true,
    show_expiry: true,
  };
}

// Menarik otomatis moodboard acara (tablet_theme + home_screen + download_theme) sebagai default E-Voucher
function resolveEventEvoucherTheme(eventDoc = null) {
  const base = getDefaultEvoucherTheme();
  if (!eventDoc) return base;

  const hs = eventDoc.home_screen || {};
  const tt = eventDoc.tablet_theme || {};
  const dt = eventDoc.download_theme || {};
  const ev = eventDoc.evoucher_theme || {};

  let defaultStyle = 'ticket_stub';
  if (tt.preset_key === 'wedding_cream') defaultStyle = 'elegant_invite';
  else if (tt.preset_key === 'festival_neon') defaultStyle = 'neon_pass';
  else if (tt.preset_key === 'minimal_mono') defaultStyle = 'minimal_card';

  const autoSub = [eventDoc.client_name, eventDoc.event_date].filter(Boolean).join(' • ')
    || hs.subtitle_text
    || base.subheadline;

  return {
    layout_style: ['ticket_stub', 'minimal_card', 'neon_pass', 'elegant_invite'].includes(ev.layout_style)
      ? ev.layout_style
      : defaultStyle,
    headline: (ev.headline || '').trim() || (hs.title_text || '').trim() || eventDoc.name || base.headline,
    subheadline: (ev.subheadline || '').trim() || autoSub,
    badge_text: (ev.badge_text || '').trim() || (hs.badge_text || '').trim() || base.badge_text,
    footer_text:
      (ev.footer_text || '').trim() ||
      (dt.hashtag_text ? `Masukkan kode di layar Photo Booth • ${dt.hashtag_text}` : base.footer_text),
    bg_color: (ev.bg_color || '').trim() || tt.bg_primary || dt.bg_base || base.bg_color,
    card_color: (ev.card_color || '').trim() || tt.bg_secondary || dt.surface_color || base.card_color,
    accent_color: (ev.accent_color || '').trim() || tt.accent_primary || dt.accent_primary || base.accent_color,
    secondary_accent:
      (ev.secondary_accent || '').trim() || tt.accent_secondary || dt.accent_secondary || base.secondary_accent,
    text_color: (ev.text_color || '').trim() || tt.text_on_dark || dt.text_main || base.text_color,
    bg_image_url:
      (ev.bg_image_url || '').trim() ||
      (tt.global_bg_image_url || '').trim() ||
      (hs.background_type === 'image' ? (hs.background_image_url || '').trim() : ''),
    bg_overlay_opacity:
      ev.bg_overlay_opacity !== undefined && ev.bg_overlay_opacity !== null
        ? Math.min(0.9, Math.max(0, Number(ev.bg_overlay_opacity)))
        : 0.45,
    logo_url: (ev.logo_url || '').trim() || (hs.logo_url || '').trim() || (dt.avatar_url || '').trim() || '',
    show_qr: ev.show_qr !== false,
    show_package_badge: ev.show_package_badge !== false,
    show_qty_badge: ev.show_qty_badge !== false,
    show_expiry: ev.show_expiry !== false,
  };
}

function resolveEventAccessMode(op = {}) {
  const rawMode = String(op.access_mode || '').trim().toLowerCase();
  if (rawMode === 'voucher_only' || Boolean(op.voucher_only_mode)) {
    return 'voucher_only';
  }
  if (rawMode === 'free' || Boolean(op.free_mode)) {
    return 'free';
  }
  return 'paid';
}

async function getActiveEvent(setting = null) {
  try {
    if (setting && setting.active_event_id) {
      const byId = await EventProfile.findById(setting.active_event_id).lean();
      if (byId && byId.is_active) return byId;
    }
    const active = await EventProfile.findOne({ is_active: true }).sort({ updatedAt: -1 }).lean();
    return active || null;
  } catch (err) {
    console.warn('[EventService] getActiveEvent fallback null:', err.message);
    return null;
  }
}

async function getDownloadThemeForTransaction(trx = null) {
  const base = getDefaultDownloadTheme();
  if (!trx || !trx.event_id) {
    return {
      is_event: false,
      event_name: '',
      theme: base,
    };
  }
  try {
    const ev = await EventProfile.findById(trx.event_id).select('name slug download_theme').lean();
    if (!ev) {
      return { is_event: false, event_name: trx.event_name || '', theme: base };
    }
    const dt = ev.download_theme || {};
    return {
      is_event: true,
      event_id: String(ev._id),
      event_slug: ev.slug || '',
      event_name: ev.name || trx.event_name || '',
      theme: {
        ...base,
        ...dt,
        avatar_url: dt.avatar_url || base.avatar_url,
      },
    };
  } catch (_) {
    return { is_event: false, event_name: '', theme: base };
  }
}

function resolveEffectiveConfig(setting, activeEvent = null) {
  const defaultHome = getDefaultHomeScreen();
  const defaultTablet = getDefaultTabletTheme();
  const defaultDownload = getDefaultDownloadTheme();
  const defaultEvoucher = getDefaultEvoucherTheme();
  const globalScannerSource = resolveVoucherScannerSource(setting?.voucher_scanner_source, 'off');
  const paymentMeta = resolveSettingPaymentMeta(setting);

  if (!activeEvent) {
    const globalFree = setting.free_mode === 'yes';
    const accessMode = globalFree ? 'free' : 'paid';
    const allowVouchers = !globalFree;
    const allowMultiVoucher = allowVouchers;
    const brushSnap = resolveBrushSnapConfig(setting, null, globalFree);

    return {
      hasActiveEvent: false,
      activeEvent: null,
      accessMode,
      isFreeMode: globalFree,
      isVoucherOnlyMode: false,
      ...paymentMeta,
      allowedPackages: 'both',
      brushSnap,
      maxPrintQty: 10,
      stripStep: 2,
      defaultStripCount: 2,
      allowVouchers,
      allowMultiVoucher,
      voucherScannerSource: globalScannerSource,
      allowAddonReprint: true,
      showPreSessionQtyHint: false,
      qrisUrl: setting.manual_qris_url || '',
      useCustomPrices: false,
      prices: {
        strip: toNum(setting.price_strip, 15000),
        news: toNum(setting.price_news, 20000),
        strip_promo: toNum(setting.price_strip_promo, 12000),
        brush_snap: brushSnap.price,
        addon_strip: toNum(setting.price_strip, 15000),
        addon_news: toNum(setting.price_news, 20000),
        addon_brush_snap: brushSnap.addon_price,
      },
      eventPayload: {
        active: false,
        id: null,
        slug: 'default',
        name: 'Photobinc Reguler',
        client_name: '',
        event_date: '',
        access_mode: accessMode,
        free_mode: globalFree,
        voucher_only_mode: false,
        allowed_packages: 'both',
        brush_snap: brushSnap,
        max_print_qty: 10,
        strip_step: 2,
        default_strip_count: 2,
        allow_vouchers: allowVouchers,
        allow_multi_voucher: allowMultiVoucher,
        voucher_scanner_source: globalScannerSource,
        allow_addon_reprint: true,
        show_pre_session_qty_hint: false,
        home_screen: defaultHome,
        tablet_theme: defaultTablet,
        download_theme: defaultDownload,
        evoucher_theme: defaultEvoucher,
      },
    };
  }

  const op = activeEvent.operational || {};
  const accessMode = resolveEventAccessMode(op);
  const isFreeMode = accessMode === 'free';
  const isVoucherOnlyMode = accessMode === 'voucher_only';
  const allowedPackages = VALID_ALLOWED_PACKAGES.has(op.allowed_packages)
    ? op.allowed_packages
    : 'both';
  const useCustomPrices = Boolean(op.use_custom_prices);
  const maxPrintQty = Math.min(50, Math.max(1, Math.floor(toNum(op.max_print_qty, 10))));
  const allowVouchers = isVoucherOnlyMode ? true : isFreeMode ? false : op.allow_vouchers !== false;
  const allowMultiVoucher = allowVouchers ? op.allow_multi_voucher !== false : false;
  const voucherScannerSource = resolveVoucherScannerSource(
    op.voucher_scanner_source,
    globalScannerSource
  );
  const brushSnap = resolveBrushSnapConfig(setting, activeEvent, isFreeMode);

  // Khusus Event Mode Gratis & Wajib E-Voucher:
  // Add-on cetak tambahan di halaman Result dinonaktifkan total; seluruh input jumlah/voucher dilakukan di awal sesi.
  const allowAddonReprint =
    isFreeMode || isVoucherOnlyMode ? false : op.allow_addon_reprint !== false;
  const showPreSessionQtyHint = isFreeMode || isVoucherOnlyMode;

  const prices = {
    strip: useCustomPrices ? toNum(op.price_strip, setting.price_strip) : toNum(setting.price_strip, 15000),
    news: useCustomPrices ? toNum(op.price_news, setting.price_news) : toNum(setting.price_news, 20000),
    strip_promo: useCustomPrices
      ? toNum(op.price_strip_promo, setting.price_strip_promo)
      : toNum(setting.price_strip_promo, 12000),
    brush_snap: brushSnap.price,
    addon_strip: useCustomPrices
      ? toNum(op.addon_strip_price, op.price_strip || setting.price_strip)
      : toNum(setting.price_strip, 15000),
    addon_news: useCustomPrices
      ? toNum(op.addon_news_price, op.price_news || setting.price_news)
      : toNum(setting.price_news, 20000),
    addon_brush_snap: brushSnap.addon_price,
  };

  const qrisUrl = (op.custom_qris_url || '').trim() || setting.manual_qris_url || '';

  const hs = activeEvent.home_screen || {};
  const tt = activeEvent.tablet_theme || {};
  const dt = activeEvent.download_theme || {};

  const mergedHome = {
    ...defaultHome,
    ...hs,
    canvas_elements: Array.isArray(hs.canvas_elements) ? hs.canvas_elements : [],
  };

  const resolvedEvoucher = resolveEventEvoucherTheme(activeEvent);

  return {
    hasActiveEvent: true,
    activeEvent,
    accessMode,
    isFreeMode,
    isVoucherOnlyMode,
    ...paymentMeta,
    allowedPackages,
    brushSnap,
    maxPrintQty,
    stripStep: 2,
    defaultStripCount: 2,
    allowVouchers,
    allowMultiVoucher,
    voucherScannerSource,
    allowAddonReprint,
    showPreSessionQtyHint,
    qrisUrl,
    useCustomPrices,
    prices,
    eventPayload: {
      active: true,
      id: String(activeEvent._id),
      slug: activeEvent.slug || '',
      name: activeEvent.name || 'Event Mode',
      client_name: activeEvent.client_name || '',
      event_date: activeEvent.event_date || '',
      access_mode: accessMode,
      free_mode: isFreeMode,
      voucher_only_mode: isVoucherOnlyMode,
      allowed_packages: allowedPackages,
      brush_snap: brushSnap,
      max_print_qty: maxPrintQty,
      strip_step: 2,
      default_strip_count: 2,
      allow_vouchers: allowVouchers,
      allow_multi_voucher: allowMultiVoucher,
      voucher_scanner_source: voucherScannerSource,
      allow_addon_reprint: allowAddonReprint,
      show_pre_session_qty_hint: showPreSessionQtyHint,
      home_screen: mergedHome,
      tablet_theme: {
        ...defaultTablet,
        ...tt,
      },
      download_theme: {
        ...defaultDownload,
        ...dt,
        avatar_url: dt.avatar_url || defaultDownload.avatar_url,
      },
      evoucher_theme: resolvedEvoucher,
    },
  };
}

function isPackageAllowedForEvent(packageType, allowedPackages = 'both', brushSnapEnabled = false) {
  const pkg = String(packageType || 'strip').toLowerCase().trim();
  const mode = String(allowedPackages || 'both').toLowerCase().trim();
  if (mode === 'brush_snap') return pkg === 'brush_snap';
  if (pkg === 'brush_snap') return Boolean(brushSnapEnabled);
  if (mode === 'both') return true;
  if (mode === 'strip') return pkg === 'strip' || pkg === 'strip_promo';
  if (mode === 'news') return pkg === 'news' || pkg === 'newspaper';
  return true;
}

function filterFramesForEvent(stripDocs, newsDocs, activeEvent = null) {
  if (!activeEvent) {
    return { stripDocs, newsDocs };
  }

  const allowedPackages = activeEvent.operational?.allowed_packages || 'both';
  if (allowedPackages === 'brush_snap') {
    return { stripDocs: [], newsDocs: [] };
  }

  let filteredStrip = allowedPackages === 'news' ? [] : [...stripDocs];
  let filteredNews = allowedPackages === 'strip' ? [] : [...newsDocs];

  const fc = activeEvent.frames_config || {};
  if (fc.mode === 'selected') {
    const selectedSet = new Set(
      (Array.isArray(fc.selected_frame_ids) ? fc.selected_frame_ids : [])
        .map((v) => String(v || '').trim())
        .filter(Boolean)
    );

    const matchesSelection = (doc) => {
      const compositeKey = `${doc.type}:${doc.original_id}`;
      const mongoId = doc._id ? String(doc._id) : '';
      return selectedSet.has(compositeKey) || (mongoId && selectedSet.has(mongoId));
    };

    filteredStrip = filteredStrip.filter(matchesSelection);
    filteredNews = filteredNews.filter(matchesSelection);
  }

  return { stripDocs: filteredStrip, newsDocs: filteredNews };
}

module.exports = {
  AVAILABLE_APP_FONTS,
  VALID_VOUCHER_SCANNER_SOURCES,
  VALID_PAYMENT_MODES,
  VALID_ALLOWED_PACKAGES,
  THEME_PRESETS,
  resolveVoucherScannerSource,
  resolveSettingPaymentMeta,
  resolveBrushSnapConfig,
  buildDefaultCanvasElements,
  getDefaultHomeScreen,
  getDefaultTabletTheme,
  getDefaultDownloadTheme,
  getDefaultEvoucherTheme,
  resolveEventEvoucherTheme,
  resolveEventAccessMode,
  getActiveEvent,
  getDownloadThemeForTransaction,
  resolveEffectiveConfig,
  isPackageAllowedForEvent,
  filterFramesForEvent,
};