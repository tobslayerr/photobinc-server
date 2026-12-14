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

    // Kunci identitas Event saat sesi berlangsung (agar tema halaman download QR lama tidak berubah saat ganti event)
    event_id: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'EventProfile',
      default: null,
      index: true,
    },
    event_slug: { type: String, default: '' },
    event_name: { type: String, default: '' },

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

    // Pelacakan upload background (Print-First flow agar halaman download QR bisa auto-sync)
    media_upload_status: {
      type: String,
      enum: ['pending', 'uploading', 'completed'],
      default: 'completed',
    },
    expected_media_count: { type: Number, default: 0, min: 0 },

    // Pelacakan jumlah & progres cetakan operator
    print_qty: { type: Number, default: 1, min: 1, max: 10 }, // jumlah lembar cetak (1-10)
    printed_count: { type: Number, default: 0, min: 0 }, // jumlah lembar yang sudah selesai dicetak
    printed_steps: { type: [Boolean], default: [] }, // status per cetakan, mis. [true, false] = cetakan ke-1 selesai, ke-2 belum
    print_status: { type: Number, default: 0 }, // 0 = antre / cetak sebagian, 1 = semua cetakan selesai

    // =========================================================================
    // ANTREAN AUTO-PRINT (PYTHON BRIDGE) & GERBANG RILIS QR TABLET
    // =========================================================================
    auto_print_state: {
      type: String,
      enum: [
        'none',          // belum masuk antrean auto-print
        'queued',        // siap diambil skrip Python lokal
        'claimed',       // diambil skrip Python, sedang download / kirim ke spooler
        'waiting_paper', // Epson L1100 mendeteksi PAPER_OUT, menunggu operator masukkan kertas
        'printing',      // printer terkonfirmasi aktif mencetak -> QR di tablet langsung muncul
        'completed',     // seluruh lembar selesai dicetak
        'error',         // error printer / download / spooler
        'skipped',       // dilewati / dibypass manual oleh operator
      ],
      default: 'none',
      index: true,
    },
    auto_print_paper_type: {
      type: String,
      enum: ['strip', 'news', ''],
      default: '',
    },
    auto_print_current_copy: { type: Number, default: 0, min: 0 }, // lembar ke-N yang sedang diproses
    auto_print_copies_remaining: { type: Number, default: 0, min: 0 }, // sisa lembar yang harus dicetak bridge
    auto_print_attempts: { type: Number, default: 0, min: 0 },
    auto_print_claimed_by: { type: String, default: '' },
    auto_print_claimed_at: { type: Date, default: null },
    auto_print_started_at: { type: Date, default: null },
    auto_print_completed_at: { type: Date, default: null },
    auto_print_printer_status: { type: String, default: '' }, // status spooler mentah (PRINTING, PAPER_OUT, dll)
    auto_print_error: { type: String, default: '' },

    // Gerbang rilis QR di layar tablet
    qr_released: { type: Boolean, default: false, index: true },
    qr_released_by: {
      type: String,
      enum: ['', 'printer', 'operator_bypass', 'auto_disabled', 'timeout'],
      default: '',
    },
    qr_released_at: { type: Date, default: null },

    created_at_wib: { type: String, required: true }, // Format YYYY-MM-DD HH:mm:ss (WIB)
    media_assets: { type: [mediaAssetItemSchema], default: [] },
  },
  { timestamps: true }
);

// Index komposit untuk polling FIFO antrean cetak Python Bridge agar super cepat
transactionSchema.index({ auto_print_state: 1, createdAt: 1 });

module.exports = mongoose.model('Transaction', transactionSchema);