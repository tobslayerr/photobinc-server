const crypto = require('crypto');
const CameraRemoteSession = require('../models/CameraRemoteSession');

const SESSION_STALE_MS = 12 * 1000; // Jika tablet tidak kirim heartbeat > 12 detik, anggap selesai
const COMMAND_TTL_MS = 12 * 1000;   // Abaikan perintah lama yang tidak terproses > 12 detik

const ALLOWED_COMMANDS = new Set([
  'SET_TIMER',
  'SET_MIRROR',
  'CAPTURE',
  'OPEN_PREVIEW',
  'CLOSE_PREVIEW',
  'RETAKE',
  'PROCEED_EDITOR',
  'RESTART_CAMERA',
]);

// 1. POST /wp-json/photobooth/v1/camera-remote/sync (Dipanggil Tablet tiap ~600ms)
exports.syncFromTablet = async (req, res) => {
  try {
    res.set('Cache-Control', 'no-store, no-cache, must-revalidate, max-age=0');
    const body = req.body || {};
    const orderId = String(body.order_id || '').trim();
    if (!orderId) {
      return res.status(400).json({ success: false, message: 'order_id wajib diisi.' });
    }

    const ackCmdId = String(body.ack_cmd_id || '').trim();
    const now = new Date();

    const existing = await CameraRemoteSession.findOne({ order_id: orderId });

    // Cegah request sync yang terlambat menghidupkan kembali sesi yang sudah masuk Editor
    if (existing && existing.status === 'ended') {
      return res.json({ success: true, data: { ended: true, command: null } });
    }

    const totalShots = Math.max(1, Math.min(10, Math.floor(Number(body.total_shots) || 3)));
    const filledSlots = Array.isArray(body.filled_slots)
      ? body.filled_slots.slice(0, totalShots).map(Boolean)
      : Array(totalShots).fill(false);

    const stateUpdate = {
      status: 'active',
      package_name: String(body.package_name || 'strip'),
      total_shots: totalShots,
      taken_count: filledSlots.filter(Boolean).length,
      active_slot: Math.max(0, Math.min(totalShots - 1, Math.floor(Number(body.active_slot) || 0))),
      timer: Number(body.timer) === 3 ? 3 : 5,
      is_mirrored: Boolean(body.is_mirrored),
      is_cam_connected: Boolean(body.is_cam_connected),
      is_restarting: Boolean(body.is_restarting),
      is_capturing: Boolean(body.is_capturing),
      is_processing_shutter: Boolean(body.is_processing_shutter),
      is_retake_mode: Boolean(body.is_retake_mode),
      is_session_complete: Boolean(body.is_session_complete),
      countdown:
        body.countdown === null || body.countdown === undefined ? null : Number(body.countdown),
      preview_idx:
        body.preview_idx === null || body.preview_idx === undefined ? null : Number(body.preview_idx),
      filled_slots: filledSlots,
      last_heartbeat_at: now,
    };

    let commandToDeliver = null;

    if (!existing) {
      await CameraRemoteSession.create({
        order_id: orderId,
        ...stateUpdate,
        pending_command: null,
      });
    } else {
      const pending = existing.pending_command;
      const hasPending = pending && pending.cmd_id && pending.type;
      const isAcked = hasPending && ackCmdId && pending.cmd_id === ackCmdId;
      const isExpired =
        hasPending &&
        pending.created_at &&
        Date.now() - new Date(pending.created_at).getTime() > COMMAND_TTL_MS;

      if (isAcked || isExpired) {
        stateUpdate.pending_command = null;
      } else if (hasPending) {
        commandToDeliver = {
          cmd_id: pending.cmd_id,
          type: pending.type,
          payload: pending.payload || {},
        };
      }

      await CameraRemoteSession.updateOne(
        { _id: existing._id, status: 'active' },
        { $set: stateUpdate }
      );
    }

    return res.json({
      success: true,
      data: {
        ended: false,
        command: commandToDeliver,
      },
    });
  } catch (err) {
    return res.status(500).json({ success: false, message: err.message });
  }
};

// 2. POST /wp-json/photobooth/v1/camera-remote/end (Dipanggil Tablet saat masuk Editor / Unmount)
exports.endFromTablet = async (req, res) => {
  try {
    const orderId = String(req.body?.order_id || '').trim();
    if (!orderId) {
      return res.json({ success: true });
    }

    await CameraRemoteSession.updateOne(
      { order_id: orderId },
      {
        $set: {
          status: 'ended',
          pending_command: null,
          ended_at: new Date(),
        },
      }
    );

    return res.json({ success: true });
  } catch (err) {
    return res.status(500).json({ success: false, message: err.message });
  }
};

