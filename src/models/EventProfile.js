const mongoose = require('mongoose');

const canvasElementSchema = new mongoose.Schema(
  {
    id: { type: String, required: true, trim: true },
    type: {
      type: String,
      enum: [
        'badge',
        'logo',
        'title',
        'subtitle',
        'cta_button',
        'mirror_button',
        'footer',
        'custom_text',
        'custom_image',
      ],
      required: true,
    },
    visible: { type: Boolean, default: true },
    // Koordinat & ukuran dalam persentase (0..100%) relatif terhadap layar tablet
    x: { type: Number, default: 10 },
    y: { type: Number, default: 10 },
    w: { type: Number, default: 40 },
    h: { type: Number, default: 12 },
    rotation: { type: Number, default: 0, min: -45, max: 45 },
    zIndex: { type: Number, default: 10, min: 1, max: 99 },
    text: { type: String, default: '' },
    image_url: { type: String, default: '', trim: true },
    font_family: { type: String, default: 'Outfit-VariableFont_wght', trim: true },
    font_size: { type: Number, default: 28, min: 10, max: 140 },
    color: { type: String, default: '#FFFFFF', trim: true },
    bg_color: { type: String, default: 'transparent', trim: true },
    border_color: { type: String, default: 'transparent', trim: true },
    border_width: { type: Number, default: 0, min: 0, max: 12 },
    border_radius: { type: Number, default: 16, min: 0, max: 99 },
    text_align: { type: String, enum: ['left', 'center', 'right'], default: 'center' },
    opacity: { type: Number, default: 1, min: 0.05, max: 1 },
  },
  { _id: false }
);

const evoucherThemeSchema = new mongoose.Schema(
  {
    layout_style: {
      type: String,
      enum: ['ticket_stub', 'minimal_card', 'neon_pass', 'elegant_invite'],
      default: 'ticket_stub',
    },
    headline: { type: String, default: '', trim: true },
    subheadline: { type: String, default: 'OFFICIAL PHOTO BOOTH PASS', trim: true },
    badge_text: { type: String, default: 'E-VOUCHER', trim: true },
    footer_text: { type: String, default: 'Tunjukkan atau masukkan kode ini di layar Photo Booth', trim: true },
    bg_color: { type: String, default: '' },
    card_color: { type: String, default: '' },
    accent_color: { type: String, default: '' },
    secondary_accent: { type: String, default: '' },
    text_color: { type: String, default: '' },
    bg_image_url: { type: String, default: '', trim: true },
    bg_overlay_opacity: { type: Number, default: 0.45, min: 0, max: 0.9 },
    logo_url: { type: String, default: '', trim: true },
    show_qr: { type: Boolean, default: true },
    show_package_badge: { type: Boolean, default: true },
    show_qty_badge: { type: Boolean, default: true },
    show_expiry: { type: Boolean, default: true },
  },
  { _id: false }
);

