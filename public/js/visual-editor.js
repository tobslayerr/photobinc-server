jQuery(document).ready(function ($) {
  // =========================================================================
  // 0. INJEKSI CSS STUDIO (X-RAY CEK BOCOR, RESIZE HANDLES, MODAL LAYAR PENUH)
  // =========================================================================
  if (!document.getElementById('ve-studio-pro-style')) {
    const style = document.createElement('style');
    style.id = 've-studio-pro-style';
    style.textContent = `
      .ve-studio-bar {
        display: flex; flex-wrap: wrap; gap: 5px; align-items: center;
        margin-bottom: 8px; padding: 6px 8px; background: #0f172a;
        border-radius: 7px; color: #f8fafc; font-size: 11px;
      }
      .ve-sbtn {
        border: 1px solid #334155; background: #1e293b; color: #f8fafc;
        border-radius: 5px; padding: 4px 8px; font-size: 11px; font-weight: 700;
        cursor: pointer; line-height: 1.2; transition: 0.12s;
      }
      .ve-sbtn:hover { background: #334155; }
      .ve-sbtn.is-active { background: #22c55e; color: #052e16; border-color: #4ade80; }
      .ve-sbtn-blue { background: #2563eb; border-color: #3b82f6; color: #fff; }
      .ve-sbtn-blue:hover { background: #1d4ed8; }
      .ve-sort-select {
        background: #1e293b; color: #f8fafc; border: 1px solid #475569;
        border-radius: 5px; padding: 3px 6px; font-size: 11px; font-weight: 700;
      }
      .ve-leak-badge {
        width: 100%; margin-top: 2px; padding: 4px 8px; border-radius: 5px;
        font-size: 11px; font-weight: 700; display: none;
      }
      .ve-leak-badge.is-ok { display: block; background: #14532d; color: #86efac; border: 1px solid #22c55e; }
      .ve-leak-badge.is-warn { display: block; background: #7f1d1d; color: #fecaca; border: 1px solid #ef4444; }

      /* Mode X-Ray: Background hijau neon, PNG di layer atas, kotak foto gelap di bawah PNG */
      .ve-canvas.is-xray {
        background-color: #00ff66 !important;
        background-image: repeating-linear-gradient(
          45deg, rgba(255,0,255,0.22) 0, rgba(255,0,255,0.22) 8px, transparent 8px, transparent 16px
        ) !important;
      }
      .ve-canvas.is-xray .ve-img {
        position: relative;
        z-index: 25 !important;
        pointer-events: none !important;
      }
      .ve-canvas.is-xray .ve-box {
        z-index: 8 !important;
        background-color: #111827 !important;
        background-image: repeating-linear-gradient(
          -45deg, #1f2937 0, #1f2937 10px, #111827 10px, #111827 20px
        ) !important;
        border: none !important;
        box-shadow: none !important;
      }
      .ve-canvas.is-xray .ve-box:focus {
        outline: 2px dashed #38bdf8 !important;
        outline-offset: -2px;
      }
      .ve-canvas.is-xray .box-label {
        position: relative; z-index: 30; background: rgba(15,23,42,0.8);
        color: #f8fafc; font-size: 13px; padding: 2px 7px; border-radius: 5px;
      }

      /* 8 Handle Resize pada Kotak */
      .ve-rhandle {
        position: absolute; width: 10px; height: 10px;
        background: #ffffff; border: 2px solid #0284c7; border-radius: 2px;
        z-index: 40; opacity: 0; transition: opacity 0.12s;
      }
      .ve-box:hover .ve-rhandle,
      .ve-box:focus .ve-rhandle { opacity: 1; }
      .ve-rhandle[data-dir="nw"] { top: -5px; left: -5px; cursor: nwse-resize; }
      .ve-rhandle[data-dir="n"]  { top: -5px; left: calc(50% - 5px); cursor: ns-resize; }
      .ve-rhandle[data-dir="ne"] { top: -5px; right: -5px; cursor: nesw-resize; }
      .ve-rhandle[data-dir="e"]  { top: calc(50% - 5px); right: -5px; cursor: ew-resize; }
      .ve-rhandle[data-dir="se"] { bottom: -5px; right: -5px; cursor: nwse-resize; }
      .ve-rhandle[data-dir="s"]  { bottom: -5px; left: calc(50% - 5px); cursor: ns-resize; }
      .ve-rhandle[data-dir="sw"] { bottom: -5px; left: -5px; cursor: nesw-resize; }
      .ve-rhandle[data-dir="w"]  { top: calc(50% - 5px); left: -5px; cursor: ew-resize; }

      /* Mode Perbesar Layar Penuh (Modal Fokus tanpa memindahkan DOM form) */
      .visual-editor-container.is-modal-open {
        position: fixed !important;
        inset: 14px !important;
        z-index: 9999 !important;
        margin: 0 !important;
        overflow: auto !important;
        box-shadow: 0 25px 70px rgba(0,0,0,0.65) !important;
        border: 3px solid #2563eb !important;
        opacity: 1 !important;
        filter: none !important;
        align-items: flex-start;
      }
      .visual-editor-container.is-modal-open .ve-left {
        flex: 0 0 min(560px, 52vw) !important;
        max-width: 100% !important;
      }
      .visual-editor-container.is-modal-open .canvas-viewport {
        max-height: 76vh !important;
      }
      body.ve-modal-lock { overflow: hidden !important; }
    `;
    document.head.appendChild(style);
  }

  // Cache mask lubang transparan per URL agar cek bocor instan (<5ms)
  const holeScanCache = new Map();

  function roundDec(val, precision = 1) {
    const num = Number(val);
    if (!Number.isFinite(num)) return 0;
    const factor = Math.pow(10, precision);
    return Math.round(num * factor) / factor;
  }

  function parseDec(val, fallback = 0) {
    if (val === '' || val === null || val === undefined) return fallback;
    const num = parseFloat(String(val).trim().replace(',', '.'));
    return Number.isFinite(num) ? num : fallback;
  }

  // Newspaper mendukung hingga 3 kotak foto (P1..P3); Classic Strip 6 kotak foto (P1..P6)
  function getMaxPoses(container) {
    return String(container.data('prefix') || '').startsWith('news') ? 3 : 6;
  }

  function getCanvasScales(container) {
    const isNews = String(container.data('prefix') || '').startsWith('news');
    const canvasW = parseDec(container.find('.canvas-w').val(), 1200) || 1200;
    const canvasH = parseDec(container.find('.canvas-h').val(), isNews ? 1600 : 1800) || (isNews ? 1600 : 1800);
    const previewArea = container.find('.ve-canvas');
    const previewImg = container.find('.ve-img');
    const dispW = previewArea.width();
    const dispH = previewArea.height();
    const scaleX = dispW / canvasW;
    const imgDom = previewImg[0];
    const imgLoaded =
      Boolean((previewImg.attr('src') || '').trim()) &&
      imgDom &&
      imgDom.complete &&
      imgDom.naturalHeight > 0;
    const scaleY = imgLoaded && dispH > 50 ? dispH / canvasH : scaleX;
    return { canvasW, canvasH, scaleX, scaleY };
  }

  function getSlots(container) {
    const maxPoses = getMaxPoses(container);
    const list = [];
    for (let p = 1; p <= maxPoses; p++) {
      list.push({
        pose: p,
        x: parseDec(container.find('.pose-x-' + p).val(), 0),
        y: parseDec(container.find('.pose-y-' + p).val(), 0),
        w: parseDec(container.find('.pose-w-' + p).val(), 0),
        h: parseDec(container.find('.pose-h-' + p).val(), 0),
      });
    }
    return list;
  }

  function setSlot(container, pose, s) {
    container.find('.pose-x-' + pose).val(roundDec(s.x, 1));
    container.find('.pose-y-' + pose).val(roundDec(s.y, 1));
    container.find('.pose-w-' + pose).val(roundDec(s.w, 1));
    container.find('.pose-h-' + pose).val(roundDec(s.h, 1));
  }

  // Hitung batas bleed aman per sisi agar kotak tidak pernah menabrak kotak tetangga
  function applySmartBleed(boxes, canvasW, canvasH, targetBleed) {
    if (targetBleed === 0) return boxes;
    return boxes.map((a, idxA) => {
      if (a.w <= 0 || a.h <= 0) return a;

      if (targetBleed < 0) {
        const shrink = Math.abs(targetBleed);
        const newW = Math.max(40, a.w - shrink * 2);
        const newH = Math.max(40, a.h - shrink * 2);
        return {
          ...a,
          x: Math.round(a.x + (a.w - newW) / 2),
          y: Math.round(a.y + (a.h - newH) / 2),
          w: Math.round(newW),
          h: Math.round(newH),
        };
      }

      let padL = targetBleed;
      let padR = targetBleed;
      let padT = targetBleed;
      let padB = targetBleed;

      boxes.forEach((b, idxB) => {
        if (idxA === idxB || b.w <= 0 || b.h <= 0) return;

        // Saling berhadapan secara horizontal (baris beririsan)
        if (a.y < b.y + b.h && b.y < a.y + a.h) {
          if (b.x >= a.x + a.w) {
            const gap = b.x - (a.x + a.w);
            padR = Math.min(padR, Math.max(0, Math.floor(gap / 2) - 1));
          } else if (a.x >= b.x + b.w) {
            const gap = a.x - (b.x + b.w);
            padL = Math.min(padL, Math.max(0, Math.floor(gap / 2) - 1));
          }
        }

        // Saling berhadapan secara vertikal (kolom beririsan)
        if (a.x < b.x + b.w && b.x < a.x + a.w) {
          if (b.y >= a.y + a.h) {
            const gap = b.y - (a.y + a.h);
            padB = Math.min(padB, Math.max(0, Math.floor(gap / 2) - 1));
          } else if (a.y >= b.y + b.h) {
            const gap = a.y - (b.y + b.h);
            padT = Math.min(padT, Math.max(0, Math.floor(gap / 2) - 1));
          }
        }
      });

      const x = Math.max(0, Math.round(a.x - padL));
      const y = Math.max(0, Math.round(a.y - padT));
      const right = Math.min(canvasW, Math.round(a.x + a.w + padR));
      const bottom = Math.min(canvasH, Math.round(a.y + a.h + padB));

      return {
        ...a,
        x,
        y,
        w: Math.max(20, right - x),
        h: Math.max(20, bottom - y),
      };
    });
  }

  // Muat gambar CORS-safe untuk analisis piksel alpha (bekerja untuk warna & ukuran apapun)
  function loadCorsImage(rawSrc) {
    return new Promise((resolve, reject) => {
      const tryLoad = (src, allowFallback) => {
        const img = new Image();
        img.crossOrigin = 'anonymous';
        img.onload = () => resolve(img);
        img.onerror = () => {
          if (allowFallback) tryLoad(rawSrc, false);
          else reject(new Error('Gagal memuat PNG dengan izin CORS.'));
        };
        img.src = src;
      };
      const sep = rawSrc.includes('?') ? '&' : '?';
      tryLoad(rawSrc + sep + '_pb_scan=' + Date.now(), true);
    });
  }

  // Scan lubang transparan murni (alpha < 140) — TIDAK PERNAH salah mendeteksi warna putih!
  async function scanTransparentHoles(rawSrc, maxPoses) {
    const cacheKey = rawSrc + '::' + maxPoses;
    if (holeScanCache.has(cacheKey)) {
      return holeScanCache.get(cacheKey);
    }

    const img = await loadCorsImage(rawSrc);
    const natW = img.naturalWidth || img.width;
    const natH = img.naturalHeight || img.height;

    // Skala kerja maks 1400px agar scan 3750x5625 super cepat (<40ms) dan hemat RAM
    const scanScale = Math.min(1, 1400 / Math.max(natW, natH));
    const sw = Math.max(16, Math.round(natW * scanScale));
    const sh = Math.max(16, Math.round(natH * scanScale));

    const off = document.createElement('canvas');
    off.width = sw;
    off.height = sh;
    const ctx = off.getContext('2d', { willReadFrequently: true });
    ctx.clearRect(0, 0, sw, sh);
    ctx.drawImage(img, 0, 0, sw, sh);

    const data = ctx.getImageData(0, 0, sw, sh).data;
    const totalPx = sw * sh;
    const isTrans = new Uint8Array(totalPx);
    let transCount = 0;

    // Hanya piksel transparan (a < 140) yang dianggap lubang -> aman untuk frame putih, hitam, pastel, warna apapun
    for (let i = 0; i < totalPx; i++) {
      if (data[i * 4 + 3] < 140) {
        isTrans[i] = 1;
        transCount++;
      }
    }

    if (transCount < totalPx * 0.005) {
      throw new Error('PNG ini tidak memiliki lubang transparan. Pastikan kotak foto sudah dilubangi (alpha transparan).');
    }

    const visited = new Uint8Array(totalPx);
    const regionIdMap = new Int32Array(totalPx);
    const queue = new Int32Array(totalPx);
    const regions = [];
    let currentRegionId = 0;

    for (let y = 0; y < sh; y++) {
      for (let x = 0; x < sw; x++) {
        const startIdx = y * sw + x;
        if (isTrans[startIdx] !== 1 || visited[startIdx] !== 0) continue;

        currentRegionId++;
        let head = 0;
        let tail = 0;
        queue[tail++] = startIdx;
        visited[startIdx] = 1;
        regionIdMap[startIdx] = currentRegionId;

        let minX = x, maxX = x, minY = y, maxY = y, count = 0;
        let touchesBorder = false;

        while (head < tail) {
          const cur = queue[head++];
          const cx = cur % sw;
          const cy = (cur - cx) / sw;
          count++;

          if (cx < minX) minX = cx;
          if (cx > maxX) maxX = cx;
          if (cy < minY) minY = cy;
          if (cy > maxY) maxY = cy;
          if (cx === 0 || cy === 0 || cx === sw - 1 || cy === sh - 1) touchesBorder = true;

          if (cx + 1 < sw) {
            const ni = cur + 1;
            if (isTrans[ni] === 1 && visited[ni] === 0) {
              visited[ni] = 1; regionIdMap[ni] = currentRegionId; queue[tail++] = ni;
            }
          }
          if (cx - 1 >= 0) {
            const ni = cur - 1;
            if (isTrans[ni] === 1 && visited[ni] === 0) {
              visited[ni] = 1; regionIdMap[ni] = currentRegionId; queue[tail++] = ni;
            }
          }
          if (cy + 1 < sh) {
            const ni = cur + sw;
            if (isTrans[ni] === 1 && visited[ni] === 0) {
              visited[ni] = 1; regionIdMap[ni] = currentRegionId; queue[tail++] = ni;
            }
          }
          if (cy - 1 >= 0) {
            const ni = cur - sw;
            if (isTrans[ni] === 1 && visited[ni] === 0) {
              visited[ni] = 1; regionIdMap[ni] = currentRegionId; queue[tail++] = ni;
            }
          }
        }

        const bw = maxX - minX + 1;
        const bh = maxY - minY + 1;
        const areaRatio = count / totalPx;
        const fillRatio = count / (bw * bh);

        // Saring hanya lubang foto asli: abaikan lubang kecil film strip & margin transparan luar
        if (areaRatio < 0.012 || areaRatio > 0.62) continue;
        if (bw < sw * 0.08 || bh < sh * 0.06) continue;
        if (bw > sw * 0.96 && bh > sh * 0.96) continue;
        if (touchesBorder && (fillRatio < 0.55 || bw > sw * 0.85 || bh > sh * 0.85)) continue;

        regions.push({ id: currentRegionId, minX, minY, maxX, maxY, bw, bh, count });
      }
    }

    // Jika terdeteksi lebih dari kapasitas (misal ada ornamen bolong), ambil yang terbesar
    regions.sort((a, b) => b.count - a.count);
    const selectedRegions = regions.slice(0, maxPoses);
    const validIdSet = new Set(selectedRegions.map((r) => r.id));

    // Buat mask piksel lubang foto asli (termasuk anti-aliasing a < 210 di sekitar lubang) untuk X-Ray Leak Check
    const photoHoleMask = new Uint8Array(totalPx);
    selectedRegions.forEach((r) => {
      const y0 = Math.max(0, r.minY - 2);
      const y1 = Math.min(sh - 1, r.maxY + 2);
      const x0 = Math.max(0, r.minX - 2);
      const x1 = Math.min(sw - 1, r.maxX + 2);
      for (let py = y0; py <= y1; py++) {
        for (let px = x0; px <= x1; px++) {
          const pIdx = py * sw + px;
          if (validIdSet.has(regionIdMap[pIdx]) || data[pIdx * 4 + 3] < 210) {
            if (
              validIdSet.has(regionIdMap[pIdx]) ||
              (px > 0 && validIdSet.has(regionIdMap[pIdx - 1])) ||
              (px + 1 < sw && validIdSet.has(regionIdMap[pIdx + 1])) ||
              (py > 0 && validIdSet.has(regionIdMap[pIdx - sw])) ||
              (py + 1 < sh && validIdSet.has(regionIdMap[pIdx + sw]))
            ) {
              photoHoleMask[pIdx] = 1;
            }
          }
        }
      }
    });

    const result = { natW, natH, sw, sh, regions: selectedRegions, photoHoleMask };
    holeScanCache.set(cacheKey, result);
    return result;
  }

  // Cek otomatis apakah masih ada piksel lubang PNG yang belum tertutup kotak foto
  async function runLeakCheck(container) {
    const $badge = container.find('.ve-leak-badge');
    const rawSrc = (container.find('.ve-img').attr('src') || '').trim();
    if (!rawSrc) {
      $badge.removeClass('is-ok is-warn').hide();
      return;
    }

    try {
      const scan = await scanTransparentHoles(rawSrc, getMaxPoses(container));
      const canvasW = parseDec(container.find('.canvas-w').val(), scan.natW) || scan.natW;
      const canvasH = parseDec(container.find('.canvas-h').val(), scan.natH) || scan.natH;
      const sx = scan.sw / canvasW;
      const sy = scan.sh / canvasH;

      const activeSlots = getSlots(container)
        .filter((s) => s.w > 0 && s.h > 0)
        .map((s) => ({
          x0: Math.floor(s.x * sx),
          y0: Math.floor(s.y * sy),
          x1: Math.ceil((s.x + s.w) * sx),
          y1: Math.ceil((s.y + s.h) * sy),
        }));

      let leakPx = 0;
      const mask = scan.photoHoleMask;
      const sw = scan.sw;
      const sh = scan.sh;

      for (let y = 0; y < sh; y++) {
        const rowOffset = y * sw;
        for (let x = 0; x < sw; x++) {
          if (mask[rowOffset + x] !== 1) continue;
          let covered = false;
          for (let k = 0; k < activeSlots.length; k++) {
            const b = activeSlots[k];
            if (x >= b.x0 && x < b.x1 && y >= b.y0 && y < b.y1) {
              covered = true;
              break;
            }
          }
          if (!covered) leakPx++;
        }
      }

      if (leakPx === 0) {
        $badge
          .removeClass('is-warn')
          .addClass('is-ok')
          .text('✅ 0 Bocor — Seluruh lubang & tepi PNG tertutup 100% rapat!');
      } else {
        $badge
          .removeClass('is-ok')
          .addClass('is-warn')
          .text('⚠️ Terdeteksi ' + leakPx + ' px celah bocor! Klik "+Bleed" atau geser kotak sampai hijau neon hilang.');
      }
    } catch (err) {
      $badge.removeClass('is-ok').addClass('is-warn').text('ℹ️ ' + err.message);
    }
  }

  // =========================================================================
  // 0B. PASANG TOOLBAR ANTI-BOCOR & 8 HANDLE RESIZE KE SETIAP KARTU FRAME
  // =========================================================================
  $('.visual-editor-container').each(function () {
    const $c = $(this);
    const isNews = String($c.data('prefix') || '').startsWith('news');

    // Sisipkan toolbar Studio tepat di atas .canvas-viewport
    if (!$c.find('.ve-studio-bar').length) {
      const stripOnlyBtn = isNews
        ? ''
        : '<button type="button" class="ve-sbtn btn-mirror-cols" title="Salin P1-P3 ke kolom kanan P4-P6">Kiri→Kanan</button>';
      const barHtml = `
        <div class="ve-studio-bar">
          <button type="button" class="ve-sbtn btn-toggle-xray" title="Cek celah putih dengan background hijau neon">🟢 X-Ray</button>
          <button type="button" class="ve-sbtn btn-bleed-plus" title="Perlebar semua kotak masuk ke balik PNG">+Bleed</button>
          <button type="button" class="ve-sbtn btn-bleed-minus" title="Kecilkan semua kotak sedikit">-Bleed</button>
          <button type="button" class="ve-sbtn btn-equalize-size" title="Samakan lebar & tinggi semua kotak ke P1">Samakan W/H</button>
          ${stripOnlyBtn}
          <select class="ve-sort-select" title="Urutan penomoran saat Auto-Detect">
            <option value="row">Urutan: Baris</option>
            <option value="col">Urutan: Kolom</option>
          </select>
          <button type="button" class="ve-sbtn ve-sbtn-blue btn-toggle-modal" title="Buka kanvas layar penuh agar super presisi">⛶ Perbesar</button>
          <div class="ve-leak-badge"></div>
        </div>
      `;
      $c.find('.canvas-viewport').before(barHtml);
    }

    // Sisipkan 8 handle resize ke setiap .ve-box
    const dirs = ['nw', 'n', 'ne', 'e', 'se', 's', 'sw', 'w'];
    $c.find('.ve-box').each(function () {
      const $box = $(this);
      if (!$box.find('.ve-rhandle').length) {
        dirs.forEach((d) => {
          $box.append('<span class="ve-rhandle" data-dir="' + d + '"></span>');
        });
      }
    });
  });

  // Handler tombol Studio Bar
  $('.visual-editor-container').on('click', '.btn-toggle-xray', function () {
    const $btn = $(this);
    const container = $btn.closest('.visual-editor-container');
    const isOn = container.find('.ve-canvas').toggleClass('is-xray').hasClass('is-xray');
    $btn.toggleClass('is-active', isOn);
    if (isOn) {
      runLeakCheck(container);
    } else {
      container.find('.ve-leak-badge').removeClass('is-ok is-warn').hide();
    }
  });

  $('.visual-editor-container').on('click', '.btn-bleed-plus, .btn-bleed-minus', function () {
    const container = $(this).closest('.visual-editor-container');
    const isPlus = $(this).hasClass('btn-bleed-plus');
    const { canvasW, canvasH } = getCanvasScales(container);
    // Step proporsional terhadap canvas aktif: ~10px di 3750px, ~4px di 1200px
    const step = Math.max(4, Math.round(canvasW * 0.003));
    const current = getSlots(container);
    const updated = applySmartBleed(current, canvasW, canvasH, isPlus ? step : -step);
    updated.forEach((s) => {
      if (s.w > 0 && s.h > 0) setSlot(container, s.pose, s);
    });
    updateVisualEditor(container);
    if (container.find('.ve-canvas').hasClass('is-xray')) runLeakCheck(container);
  });

  $('.visual-editor-container').on('click', '.btn-equalize-size', function () {
    const container = $(this).closest('.visual-editor-container');
    const { canvasW, canvasH } = getCanvasScales(container);
    const slots = getSlots(container);
    const ref = slots.find((s) => s.w > 0 && s.h > 0);
    if (!ref) return alert('Belum ada kotak referensi.');

    slots.forEach((s) => {
      if (s.pose === ref.pose || s.w <= 0 || s.h <= 0) return;
      const cx = s.x + s.w / 2;
      const cy = s.y + s.h / 2;
      const nx = Math.max(0, Math.min(canvasW - ref.w, Math.round(cx - ref.w / 2)));
      const ny = Math.max(0, Math.min(canvasH - ref.h, Math.round(cy - ref.h / 2)));
      setSlot(container, s.pose, { x: nx, y: ny, w: ref.w, h: ref.h });
    });
    updateVisualEditor(container);
    if (container.find('.ve-canvas').hasClass('is-xray')) runLeakCheck(container);
  });

  $('.visual-editor-container').on('click', '.btn-mirror-cols', function () {
    const container = $(this).closest('.visual-editor-container');
    const { canvasW } = getCanvasScales(container);
    const slots = getSlots(container);
    const leftSlots = slots.slice(0, 3);
    if (leftSlots.every((s) => s.w <= 0)) {
      return alert('Atur minimal kotak P1–P3 terlebih dahulu.');
    }

    const p4 = slots[3];
    const hasCustomRightX = p4 && p4.w > 0;

    leftSlots.forEach((src, idx) => {
      if (src.w <= 0 || src.h <= 0) return;
      const targetPose = idx + 4;
      let targetX = hasCustomRightX ? p4.x : Math.round(src.x + canvasW / 2);
      if (targetX + src.w > canvasW) {
        targetX = Math.max(0, Math.round(canvasW - src.x - src.w));
      }
      setSlot(container, targetPose, { x: targetX, y: src.y, w: src.w, h: src.h });
    });
    updateVisualEditor(container);
    if (container.find('.ve-canvas').hasClass('is-xray')) runLeakCheck(container);
  });

  $('.visual-editor-container').on('click', '.btn-toggle-modal', function () {
    const $btn = $(this);
    const container = $btn.closest('.visual-editor-container');
    const opened = container.toggleClass('is-modal-open').hasClass('is-modal-open');
    $('body').toggleClass('ve-modal-lock', $('.visual-editor-container.is-modal-open').length > 0);
    $btn.text(opened ? '✕ Tutup Besar' : '⛶ Perbesar');
    setTimeout(() => updateVisualEditor(container), 40);
  });

  $(document).on('keydown', function (e) {
    if (e.key === 'Escape') {
      const $open = $('.visual-editor-container.is-modal-open');
      if ($open.length) {
        $open.removeClass('is-modal-open');
        $open.find('.btn-toggle-modal').text('⛶ Perbesar');
        $('body').removeClass('ve-modal-lock');
        setTimeout(() => $open.each(function () { updateVisualEditor($(this)); }), 40);
      }
    }
  });

  // =========================================================================
  // 1. Direct Browser Upload ke ImageKit.io (bebas batas 4.5 MB Vercel!)
  // =========================================================================
  let activeUploadMeta = null;
  const fileInput = document.getElementById('ik-direct-file-input');

  $('.pb-ik-upload-btn').on('click', function () {
    activeUploadMeta = {
      btn: $(this),
      container: $(this).closest('.visual-editor-container'),
      targetInput: $('#' + $(this).data('target')),
      folder: $(this).data('folder') || '/photobooth/frames',
      isDigital: $(this).hasClass('is-digital'),
    };
    fileInput.value = '';
    fileInput.click();
  });

  if (fileInput) {
    fileInput.addEventListener('change', async function () {
      const file = this.files[0];
      if (!file || !activeUploadMeta) return;

      const { btn, container, targetInput, folder, isDigital } = activeUploadMeta;
      const origText = btn.text();
      btn.text('Mengunggah...').prop('disabled', true);

      try {
        const authRes = await fetch('/admin/api/imagekit-auth');
        const authJson = await authRes.json();
        if (!authJson.success) throw new Error(authJson.message || 'Gagal autentikasi ImageKit');

        const auth = authJson.data;
        const fd = new FormData();
        fd.append('file', file);
        fd.append('fileName', file.name);
        fd.append('publicKey', auth.publicKey);
        fd.append('signature', auth.signature);
        fd.append('expire', String(auth.expire));
        fd.append('token', auth.token);
        fd.append('folder', folder);
        fd.append('useUniqueFileName', 'true');

        const upRes = await fetch('https://upload.imagekit.io/api/v1/files/upload', {
          method: 'POST',
          body: fd,
        });
        const upJson = await upRes.json();
        if (!upRes.ok || !upJson.url) {
          throw new Error(upJson.message || 'Upload ImageKit gagal');
        }

        targetInput.val(upJson.url).trigger('change');
        if (!isDigital) {
          const imgEl = container.find('.ve-img');
          imgEl.attr('src', upJson.url);
          imgEl.one('load', () => updateVisualEditor(container));
        }
        btn.text('Berhasil!');
      } catch (err) {
        alert('Upload gagal: ' + err.message);
        btn.text('Gagal');
      } finally {
        setTimeout(() => btn.text(origText).prop('disabled', false), 1500);
      }
    });
  }

  // =========================================================================
  // 2. Toggle Visual Opacity Aktif/Nonaktif & Sinkron URL Input Manual
  // =========================================================================
  $('.frame-active-cb')
    .on('change', function () {
      const $c = $(this).closest('.visual-editor-container');
      if ($c.hasClass('is-modal-open')) return;
      if ($(this).is(':checked')) {
        $c.css({ opacity: '1', filter: 'grayscale(0%)' });
      } else {
        $c.css({ opacity: '0.5', filter: 'grayscale(100%)' });
      }
    })
    .trigger('change');

  $('.frame-url-input').on('change blur', function () {
    const container = $(this).closest('.visual-editor-container');
    const val = ($(this).val() || '').trim();
    const imgEl = container.find('.ve-img');
    if (val) {
      imgEl.attr('src', val);
      imgEl.one('load', () => updateVisualEditor(container));
    } else {
      imgEl.removeAttr('src');
    }
    updateVisualEditor(container);
  });

  // =========================================================================
  // 3. Reset Frame
  // =========================================================================
  $('.visual-editor-container').on('click', '.btn-reset-frame', function () {
    if (!confirm('Yakin kosongkan gambar dan reset seluruh koordinat frame ini menjadi 0?')) return;
    const container = $(this).closest('.visual-editor-container');
    container.find('input[type="text"]').val('');
    container.find('.ve-img').removeAttr('src');
    container.find('.frame-url-input').trigger('change');
    container.find('.frame-active-cb').prop('checked', false).trigger('change');
    const isNews = String(container.data('prefix') || '').startsWith('news');
    container.find('.canvas-w').val(1200);
    container.find('.canvas-h').val(isNews ? 1600 : 1800);
    container.find('input[class^="pose-"]').val(0);
    container.find('.ve-leak-badge').removeClass('is-ok is-warn').hide();
    updateVisualEditor(container);
  });

  // =========================================================================
  // 4. Render & Sync Kotak Koordinat
  // =========================================================================
  function updateVisualEditor(container) {
    const previewArea = container.find('.ve-canvas');
    const previewImg = container.find('.ve-img');
    const { canvasW, canvasH, scaleX, scaleY } = getCanvasScales(container);

    if (!previewImg.attr('src')) {
      previewArea.css('aspect-ratio', canvasW + '/' + canvasH);
    } else {
      previewArea.css('aspect-ratio', 'auto');
    }

    if (!scaleX || !Number.isFinite(scaleX) || !scaleY || !Number.isFinite(scaleY)) return;

    container.find('.ve-box').each(function () {
      const pose = $(this).data('pose');
      const w = parseDec(container.find('.pose-w-' + pose).val(), 0);
      const h = parseDec(container.find('.pose-h-' + pose).val(), 0);
      const x = parseDec(container.find('.pose-x-' + pose).val(), 0);
      const y = parseDec(container.find('.pose-y-' + pose).val(), 0);
      if (w > 0 && h > 0) {
        $(this).css({ display: 'flex', width: w * scaleX, height: h * scaleY, left: x * scaleX, top: y * scaleY });
      } else {
        $(this).hide();
      }
    });
  }

  function showGuideX(g, t) { g.css({ top: t + 'px' }).show(); }
  function showGuideY(g, l) { g.css({ left: l + 'px' }).show(); }

  // =========================================================================
  // 5. Draggable dengan Snap Alignment + 8-Point Visual Resize
  // =========================================================================
  $('.ve-box').draggable({
    containment: 'parent',
    cancel: '.ve-rhandle, .box-ctrl, button',
    start: function () { $(this).focus(); },
    drag: function (event, ui) {
      const container = $(this).closest('.visual-editor-container');
      const pose = $(this).data('pose');
      const { scaleX, scaleY } = getCanvasScales(container);
      if (!scaleX || !Number.isFinite(scaleX) || !scaleY || !Number.isFinite(scaleY)) return;

      const guideX = container.find('.guide-x').hide();
      const guideY = container.find('.guide-y').hide();
      const snapDist = 6;

      const cl = ui.position.left, ct = ui.position.top, cw = $(this).outerWidth(), ch = $(this).outerHeight();
      const cr = cl + cw, cb = ct + ch, ccx = cl + cw / 2, ccy = ct + ch / 2;
      let snappedX = false, snappedY = false;

      container.find('.ve-box:visible').not(this).each(function () {
        const op = $(this).position(), ow = $(this).outerWidth(), oh = $(this).outerHeight();
        const ol = op.left, ot = op.top, or = ol + ow, obb = ot + oh, ocx = ol + ow / 2, ocy = ot + oh / 2;

        if (!snappedX) {
          if (Math.abs(cl - ol) < snapDist) { ui.position.left = ol; snappedX = true; showGuideY(guideY, ol); }
          else if (Math.abs(cl - or) < snapDist) { ui.position.left = or; snappedX = true; showGuideY(guideY, or); }
          else if (Math.abs(cr - or) < snapDist) { ui.position.left = or - cw; snappedX = true; showGuideY(guideY, or); }
          else if (Math.abs(cr - ol) < snapDist) { ui.position.left = ol - cw; snappedX = true; showGuideY(guideY, ol); }
          else if (Math.abs(ccx - ocx) < snapDist) { ui.position.left = ocx - cw / 2; snappedX = true; showGuideY(guideY, ocx); }
        }
        if (!snappedY) {
          if (Math.abs(ct - ot) < snapDist) { ui.position.top = ot; snappedY = true; showGuideX(guideX, ot); }
          else if (Math.abs(ct - obb) < snapDist) { ui.position.top = obb; snappedY = true; showGuideX(guideX, obb); }
          else if (Math.abs(cb - obb) < snapDist) { ui.position.top = obb - ch; snappedY = true; showGuideX(guideX, obb); }
          else if (Math.abs(cb - ot) < snapDist) { ui.position.top = ot - ch; snappedY = true; showGuideX(guideX, ot); }
          else if (Math.abs(ccy - ocy) < snapDist) { ui.position.top = ocy - ch / 2; snappedY = true; showGuideX(guideX, ocy); }
        }
      });

      container.find('.pose-x-' + pose).val(roundDec(ui.position.left / scaleX, 1));
      container.find('.pose-y-' + pose).val(roundDec(ui.position.top / scaleY, 1));
    },
    stop: function () {
      const container = $(this).closest('.visual-editor-container');
      container.find('.guide-x, .guide-y').hide();
      if (container.find('.ve-canvas').hasClass('is-xray')) runLeakCheck(container);
    },
  });

  // Resize via 8 handle sudut/sisi
  let resizeState = null;
  $('.visual-editor-container').on('mousedown', '.ve-rhandle', function (e) {
    e.preventDefault();
    e.stopPropagation();
    const $box = $(this).closest('.ve-box');
    const container = $box.closest('.visual-editor-container');
    const pose = $box.data('pose');
    const { canvasW, canvasH, scaleX, scaleY } = getCanvasScales(container);
    if (!scaleX || !Number.isFinite(scaleX) || !scaleY || !Number.isFinite(scaleY)) return;

    $box.focus();
    resizeState = {
      dir: $(this).data('dir'),
      container,
      pose,
      canvasW,
      canvasH,
      scaleX,
      scaleY,
      startX: e.pageX,
      startY: e.pageY,
      origX: parseDec(container.find('.pose-x-' + pose).val(), 0),
      origY: parseDec(container.find('.pose-y-' + pose).val(), 0),
      origW: parseDec(container.find('.pose-w-' + pose).val(), 0),
      origH: parseDec(container.find('.pose-h-' + pose).val(), 0),
    };
  });

  // =========================================================================
  // 6. Duplikat, Hapus, & Keyboard Arrows (Shift = 10px, Alt = 0.1px, Normal = 1px)
  // =========================================================================
  function duplicateBox(container, pose) {
    const maxPoses = getMaxPoses(container);
    let emptyPose = null;
    for (let p = 1; p <= maxPoses; p++) {
      if (parseDec(container.find('.pose-w-' + p).val(), 0) === 0) { emptyPose = p; break; }
    }
    if (!emptyPose) return alert('Kapasitas kotak penuh! Hapus salah satu kotak dulu.');

    container.find('.pose-w-' + emptyPose).val(roundDec(parseDec(container.find('.pose-w-' + pose).val(), 0), 1));
    container.find('.pose-h-' + emptyPose).val(roundDec(parseDec(container.find('.pose-h-' + pose).val(), 0), 1));
    container.find('.pose-x-' + emptyPose).val(roundDec(parseDec(container.find('.pose-x-' + pose).val(), 0) + 20, 1));
    container.find('.pose-y-' + emptyPose).val(roundDec(parseDec(container.find('.pose-y-' + pose).val(), 0) + 20, 1));
    updateVisualEditor(container);
    container.find('.ve-box-p' + emptyPose).focus();
  }

  $('.ve-box').on('keydown', function (e) {
    const container = $(this).closest('.visual-editor-container');
    const pose = $(this).data('pose');
    const inputX = container.find('.pose-x-' + pose);
    const inputY = container.find('.pose-y-' + pose);
    let x = parseDec(inputX.val(), 0);
    let y = parseDec(inputY.val(), 0);
    const step = e.shiftKey ? 10 : (e.altKey ? 0.1 : 1);
    let changed = false;

    if (e.key === 'Delete' || e.key === 'Backspace') {
      container.find('.pose-w-' + pose).val(0);
      container.find('.pose-h-' + pose).val(0);
      updateVisualEditor(container);
      if (container.find('.ve-canvas').hasClass('is-xray')) runLeakCheck(container);
      e.preventDefault();
      return;
    }
    if (e.key === 'd' || e.key === 'D') {
      duplicateBox(container, pose);
      e.preventDefault();
      return;
    }
    if (e.key === 'ArrowUp') { y = roundDec(y - step, 2); changed = true; }
    else if (e.key === 'ArrowDown') { y = roundDec(y + step, 2); changed = true; }
    else if (e.key === 'ArrowLeft') { x = roundDec(x - step, 2); changed = true; }
    else if (e.key === 'ArrowRight') { x = roundDec(x + step, 2); changed = true; }

    if (changed) {
      e.preventDefault();
      inputX.val(x);
      inputY.val(y);
      updateVisualEditor(container);
      if (container.find('.ve-canvas').hasClass('is-xray')) runLeakCheck(container);
    }
  });

  $('.visual-editor-container').on('click', '.box-dup', function (e) {
    e.stopPropagation();
    duplicateBox($(this).closest('.visual-editor-container'), $(this).closest('.ve-box').data('pose'));
  });
  $('.visual-editor-container').on('click', '.box-del', function (e) {
    e.stopPropagation();
    const c = $(this).closest('.visual-editor-container');
    const p = $(this).closest('.ve-box').data('pose');
    c.find('.pose-w-' + p).val(0);
    c.find('.pose-h-' + p).val(0);
    updateVisualEditor(c);
    if (c.find('.ve-canvas').hasClass('is-xray')) runLeakCheck(c);
  });

  // =========================================================================
  // 7. Drag-to-Draw di Kanvas Kosong + Mousemove/Mouseup Handler Gabungan
  // =========================================================================
  let drawState = { isDrawing: false, startX: 0, startY: 0, pose: null, container: null, canvas: null, scaleX: 1, scaleY: 1 };
  $('.ve-canvas').on('mousedown', function (e) {
    if ($(e.target).closest('.ve-box').length) return;
    const container = $(this).closest('.visual-editor-container');
    const maxPoses = getMaxPoses(container);
    let poseToDraw = null;
    for (let p = 1; p <= maxPoses; p++) {
      if (parseDec(container.find('.pose-w-' + p).val(), 0) === 0) { poseToDraw = p; break; }
    }
    if (!poseToDraw) return alert('Kapasitas kotak penuh!');
    const canvas = $(this), offset = canvas.offset();
    const { scaleX, scaleY } = getCanvasScales(container);
    if (!scaleX || !Number.isFinite(scaleX) || !scaleY || !Number.isFinite(scaleY)) return;

    drawState = { isDrawing: true, startX: e.pageX - offset.left, startY: e.pageY - offset.top, pose: poseToDraw, container, canvas, scaleX, scaleY };
    container.find('.ve-box-p' + poseToDraw).css({ display: 'flex', left: drawState.startX, top: drawState.startY, width: 0, height: 0 });
    e.preventDefault();
  });

  $(document).on('mousemove', function (e) {
    if (resizeState) {
      const r = resizeState;
      const dx = (e.pageX - r.startX) / r.scaleX;
      const dy = (e.pageY - r.startY) / r.scaleY;
      let x = r.origX, y = r.origY, w = r.origW, h = r.origH;
      const minSize = 30;

      if (r.dir.includes('e')) w = Math.max(minSize, Math.min(r.canvasW - x, r.origW + dx));
      if (r.dir.includes('s')) h = Math.max(minSize, Math.min(r.canvasH - y, r.origH + dy));
      if (r.dir.includes('w')) {
        const nx = Math.max(0, Math.min(r.origX + r.origW - minSize, r.origX + dx));
        w = r.origW + (r.origX - nx);
        x = nx;
      }
      if (r.dir.includes('n')) {
        const ny = Math.max(0, Math.min(r.origY + r.origH - minSize, r.origY + dy));
        h = r.origH + (r.origY - ny);
        y = ny;
      }

      setSlot(r.container, r.pose, { x, y, w, h });
      updateVisualEditor(r.container);
      return;
    }

    if (!drawState.isDrawing) return;
    const offset = drawState.canvas.offset();
    const curX = e.pageX - offset.left, curY = e.pageY - offset.top;
    drawState.container.find('.ve-box-p' + drawState.pose).css({
      left: Math.min(drawState.startX, curX),
      top: Math.min(drawState.startY, curY),
      width: Math.abs(curX - drawState.startX),
      height: Math.abs(curY - drawState.startY),
    });
  });

  $(document).on('mouseup', function () {
    if (resizeState) {
      const c = resizeState.container;
      resizeState = null;
      if (c.find('.ve-canvas').hasClass('is-xray')) runLeakCheck(c);
      return;
    }

    if (!drawState.isDrawing) return;
    const box = drawState.container.find('.ve-box-p' + drawState.pose);
    const left = parseFloat(box.css('left')) || 0;
    const top = parseFloat(box.css('top')) || 0;
    const width = parseFloat(box.css('width')) || 0;
    const height = parseFloat(box.css('height')) || 0;
    if (width < 15 || height < 15) {
      box.hide();
    } else {
      drawState.container.find('.pose-x-' + drawState.pose).val(roundDec(left / drawState.scaleX, 1));
      drawState.container.find('.pose-y-' + drawState.pose).val(roundDec(top / drawState.scaleY, 1));
      drawState.container.find('.pose-w-' + drawState.pose).val(roundDec(width / drawState.scaleX, 1));
      drawState.container.find('.pose-h-' + drawState.pose).val(roundDec(height / drawState.scaleY, 1));
      box.focus();
      if (drawState.container.find('.ve-canvas').hasClass('is-xray')) runLeakCheck(drawState.container);
    }
    drawState.isDrawing = false;
    drawState.pose = null;
  });

  // =========================================================================
  // 8. Zoom, Sesuaikan Dimensi & Auto-Detect Lubang Transparan + Auto-Bleed
  // =========================================================================
  function applyZoom(container, newZoom) {
    newZoom = Math.max(50, Math.min(300, newZoom));
    container.find('.ve-canvas').attr('data-zoom', newZoom).css('width', newZoom + '%');
    container.find('.zoom-level').text(newZoom + '%');
    updateVisualEditor(container);
  }
  $('.btn-zoom-in').click(function () { const c = $(this).closest('.visual-editor-container'); applyZoom(c, (parseInt(c.find('.ve-canvas').attr('data-zoom'), 10) || 100) + 25); });
  $('.btn-zoom-out').click(function () { const c = $(this).closest('.visual-editor-container'); applyZoom(c, (parseInt(c.find('.ve-canvas').attr('data-zoom'), 10) || 100) - 25); });
  $('.btn-zoom-reset').click(function () { applyZoom($(this).closest('.visual-editor-container'), 100); });
  $('.visual-editor-container input[type="number"]').not('.frame-order-input').on('input change', function () {
    const c = $(this).closest('.visual-editor-container');
    updateVisualEditor(c);
    if (c.find('.ve-canvas').hasClass('is-xray')) runLeakCheck(c);
  });
  $(window).on('resize', () => $('.visual-editor-container').each(function () { updateVisualEditor($(this)); }));
  $('.visual-editor-container').each(function () { updateVisualEditor($(this)); });

  $('.visual-editor-container').on('click', '.btn-match-dim', function () {
    const btn = $(this), container = btn.closest('.visual-editor-container'), $img = container.find('.ve-img');
    const rawSrc = ($img.attr('src') || '').trim();
    if (!rawSrc) return alert('Harap pilih gambar frame terlebih dahulu!');
    const img = new Image();
    img.onload = function () {
      container.find('.canvas-w').val(this.width);
      container.find('.canvas-h').val(this.height);
      updateVisualEditor(container);
      const oldText = btn.text();
      btn.text('Disesuaikan!');
      setTimeout(() => btn.text(oldText), 1500);
    };
    img.src = rawSrc;
  });

  $('.visual-editor-container').on('click', '.btn-auto-detect', async function () {
    const btn = $(this), container = btn.closest('.visual-editor-container'), $img = container.find('.ve-img'), originalText = btn.text();
    const rawSrc = ($img.attr('src') || '').trim();
    if (!rawSrc) return alert('Harap pilih/upload gambar frame terlebih dahulu!');
    btn.text('Scanning...').prop('disabled', true);

    try {
      const maxPoses = getMaxPoses(container);
      const scan = await scanTransparentHoles(rawSrc, maxPoses);

      // 1. Pertahankan Canvas W & H yang sudah ada (TIDAK diubah otomatis)
      const canvasW = parseDec(container.find('.canvas-w').val(), 0) || scan.natW;
      const canvasH = parseDec(container.find('.canvas-h').val(), 0) || scan.natH;

      // 2. Skalakan posisi & ukuran lubang langsung ke koordinat Canvas W & H aktif
      const scaleX = canvasW / scan.sw;
      const scaleY = canvasH / scan.sh;
      const mappedBoxes = scan.regions.map((r) => ({
        x: Math.floor(r.minX * scaleX),
        y: Math.floor(r.minY * scaleY),
        w: Math.ceil(r.bw * scaleX),
        h: Math.ceil(r.bh * scaleY),
      }));

      // 3. Tambahkan Smart Auto-Bleed proporsional terhadap Canvas W & H aktif
      const autoBleed = Math.max(4, Math.min(28, Math.round(Math.max(canvasW, canvasH) * 0.0045)));
      let boxes = applySmartBleed(mappedBoxes, canvasW, canvasH, autoBleed);

      // 4. Urutkan sesuai pilihan (Baris: 1-2/3-4/5-6 atau Kolom: 1-2-3|4-5-6)
      const sortMode = container.find('.ve-sort-select').val() || 'row';
      if (sortMode === 'col') {
        const colTol = Math.max(20, canvasW * 0.14);
        boxes.sort((a, b) => (Math.abs(a.x - b.x) > colTol ? a.x - b.x : a.y - b.y));
      } else {
        const rowTol = Math.max(20, canvasH * 0.06);
        boxes.sort((a, b) => (Math.abs(a.y - b.y) > rowTol ? a.y - b.y : a.x - b.x));
      }

      // 5. Tulis ke input koordinat
      for (let p = 1; p <= maxPoses; p++) {
        container.find('.pose-x-' + p).val(0);
        container.find('.pose-y-' + p).val(0);
        container.find('.pose-w-' + p).val(0);
        container.find('.pose-h-' + p).val(0);
      }

      let applied = 0;
      for (let i = 0; i < boxes.length && i < maxPoses; i++) {
        setSlot(container, i + 1, boxes[i]);
        applied++;
      }

      updateVisualEditor(container);

      // 6. Otomatis aktifkan X-Ray Cek Bocor agar admin langsung melihat 0 bocor
      container.find('.ve-canvas').addClass('is-xray');
      container.find('.btn-toggle-xray').addClass('is-active');
      await runLeakCheck(container);

      btn.text('✓ ' + applied + ' Kotak (+Bleed)');
    } catch (err) {
      alert('Auto-Detect gagal: ' + err.message);
      btn.text('Gagal');
    } finally {
      setTimeout(() => btn.text(originalText).prop('disabled', false), 2200);
    }
  });
});