// 3. GET /admin/camera-remote/api/active (Dipanggil Halaman Operator Web tiap ~700ms)
exports.getActiveSessionsForAdmin = async (req, res) => {
  try {
    res.set('Cache-Control', 'no-store, no-cache, must-revalidate, max-age=0');
    const cutoff = new Date(Date.now() - SESSION_STALE_MS);

    const sessions = await CameraRemoteSession.find({
      status: 'active',
      last_heartbeat_at: { $gte: cutoff },
    })
      .sort({ last_heartbeat_at: -1 })
      .lean();

    return res.json({
      success: true,
      data: {
        server_time: Date.now(),
        sessions,
      },
    });
  } catch (err) {
    return res.status(500).json({ success: false, message: err.message });
  }
};

// 4. POST /admin/camera-remote/api/command (Operator Web kirim aksi ke Tablet)
exports.sendCommandFromAdmin = async (req, res) => {
  try {
    const orderId = String(req.body?.order_id || '').trim();
    const type = String(req.body?.type || '').trim().toUpperCase();
    const payload = req.body?.payload && typeof req.body.payload === 'object' ? req.body.payload : {};

    if (!orderId || !ALLOWED_COMMANDS.has(type)) {
      return res.status(400).json({
        success: false,
        message: 'order_id atau jenis perintah remote tidak valid.',
      });
    }

    const cmdId = `${Date.now()}-${crypto.randomBytes(3).toString('hex')}`;
    const cutoff = new Date(Date.now() - SESSION_STALE_MS);

    const updated = await CameraRemoteSession.findOneAndUpdate(
      {
        order_id: orderId,
        status: 'active',
        last_heartbeat_at: { $gte: cutoff },
      },
      {
        $set: {
          pending_command: {
            cmd_id: cmdId,
            type,
            payload,
            created_at: new Date(),
          },
        },
      },
      { new: true }
    ).lean();

    if (!updated) {
      return res.status(404).json({
        success: false,
        message: 'Sesi foto sudah selesai atau tablet tidak lagi di layar kamera.',
      });
    }

    return res.json({
      success: true,
      data: { cmd_id: cmdId, type, payload },
    });
  } catch (err) {
    return res.status(500).json({ success: false, message: err.message });
  }
};

