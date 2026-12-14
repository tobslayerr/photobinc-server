const express = require('express');
const { requireAuth, requireBridgeAuth } = require('../middlewares/auth');
const ctrl = require('../controllers/operatorController');

const router = express.Router();

// =========================================================================
// 1. ENDPOINT KHUSUS SKRIP PYTHON PRINT BRIDGE LOKAL (TOKEN AUTH)
//    Wajib didaftarkan SEBELUM middleware requireAuth cookie browser!
// =========================================================================
router.get('/api/bridge/config', requireBridgeAuth, ctrl.bridgeGetConfig);
router.post('/api/bridge/heartbeat', requireBridgeAuth, ctrl.bridgeHeartbeat);
router.post('/api/bridge/claim-next', requireBridgeAuth, ctrl.bridgeClaimNext);
router.post('/api/bridge/job-status', requireBridgeAuth, ctrl.bridgeUpdateJobStatus);

// =========================================================================
// 2. DASHBOARD & KONTROL OPERATOR WEB (ROLE: ADMIN & OPERATOR)
// =========================================================================
router.use(requireAuth(['admin', 'operator']));

router.get('/', ctrl.renderDashboard);
router.get('/api/payment-queue', ctrl.getPaymentQueue);
router.post('/api/admit-payment', ctrl.admitPayment);
router.post('/api/reject-payment', ctrl.rejectPayment);
router.get('/api/print-queue', ctrl.getPrintQueue);
router.post('/api/mark-printed', ctrl.markPrinted);

// Pengaturan 3 Mode Printer, Skip Auto-Print, Margin/Gap Borderless & Token Bridge
router.get('/api/print-settings', ctrl.getPrintSettings);
router.post('/api/print-settings', ctrl.updatePrintSettings);
router.post('/api/print-settings/skip-auto-mode', ctrl.toggleSkipAutoPrintMode);
router.post('/api/print-settings/regenerate-token', ctrl.regenerateBridgeToken);

// Kontrol Antrean Auto-Print & Rilis QR Darurat
router.post('/api/print-job/requeue', ctrl.requeuePrintJob);
router.post('/api/print-job/bypass-qr', ctrl.bypassQrRelease);
router.post('/api/print-job/skip', ctrl.skipPrintJob);
router.post('/api/print-job/skip-all', ctrl.skipAllPrintJobs);

module.exports = router;