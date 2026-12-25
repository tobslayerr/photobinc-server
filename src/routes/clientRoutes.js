const express = require('express');
const ctrl = require('../controllers/clientController');
const galleryCtrl = require('../controllers/galleryController');

const router = express.Router();

function noStoreClient(req, res, next) {
  res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
  res.setHeader('Pragma', 'no-cache');
  res.setHeader('Expires', '0');
  next();
}

// Halaman Download Satuan & Live AR (tetap terpisah)
router.get('/download-foto', noStoreClient, ctrl.renderDownloadPage);
router.get('/live-ar', ctrl.renderLiveArPage);
router.get('/api/download', noStoreClient, ctrl.proxyDownload);
router.get('/api/ar-target', ctrl.proxyArTarget);

// Halaman Rekap Galeri Event (/gallery/:slug) & Keseluruhan (/gallery/all)
router.get('/gallery', noStoreClient, (req, res) => {
  const qIndex = req.originalUrl.indexOf('?');
  const qs = qIndex >= 0 ? req.originalUrl.slice(qIndex) : '';
  return res.redirect(`/gallery/all${qs}`);
});
router.get('/gallery/:slug', noStoreClient, galleryCtrl.renderGalleryPage);

// API JSON Pagination & Hybrid Paket Sesi
router.get('/api/gallery/:scope/items', noStoreClient, galleryCtrl.getGalleryItemsApi);
router.get('/api/gallery/:scope/session/:orderId', noStoreClient, galleryCtrl.getGallerySessionBundleApi);

module.exports = router;