const crypto = require('crypto');
const mongoose = require('mongoose');

const imagekitBackupSchema = new mongoose.Schema(
  {
    id: { type: String, required: true, trim: true }, // contoh: 'ik_backup_1732610000'
    label: { type: String, default: 'Cadangan ImageKit', trim: true },
    public_key: { type: String, required: true, trim: true },
    private_key: { type: String, required: true, trim: true },
    url_endpoint: { type: String, required: true, trim: true },
    active: { type: Boolean, default: true },
    priority: { type: Number, default: 1 },
  },
  { _id: false }
);

// Pengaturan margin, gap, borderless, dan kalibrasi cetak (tersinkron antara Operator Web & Skrip Python)
const printLayoutSchema = new mongoose.Schema(
  {
    borderless: { type: Boolean, default: true },
    fit_mode: { type: String, enum: ['cover', 'contain', 'stretch'], default: 'cover' },
    gap_mm: { type: Number, default: 0 }, // margin/gap seragam (mm)
    margin_top_mm: { type: Number, default: 0 },
    margin_right_mm: { type: Number, default: 0 },
    margin_bottom_mm: { type: Number, default: 0 },
    margin_left_mm: { type: Number, default: 0 },
    scale_percent: { type: Number, default: 100, min: 50, max: 130 }, // overscan/zoom borderless (%)
    offset_x_mm: { type: Number, default: 0 }, // geser halus horizontal (mm)
    offset_y_mm: { type: Number, default: 0 }, // geser halus vertikal (mm)
    updated_at: { type: Date, default: null },
  },
  { _id: false }
);

const settingSchema = new mongoose.Schema(
  {
    key: { type: String, default: 'global', unique: true },
    environment: { type: String, enum: ['sandbox', 'production'], default: 'sandbox' },
    midtrans_server_key: { type: String, default: '' },
    midtrans_client_key: { type: String, default: '' },
    use_midtrans: { type: String, enum: ['yes', 'no'], default: 'no' },
    free_mode: { type: String, enum: ['yes', 'no'], default: 'no' }, // 'yes' = Semua sesi gratis & skip payment
    manual_qris_url: { type: String, default: '' },
    manual_qris_file_id: { type: String, default: '' },

    price_strip: { type: Number, default: 15000 },
    price_news: { type: Number, default: 20000 },
    price_strip_promo: { type: Number, default: 12000 },
    timer: { type: Number, default: 6 },

    global_voucher_expiry_iso: { type: String, default: '2026-12-31T23:59' },
    global_voucher_expiry_ts: { type: Number, default: 1798736340 },
    global_voucher_expiry_label: { type: String, default: '31 Des 2026, 23:59 WIB' },

    // Pengaturan Global Multi-Voucher & Sumber Scanner QR Voucher (dipakai Mode Reguler & fallback Event)
    allow_multi_voucher: { type: Boolean, default: true },
    voucher_scanner_source: {
      type: String,
      enum: ['off', 'tablet_front', 'tablet_back', 'dslr'],
      default: 'off',
    },

    // Multi-Account ImageKit Failover (khusus media sesi; aset frame & QRIS tetap di akun primary .env)
    imagekit_active_session_account: { type: String, default: 'auto', trim: true },
    imagekit_backups: { type: [imagekitBackupSchema], default: [] },

    // =========================================================================
    // EVENT MODE CMS (POINTER EVENT AKTIF — NULL = MODE REGULER PHOTOBINC)
    // =========================================================================
    active_event_id: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'EventProfile',
      default: null,
    },

    // =========================================================================
    // AUTO-PRINT BRIDGE (EPSON L1100) & 3 MODE OPERASI OPERATOR
    // =========================================================================
    auto_print_enabled: { type: Boolean, default: true },
    auto_print_mode: {
      type: String,
      enum: ['strip', 'news', 'both'], // strip = Strip saja | news = Newspaper saja | both = Keduanya (peringatan ganti kertas)
      default: 'both',
    },
    auto_print_wait_qr: { type: Boolean, default: true }, // Tahan QR di tablet sampai printer terkonfirmasi aktif mencetak
    auto_print_qr_timeout_sec: { type: Number, default: 45, min: 10, max: 180 }, // Batas aman timeout tablet
    print_first_enabled: { type: Boolean, default: true }, // Kirim file cetak duluan ke printer, upload 5-6 file QR di background

    // Nama profil printer Windows yang ditembak skrip Python lokal
    print_printer_strip: { type: String, default: 'EPSON_STRIP_4R', trim: true },
    print_printer_news: { type: String, default: 'EPSON_NEWS_A4', trim: true },

    // Pengaturan gap margin & borderless per tipe kertas (sinkron langsung ke Python)
    print_layout_strip: {
      type: printLayoutSchema,
      default: () => ({
        borderless: true,
        fit_mode: 'cover',
        gap_mm: 0,
        margin_top_mm: 0,
        margin_right_mm: 0,
        margin_bottom_mm: 0,
        margin_left_mm: 0,
        scale_percent: 100,
        offset_x_mm: 0,
        offset_y_mm: 0,
      }),
    },
    print_layout_news: {
      type: printLayoutSchema,
      default: () => ({
        borderless: false,
        fit_mode: 'cover',
        gap_mm: 0,
        margin_top_mm: 0,
        margin_right_mm: 0,
        margin_bottom_mm: 0,
        margin_left_mm: 0,
        scale_percent: 100,
        offset_x_mm: 0,
        offset_y_mm: 0,
      }),
    },

    // Autentikasi & Status Live Heartbeat Skrip Python Lokal
    print_bridge_token: { type: String, default: '', trim: true },
    print_bridge_last_seen_at: { type: Date, default: null },
    print_bridge_status: { type: String, default: 'offline', trim: true }, // online | printing | paper_out | error | offline
    print_bridge_message: { type: String, default: '', trim: true },
    print_bridge_host: { type: String, default: '', trim: true },
  },
  {
    timestamps: true,
    toJSON: { virtuals: true },
    toObject: { virtuals: true },
  }
);

