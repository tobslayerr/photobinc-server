const mongoose = require('mongoose');

const mediaAssetSchema = new mongoose.Schema(
  {
    filename: { type: String, required: true, unique: true, index: true },
    url: { type: String, required: true },
    fileId: { type: String, default: '' },
    storage_account_id: { type: String, default: 'primary', index: true },
    type: { type: String, enum: ['photo', 'video', 'gif', 'raw', 'print'], default: 'photo' },
    order_id: { type: String, default: '', index: true },
    width: { type: Number, default: 0 },
    height: { type: Number, default: 0 },
    is_print_source: { type: Boolean, default: false },
    deleted_from_storage: { type: Boolean, default: false },
  },
  { timestamps: true }
);

mediaAssetSchema.index({ order_id: 1, type: 1 });

module.exports = mongoose.model('MediaAsset', mediaAssetSchema);