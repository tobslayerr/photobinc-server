const mongoose = require('mongoose');

const EventProfileSchema = new mongoose.Schema(
  {
    name: {
      type: String,
      required: true,
      trim: true,
    },
    slug: {
      type: String,
      required: true,
      unique: true,
      lowercase: true,
      trim: true,
    },
    client_name: {
      type: String,
      default: '',
      trim: true,
    },
    event_date: {
      type: String,
      default: '',
      trim: true,
    },
    notes: {
      type: String,
      default: '',
      trim: true,
    },
    is_active: {
      type: Boolean,
      default: false,
      index: true,
    },

    // 1. OPERASIONAL, HARGA & PAKET
    operational: {
      free_mode: { type: Boolean, default: false },
      allowed_packages: {
        type: String,
        enum: ['strip', 'news', 'both'],
        default: 'both',
      },
      // Sinkronkan mode auto-print Epson saat event diaktifkan (opsional)
      sync_auto_print_mode: { type: Boolean, default: true },
      use_custom_prices: { type: Boolean, default: false },
      price_strip: { type: Number, default: 25000 },
      price_strip_promo: { type: Number, default: 20000 },
      price_news: { type: Number, default: 30000 },
      addon_strip_price: { type: Number, default: 15000 },
      addon_news_price: { type: Number, default: 20000 },
      max_print_qty: { type: Number, default: 10, min: 1, max: 10 },
      // Kosongkan agar memakai QRIS global dari /admin/payment
      custom_qris_url: { type: String, default: '' },
      allow_vouchers: { type: Boolean, default: true },
      allow_addon_reprint: { type: Boolean, default: true },
    },

    // 2. FILTER FRAME KHUSUS EVENT
    frames_config: {
      // 'all' = semua frame aktif global | 'selected' = hanya frame yang dicentang di bawah
      mode: {
        type: String,
        enum: ['all', 'selected'],
        default: 'all',
      },
      // Simpan string _id MongoDB atau original_id frame yang diizinkan
      selected_frame_ids: {
        type: [String],
        default: [],
      },
    },

    // 3. CUSTOM HOMESCREEN TABLET
    home_screen: {
      layout_preset: {
        type: String,
        enum: ['classic', 'centered_hero', 'minimal_poster'],
        default: 'classic',
      },
      logo_url: { type: String, default: '' },
      background_type: {
        type: String,
        enum: ['color', 'gradient', 'image'],
        default: 'color',
      },
      background_image_url: { type: String, default: '' },
      background_overlay_opacity: { type: Number, default: 0.35, min: 0, max: 0.9 },
      badge_text: { type: String, default: 'SELF PHOTO BOOTH' },
      title_text: { type: String, default: 'PHOTOBINC' },
      subtitle_text: { type: String, default: 'Ketuk layar untuk mulai berfoto' },
      cta_button_text: { type: String, default: 'MULAI FOTO' },
      footer_text: { type: String, default: '@photobinc' },
      show_event_badge: { type: Boolean, default: true },
    },

    // 4. MOODBOARD & TEMA SEMUA HALAMAN TABLET
    tablet_theme: {
      preset_key: {
        type: String,
        enum: ['photobinc_default', 'wedding_cream', 'minimal_mono', 'festival_neon', 'retro_y2k', 'custom'],
        default: 'photobinc_default',
      },
      // Mapping ke pasangan font yang ditanam di APK React Native
      font_preset: {
        type: String,
        enum: ['playful', 'elegant', 'minimal', 'festival', 'retro'],
        default: 'playful',
      },
      bg_primary: { type: String, default: '#0B1020' },
      bg_secondary: { type: String, default: '#131B2E' },
      surface_card: { type: String, default: '#FFFDF9' },
      text_on_dark: { type: String, default: '#F8FAFC' },
      text_on_surface: { type: String, default: '#0F172A' },
      text_muted: { type: String, default: '#64748B' },
      accent_primary: { type: String, default: '#6366F1' },
      accent_secondary: { type: String, default: '#FF4D6D' },
      accent_success: { type: String, default: '#10B981' },
      border_color: { type: String, default: '#CBD5E1' },
      button_radius: { type: Number, default: 24, min: 4, max: 36 },
      card_radius: { type: Number, default: 28, min: 4, max: 36 },
      global_bg_image_url: { type: String, default: '' },
    },

    // 5. BRANDING HALAMAN DOWNLOAD CLIENT (download.ejs)
    download_theme: {
      brand_title: { type: String, default: 'PHOTOBINC' },
      brand_subtitle: { type: String, default: 'Digital Gallery' },
      avatar_url: { type: String, default: '' },
      instagram_handle: { type: String, default: '@photobinc' },
      instagram_url: { type: String, default: 'https://www.instagram.com/photobinc' },
      hashtag_text: { type: String, default: '#Photobinc' },
      footer_note: { type: String, default: 'Tag @photobinc di Story kamu!' },
      bg_base: { type: String, default: '#090d16' },
      surface_color: { type: String, default: '#111827' },
      accent_primary: { type: String, default: '#ff99c8' },
      accent_secondary: { type: String, default: '#90dbf4' },
      cta_color: { type: String, default: '#22c55e' },
      text_main: { type: String, default: '#f8fafc' },
      show_live_ar_banner: { type: Boolean, default: true },
      show_instagram_btn: { type: Boolean, default: true },
      custom_welcome_text: { type: String, default: '' },
    },
  },
  { timestamps: true }
);

module.exports = mongoose.model('EventProfile', EventProfileSchema);