// Virtual otomatis untuk Mode Skip Cetak Otomatis (sinkron dengan auto_print_enabled & auto_print_wait_qr)
settingSchema.virtual('skip_auto_print_mode').get(function () {
  return !Boolean(this.auto_print_enabled) && !Boolean(this.auto_print_wait_qr);
});

settingSchema.methods.isSkipAutoPrintMode = function () {
  return !Boolean(this.auto_print_enabled) && !Boolean(this.auto_print_wait_qr);
};

settingSchema.statics.getGlobal = async function () {
  let doc = await this.findOne({ key: 'global' });
  if (!doc) {
    const defaultToken =
      (process.env.PRINT_BRIDGE_TOKEN || '').trim() || crypto.randomBytes(16).toString('hex');
    doc = await this.create({
      key: 'global',
      print_bridge_token: defaultToken,
      print_first_enabled: true,
      allow_multi_voucher: true,
      voucher_scanner_source: 'off',
    });
    return doc;
  }

  // Pastikan dokumen lama otomatis memiliki field default jika belum ada
  let dirty = false;
  if (!doc.print_bridge_token) {
    doc.print_bridge_token =
      (process.env.PRINT_BRIDGE_TOKEN || '').trim() || crypto.randomBytes(16).toString('hex');
    dirty = true;
  }
  if (!doc.print_layout_strip) {
    doc.print_layout_strip = { borderless: true, fit_mode: 'cover', gap_mm: 0, scale_percent: 100 };
    dirty = true;
  }
  if (!doc.print_layout_news) {
    doc.print_layout_news = { borderless: false, fit_mode: 'cover', gap_mm: 0, scale_percent: 100 };
    dirty = true;
  }
  if (typeof doc.print_first_enabled !== 'boolean') {
    doc.print_first_enabled = true;
    dirty = true;
  }
  if (typeof doc.allow_multi_voucher !== 'boolean') {
    doc.allow_multi_voucher = true;
    dirty = true;
  }
  if (!doc.voucher_scanner_source) {
    doc.voucher_scanner_source = 'off';
    dirty = true;
  }
  if (dirty) {
    await doc.save();
  }
  return doc;
};

module.exports = mongoose.model('Setting', settingSchema);