const eventProfileSchema = new mongoose.Schema(
  {
    name: { type: String, required: true, trim: true },
    slug: { type: String, required: true, unique: true, lowercase: true, trim: true, index: true },
    client_name: { type: String, default: '', trim: true },
    event_date: { type: String, default: '', trim: true },
    notes: { type: String, default: '', trim: true },
    is_active: { type: Boolean, default: false, index: true },

    // 1. Aturan Operasional Event (Override Global)
    operational: {
      // Mode akses event:
      // - 'paid'         = Berbayar normal + opsional input voucher (qty tidak dikunci, tamu bisa bayar selisih)
      // - 'free'         = Gratis tanpa voucher (langsung skip payment, tanpa add-on di Result)
      // - 'voucher_only' = Wajib pegang kode voucher (mendukung multi-voucher per sesi, paket & qty terkunci sesuai akumulasi voucher, tanpa add-on di Result)
      access_mode: {
        type: String,
        enum: ['paid', 'free', 'voucher_only'],
        default: 'paid',
      },
      free_mode: { type: Boolean, default: false },
      voucher_only_mode: { type: Boolean, default: false },
      allowed_packages: {
        type: String,
        enum: ['strip', 'news', 'both'],
        default: 'both',
      },
      sync_auto_print_mode: { type: Boolean, default: true },
      use_custom_prices: { type: Boolean, default: false },
      price_strip: { type: Number, default: 15000, min: 0 },
      price_strip_promo: { type: Number, default: 12000, min: 0 },
      price_news: { type: Number, default: 20000, min: 0 },
      addon_strip_price: { type: Number, default: 15000, min: 0 },
      addon_news_price: { type: Number, default: 20000, min: 0 },
      max_print_qty: { type: Number, default: 10, min: 1, max: 50 },
      custom_qris_url: { type: String, default: '', trim: true },
      allow_vouchers: { type: Boolean, default: true },
      // Izinkan lebih dari 1 kode voucher dalam 1 sesi foto (mis. 3 orang = 3 voucher = 6 strip / 3 koran)
      allow_multi_voucher: { type: Boolean, default: true },
      // Sumber kamera untuk Scan QR Voucher (input manual tetap selalu tersedia)
      voucher_scanner_source: {
        type: String,
        enum: ['off', 'tablet_front', 'tablet_back', 'dslr'],
        default: 'off',
      },
      allow_addon_reprint: { type: Boolean, default: true },
    },

    // 2. Pengaturan Frame Khusus Event
    frames_config: {
      mode: { type: String, enum: ['all', 'selected'], default: 'all' },
      selected_frame_ids: { type: [String], default: [] }, // format: "strip:1", "news:2"
    },

    // 3. Kustomisasi HomeScreen Tablet + Live Background + Drag & Drop Canvas
    home_screen: {
      layout_preset: {
        type: String,
        enum: ['classic', 'centered_hero', 'minimal_poster', 'custom_canvas'],
        default: 'classic',
      },
      logo_url: { type: String, default: '', trim: true },
      background_type: {
        type: String,
        enum: ['color', 'gradient', 'image', 'video', 'gif', 'live_camera'],
        default: 'color',
      },
      background_image_url: { type: String, default: '', trim: true },
      background_video_url: { type: String, default: '', trim: true },
      live_camera_mirrored: { type: Boolean, default: true },
      background_overlay_opacity: { type: Number, default: 0.35, min: 0, max: 0.9 },
      badge_text: { type: String, default: 'SELF PHOTO BOOTH', trim: true },
      title_text: { type: String, default: 'PHOTOBINC', trim: true },
      subtitle_text: { type: String, default: 'Ketuk layar untuk mulai berfoto', trim: true },
      cta_button_text: { type: String, default: 'MULAI FOTO', trim: true },
      mirror_button_text: { type: String, default: '🪞 CERMIN SEBELUM FOTO', trim: true },
      footer_text: { type: String, default: '@photobinc', trim: true },
      show_event_badge: { type: Boolean, default: false },
      show_mirror_button: { type: Boolean, default: true },
      canvas_elements: { type: [canvasElementSchema], default: [] },
    },

    // 4. Moodboard & Tema Seluruh Halaman Tablet
    tablet_theme: {
      preset_key: {
        type: String,
        enum: [
          'photobinc_default',
          'wedding_cream',
          'minimal_mono',
          'festival_neon',
          'retro_y2k',
          'custom',
        ],
        default: 'photobinc_default',
      },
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
      global_bg_image_url: { type: String, default: '', trim: true },
    },

    // 5. Branding Halaman Download Client (QR Galeri)
    download_theme: {
      brand_title: { type: String, default: 'PHOTOBINC', trim: true },
      brand_subtitle: { type: String, default: 'Digital Gallery', trim: true },
      avatar_url: { type: String, default: '', trim: true },
      instagram_handle: { type: String, default: '@photobinc', trim: true },
      instagram_url: { type: String, default: 'https://www.instagram.com/photobinc', trim: true },
      hashtag_text: { type: String, default: '#Photobinc', trim: true },
      footer_note: { type: String, default: 'Tag @photobinc di Story kamu!', trim: true },
      bg_base: { type: String, default: '#090d16' },
      surface_color: { type: String, default: '#111827' },
      accent_primary: { type: String, default: '#ff99c8' },
      accent_secondary: { type: String, default: '#90dbf4' },
      cta_color: { type: String, default: '#22c55e' },
      text_main: { type: String, default: '#f8fafc' },
      show_live_ar_banner: { type: Boolean, default: true },
      show_instagram_btn: { type: Boolean, default: true },
      custom_welcome_text: { type: String, default: '', trim: true },
    },

    // 6. Kustomisasi Desain E-Voucher (Otomatis menarik moodboard event jika dikosongkan)
    evoucher_theme: {
      type: evoucherThemeSchema,
      default: () => ({}),
    },
  },
  { timestamps: true }
);

module.exports = mongoose.model('EventProfile', eventProfileSchema);