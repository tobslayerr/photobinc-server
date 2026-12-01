const mongoose = require('mongoose');

const mediaAssetItemSchema = new mongoose.Schema(
  {
    filename: { type: String, default: '' },
    url: { type: String, default: '' },
    fileId: { type: String, default: '' },
    storage_account_id: { type: String, default: 'primary' },
    type: { type: String, default: 'photo' },
  },
  { _id: false }
);

const transactionSchema = new mongoose.Schema(
  {
    order_id: { type: String, required: true, unique: true, index: true },
    parent_order_id: { type: String, default: null, index: true },
    is_addon: { type: Boolean, default: false, index: true },
    package_name: { type: String, required: true },
    frame_info: { type: String, default: '' },

    // Rincian harga & voucher sesuai jumlah cetakan
    unit_price: { type: Number, default: 0 },
    original_amount: { type: Number, default: 0 }, // unit_price * print_qty
    discount_amount: { type: Number, default: 0 }, // potongan voucher (1x diskon / 1 lembar gratis)
    voucher_code: { type: String, default: '' },
    amount: { type: Number, required: true, default: 0 }, // total akhir yang dibayar

    status: {
      type: String,
      enum: ['pending', 'lunas', 'cancelled'],
      default: 'pending',
      index: true,
    },
    payment_method: { type: String, default: 'qris' },
    media_link: { type: String, default: '' },
    all_files: { type: String, default: '' },
    print_url: { type: String, default: '' },
    print_file_id: { type: String, default: '' },
    print_storage_account_id: { type: String, default: 'primary' },

    // Pelacakan jumlah & progres cetakan operator
    print_qty: { type: Number, default: 1, min: 1, max: 10 }, // jumlah lembar cetak (1-10)
    printed_count: { type: Number, default: 0, min: 0 }, // jumlah lembar yang sudah selesai dicetak
    printed_steps: { type: [Boolean], default: [] }, // status per cetakan, mis. [true, false] = cetakan ke-1 selesai, ke-2 belum
    print_status: { type: Number, default: 0 }, // 0 = antre / cetak sebagian, 1 = semua cetakan selesai

    created_at_wib: { type: String, required: true }, // Format YYYY-MM-DD HH:mm:ss (WIB)
    media_assets: { type: [mediaAssetItemSchema], default: [] },
  },
  { timestamps: true }
);

module.exports = mongoose.model('Transaction', transactionSchema);