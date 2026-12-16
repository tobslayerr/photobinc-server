const mongoose = require('mongoose');

const PendingCommandSchema = new mongoose.Schema(
  {
    cmd_id: { type: String, default: '' },
    type: { type: String, default: '' }, // SET_TIMER | SET_MIRROR | CAPTURE | OPEN_PREVIEW | CLOSE_PREVIEW | RETAKE | PROCEED_EDITOR | RESTART_CAMERA
    payload: { type: mongoose.Schema.Types.Mixed, default: {} },
    created_at: { type: Date, default: Date.now },
  },
  { _id: false }
);

const CameraRemoteSessionSchema = new mongoose.Schema(
  {
    order_id: { type: String, required: true, unique: true, index: true },
    status: { type: String, enum: ['active', 'ended'], default: 'active', index: true },
    package_name: { type: String, default: 'strip' },
    total_shots: { type: Number, default: 3 },
    taken_count: { type: Number, default: 0 },
    active_slot: { type: Number, default: 0 },
    timer: { type: Number, default: 5 },
    is_mirrored: { type: Boolean, default: true },
    is_cam_connected: { type: Boolean, default: false },
    is_restarting: { type: Boolean, default: false },
    is_capturing: { type: Boolean, default: false },
    is_processing_shutter: { type: Boolean, default: false },
    is_retake_mode: { type: Boolean, default: false },
    is_session_complete: { type: Boolean, default: false },
    countdown: { type: Number, default: null },
    preview_idx: { type: Number, default: null },
    filled_slots: { type: [Boolean], default: [] },
    pending_command: { type: PendingCommandSchema, default: null },
    last_heartbeat_at: { type: Date, default: Date.now, index: true },
    ended_at: { type: Date, default: null },
  },
  { timestamps: true }
);

// Auto-hapus dokumen lama setelah 1 jam agar database selalu bersih
CameraRemoteSessionSchema.index({ updatedAt: 1 }, { expireAfterSeconds: 3600 });

module.exports = mongoose.model('CameraRemoteSession', CameraRemoteSessionSchema);