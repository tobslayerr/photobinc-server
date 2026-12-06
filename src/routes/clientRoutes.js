const express = require('express');
const ctrl = require('../controllers/clientController');

const router = express.Router();

function noStoreClient(req, res, next) {
  res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
  res.setHeader('Pragma', 'no-cache');
  res.setHeader('Expires', '0');
  next();
}

router.get('/download-foto', noStoreClient, ctrl.renderDownloadPage);
router.get('/live-ar', ctrl.renderLiveArPage);
router.get('/api/download', noStoreClient, ctrl.proxyDownload);
router.get('/api/ar-target', ctrl.proxyArTarget);

module.exports = router;