// 5. GET /admin/camera-remote (Halaman Web Operator Realtime)
exports.renderRemotePage = (req, res) => {
  res.set('Cache-Control', 'no-store');
  res.type('html').send(`<!DOCTYPE html>
<html lang="id">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0, maximum-scale=1.0, user-scalable=no" />
  <title>Remote Kamera Operator — Photobinc</title>
  <style>
    * { box-sizing: border-box; margin: 0; padding: 0; font-family: system-ui, -apple-system, sans-serif; }
    body { background: #0b1020; color: #f8fafc; min-height: 100vh; padding: 16px; }
    .wrap { max-width: 680px; margin: 0 auto; }
    .topbar { display: flex; justify-content: space-between; align-items: center; margin-bottom: 16px; }
    .brand { font-size: 20px; font-weight: 800; letter-spacing: 0.5px; }
    .pill { font-size: 12px; font-weight: 700; padding: 5px 12px; border-radius: 99px; background: #1e293b; color: #94a3b8; }
    .pill.online { background: rgba(16,185,129,.18); color: #34d399; border: 1px solid #10b981; }
    .empty { background: #131b2e; border: 2px dashed #334155; border-radius: 20px; padding: 48px 20px; text-align: center; }
    .empty h2 { font-size: 20px; margin-bottom: 8px; color: #e2e8f0; }
    .empty p { font-size: 14px; color: #94a3b8; line-height: 1.5; }
    .card { background: #131b2e; border: 1.5px solid #26334d; border-radius: 20px; padding: 18px; margin-bottom: 14px; }
    .row { display: flex; gap: 10px; align-items: center; flex-wrap: wrap; }
    .space-between { justify-content: space-between; }
    .meta { font-size: 12px; color: #94a3b8; margin-top: 3px; }
    .status-banner { margin-top: 12px; padding: 10px 14px; border-radius: 12px; font-size: 14px; font-weight: 700; background: #1e293b; color: #cbd5e1; }
    .status-banner.counting { background: rgba(56,189,248,.18); color: #7dd3fc; border: 1px solid #38bdf8; }
    .status-banner.preview { background: rgba(245,158,11,.18); color: #fde68a; border: 1px solid #f59e0b; }
    .status-banner.done { background: rgba(16,185,129,.18); color: #6ee7b7; border: 1px solid #10b981; }
    .label { font-size: 12px; font-weight: 700; color: #94a3b8; text-transform: uppercase; letter-spacing: .8px; margin-bottom: 8px; }
    .btn { border: none; border-radius: 14px; padding: 12px 16px; font-size: 14px; font-weight: 800; cursor: pointer; transition: transform .08s, opacity .15s; color: #fff; background: #334155; }
    .btn:active { transform: scale(0.97); }
    .btn:disabled { opacity: 0.42; cursor: not-allowed; }
    .btn.active { background: #6366f1; box-shadow: 0 0 0 2px #818cf8 inset; }
    .btn.capture { width: 100%; padding: 18px; font-size: 18px; background: #ff4d6d; border-radius: 16px; letter-spacing: .8px; }
    .btn.close-preview { width: 100%; padding: 15px; font-size: 16px; background: #f59e0b; color: #111827; margin-top: 10px; }
    .btn.next { width: 100%; padding: 16px; font-size: 16px; background: #10b981; margin-top: 10px; }
    .btn.sm { padding: 8px 12px; font-size: 12px; border-radius: 10px; }
    .btn.danger { background: #e11d48; }
    .btn.preview-open { background: #0284c7; }
    .slots { display: grid; grid-template-columns: repeat(auto-fit, minmax(150px, 1fr)); gap: 10px; }
    .slot { background: #0b1020; border: 1.5px solid #26334d; border-radius: 14px; padding: 12px; }
    .slot.active-slot { border-color: #6366f1; }
    .slot.filled { border-color: #10b981; }
    .slot-title { font-size: 14px; font-weight: 800; margin-bottom: 4px; }
    .slot-state { font-size: 12px; color: #94a3b8; margin-bottom: 10px; }
    .slot-actions { display: flex; gap: 6px; }
    .slot-actions .btn { flex: 1; }
    .toast { position: fixed; bottom: 18px; left: 50%; transform: translateX(-50%); background: #1e293b; border: 1px solid #475569; color: #f8fafc; padding: 10px 18px; border-radius: 99px; font-size: 13px; font-weight: 700; display: none; z-index: 99; }
  </style>
</head>
<body>
  <div class="wrap">
    <div class="topbar">
      <div class="brand">📷 Remote Kamera Operator</div>
      <div id="connPill" class="pill">Menghubungkan...</div>
    </div>
    <div id="root"></div>
  </div>
  <div id="toast" class="toast"></div>

  <script>
    const rootEl = document.getElementById('root');
    const connPill = document.getElementById('connPill');
    const toastEl = document.getElementById('toast');
    let toastTimer = null;
    let isSending = false;
    let currentSession = null;

    function showToast(msg) {
      toastEl.textContent = msg;
      toastEl.style.display = 'block';
      clearTimeout(toastTimer);
      toastTimer = setTimeout(() => { toastEl.style.display = 'none'; }, 1800);
    }

    async function sendCmd(orderId, type, payload = {}) {
      if (isSending) return;
      isSending = true;
      try {
        const res = await fetch('/admin/camera-remote/api/command', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ order_id: orderId, type, payload })
        });
        const json = await res.json();
        if (!json.success) {
          showToast(json.message || 'Gagal mengirim perintah');
        } else {
          showToast('Perintah terkirim: ' + type.replace('_', ' '));
        }
      } catch (e) {
        showToast('Koneksi gagal');
      } finally {
        isSending = false;
        setTimeout(pollActive, 180);
      }
    }

    function render(session) {
      currentSession = session;
      if (!session) {
        rootEl.innerHTML = \`
          <div class="empty">
            <h2>Menunggu Sesi Foto Masuk...</h2>
            <p>Halaman ini otomatis terisi saat tamu masuk ke layar Kamera,<br/>dan otomatis kosong kembali begitu sesi pindah ke halaman Sunting.</p>
          </div>\`;
        return;
      }

      const busy = session.is_capturing || session.is_processing_shutter || session.is_restarting;
      const previewOpen = session.preview_idx !== null && session.preview_idx !== undefined;
      const canCapture = session.is_cam_connected && !busy && !session.is_session_complete;

      let bannerClass = '';
      let bannerText = 'Kamera siap — menunggu klik Ambil Foto';
      if (!session.is_cam_connected) {
        bannerText = 'Menghubungkan ke kamera DSLR...';
      } else if (session.countdown !== null && session.countdown !== undefined) {
        bannerClass = 'counting';
        bannerText = '⏳ COUNTDOWN: ' + session.countdown + ' DETIK...';
      } else if (session.is_processing_shutter) {
        bannerClass = 'counting';
        bannerText = '📸 Mengambil & mentransfer foto dari DSLR...';
      } else if (previewOpen) {
        bannerClass = 'preview';
        bannerText = '🖼️ Preview Foto ke-' + (session.preview_idx + 1) + ' sedang tampil di layar tablet';
      } else if (session.is_session_complete) {
        bannerClass = 'done';
        bannerText = '✅ Semua ' + session.total_shots + ' pose selesai! Siap lanjut ke halaman Sunting.';
      }

      const slotsHtml = (session.filled_slots || []).map((filled, idx) => {
        const isTarget = !session.is_session_complete && session.active_slot === idx;
        const isPreviewingThis = previewOpen && session.preview_idx === idx;
        return \`
          <div class="slot \${filled ? 'filled' : ''} \${isTarget ? 'active-slot' : ''}">
            <div class="slot-title">Pose \${idx + 1} \${isPreviewingThis ? '(PREVIEW)' : ''}</div>
            <div class="slot-state">\${filled ? 'Sudah terisi' : (isTarget ? 'Slot berikutnya' : 'Kosong')}</div>
            <div class="slot-actions">
              \${isPreviewingThis
                ? \`<button class="btn sm" style="background:#f59e0b;color:#111827" onclick="sendCmd('\${session.order_id}','CLOSE_PREVIEW')">Tutup</button>\`
                : \`<button class="btn sm preview-open" \${!filled || busy ? 'disabled' : ''} onclick="sendCmd('\${session.order_id}','OPEN_PREVIEW',{slot:\${idx}})">Preview</button>\`
              }
              <button class="btn sm danger" \${!filled || busy ? 'disabled' : ''} onclick="sendCmd('\${session.order_id}','RETAKE',{slot:\${idx}})">Ulang</button>
            </div>
          </div>\`;
      }).join('');

      rootEl.innerHTML = \`
        <div class="card">
          <div class="row space-between">
            <div>
              <div style="font-size:17px;font-weight:800;">Sesi Aktif (\${session.taken_count}/\${session.total_shots} Foto)</div>
              <div class="meta">Order: \${session.order_id} • Paket: \${String(session.package_name || '').toUpperCase()}</div>
            </div>
            <button class="btn sm" \${busy ? 'disabled' : ''} onclick="sendCmd('\${session.order_id}','RESTART_CAMERA')">↻ Restart DSLR</button>
          </div>
          <div class="status-banner \${bannerClass}">\${bannerText}</div>
        </div>

        <div class="card">
          <div class="label">Pengaturan Timer &amp; Kamera</div>
          <div class="row" style="margin-bottom:14px;">
            <button class="btn \${session.timer === 3 ? 'active' : ''}" style="flex:1" \${busy ? 'disabled' : ''} onclick="sendCmd('\${session.order_id}','SET_TIMER',{timer:3})">⏱️ 3 Detik</button>
            <button class="btn \${session.timer === 5 ? 'active' : ''}" style="flex:1" \${busy ? 'disabled' : ''} onclick="sendCmd('\${session.order_id}','SET_TIMER',{timer:5})">⏱️ 5 Detik</button>
            <button class="btn \${session.is_mirrored ? 'active' : ''}" style="flex:1" \${busy ? 'disabled' : ''} onclick="sendCmd('\${session.order_id}','SET_MIRROR',{is_mirrored:\${!session.is_mirrored}})">🪞 Mirror: \${session.is_mirrored ? 'ON' : 'OFF'}</button>
          </div>

          <button class="btn capture" \${!canCapture ? 'disabled' : ''} onclick="sendCmd('\${session.order_id}','CAPTURE')">
            \${busy ? 'MEMOTRET...' : (session.is_session_complete ? 'SEMUA POSE SELESAI' : '📸 AMBIL FOTO KE-' + (session.active_slot + 1))}
          </button>

          \${previewOpen ? \`
            <button class="btn close-preview" onclick="sendCmd('\${session.order_id}','CLOSE_PREVIEW')">
              ✕ TUTUP PREVIEW FOTO KE-\${session.preview_idx + 1} DI TABLET
            </button>\` : ''}

          \${session.is_session_complete && !busy ? \`
            <button class="btn next" onclick="sendCmd('\${session.order_id}','PROCEED_EDITOR')">
              LANJUT KE HALAMAN SUNTING → (CLEAR SESI)
            </button>\` : ''}
        </div>

        <div class="card">
          <div class="label">Kontrol Preview &amp; Ulang Per Pose</div>
          <div class="slots">\${slotsHtml}</div>
        </div>
      \`;
    }

    async function pollActive() {
      try {
        const res = await fetch('/admin/camera-remote/api/active', { cache: 'no-store' });
        const json = await res.json();
        if (json.success) {
          const list = json.data?.sessions || [];
          connPill.textContent = list.length > 0 ? '● LIVE (' + list.length + ' Sesi)' : '● Standby';
          connPill.className = 'pill online';
          render(list[0] || null);
        }
      } catch (e) {
        connPill.textContent = 'Offline / Reconnecting...';
        connPill.className = 'pill';
      }
    }

    pollActive();
    setInterval(pollActive, 700);
  </script>
</body>
</html>`);
};