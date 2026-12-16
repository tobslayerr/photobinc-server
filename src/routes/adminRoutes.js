const express = require('express');
const multer = require('multer');
const { requireAuth } = require('../middlewares/auth');
const ctrl = require('../controllers/adminController');
const eventCtrl = require('../controllers/eventAdminController');
const cameraRemoteCtrl = require('../controllers/cameraRemoteController');

const router = express.Router();
const uploadJson = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 2 * 1024 * 1024 }, // 2 MB bulat (integer)
});

// Semua route di bawah /admin wajib login sebagai admin
router.use(requireAuth(['admin']));

router.get('/', (req, res) => res.redirect('/admin/sales'));

// Sales & Rekap
router.get('/sales', ctrl.getSalesPage);
router.get('/sales/export-excel', ctrl.exportSalesExcel);
router.delete('/sales/:orderId', ctrl.deleteInvoice);

// Remote Kamera Operator Realtime
router.get('/camera-remote', cameraRemoteCtrl.renderRemotePage);
router.get('/camera-remote/api/active', cameraRemoteCtrl.getActiveSessionsForAdmin);
router.post('/camera-remote/api/command', cameraRemoteCtrl.sendCommandFromAdmin);

// Event Mode CMS (Custom Event, HomeScreen, Moodboard Tablet, Filter Frame, & Branding Download)
router.get('/events', eventCtrl.getEventsPage);
router.post('/events/save', eventCtrl.saveEventProfile);
router.post('/events/deactivate', eventCtrl.deactivateAllEvents);
router.post('/events/:id/activate', eventCtrl.activateEventProfile);
router.post('/events/:id/duplicate', eventCtrl.duplicateEventProfile);
router.delete('/events/:id', eventCtrl.deleteEventProfile);

// Frames, Harga & Visual Editor + Drag & Drop Reorder + Import/Export JSON WordPress
router.get('/frames', ctrl.getFramesPage);
router.post('/frames/save', ctrl.saveFramesAndSettings);
router.post('/frames/reorder', ctrl.reorderFrames);
router.get('/frames/export-json', ctrl.exportFramesJson);
router.post('/frames/import-json', uploadJson.single('import_file'), ctrl.importFramesJson);

// Payment Settings & Midtrans Encrypted Credential Test
router.get('/payment', ctrl.getPaymentPage);
router.post('/payment/save', ctrl.savePaymentSettings);
router.post('/payment/test-midtrans', ctrl.testMidtransConnection);

// Storage / Cadangan API ImageKit.io (Khusus Media Sesi; Frame & QRIS tetap Primary)
router.get('/storage', ctrl.getStoragePage);
router.post('/storage/mode', ctrl.saveStorageActiveMode);
router.post('/storage/add', ctrl.addImageKitBackup);
router.post('/storage/toggle/:id', ctrl.toggleImageKitBackup);
router.post('/storage/priority/:id', ctrl.updateImageKitBackupPriority);
router.delete('/storage/:id', ctrl.deleteImageKitBackup);
router.post('/storage/test', ctrl.testImageKitConnection);

// Vouchers & E-Voucher Studio
router.get('/vouchers', ctrl.getVouchersPage);
router.get('/vouchers/json', ctrl.getVouchersJson);
router.post('/vouchers/expiry', ctrl.saveGlobalVoucherExpiry);
router.post('/vouchers/create', ctrl.createVouchers);
router.post('/vouchers/delete-batch', ctrl.deleteVoucherBatch);
router.post('/vouchers/evoucher-theme', ctrl.saveEvoucherTheme);
router.delete('/vouchers/:id', ctrl.deleteVoucher);

// Direct Upload Signature ImageKit untuk Admin Browser (Terkunci di Primary .env)
router.get('/api/imagekit-auth', ctrl.getAdminImageKitAuth);

module.exports = router;