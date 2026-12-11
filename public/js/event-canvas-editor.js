(function () {
  const FONT_CSS_MAP = {
    'PermanentMarker-Regular': "'Permanent Marker', cursive",
    'Outfit-VariableFont_wght': "'Outfit', sans-serif",
    'PlusJakartaSans-VariableFont_wght': "'Plus Jakarta Sans', sans-serif",
    'Kalam-Bold': "'Kalam', cursive",
    'Kalam-Regular': "'Kalam', cursive",
    serif: "Georgia, 'Times New Roman', serif",
    monospace: "'Space Mono', monospace",
  };

  const TYPE_LABELS = {
    badge: 'Badge Atas',
    logo: 'Logo Event',
    title: 'Judul Utama',
    subtitle: 'Subjudul',
    cta_button: 'Tombol Mulai (CTA)',
    mirror_button: 'Tombol Cermin',
    footer: 'Teks Footer',
    custom_text: 'Teks Tambahan',
    custom_image: 'Stiker / Gambar',
  };

  const bootData = window.EVENT_CMS_BOOT || {};
  let elements = Array.isArray(bootData.initialElements)
    ? JSON.parse(JSON.stringify(bootData.initialElements))
    : [];
  let selectedId = elements.length > 0 ? elements[0].id : null;
  let interaction = null; // { mode: 'drag'|'resize', handle, elId, startX, startY, orig: {x,y,w,h}, stageRect }

  const stageEl = document.getElementById('ev-canvas-stage');
  const elementsLayerEl = document.getElementById('ev-canvas-elements-layer');
  const snapVEl = document.getElementById('ev-snap-v');
  const snapHEl = document.getElementById('ev-snap-h');
  const layerListEl = document.getElementById('ev-layer-list');
  const inspectorBodyEl = document.getElementById('ev-inspector-body');
  const inspectorEmptyEl = document.getElementById('ev-inspector-empty');
  const hiddenJsonInput = document.getElementById('home-canvas-elements-json');

  function clamp(val, min, max) {
    return Math.round(Math.min(max, Math.max(min, Number(val) || 0)) * 100) / 100;
  }

  function syncHiddenJson() {
    if (hiddenJsonInput) {
      hiddenJsonInput.value = JSON.stringify(elements);
    }
  }

  function getSelectedElement() {
    return elements.find((el) => el.id === selectedId) || null;
  }

  function getFontCss(fontKey) {
    return FONT_CSS_MAP[fontKey] || "'Outfit', sans-serif";
  }

  // Upload langsung ke Primary ImageKit (/photobooth/events)
  async function uploadAssetToImageKit(file, prefix) {
    const authRes = await fetch('/admin/api/imagekit-auth?_t=' + Date.now());
    const authJson = await authRes.json();
    if (!authRes.ok || !authJson.success) {
      throw new Error(authJson.message || 'Gagal autentikasi ImageKit');
    }

    const d = authJson.data;
    const ext = (file.name.split('.').pop() || 'png').toLowerCase();
    const form = new FormData();
    form.append('file', file);
    form.append('fileName', `${prefix}-${Date.now()}.${ext}`);
    form.append('publicKey', d.publicKey);
    form.append('signature', d.signature);
    form.append('expire', String(d.expire));
    form.append('token', d.token);
    form.append('folder', '/photobooth/events');
    form.append('useUniqueFileName', 'true');

    const upRes = await fetch('https://upload.imagekit.io/api/v1/files/upload', {
      method: 'POST',
      body: form,
    });
    const upJson = await upRes.json();
    if (!upRes.ok || !upJson.url) {
      throw new Error(upJson.message || 'Upload ImageKit gagal');
    }
    return upJson.url;
  }

  // Render Background Kanvas 16:10 (Warna, Gradasi, Gambar, Video MP4, GIF, Live DSLR)
  function renderStageBackground() {
    if (!stageEl) return;

    const bgPrimary = document.getElementById('col-tablet_bg_primary')?.value || '#0B1020';
    const bgSecondary = document.getElementById('col-tablet_bg_secondary')?.value || '#131B2E';
    const bgType = document.getElementById('home-bg-type')?.value || 'color';
    const imgUrl = (document.getElementById('home-bg-image-url')?.value || '').trim();
    const videoUrl = (document.getElementById('home-bg-video-url')?.value || '').trim();
    const overlayOp = clamp(document.getElementById('home-bg-overlay')?.value ?? 0.35, 0, 0.9);
    const liveMirrored = Boolean(document.getElementById('home-live-camera-mirrored')?.checked);

    const videoEl = document.getElementById('ev-stage-bg-video');
    const imgEl = document.getElementById('ev-stage-bg-img');
    const liveCamMockEl = document.getElementById('ev-stage-livecam-mock');
    const overlayEl = document.getElementById('ev-stage-overlay');

    if (videoEl) {
      videoEl.style.display = 'none';
      if (bgType !== 'video') {
        videoEl.pause();
        videoEl.removeAttribute('src');
      }
    }
    if (imgEl) imgEl.style.display = 'none';
    if (liveCamMockEl) liveCamMockEl.style.display = 'none';

    stageEl.style.backgroundColor = bgPrimary;
    stageEl.style.backgroundImage = 'none';

    if (bgType === 'gradient') {
      stageEl.style.backgroundImage = `linear-gradient(135deg, ${bgPrimary} 0%, ${bgSecondary} 100%)`;
      if (overlayEl) overlayEl.style.backgroundColor = 'transparent';
    } else if ((bgType === 'image' || bgType === 'gif') && imgUrl) {
      if (imgEl) {
        if (imgEl.getAttribute('src') !== imgUrl) imgEl.src = imgUrl;
        imgEl.style.display = 'block';
      }
      if (overlayEl) overlayEl.style.backgroundColor = `rgba(0, 0, 0, ${overlayOp})`;
    } else if (bgType === 'video' && videoUrl) {
      if (videoEl) {
        if (videoEl.getAttribute('src') !== videoUrl) {
          videoEl.src = videoUrl;
          videoEl.load();
          videoEl.play().catch(() => {});
        }
        videoEl.style.display = 'block';
      }
      if (overlayEl) overlayEl.style.backgroundColor = `rgba(0, 0, 0, ${overlayOp})`;
    } else if (bgType === 'live_camera') {
      if (liveCamMockEl) {
        liveCamMockEl.style.display = 'flex';
        const badgeMirror = document.getElementById('ev-livecam-mirror-status');
        if (badgeMirror) {
          badgeMirror.textContent = liveMirrored ? 'Mirror: ON (Selfie)' : 'Mirror: OFF (Normal)';
        }
      }
      if (overlayEl) overlayEl.style.backgroundColor = `rgba(0, 0, 0, ${overlayOp})`;
    } else {
      if (overlayEl) overlayEl.style.backgroundColor = 'transparent';
    }
  }

  // Render seluruh elemen di atas Kanvas 16:10
  function renderCanvasElements() {
    if (!elementsLayerEl) return;
    elementsLayerEl.innerHTML = '';

    const stageRect = stageEl.getBoundingClientRect();
    const scaleFactor = stageRect.width > 0 ? stageRect.width / 1280 : 0.55;

    const sorted = [...elements].sort((a, b) => (a.zIndex || 1) - (b.zIndex || 1));

    sorted.forEach((el) => {
      if (!el.visible) return;

      const node = document.createElement('div');
      node.className = 'ev-canvas-item' + (el.id === selectedId ? ' is-selected' : '');
      node.dataset.id = el.id;

      node.style.left = `${el.x}%`;
      node.style.top = `${el.y}%`;
      node.style.width = `${el.w}%`;
      node.style.height = `${el.h}%`;
      node.style.zIndex = String(el.zIndex || 10);
      node.style.opacity = String(el.opacity ?? 1);
      node.style.backgroundColor =
        el.bg_color && el.bg_color !== 'transparent' ? el.bg_color : 'transparent';
      node.style.borderStyle = el.border_width > 0 ? 'solid' : 'none';
      node.style.borderWidth = `${Math.max(0, Math.round((el.border_width || 0) * scaleFactor))}px`;
      node.style.borderColor =
        el.border_color && el.border_color !== 'transparent' ? el.border_color : 'transparent';
      node.style.borderRadius = `${Math.round((el.border_radius || 0) * scaleFactor)}px`;
      node.style.transform = el.rotation ? `rotate(${el.rotation}deg)` : 'none';

      const isImageType = el.type === 'logo' || el.type === 'custom_image';
      if (isImageType) {
        if (el.image_url) {
          const img = document.createElement('img');
          img.src = el.image_url;
          img.alt = el.type;
          img.draggable = false;
          img.style.width = '100%';
          img.style.height = '100%';
          img.style.objectFit = 'contain';
          img.style.pointerEvents = 'none';
          node.appendChild(img);
        } else {
          const placeholder = document.createElement('div');
          placeholder.className = 'ev-img-placeholder';
          placeholder.textContent = el.type === 'logo' ? 'LOGO EVENT (Upload URL)' : 'GAMBAR STIKER';
          node.appendChild(placeholder);
        }
      } else {
        const txt = document.createElement('div');
        txt.className = 'ev-canvas-item-text';
        txt.textContent = el.text || TYPE_LABELS[el.type] || 'Teks';
        txt.style.fontFamily = getFontCss(el.font_family);
        txt.style.fontSize = `${Math.max(8, Math.round((el.font_size || 24) * scaleFactor))}px`;
        txt.style.fontWeight = el.font_family === 'Kalam-Bold' ? '700' : '600';
        txt.style.color = el.color || '#FFFFFF';
        txt.style.textAlign = el.text_align || 'center';
        txt.style.justifyContent =
          el.text_align === 'left'
            ? 'flex-start'
            : el.text_align === 'right'
              ? 'flex-end'
              : 'center';
        node.appendChild(txt);
      }

      // 8 titik resize saat elemen dipilih
      if (el.id === selectedId) {
        ['nw', 'n', 'ne', 'e', 'se', 's', 'sw', 'w'].forEach((dir) => {
          const h = document.createElement('div');
          h.className = `ev-resize-handle handle-${dir}`;
          h.dataset.handle = dir;
          node.appendChild(h);
        });
      }

      node.addEventListener('pointerdown', (ev) => onItemPointerDown(ev, el.id));
      elementsLayerEl.appendChild(node);
    });

    syncHiddenJson();
  }

  // Render Daftar Layer
  function renderLayerList() {
    if (!layerListEl) return;
    layerListEl.innerHTML = '';

    const byZDesc = [...elements].sort((a, b) => (b.zIndex || 1) - (a.zIndex || 1));
    byZDesc.forEach((el) => {
      const row = document.createElement('div');
      row.className = 'ev-layer-row' + (el.id === selectedId ? ' is-selected' : '');

      const eyeBtn = document.createElement('button');
      eyeBtn.type = 'button';
      eyeBtn.className = 'ev-layer-eye';
      eyeBtn.title = el.visible ? 'Sembunyikan' : 'Tampilkan';
      eyeBtn.innerHTML = el.visible
        ? '<i class="ri-eye-fill"></i>'
        : '<i class="ri-eye-off-line" style="opacity:0.45;"></i>';
      eyeBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        el.visible = !el.visible;
        syncElementToClassicFields(el);
        refreshAll();
      });

      const titleSpan = document.createElement('span');
      titleSpan.className = 'ev-layer-name';
      const previewLabel = el.text ? `: "${el.text.slice(0, 18)}"` : '';
      titleSpan.textContent = `${TYPE_LABELS[el.type] || el.type}${previewLabel}`;

      const zBadge = document.createElement('span');
      zBadge.className = 'ev-layer-z';
      zBadge.textContent = `Z:${el.zIndex}`;

      row.appendChild(eyeBtn);
      row.appendChild(titleSpan);
      row.appendChild(zBadge);
      row.addEventListener('click', () => {
        selectedId = el.id;
        refreshAll();
      });

      layerListEl.appendChild(row);
    });
  }

  // Sinkronisasi balik elemen bawaan (badge, logo, title, subtitle, cta, mirror, footer) ke input standar form
  function syncElementToClassicFields(el) {
    if (!el) return;
    const map = {
      badge: { textId: 'home-badge-text', visId: 'home-show-badge' },
      title: { textId: 'home-title-text' },
      subtitle: { textId: 'home-subtitle-text' },
      cta_button: { textId: 'home-cta-text' },
      mirror_button: { textId: 'home-mirror-btn-text', visId: 'home-show-mirror-btn' },
      footer: { textId: 'home-footer-text' },
      logo: { imgId: 'home-logo-url' },
    };
    const cfg = map[el.type];
    if (!cfg) return;

    if (cfg.textId) {
      const inp = document.getElementById(cfg.textId);
      if (inp && inp.value !== el.text) inp.value = el.text;
    }
    if (cfg.imgId) {
      const inp = document.getElementById(cfg.imgId);
      if (inp && inp.value !== el.image_url) inp.value = el.image_url;
    }
    if (cfg.visId) {
      const chk = document.getElementById(cfg.visId);
      if (chk && chk.checked !== Boolean(el.visible)) chk.checked = Boolean(el.visible);
    }
  }

  // Render Panel Inspector Properti Elemen Terpilih
  function renderInspector() {
    const el = getSelectedElement();
    if (!inspectorBodyEl || !inspectorEmptyEl) return;

    if (!el) {
      inspectorBodyEl.style.display = 'none';
      inspectorEmptyEl.style.display = 'block';
      return;
    }

    inspectorEmptyEl.style.display = 'none';
    inspectorBodyEl.style.display = 'block';

    const isImageType = el.type === 'logo' || el.type === 'custom_image';
    const isCustom = el.type === 'custom_text' || el.type === 'custom_image';
    const hasBg = el.bg_color && el.bg_color !== 'transparent';
    const hasBorder = (el.border_width || 0) > 0;

    const fontOptionsHtml = (bootData.availableFonts || [])
      .map(
        (f) =>
          `<option value="${f.value}" ${el.font_family === f.value ? 'selected' : ''}>${f.label}</option>`
      )
      .join('');

    inspectorBodyEl.innerHTML = `
      <div class="ev-insp-head">
        <strong><i class="ri-focus-3-line"></i> ${TYPE_LABELS[el.type] || el.type}</strong>
        <div class="ev-insp-quick-btns">
          <button type="button" class="ev-mini-tool" id="insp-center-x" title="Tengahkan Horizontal">↔ Tengah X</button>
          <button type="button" class="ev-mini-tool" id="insp-center-y" title="Tengahkan Vertikal">↕ Tengah Y</button>
          <button type="button" class="ev-mini-tool" id="insp-z-up" title="Naikkan Layer">▲ Layer</button>
          <button type="button" class="ev-mini-tool" id="insp-z-down" title="Turunkan Layer">▼ Layer</button>
          ${isCustom ? '<button type="button" class="ev-mini-tool ev-mini-danger" id="insp-delete" title="Hapus Elemen"><i class="ri-delete-bin-line"></i></button>' : ''}
        </div>
      </div>

      ${
        isImageType
          ? `
        <div class="cms-field" style="margin-bottom:10px;">
          <label>URL Gambar / Stiker PNG</label>
          <div class="upload-row">
            <input type="url" id="insp-image-url" value="${(el.image_url || '').replace(/"/g, '&quot;')}" placeholder="https://ik.imagekit.io/..." />
            <button type="button" class="upload-trigger-btn" id="insp-upload-img-btn">
              <i class="ri-upload-cloud-2-line"></i> Upload
            </button>
          </div>
        </div>
      `
          : `
        <div class="cms-field" style="margin-bottom:10px;">
          <label>Teks Elemen</label>
          <input type="text" id="insp-text" value="${(el.text || '').replace(/"/g, '&quot;')}" />
        </div>

        <div class="cms-grid-3" style="margin-bottom:10px;">
          <div class="cms-field" style="margin-bottom:0;">
            <label>Font APK</label>
            <select id="insp-font">${fontOptionsHtml}</select>
          </div>
          <div class="cms-field" style="margin-bottom:0;">
            <label>Ukuran (px)</label>
            <input type="number" id="insp-fontsize" min="10" max="140" value="${el.font_size}" />
          </div>
          <div class="cms-field" style="margin-bottom:0;">
            <label>Rata Teks</label>
            <select id="insp-align">
              <option value="left" ${el.text_align === 'left' ? 'selected' : ''}>Kiri</option>
              <option value="center" ${el.text_align === 'center' ? 'selected' : ''}>Tengah</option>
              <option value="right" ${el.text_align === 'right' ? 'selected' : ''}>Kanan</option>
            </select>
          </div>
        </div>
      `
      }

      <div class="cms-grid-3" style="margin-bottom:10px;">
        ${
          !isImageType
            ? `
          <div class="cms-field" style="margin-bottom:0;">
            <label>Warna Teks</label>
            <input type="color" id="insp-color" value="${el.color && el.color.startsWith('#') ? el.color.slice(0, 7) : '#FFFFFF'}" style="width:100%; height:36px; padding:2px; border:1.5px solid #cbd5e1; border-radius:8px;" />
          </div>
        `
            : ''
        }
        <div class="cms-field" style="margin-bottom:0;">
          <label style="display:flex; align-items:center; gap:5px;">
            <input type="checkbox" id="insp-has-bg" ${hasBg ? 'checked' : ''} /> Background Kotak
          </label>
          <input type="color" id="insp-bgcolor" value="${hasBg && el.bg_color.startsWith('#') ? el.bg_color.slice(0, 7) : '#6366F1'}" ${!hasBg ? 'disabled' : ''} style="width:100%; height:36px; padding:2px; border:1.5px solid #cbd5e1; border-radius:8px;" />
        </div>
        <div class="cms-field" style="margin-bottom:0;">
          <label style="display:flex; align-items:center; gap:5px;">
            <input type="checkbox" id="insp-has-border" ${hasBorder ? 'checked' : ''} /> Border (px: ${el.border_width || 0})
          </label>
          <input type="color" id="insp-bordercolor" value="${el.border_color && el.border_color.startsWith('#') ? el.border_color.slice(0, 7) : '#FFFFFF'}" ${!hasBorder ? 'disabled' : ''} style="width:100%; height:36px; padding:2px; border:1.5px solid #cbd5e1; border-radius:8px;" />
        </div>
      </div>

      <div class="cms-grid-3" style="margin-bottom:10px;">
        <div class="cms-field" style="margin-bottom:0;">
          <label>Radius Sudut (px)</label>
          <input type="number" id="insp-radius" min="0" max="99" value="${el.border_radius || 0}" />
        </div>
        <div class="cms-field" style="margin-bottom:0;">
          <label>Rotasi (-45°..45°)</label>
          <input type="number" id="insp-rotation" min="-45" max="45" value="${el.rotation || 0}" />
        </div>
        <div class="cms-field" style="margin-bottom:0;">
          <label>Transparansi (0.1–1)</label>
          <input type="number" step="0.05" min="0.1" max="1" id="insp-opacity" value="${el.opacity ?? 1}" />
        </div>
      </div>

      <div class="cms-grid-4" style="display:grid; grid-template-columns:repeat(4,1fr); gap:8px;">
        <div class="cms-field" style="margin-bottom:0;">
          <label>X (%)</label>
          <input type="number" step="0.5" id="insp-x" value="${el.x}" />
        </div>
        <div class="cms-field" style="margin-bottom:0;">
          <label>Y (%)</label>
          <input type="number" step="0.5" id="insp-y" value="${el.y}" />
        </div>
        <div class="cms-field" style="margin-bottom:0;">
          <label>Lebar (%)</label>
          <input type="number" step="0.5" min="4" max="100" id="insp-w" value="${el.w}" />
        </div>
        <div class="cms-field" style="margin-bottom:0;">
          <label>Tinggi (%)</label>
          <input type="number" step="0.5" min="3" max="100" id="insp-h" value="${el.h}" />
        </div>
      </div>
    `;

    // Bind events Inspector
    document.getElementById('insp-center-x')?.addEventListener('click', () => {
      el.x = clamp((100 - el.w) / 2, -20, 100);
      refreshAll();
    });
    document.getElementById('insp-center-y')?.addEventListener('click', () => {
      el.y = clamp((100 - el.h) / 2, -20, 100);
      refreshAll();
    });
    document.getElementById('insp-z-up')?.addEventListener('click', () => {
      el.zIndex = Math.min(99, (el.zIndex || 10) + 1);
      refreshAll();
    });
    document.getElementById('insp-z-down')?.addEventListener('click', () => {
      el.zIndex = Math.max(1, (el.zIndex || 10) - 1);
      refreshAll();
    });
    document.getElementById('insp-delete')?.addEventListener('click', () => {
      elements = elements.filter((item) => item.id !== el.id);
      selectedId = elements.length ? elements[0].id : null;
      refreshAll();
    });

    document.getElementById('insp-text')?.addEventListener('input', (e) => {
      el.text = e.target.value;
      syncElementToClassicFields(el);
      renderCanvasElements();
      renderLayerList();
    });

    document.getElementById('insp-image-url')?.addEventListener('input', (e) => {
      el.image_url = e.target.value.trim();
      syncElementToClassicFields(el);
      renderCanvasElements();
    });

    document.getElementById('insp-upload-img-btn')?.addEventListener('click', () => {
      const picker = document.createElement('input');
      picker.type = 'file';
      picker.accept = 'image/*';
      picker.onchange = async (ev) => {
        const f = ev.target.files && ev.target.files[0];
        if (!f) return;
        const btn = document.getElementById('insp-upload-img-btn');
        if (btn) btn.textContent = 'Uploading...';
        try {
          const url = await uploadAssetToImageKit(f, 'event-sticker');
          el.image_url = url;
          el.visible = true;
          syncElementToClassicFields(el);
          refreshAll();
        } catch (err) {
          alert('Upload gagal: ' + err.message);
        } finally {
          if (btn) btn.innerHTML = '<i class="ri-upload-cloud-2-line"></i> Upload';
        }
      };
      picker.click();
    });

    document.getElementById('insp-font')?.addEventListener('change', (e) => {
      el.font_family = e.target.value;
      renderCanvasElements();
    });
    document.getElementById('insp-fontsize')?.addEventListener('input', (e) => {
      el.font_size = clamp(e.target.value, 10, 140);
      renderCanvasElements();
    });
    document.getElementById('insp-align')?.addEventListener('change', (e) => {
      el.text_align = e.target.value;
      renderCanvasElements();
    });
    document.getElementById('insp-color')?.addEventListener('input', (e) => {
      el.color = e.target.value;
      renderCanvasElements();
    });
    document.getElementById('insp-has-bg')?.addEventListener('change', (e) => {
      const bgInp = document.getElementById('insp-bgcolor');
      if (e.target.checked) {
        el.bg_color = bgInp ? bgInp.value : '#6366F1';
        if (bgInp) bgInp.disabled = false;
      } else {
        el.bg_color = 'transparent';
        if (bgInp) bgInp.disabled = true;
      }
      renderCanvasElements();
    });
    document.getElementById('insp-bgcolor')?.addEventListener('input', (e) => {
      el.bg_color = e.target.value;
      renderCanvasElements();
    });
    document.getElementById('insp-has-border')?.addEventListener('change', (e) => {
      const bdInp = document.getElementById('insp-bordercolor');
      if (e.target.checked) {
        el.border_width = el.border_width > 0 ? el.border_width : 2;
        el.border_color = bdInp ? bdInp.value : '#FFFFFF';
        if (bdInp) bdInp.disabled = false;
      } else {
        el.border_width = 0;
        el.border_color = 'transparent';
        if (bdInp) bdInp.disabled = true;
      }
      refreshAll();
    });
    document.getElementById('insp-bordercolor')?.addEventListener('input', (e) => {
      el.border_color = e.target.value;
      renderCanvasElements();
    });
    document.getElementById('insp-radius')?.addEventListener('input', (e) => {
      el.border_radius = clamp(e.target.value, 0, 99);
      renderCanvasElements();
    });
    document.getElementById('insp-rotation')?.addEventListener('input', (e) => {
      el.rotation = clamp(e.target.value, -45, 45);
      renderCanvasElements();
    });
    document.getElementById('insp-opacity')?.addEventListener('input', (e) => {
      el.opacity = clamp(e.target.value, 0.1, 1);
      renderCanvasElements();
    });

    ['x', 'y', 'w', 'h'].forEach((axis) => {
      document.getElementById('insp-' + axis)?.addEventListener('input', (e) => {
        const minVal = axis === 'w' ? 4 : axis === 'h' ? 3 : -20;
        el[axis] = clamp(e.target.value, minVal, 100);
        renderCanvasElements();
      });
    });
  }

  // Pointer Drag & Resize 8-titik dengan Snap-to-Center (50% X / 50% Y)
  function onItemPointerDown(ev, elId) {
    ev.stopPropagation();
    ev.preventDefault();

    selectedId = elId;
    const el = getSelectedElement();
    if (!el || !stageEl) return;

    const handle = ev.target?.dataset?.handle || null;
    const stageRect = stageEl.getBoundingClientRect();

    interaction = {
      mode: handle ? 'resize' : 'drag',
      handle,
      elId,
      startX: ev.clientX,
      startY: ev.clientY,
      orig: { x: el.x, y: el.y, w: el.w, h: el.h },
      stageRect,
    };

    renderCanvasElements();
    renderLayerList();
    renderInspector();
  }

  window.addEventListener('pointermove', (ev) => {
    if (!interaction) return;
    const el = elements.find((item) => item.id === interaction.elId);
    if (!el) return;

    const { stageRect, orig, mode, handle } = interaction;
    if (stageRect.width <= 0 || stageRect.height <= 0) return;

    const dxPct = ((ev.clientX - interaction.startX) / stageRect.width) * 100;
    const dyPct = ((ev.clientY - interaction.startY) / stageRect.height) * 100;

    let showSnapV = false;
    let showSnapH = false;

    if (mode === 'drag') {
      let nx = clamp(orig.x + dxPct, -15, 100 - orig.w + 15);
      let ny = clamp(orig.y + dyPct, -15, 100 - orig.h + 15);

      const centerX = nx + orig.w / 2;
      const centerY = ny + orig.h / 2;
      if (Math.abs(centerX - 50) < 1.3) {
        nx = clamp(50 - orig.w / 2, -15, 100);
        showSnapV = true;
      }
      if (Math.abs(centerY - 50) < 1.3) {
        ny = clamp(50 - orig.h / 2, -15, 100);
        showSnapH = true;
      }

      el.x = nx;
      el.y = ny;
    } else if (mode === 'resize' && handle) {
      let nx = orig.x;
      let ny = orig.y;
      let nw = orig.w;
      let nh = orig.h;

      if (handle.includes('e')) {
        nw = clamp(orig.w + dxPct, 4, 100 - orig.x);
      }
      if (handle.includes('s')) {
        nh = clamp(orig.h + dyPct, 3, 100 - orig.y);
      }
      if (handle.includes('w')) {
        const nextW = clamp(orig.w - dxPct, 4, orig.x + orig.w);
        nx = clamp(orig.x + (orig.w - nextW), -15, 100);
        nw = nextW;
      }
      if (handle.includes('n')) {
        const nextH = clamp(orig.h - dyPct, 3, orig.y + orig.h);
        ny = clamp(orig.y + (orig.h - nextH), -15, 100);
        nh = nextH;
      }

      el.x = nx;
      el.y = ny;
      el.w = nw;
      el.h = nh;
    }

    if (snapVEl) snapVEl.style.display = showSnapV ? 'block' : 'none';
    if (snapHEl) snapHEl.style.display = showSnapH ? 'block' : 'none';

    renderCanvasElements();
  });

  window.addEventListener('pointerup', () => {
    if (!interaction) return;
    interaction = null;
    if (snapVEl) snapVEl.style.display = 'none';
    if (snapHEl) snapHEl.style.display = 'none';
    renderInspector();
  });

  function refreshAll() {
    renderStageBackground();
    renderCanvasElements();
    renderLayerList();
    renderInspector();
  }

  // API publik untuk dipanggil dari events.ejs (preset warna, sinkron input teks, tambah elemen, dll.)
  window.EventCanvasEditor = {
    refreshAll,
    renderStageBackground,

    syncFromClassicField(type, prop, value) {
      const target = elements.find((el) => el.type === type);
      if (!target) return;
      target[prop] = value;
      if (prop === 'image_url' && value) target.visible = true;
      refreshAll();
    },

    applyThemeColorsToCanvas(tabletTheme) {
      if (!tabletTheme) return;
      elements.forEach((el) => {
        if (el.type === 'badge') {
          el.bg_color = tabletTheme.accent_secondary || el.bg_color;
        } else if (el.type === 'title' || el.type === 'subtitle' || el.type === 'footer') {
          el.color = tabletTheme.text_on_dark || el.color;
        } else if (el.type === 'cta_button') {
          el.bg_color = tabletTheme.accent_primary || el.bg_color;
          el.border_color = tabletTheme.accent_secondary || el.border_color;
          el.border_radius = tabletTheme.button_radius ?? el.border_radius;
        } else if (el.type === 'mirror_button') {
          el.color = tabletTheme.text_on_dark || el.color;
          el.border_color = tabletTheme.accent_secondary || el.border_color;
          el.border_radius = tabletTheme.button_radius ?? el.border_radius;
        }
      });
      refreshAll();
    },

    addCustomText() {
      const id = 'el_txt_' + Date.now().toString(36);
      elements.push({
        id,
        type: 'custom_text',
        visible: true,
        x: 30,
        y: 22,
        w: 40,
        h: 9,
        rotation: 0,
        zIndex: Math.min(95, elements.length + 15),
        text: 'Teks Baru Event',
        image_url: '',
        font_family: 'Outfit-VariableFont_wght',
        font_size: 26,
        color: '#FFFFFF',
        bg_color: 'transparent',
        border_color: 'transparent',
        border_width: 0,
        border_radius: 12,
        text_align: 'center',
        opacity: 1,
      });
      selectedId = id;
      const layoutSel = document.getElementById('home-layout-preset');
      if (layoutSel) layoutSel.value = 'custom_canvas';
      refreshAll();
    },

    addCustomSticker(imageUrl = '') {
      const id = 'el_img_' + Date.now().toString(36);
      elements.push({
        id,
        type: 'custom_image',
        visible: true,
        x: 38,
        y: 20,
        w: 24,
        h: 20,
        rotation: 0,
        zIndex: Math.min(95, elements.length + 15),
        text: '',
        image_url: imageUrl,
        font_family: 'Outfit-VariableFont_wght',
        font_size: 20,
        color: '#FFFFFF',
        bg_color: 'transparent',
        border_color: 'transparent',
        border_width: 0,
        border_radius: 0,
        text_align: 'center',
        opacity: 1,
      });
      selectedId = id;
      const layoutSel = document.getElementById('home-layout-preset');
      if (layoutSel) layoutSel.value = 'custom_canvas';
      refreshAll();
    },

    resetDefaultLayout() {
      const badgeText = document.getElementById('home-badge-text')?.value || 'SELF PHOTO BOOTH';
      const titleText = document.getElementById('home-title-text')?.value || 'PHOTOBINC';
      const subText = document.getElementById('home-subtitle-text')?.value || 'Ketuk layar untuk mulai berfoto';
      const ctaText = document.getElementById('home-cta-text')?.value || '📸 MULAI FOTO';
      const mirrorText = document.getElementById('home-mirror-btn-text')?.value || '🪞 CERMIN SEBELUM FOTO';
      const footerText = document.getElementById('home-footer-text')?.value || '@photobinc';
      const logoUrl = document.getElementById('home-logo-url')?.value || '';
      const showBadge = Boolean(document.getElementById('home-show-badge')?.checked);
      const showMirror = document.getElementById('home-show-mirror-btn')?.checked !== false;

      const accentPrimary = document.getElementById('col-tablet_accent_primary')?.value || '#6366F1';
      const accentSecondary = document.getElementById('col-tablet_accent_secondary')?.value || '#FF4D6D';
      const textOnDark = document.getElementById('col-tablet_text_on_dark')?.value || '#F8FAFC';

      elements = [
        {
          id: 'el_badge',
          type: 'badge',
          visible: showBadge,
          x: 34, y: 7, w: 32, h: 7, rotation: 0, zIndex: 10,
          text: badgeText, image_url: '', font_family: 'Outfit-VariableFont_wght', font_size: 16,
          color: '#FFFFFF', bg_color: accentSecondary, border_color: 'transparent', border_width: 0,
          border_radius: 99, text_align: 'center', opacity: 1,
        },
        {
          id: 'el_logo',
          type: 'logo',
          visible: Boolean(logoUrl),
          x: 35, y: 16, w: 30, h: 16, rotation: 0, zIndex: 12,
          text: '', image_url: logoUrl, font_family: 'Outfit-VariableFont_wght', font_size: 20,
          color: '#FFFFFF', bg_color: 'transparent', border_color: 'transparent', border_width: 0,
          border_radius: 0, text_align: 'center', opacity: 1,
        },
        {
          id: 'el_title',
          type: 'title',
          visible: true,
          x: 12, y: 33, w: 76, h: 17, rotation: 0, zIndex: 14,
          text: titleText, image_url: '', font_family: 'PermanentMarker-Regular', font_size: 68,
          color: textOnDark, bg_color: 'transparent', border_color: 'transparent', border_width: 0,
          border_radius: 0, text_align: 'center', opacity: 1,
        },
        {
          id: 'el_subtitle',
          type: 'subtitle',
          visible: true,
          x: 18, y: 51, w: 64, h: 9, rotation: 0, zIndex: 15,
          text: subText, image_url: '', font_family: 'PlusJakartaSans-VariableFont_wght', font_size: 22,
          color: textOnDark, bg_color: 'transparent', border_color: 'transparent', border_width: 0,
          border_radius: 0, text_align: 'center', opacity: 0.92,
        },
        {
          id: 'el_cta',
          type: 'cta_button',
          visible: true,
          x: 26, y: 65, w: 48, h: 13, rotation: 0, zIndex: 20,
          text: ctaText, image_url: '', font_family: 'PermanentMarker-Regular', font_size: 28,
          color: '#FFFFFF', bg_color: accentPrimary, border_color: accentSecondary, border_width: 3,
          border_radius: 99, text_align: 'center', opacity: 1,
        },
        {
          id: 'el_mirror',
          type: 'mirror_button',
          visible: showMirror,
          x: 34, y: 81, w: 32, h: 8, rotation: 0, zIndex: 19,
          text: mirrorText, image_url: '', font_family: 'Outfit-VariableFont_wght', font_size: 16,
          color: textOnDark, bg_color: 'rgba(15, 23, 42, 0.55)', border_color: accentSecondary,
          border_width: 2, border_radius: 99, text_align: 'center', opacity: 1,
        },
        {
          id: 'el_footer',
          type: 'footer',
          visible: Boolean(footerText),
          x: 25, y: 91, w: 50, h: 6, rotation: 0, zIndex: 11,
          text: footerText, image_url: '', font_family: 'PlusJakartaSans-VariableFont_wght', font_size: 15,
          color: textOnDark, bg_color: 'transparent', border_color: 'transparent', border_width: 0,
          border_radius: 0, text_align: 'center', opacity: 0.85,
        },
      ];
      selectedId = 'el_title';
      refreshAll();
    },
  };

  window.addEventListener('resize', () => renderCanvasElements());
  document.getElementById('event-editor-form')?.addEventListener('submit', syncHiddenJson);

  refreshAll();
})();