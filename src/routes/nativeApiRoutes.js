const express = require('express');
const multer = require('multer');
const ctrl = require('../controllers/nativeApiController');
const cameraRemoteCtrl = require('../controllers/cameraRemoteController');

const router = express.Router();
const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 4 * 1024 * 1024 },
});

router.get('/config', ctrl.getConfig);
router.get('/frames', ctrl.getFrames);
router.post('/voucher/validate', ctrl.validateVoucher);
router.post('/transaction/create', ctrl.createTransaction);
router.get('/transaction/check', ctrl.checkPayment);
router.post('/transaction/cancel', ctrl.cancelTransaction);
router.post('/midtrans/webhook', ctrl.handleMidtransWebhook);

router.get('/media/imagekit-auth', ctrl.getImageKitAuth);
router.post('/media/register', ctrl.registerUploadedMedia);
router.post('/media/upload', upload.single('file'), ctrl.uploadMediaFallback);

// Print-First & Background Media Attach
router.post('/session/queue-print', ctrl.queuePrintEarly);
router.post('/session/attach-media', ctrl.attachSessionMedia);
router.post('/session/finalize', ctrl.finalizeSession);

// Gerbang tunggu auto-print sebelum menampilkan QR di aplikasi tablet
router.get('/session/print-status', ctrl.getPrintStatus);
router.post('/session/release-qr-timeout', ctrl.releaseQrOnTimeout);

// Remote Kamera Realtime (Tablet <-> Web Admin)
router.post('/camera-remote/sync', cameraRemoteCtrl.syncFromTablet);
router.post('/camera-remote/end', cameraRemoteCtrl.endFromTablet);

module.exports = router;