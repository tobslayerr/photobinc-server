const mongoose = require('mongoose');

const voucherSchema = new mongoose.Schema(
  {
    code: { type: String, required: true, unique: true, uppercase: true, trim: true },
    type: { type: String, enum: ['discount', 'free'], default: 'discount' },

    // Scope paket yang diizinkan oleh voucher ini: strip saja, newspaper saja, atau keduanya
    allowed_package: {
      type: String,
      enum: ['strip', 'news', 'both'],
      default: 'both',
      index: true,
    },

    // Potongan nominal (khusus type === 'discount')
    amount_strip: { type: Number, default: 0, min: 0 },
    amount_news: { type: Number, default: 0, min: 0 },

    // Jatah quantity cetak per voucher (disimpan dalam satuan LEMBAR KERTAS printer):
    // - qty_strip: 1 = 1 lembar 4R (2 Strip), 2 = 2 lembar 4R (4 Strip), 3 = 3 lembar 4R (6 Strip), dst.
    // - qty_news:  1 = 1 lembar A4 Newspaper, 2 = 2 lembar A4, dst.
    qty_strip: { type: Number, default: 1, min: 1, max: 10 },
    qty_news: { type: Number, default: 1, min: 1, max: 10 },

    // Keterkaitan dengan Event tertentu (null = berlaku untuk Reguler / semua event)
    event_id: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'EventProfile',
      default: null,
      index: true,
    },
    event_name: { type: String, default: '', trim: true },

    // Pengelompokan batch untuk bulk generate 100+ E-Voucher & export massal
    batch_id: { type: String, default: '', trim: true, index: true },
    batch_label: { type: String, default: '', trim: true },

    usage_limit: { type: Number, default: 1, min: 1 },
    usage_count: { type: Number, default: 0, min: 0 },
    expiry_ts: { type: Number, default: 0 },
    used_package: { type: String, default: '' },
    used_at: { type: String, default: '' },
    notes: { type: String, default: '' },
  },
  {
    timestamps: true,
    toJSON: { virtuals: true },
    toObject: { virtuals: true },
  }
);

// Virtual jumlah strip kelipatan 2 untuk tampilan UI & E-Voucher
voucherSchema.virtual('strip_count').get(function () {
  const sheets = Math.max(1, Math.min(10, Math.floor(Number(this.qty_strip) || 1)));
  return sheets * 2;
});

voucherSchema.index({ event_id: 1, createdAt: -1 });
voucherSchema.index({ batch_id: 1, createdAt: -1 });

module.exports = mongoose.model('Voucher', voucherSchema);