document.addEventListener('DOMContentLoaded', () => {
    const canvas = document.getElementById('main-canvas');
    const ctx = canvas.getContext('2d');
    // baseCanvas = 背景画像のみ（描画内容は全て shapes[] で管理）
    const baseCanvas = document.createElement('canvas');
    const baseCtx = baseCanvas.getContext('2d');
    // shapesCache = 確定済みシェイプのキャッシュ（高速再描画用）
    // selectedShape を除く全シェイプを事前描画しておき、composite() で1枚の drawImage で済ませる
    const shapesCache = document.createElement('canvas');
    const shapesCacheCtx = shapesCache.getContext('2d');

    const dropZone    = document.getElementById('drop-zone');
    const imageInput  = document.getElementById('image-upload');
    const btnUpload   = document.getElementById('btn-upload');
    const btnOpacity  = document.getElementById('btn-opacity');
    const opacityVal  = document.getElementById('opacity-val');
    const opacityPopup = document.getElementById('opacity-popup');
    const opacityRange = document.getElementById('opacity-range');
    const opacityRangeVal = document.getElementById('opacity-range-val');
    const btnCloseOpacity = document.getElementById('btn-close-opacity');
    const presetBtns   = document.querySelectorAll('.preset-btn');
    const btnSave     = document.getElementById('btn-save');
    const btnClear    = document.getElementById('btn-clear');
    const btnUndo     = document.getElementById('btn-undo');
    const btnRedo     = document.getElementById('btn-redo');
    const btnDeleteShape = document.getElementById('btn-delete-shape');
    const toolBtns    = document.querySelectorAll('.tool-btn');
    const colorBtns   = document.querySelectorAll('.color-btn');
    const brushSizeInput  = document.getElementById('brush-size');
    const brushSizeVal    = document.getElementById('brush-size-val');
    const brushPreviewDot = document.getElementById('brush-preview-dot');
    const btnAngleSnap    = document.getElementById('btn-angle-snap');
    const btnMagnet       = document.getElementById('btn-magnet');
    const textSizeVal     = document.getElementById('text-size-val');
    const textSizeIcon    = document.querySelector('.text-size-icon');

    // localStorage が使えない環境（ブロック設定・一部の WebView）でも動くようにする
    const store = {
        get(k) { try { return localStorage.getItem(k); } catch (_) { return null; } },
        set(k, v) { try { localStorage.setItem(k, v); } catch (_) { /* 保存できなくても続行 */ } }
    };

    // === State ===
    let currentTool = 'pencil', currentColor = '#ffffff', currentSize = 3;
    let currentTextSize = Math.max(8, Math.min(120, parseInt(store.get('paint-text-size') || '24', 10) || 24));
    let isAngleConstrain = false;
    let isMagnetEnabled = store.get('paint-magnet') !== '0';
    let isDrawing = false, startX = 0, startY = 0, lastPos = {x:0, y:0};
    let currentPath = []; // ペンシル描画中の点列
    let rectSubMode = 'auto'; // 'auto' | 'line' | 'rect'
    let lastKeyModifiers = { alt: false, shift: false };
    let rafPending = false; // requestAnimationFrame 管理フラグ
    let pendingPreview = null; // rAF で描画する最新プレビュー
    let activeTextCommit = null; // テキスト入力中の確定関数
    let activeTextUpdateSize = null; // テキスト入力中のフォントサイズ更新関数

    // Panning & Momentum (Transform-based)
    let isPanning = false; 
    let lastMouseX = 0, lastMouseY = 0; // マウスパン用
    let lastTouchX = 0, lastTouchY = 0, lastTouchTime = 0;
    let velX = 0, velY = 0, momentumID = null;
    let viewX = 0, viewY = 0, viewScale = 1.0;

    // shapes 配列: 全描画オブジェクトを格納
    // pencil: { type:'pencil', points:[{x,y}...], color, size }
    // line:   { type:'line',   x1,y1,x2,y2, color, size }
    // rect:   { type:'rect',   x,y,w,h,     color, size }
    // text:   { type:'text',   text,x,y,     color, size }
    let shapes = [], selectedShape = null;
    let isDragging = false, hasMovedShape = false, dragStartX = 0, dragStartY = 0;
    let undoStack = [], redoStack = [];
    const MAX_UNDO = 30;
    let editedSinceSave = false; // 表示中ページに未保存の編集があるか
    let backgroundImage = null, currentZoom = 1.0;
    let bgOpacity = 1.0;
    let pageReady = true;  // false = 画像の読み込み中または読み込み失敗（編集不可）
    let sizeUnit = 1;      // 大きい画像を縮小表示する時、線や文字が細くなりすぎないようにする倍率
    let dragOrigin = null; // 移動開始時のシェイプ（2本指操作になったら元に戻す）
    let pendingTap = null; // 塗りつぶし・テキストのタップ候補（指を離した時に実行）
    let lastFit = null, lastAreaW = 0;
    const MIN_ZOOM = 0.05, MAX_ZOOM = 8.0;
    const penSize = () => currentSize * sizeUnit;
    const OPACITY_STEPS = [1.0, 0.9, 0.8, 0.7, 0.6, 0.5, 0.4, 0.3, 0.2, 0.1, 0.0];

    // === グリッド（表示専用オーバーレイ。保存画像には含まれない） ===
    const gridCanvas = document.getElementById('grid-canvas');
    const gridCtx = gridCanvas ? gridCanvas.getContext('2d') : null;
    const btnGrid = document.getElementById('btn-grid');
    const GRID_SIZE = 10;         // 細線の間隔 (キャンバス px)
    const GRID_MAJOR_EVERY = 5;   // 太線を何マスごとに引くか（10px × 5 = 50px）
    let showGrid = store.get('paint-show-grid') === '1';
    let gridDrawnW = 0, gridDrawnH = 0;

    // キャンバスサイズが変わった時だけグリッドを再描画
    function ensureGrid() {
        if (!showGrid || !gridCtx) return;
        const w = canvas.width, h = canvas.height;
        if (gridDrawnW === w && gridDrawnH === h) return;
        gridCanvas.width = w; gridCanvas.height = h;
        gridCtx.clearRect(0, 0, w, h);
        // 大きい画像でも線が見えるよう、線幅をキャンバスサイズに応じて調整
        const lw = Math.max(1, Math.round(Math.max(w, h) / 1000));
        const drawLines = (major) => {
            gridCtx.beginPath();
            for (let i = 1; i * GRID_SIZE < w; i++) {
                if ((i % GRID_MAJOR_EVERY === 0) !== major) continue;
                const x = i * GRID_SIZE + (lw % 2 ? 0.5 : 0);
                gridCtx.moveTo(x, 0); gridCtx.lineTo(x, h);
            }
            for (let j = 1; j * GRID_SIZE < h; j++) {
                if ((j % GRID_MAJOR_EVERY === 0) !== major) continue;
                const y = j * GRID_SIZE + (lw % 2 ? 0.5 : 0);
                gridCtx.moveTo(0, y); gridCtx.lineTo(w, y);
            }
            gridCtx.lineWidth = major ? lw * 1.5 : lw;
            // 白背景でも暗い画像でも見えるよう、中間色＋半透明
            gridCtx.strokeStyle = major ? 'rgba(255, 255, 255, 0.10)' : 'rgba(120, 140, 160, 0.14)';
            gridCtx.stroke();
        };
        drawLines(false);
        drawLines(true);
        gridDrawnW = w; gridDrawnH = h;
    }

    function setGridVisible(v) {
        showGrid = v;
        store.set('paint-show-grid', v ? '1' : '0');
        if (gridCanvas) gridCanvas.classList.toggle('hidden', !v);
        if (btnGrid) btnGrid.classList.toggle('active', v);
        if (v) { gridDrawnW = gridDrawnH = 0; ensureGrid(); }
    }
    let statusTimeout = null;
    let longPressTimer = null;
    let isLongPressTriggered = false;
    let lastPinchDistance = null, lastPinchCenter = null;

    // === パフォーマンス最適化用 ===
    let shapesCacheValid = false;       // shapesCache が最新かどうか
    const parseColorCache = {};         // 色文字列 → {r,g,b,a} のキャッシュ

    // === Transform ===
    function applyTransform() {
        const container = document.getElementById('canvas-container');
        if (container) container.style.transform = `translate3d(${viewX}px, ${viewY}px, 0) scale(${viewScale})`;
        const zv = document.getElementById('zoom-val');
        if (zv) zv.textContent = `${Math.round(viewScale * 100)}%`;
    }

    function setZoom(z, screenX, screenY) {
        const oldS = viewScale;
        viewScale = Math.max(MIN_ZOOM, Math.min(MAX_ZOOM, z));
        currentZoom = viewScale;
        if (screenX !== undefined && screenY !== undefined && oldS > 0) {
            const container = document.getElementById('canvas-container');
            if (container) {
                const rect = container.getBoundingClientRect();
                // 左上原点(transform-origin: 0 0)に合わせてrect.left/topを基準に焦点固定
                viewX += (screenX - rect.left) * (1 - viewScale / oldS);
                viewY += (screenY - rect.top)  * (1 - viewScale / oldS);
            }
        }
        applyTransform();
    }

    const getDist   = t => Math.hypot(t[0].clientX-t[1].clientX, t[0].clientY-t[1].clientY);
    const getCenter = t => ({x:(t[0].clientX+t[1].clientX)/2, y:(t[0].clientY+t[1].clientY)/2});

    // 画面サイズに合わせてキャンバスを配置
    function fitToScreen() {
        const area = document.querySelector('.canvas-area');
        if (!area || canvas.width === 0 || canvas.height === 0) return;
        const areaW = area.clientWidth;
        const areaH = area.clientHeight;
        if (areaW === 0 || areaH === 0) return;

        const isMobile = window.innerWidth <= 768;
        const hasImage = !!backgroundImage;
        let scale;

        if (hasImage) {
            // === 画像選択後の表示（PC・スマホともに画郭の「左上」に配置） ===
            if (isMobile) {
                // スマホ: 画面横幅に合わせて大きく表示（左右余白各8px）
                // 画面中央に寄らず、左上からドカンと大きく表示される
                scale = (areaW - 16) / canvas.width;
                scale = Math.max(MIN_ZOOM, Math.min(2.0, scale));
                viewScale = currentZoom = scale;
                // 画郭の左上にピッタリ配置
                viewX = 8;
                viewY = 8;
            } else {
                // PC: 左上を起点にして大きく表示
                const scaleW = (areaW - 48) / canvas.width;
                const scaleH = (areaH - 48) / canvas.height;
                scale = Math.min(scaleW, scaleH);
                scale = Math.max(0.5, Math.min(1.0, scale));
                if (canvas.width <= areaW - 48 && canvas.height <= areaH - 48) scale = 1.0;
                viewScale = currentZoom = scale;
                // 画郭の左上に配置
                viewX = 24;
                viewY = 20;
            }
        } else {
            // === 初期画面（画像を開く前） ===
            if (isMobile) {
                // スマホ初期画面: 左上配置（スマホはこのままでOK）
                scale = (areaW - 16) / canvas.width;
                scale = Math.max(0.2, Math.min(1.5, scale));
                viewScale = currentZoom = scale;
                viewX = 8;
                viewY = 10;
            } else {
                // PC初期画面: 画面中央に配置（PCで左寄りすぎないよう中央揃え）
                const scaleW = (areaW - 64) / canvas.width;
                const scaleH = (areaH - 64) / canvas.height;
                scale = Math.min(scaleW, scaleH, 1.0);
                viewScale = currentZoom = scale;
                viewX = Math.round((areaW - canvas.width * scale) / 2);
                viewY = Math.round((areaH - canvas.height * scale) / 2);
            }
        }

        velX = 0;
        velY = 0;
        stopMomentum();
        applyTransform();
        lastAreaW = areaW;
        lastFit = { x: viewX, y: viewY, s: viewScale };
    }

    // 画面の回転などで幅が変わった時: 未操作なら合わせ直し、操作済みなら見ている中心を保つ
    function handleAreaResize() {
        const area = document.querySelector('.canvas-area');
        const w = area ? area.clientWidth : 0;
        if (!w || w === lastAreaW) return; // 高さだけの変化（ソフトキーボード等）は無視
        if (lastFit && viewX === lastFit.x && viewY === lastFit.y && viewScale === lastFit.s) {
            fitToScreen();
        } else {
            viewX += (w - lastAreaW) / 2;
            lastAreaW = w;
            applyTransform();
        }
    }

    // ツールステータス欄に一時メッセージを出す
    function showStatus(text, ms) {
        const el = document.getElementById('tool-status');
        if (!el) return;
        el.innerText = text;
        clearTimeout(statusTimeout);
        statusTimeout = setTimeout(updateToolStatusUI, ms);
    }
    function showPageMessage(text) {
        const el = document.getElementById('page-message');
        if (!el) return;
        el.textContent = text || '';
        el.classList.toggle('hidden', !text);
    }

    // === 透過制御 ===
    function updateOpacityUI() {
        const pct = Math.round(bgOpacity * 100);
        if (opacityVal) opacityVal.innerText = `${pct}%`;
        if (opacityRange) opacityRange.value = pct;
        if (opacityRangeVal) opacityRangeVal.innerText = `${pct}%`;

        presetBtns.forEach(btn => {
            const v = parseFloat(btn.dataset.val);
            btn.classList.toggle('active', Math.abs(v - bgOpacity) < 0.04);
        });

        if (btnOpacity) {
            btnOpacity.disabled = !backgroundImage;
            btnOpacity.title = backgroundImage 
                ? `画像の透過度: ${pct}% (タップ: 10%切替 / 長押し: スライダー)`
                : '画像がありません';
        }
    }

    function setBackgroundOpacity(opacity) {
        if (!backgroundImage) return;
        bgOpacity = Math.max(0, Math.min(1, Math.round(opacity * 100) / 100));
        updateOpacityUI();
        composite();

        // ツールステータスに透過度を一時表示
        const pct = Math.round(bgOpacity * 100);
        showStatus(`透過度: ${pct}%`, 1600);
    }

    function cycleBackgroundOpacity() {
        if (!backgroundImage) return;
        let curIdx = OPACITY_STEPS.findIndex(v => Math.abs(v - bgOpacity) < 0.04);
        if (curIdx === -1) {
            let closestIdx = 0, minDiff = 999;
            OPACITY_STEPS.forEach((v, idx) => {
                const diff = Math.abs(v - bgOpacity);
                if (diff < minDiff) { minDiff = diff; closestIdx = idx; }
            });
            curIdx = closestIdx;
        }
        const nextIdx = (curIdx + 1) % OPACITY_STEPS.length;
        setBackgroundOpacity(OPACITY_STEPS[nextIdx]);
    }

    function toggleOpacityPopup(show) {
        if (!opacityPopup) return;
        const willShow = show !== undefined ? show : opacityPopup.classList.contains('hidden');
        if (willShow) {
            if (!backgroundImage) return;
            opacityPopup.classList.remove('hidden');
            updateOpacityUI();
        } else {
            opacityPopup.classList.add('hidden');
        }
    }

    // === Canvas Init ===
    function initCanvas() {
        const mob = window.innerWidth <= 768;
        const w = mob ? 600 : 800;
        const h = mob ? 900 : 800;
        canvas.width = baseCanvas.width = shapesCache.width = w;
        canvas.height = baseCanvas.height = shapesCache.height = h;
        canvas.style.touchAction = 'none';
        canvas.style.cursor = 'crosshair';
        baseCtx.fillStyle = '#ffffff';
        baseCtx.fillRect(0, 0, w, h);
        backgroundImage = null;
        bgOpacity = 1.0;
        updateOpacityUI();
        shapes = []; selectedShape = null; currentPath = [];
        fitToScreen();
        shapesCacheValid = false;
        undoStack = [];
        saveUndoState();
        editedSinceSave = false;
        composite(); 
    }
    initCanvas();

    // === Composite: 背景 + キャッシュ済みシェイプ + プレビュー → メインキャンバス ===
    // 確定済みシェイプはオフスクリーンの shapesCache に描画済みのものを使い回す。
    // これにより、毎フレーム全シェイプを再描画する必要がなくなる。
    function composite(preview) {
        if (!preview) pendingPreview = null;
        ctx.clearRect(0, 0, canvas.width, canvas.height);

        // 背景描画: baseCanvas は表示サイズに縮小済みの背景（画像がなければ白紙）
        if (bgOpacity > 0) {
            ctx.globalAlpha = bgOpacity;
            ctx.drawImage(baseCanvas, 0, 0);
            ctx.globalAlpha = 1;
        }

        // キャッシュが無効なら再構築（selectedShape は除外）
        if (!shapesCacheValid) {
            shapesCacheCtx.clearRect(0, 0, shapesCache.width, shapesCache.height);
            for (let i = 0; i < shapes.length; i++) {
                if (shapes[i] !== selectedShape) {
                    drawObj(shapesCacheCtx, shapes[i], false);
                }
            }
            shapesCacheValid = true;
        }

        // キャッシュ画像を1回の drawImage で描画（O(1)）
        ctx.drawImage(shapesCache, 0, 0);

        // 選択中のシェイプはハイライト付きで個別描画
        if (selectedShape) drawObj(ctx, selectedShape, true);

        // プレビュー（描画中のシェイプ）
        if (preview) drawObj(ctx, preview, false);

        // グリッド（サイズ変更時のみ再描画）
        ensureGrid();
        if (btnDeleteShape) btnDeleteShape.classList.toggle('hidden', !selectedShape);
    }

    // === rAF スロットル付きプレビュー描画 ===
    // mousemove / touchmove の高頻度イベントを間引いて、
    // ディスプレイのリフレッシュレートに合わせた描画にする
    function schedulePreview(preview) {
        pendingPreview = preview;
        if (!rafPending) {
            rafPending = true;
            requestAnimationFrame(() => {
                if (pendingPreview) composite(pendingPreview);
                pendingPreview = null;
                rafPending = false;
            });
        }
    }

    // === Pencil texture helpers ===
    // ポイント列をベジェ曲線で滑らかに描画するヘルパー
    function traceSmooth(tc, points) {
        if (points.length < 2) return;
        tc.beginPath();
        tc.moveTo(points[0].x, points[0].y);
        if (points.length === 2) {
            tc.lineTo(points[1].x, points[1].y);
        } else {
            // 最初のセグメント: 最初の点から、最初と2番目の中点へ
            tc.quadraticCurveTo(
                points[0].x, points[0].y,
                (points[0].x + points[1].x) / 2, (points[0].y + points[1].y) / 2
            );
            // 中間セグメント: 中点から中点へ、各ポイントを制御点として使用
            for (let i = 1; i < points.length - 1; i++) {
                const cpx = points[i].x;
                const cpy = points[i].y;
                const epx = (points[i].x + points[i + 1].x) / 2;
                const epy = (points[i].y + points[i + 1].y) / 2;
                tc.quadraticCurveTo(cpx, cpy, epx, epy);
            }
            // 最後のセグメント: 最後の点へ直接
            const last = points[points.length - 1];
            tc.lineTo(last.x, last.y);
        }
    }

    // 色文字列をRGBA成分に分解（キャッシュ付き）
    // 以前: 毎回 Canvas 要素を生成 → getImageData で色分解（非常に重い）
    // 改善: 一度パースした結果をキャッシュし、同じ色は即座に返す
    function parseColor(c) {
        if (parseColorCache[c]) return parseColorCache[c];
        const d = document.createElement('canvas'); d.width = d.height = 1;
        const x = d.getContext('2d'); x.fillStyle = c; x.fillRect(0,0,1,1);
        const [r,g,b,a] = x.getImageData(0,0,1,1).data;
        parseColorCache[c] = {r,g,b,a};
        return parseColorCache[c];
    }

    // 鉛筆風ストロークを描画（シンプル半透明・ベジェ曲線補間）
    function drawPencilStroke(tc, points, color, size, selected) {
        if (points.length < 2) return;

        const {r, g, b} = parseColor(color);

        if (selected) {
            // 選択時は破線で表示
            tc.save();
            tc.setLineDash([6, 4]);
            tc.lineWidth = size;
            tc.strokeStyle = color;
            tc.lineCap = 'round';
            tc.lineJoin = 'round';
            tc.shadowColor = 'rgba(255,255,255,0.9)';
            tc.shadowBlur = 14;
            traceSmooth(tc, points);
            tc.stroke();
            tc.restore();
            return;
        }

        // --- メインストローク: シンプルな半透明ライン ---
        tc.save();
        tc.strokeStyle = `rgba(${r},${g},${b},0.55)`;
        tc.lineWidth = size;
        tc.lineCap = 'round';
        tc.lineJoin = 'round';
        tc.globalCompositeOperation = 'source-over';
        traceSmooth(tc, points);
        tc.stroke();
        tc.restore();

        // --- 軽いエッジ補強: やや太い半透明で重ね描き ---
        tc.save();
        tc.strokeStyle = `rgba(${r},${g},${b},0.25)`;
        tc.lineWidth = size * 1.5;
        tc.lineCap = 'round';
        tc.lineJoin = 'round';
        traceSmooth(tc, points);
        tc.stroke();
        tc.restore();
    }

    // 直線をポイント列に変換（鉛筆テクスチャ適用用）
    function lineToPoints(x1, y1, x2, y2) {
        const dist = Math.hypot(x2 - x1, y2 - y1);
        const steps = Math.max(2, Math.round(dist / 3));
        const pts = [];
        for (let i = 0; i <= steps; i++) {
            const t = i / steps;
            pts.push({ x: x1 + (x2 - x1) * t, y: y1 + (y2 - y1) * t });
        }
        return pts;
    }

    function getTextBounds(s) {
        const fontSize = s.fontSize || (s.size * 4);
        const lineH = fontSize * 1.2;
        const lines = s.text.split('\n');
        ctx.save();
        ctx.font = `${fontSize}px Inter, sans-serif`;
        const width = lines.reduce((m, l) => Math.max(m, ctx.measureText(l).width), 20);
        ctx.restore();
        const height = lines.length * lineH;
        return { fontSize, lineH, lines, width, height };
    }

    function drawObj(tc, s, sel) {
        tc.save();
        if (sel && s.type === 'text') { tc.shadowColor = 'rgba(255,255,255,0.9)'; tc.shadowBlur = 14; }

        if (s.type === 'pencil') {
            drawPencilStroke(tc, s.points, s.color, s.size, sel);

        } else if (s.type === 'line') {
            const pts = lineToPoints(s.x1, s.y1, s.x2, s.y2);
            drawPencilStroke(tc, pts, s.color, s.size, sel);

        } else if (s.type === 'rect') {
            const { x, y, w, h, color, size } = s;
            if (s.fill) { tc.fillStyle = s.fillColor || color; tc.fillRect(x, y, w, h); }
            const edges = [
                lineToPoints(x, y, x + w, y),
                lineToPoints(x + w, y, x + w, y + h),
                lineToPoints(x + w, y + h, x, y + h),
                lineToPoints(x, y + h, x, y)
            ];
            edges.forEach(pts => drawPencilStroke(tc, pts, color, size, sel));

        } else if (s.type === 'circle') {
            const cx = s.x + s.w / 2, cy = s.y + s.h / 2, rx = s.w / 2, ry = s.h / 2;
            if (s.fill) {
                tc.beginPath(); tc.ellipse(cx, cy, rx, ry, 0, 0, Math.PI * 2);
                tc.fillStyle = s.fillColor || s.color; tc.fill();
            }
            const n = Math.max(32, Math.round(Math.PI * (rx + ry) / 3));
            const pts = [];
            for (let i = 0; i <= n; i++) {
                const a = (i / n) * Math.PI * 2;
                pts.push({ x: cx + rx * Math.cos(a), y: cy + ry * Math.sin(a) });
            }
            drawPencilStroke(tc, pts, s.color, s.size, sel);

        } else if (s.type === 'text') {
            const { fontSize, lineH, lines, width: estW, height: h } = getTextBounds(s);
            tc.font = `${fontSize}px Inter, sans-serif`;
            tc.fillStyle = s.color;
            lines.forEach((l, i) => tc.fillText(l, s.x, s.y + i * lineH));
            if (sel) {
                // 選択時: テキスト周りを破線ボックスで表示
                tc.setLineDash([4, 3]);
                tc.strokeStyle = 'rgba(255,255,255,0.85)';
                tc.lineWidth = 1.5;
                tc.shadowBlur = 0;
                tc.strokeRect(s.x - 5, s.y - fontSize - 5, estW + 10, h + 10);
            }
        }
        tc.restore();
    }

    // === Undo ===
    // 点列 points は書き換えず差し替えるだけなので、履歴間で共有してよい
    function cloneShapes(arr) { return arr.map(s => ({...s})); }

    function saveUndoState() {
        undoStack.push(cloneShapes(shapes));
        if (undoStack.length > MAX_UNDO) undoStack.shift();
        redoStack = [];
        editedSinceSave = true;
        shapesCacheValid = false;
        updateUndoBtn();
    }

    function restoreShapes(snapshot) {
        shapes = cloneShapes(snapshot);
        editedSinceSave = true;
        selectedShape = null;
        isDragging = false;
        shapesCacheValid = false;
        composite();
        updateUndoBtn();
    }
    function undo() {
        if (undoStack.length <= 1) return;
        redoStack.push(undoStack.pop());
        restoreShapes(undoStack[undoStack.length - 1]);
    }
    function redo() {
        if (!redoStack.length) return;
        undoStack.push(redoStack.pop());
        restoreShapes(undoStack[undoStack.length - 1]);
    }
    function updateUndoBtn() {
        if (btnUndo) btnUndo.disabled = undoStack.length <= 1;
        if (btnRedo) btnRedo.disabled = redoStack.length === 0;
    }

    function deleteSelected() {
        if (!selectedShape) return;
        shapes = shapes.filter(s => s !== selectedShape);
        selectedShape = null;
        isDragging = false;
        shapesCacheValid = false;
        composite(); saveUndoState();
    }

    // === Hit Test ===
    function distToSeg(px, py, x1, y1, x2, y2) {
        const dx=x2-x1, dy=y2-y1, l=dx*dx+dy*dy;
        if (!l) return Math.hypot(px-x1, py-y1);
        const t = Math.max(0, Math.min(1, ((px-x1)*dx+(py-y1)*dy)/l));
        return Math.hypot(px-(x1+t*dx), py-(y1+t*dy));
    }

    // 当たり判定の許容距離: 表示倍率によらず画面上で約14pxになるようにする
    function hitTolerance(s) { return Math.max(s.size / 2 + 10 / viewScale, 14 / viewScale); }

    function rectEdgeDist(s, px, py) {
        const { x, y, w, h } = s;
        return Math.min(
            distToSeg(px, py, x, y, x + w, y),
            distToSeg(px, py, x + w, y, x + w, y + h),
            distToSeg(px, py, x + w, y + h, x, y + h),
            distToSeg(px, py, x, y + h, x, y)
        );
    }
    // 楕円の輪郭までの距離（64分割の折れ線で近似）
    function ellipseEdgeDist(s, px, py) {
        const rx = s.w / 2, ry = s.h / 2, cx = s.x + rx, cy = s.y + ry, n = 64;
        let best = Infinity, x0 = cx + rx, y0 = cy;
        for (let i = 1; i <= n; i++) {
            const a = (i / n) * Math.PI * 2;
            const x1 = cx + rx * Math.cos(a), y1 = cy + ry * Math.sin(a);
            best = Math.min(best, distToSeg(px, py, x0, y0, x1, y1));
            x0 = x1; y0 = y1;
        }
        return best;
    }
    function edgeDist(s, px, py) {
        return s.type === 'rect' ? rectEdgeDist(s, px, py) : ellipseEdgeDist(s, px, py);
    }
    function isInsideShape(s, px, py) {
        if (s.type === 'rect') return px >= s.x && px <= s.x + s.w && py >= s.y && py <= s.y + s.h;
        const rx = Math.max(s.w / 2, 1), ry = Math.max(s.h / 2, 1);
        return Math.hypot((px - s.x - s.w / 2) / rx, (py - s.y - s.h / 2) / ry) <= 1;
    }

    function hitTest(px, py) {
        for (let i = shapes.length - 1; i >= 0; i--) {
            const s = shapes[i];
            const thr = hitTolerance(s);

            if (s.type === 'pencil') {
                for (let j = 0; j < s.points.length - 1; j++) {
                    const p = s.points[j], q = s.points[j + 1];
                    if (distToSeg(px, py, p.x, p.y, q.x, q.y) <= thr) return s;
                }
            } else if (s.type === 'line') {
                if (distToSeg(px, py, s.x1, s.y1, s.x2, s.y2) <= thr) return s;
            } else if (s.type === 'rect' || s.type === 'circle') {
                if (s.fill && isInsideShape(s, px, py)) return s;
                if (edgeDist(s, px, py) <= thr) return s;
            } else if (s.type === 'text') {
                const { fontSize, width, height } = getTextBounds(s);
                const pad = 14 / viewScale, top = s.y - fontSize;
                if (px >= s.x - pad && px <= s.x + width + pad && py >= top - pad && py <= top + height + pad) return s;
            }
        }
        return null;
    }

    // 塗りつぶしツール用: (px, py) を含む一番小さい四角・丸を返す（なければ輪郭が近いもの）
    function findShapeToFill(px, py) {
        const closed = shapes.filter(s => s.type === 'rect' || s.type === 'circle');
        let candidates = closed.filter(s => isInsideShape(s, px, py));
        if (!candidates.length) candidates = closed.filter(s => edgeDist(s, px, py) <= hitTolerance(s));
        if (!candidates.length) return null;
        // 同じ面積なら手前（後に描いた方）を優先
        const target = candidates.reduce((best, cur) => (cur.w * cur.h <= best.w * best.h ? cur : best));
        if (target.fill && (target.fillColor || target.color) === currentColor) return null; // 既に同じ色
        return target;
    }

    function fillShapeAt(px, py) {
        const target = findShapeToFill(px, py);
        if (!target) return false;
        target.fill = true;
        target.fillColor = currentColor;
        // 外側の図形を塗った時、中にある四角・丸が隠れないように背面へ回す
        const idx = shapes.indexOf(target);
        const inner = shapes.findIndex((s, i) => i < idx && (s.type === 'rect' || s.type === 'circle') &&
            s.x >= target.x && s.y >= target.y &&
            s.x + s.w <= target.x + target.w && s.y + s.h <= target.y + target.h);
        if (inner !== -1) { shapes.splice(idx, 1); shapes.splice(inner, 0, target); }
        shapesCacheValid = false;
        composite();
        saveUndoState();
        return true;
    }

    function moveShape(s, dx, dy) {
        if (s.type === 'line')   { s.x1+=dx; s.y1+=dy; s.x2+=dx; s.y2+=dy; }
        if (s.type === 'rect' || s.type === 'circle') { s.x+=dx; s.y+=dy; }
        if (s.type === 'pencil') { s.points = s.points.map(p => ({x:p.x+dx, y:p.y+dy})); }
        if (s.type === 'text')   { s.x+=dx; s.y+=dy; }
    }

    // === Text Input Overlay ===
    function addTextInput(x, y) {
        if (activeTextCommit) activeTextCommit();
        const input = document.createElement('textarea');
        input.id = 'temp-text-input';
        input.placeholder = '文字を入力\n(枠外クリックで確定)';
        input.rows = 1;
        const container = document.getElementById('canvas-container');
        const scaleX = canvas.offsetWidth / canvas.width;
        let activeTextSize = currentTextSize * sizeUnit;
        const getScaledFontSize = () => activeTextSize * scaleX;
        Object.assign(input.style, {
            // 枠と余白の分だけずらし、確定後の文字と同じ位置に見せる
            position:'absolute', left:`${(x-10*sizeUnit)*scaleX}px`, top:`${(y-6*sizeUnit)*scaleX}px`,
            font:`${getScaledFontSize()}px/1.2 Inter,sans-serif`, color:currentColor,
            background:'rgba(30,30,35,0.9)', border:`${2*sizeUnit}px solid ${currentColor}`,
            borderRadius:'4px', outline:'none', zIndex:'1000',
            padding:`${4*sizeUnit}px ${8*sizeUnit}px`, minWidth:'4em', resize:'none', overflow:'hidden', whiteSpace:'pre',
            willChange: 'transform'
        });
        container.appendChild(input);
        const msr = document.createElement('span');
        msr.style.cssText = `position:absolute;visibility:hidden;white-space:pre;font:${getScaledFontSize()}px/1.2 Inter,sans-serif;padding:${4*sizeUnit}px ${8*sizeUnit}px;left:-9999px;top:-9999px;`;
        document.body.appendChild(msr);
        function resize() {
            const lines = input.value ? input.value.split('\n') : ['\u00A0'];
            let maxW = 0;
            lines.forEach(l => { msr.textContent = l||'\u00A0'; maxW = Math.max(maxW, msr.offsetWidth); });
            input.style.width = (maxW+24*sizeUnit)+'px';
            input.style.height = 'auto';
            input.style.height = (input.scrollHeight+4*sizeUnit)+'px';
        }
        input.focus(); // タップ操作の中で呼ばないとスマホのキーボードが出ないことがある
        setTimeout(() => { if (!done) { input.focus(); resize(); } }, 10);
        input.addEventListener('input', resize);

        let done = false;
        const outside = e => {
            if (e.target === input) return;
            if (e.target.closest && e.target.closest('.text-size-section')) return;
            finish();
        };
        const cleanup = () => {
            document.removeEventListener('mousedown', outside);
            document.removeEventListener('touchstart', outside);
            msr.remove();
            input.remove();
            if (activeTextCommit === finish) activeTextCommit = null;
            if (activeTextUpdateSize === updateSize) activeTextUpdateSize = null;
        };
        const updateSize = (newSize) => {
            if (done) return;
            activeTextSize = newSize * sizeUnit;
            const fs = getScaledFontSize();
            input.style.font = `${fs}px/1.2 Inter,sans-serif`;
            msr.style.font = `${fs}px/1.2 Inter,sans-serif`;
            resize();
            input.focus();
        };
        const finish = () => {
            if (done) return;
            done = true;
            const val = input.value;
            cleanup();
            if (val && val !== input.placeholder) {
                // テキストをシェイプオブジェクトとして格納（移動可能）
                ctx.save();
                ctx.font = `${activeTextSize}px Inter, sans-serif`;
                const m = ctx.measureText('H');
                ctx.restore();
                const asc = m.fontBoundingBoxAscent || activeTextSize * 0.95;
                const desc = m.fontBoundingBoxDescent || activeTextSize * 0.25;
                const baseline = y + (activeTextSize * 1.2 - asc - desc) / 2 + asc;
                shapes.push({ type:'text', text:val, x, y:baseline, color:currentColor, fontSize:activeTextSize, size:activeTextSize/4 });
                shapesCacheValid = false;
                composite(); saveUndoState();
            }
        };
        const cancel = () => {
            if (done) return;
            done = true;
            cleanup();
        };
        activeTextCommit = finish;
        activeTextUpdateSize = updateSize;

        input.addEventListener('keydown', e => {
            if (e.key==='Enter' && e.ctrlKey) { e.preventDefault(); finish(); }
            if (e.key==='Escape') { e.preventDefault(); cancel(); }
        });
        setTimeout(() => {
            if (!done) {
                document.addEventListener('mousedown', outside);
                document.addEventListener('touchstart', outside);
            }
        }, 50);
    }

    // === Pointer ===
    function getPos(e) {
        const rect = canvas.getBoundingClientRect();
        let cx = e.clientX, cy = e.clientY;
        if (e.touches && e.touches.length > 0) {
            cx = e.touches[0].clientX;
            cy = e.touches[0].clientY;
        } else if (e.changedTouches && e.changedTouches.length > 0) {
            cx = e.changedTouches[0].clientX;
            cy = e.changedTouches[0].clientY;
        }
        return { x:(cx-rect.left)*(canvas.width/rect.width), y:(cy-rect.top)*(canvas.height/rect.height) };
    }

    // clientX/clientY からキャンバス座標へ変換（coalesced events用）
    function clientToCanvas(clientX, clientY) {
        const rect = canvas.getBoundingClientRect();
        return { x:(clientX-rect.left)*(canvas.width/rect.width), y:(clientY-rect.top)*(canvas.height/rect.height) };
    }

    function startDraw(e) {
        if (dropZone && !dropZone.classList.contains('hidden')) return;
        const pos = getPos(e); lastPos = pos;
        
        // --- PC/マウス操作のパン開始 ---
        // 右クリック(button===2)またはミドルクリック(button===1)はどのツールでも画像パンを開始
        // 移動ツールで背景を左クリックした場合もパン
        if (e.button !== undefined) {
            if (e.button === 2 || e.button === 1) {
                isPanning = true;
                lastMouseX = e.clientX;
                lastMouseY = e.clientY;
                canvas.style.cursor = 'move';
                return;
            }
            if (currentTool === 'move' && e.button === 0) {
                const hit = hitTest(pos.x, pos.y);
                if (!hit) {
                    isPanning = true;
                    lastMouseX = e.clientX;
                    lastMouseY = e.clientY;
                    canvas.style.cursor = 'move';
                    return;
                }
            }
            // 左クリック(0)以外では描画を開始しない
            if (e.button !== 0) return;
        }

        if (!pageReady) return;
        if (currentTool === 'text') { addTextInput(pos.x, pos.y); return; }
        if (currentTool === 'fill') { fillShapeAt(pos.x, pos.y); return; }
        if (currentTool === 'move') {
            const hit = hitTest(pos.x, pos.y);
            const prevSelected = selectedShape;
            selectedShape = hit || null; isDragging = !!hit; hasMovedShape = false;
            dragOrigin = hit ? {...hit} : null;
            dragStartX = pos.x; dragStartY = pos.y;
            canvas.style.cursor = hit ? 'grabbing' : 'default';
            // 選択状態が変わったらキャッシュ無効化（選択シェイプはキャッシュ対象外のため）
            if (prevSelected !== selectedShape) shapesCacheValid = false;
            composite(); return;
        }
        isDrawing = true; startX = pos.x; startY = pos.y;
        if (currentTool === 'pencil') {
            currentPath = [{x:startX, y:startY}];
        }
    }

    // 45°刻みに角度を制限
    function snapAngle45(x1, y1, x2, y2) {
        const dx = x2 - x1;
        const dy = y2 - y1;
        const dist = Math.hypot(dx, dy);
        if (dist < 1) return { x: x2, y: y2, snapped: null };
        const angle = Math.atan2(dy, dx);
        const snappedAngle = Math.round(angle / (Math.PI / 4)) * (Math.PI / 4);
        return {
            x: x1 + Math.cos(snappedAngle) * dist,
            y: y1 + Math.sin(snappedAngle) * dist,
            snapped: 'angle45'
        };
    }

    // 弱めのマグネット（水平・垂直への吸着）
    function applyMagnet(x1, y1, x2, y2, allowDiagonal = false) {
        if (!isMagnetEnabled) return { x: x2, y: y2, snapped: null };
        const dx = x2 - x1;
        const dy = y2 - y1;
        const screenDx = Math.abs(dx) * viewScale;
        const screenDy = Math.abs(dy) * viewScale;
        const dist = Math.hypot(dx, dy);
        const screenDist = dist * viewScale;

        // 微小移動はそのまま
        if (screenDist < 5) return { x: x2, y: y2, snapped: null };

        // 角度 (-180 ~ 180度)
        const rad = Math.atan2(dy, dx);
        const deg = rad * (180 / Math.PI);
        const absDeg = Math.abs(deg);

        // 水平マグネット: 水平からの角度差が 5度以内、または画面上のYブレが 9px 以内
        const diffHoriz = Math.min(absDeg, Math.abs(180 - absDeg));
        if (diffHoriz <= 5 || (screenDy <= 9 && screenDx > 20)) {
            return { x: x2, y: y1, snapped: 'horizontal', angle: absDeg < 90 ? 0 : 180 };
        }

        // 垂直マグネット: 垂直からの角度差が 5度以内、または画面上のXブレが 9px 以内
        const diffVert = Math.abs(90 - absDeg);
        if (diffVert <= 5 || (screenDx <= 9 && screenDy > 20)) {
            return { x: x1, y: y2, snapped: 'vertical', angle: deg >= 0 ? 90 : -90 };
        }

        // 直線ツール等で斜め45度マグネットを有効にする場合
        if (allowDiagonal) {
            const diff45 = Math.min(Math.abs(45 - absDeg), Math.abs(135 - absDeg));
            if (diff45 <= 5) {
                const signX = dx >= 0 ? 1 : -1;
                const signY = dy >= 0 ? 1 : -1;
                const avg = (Math.abs(dx) + Math.abs(dy)) / 2;
                return { x: x1 + signX * avg, y: y1 + signY * avg, snapped: 'diagonal45', angle: 45 };
            }
        }

        // 吸着なし: 自由な角度（斜め）
        return { x: x2, y: y2, snapped: null };
    }

    function getLineEndPoint(x1, y1, x2, y2, allowDiagonal, isShift) {
        if (isShift || isAngleConstrain) return snapAngle45(x1, y1, x2, y2);
        return applyMagnet(x1, y1, x2, y2, allowDiagonal);
    }

    function makeRectShape(x1, y1, x2, y2, isShift) {
        let w = x2 - x1, h = y2 - y1;
        if (isShift || isAngleConstrain) {
            const side = Math.max(Math.abs(w), Math.abs(h));
            w = (w < 0 ? -1 : 1) * side;
            h = (h < 0 ? -1 : 1) * side;
        }
        const rx = w < 0 ? x1 + w : x1;
        const ry = h < 0 ? y1 + h : y1;
        const rw = Math.abs(w);
        const rh = Math.abs(h);
        if (rw > 0 || rh > 0) {
            if (rw > 0 && rh > 0) {
                return { type: 'rect', x: rx, y: ry, w: rw, h: rh, color: currentColor, size: penSize(), fill: false };
            } else {
                return { type: 'line', x1: x1, y1: y1, x2: x2, y2: y2, color: currentColor, size: penSize() };
            }
        }
        return null;
    }

    // 丸(楕円): ドラッグ範囲を外接矩形とする。Shift または 45°/正 で正円
    function makeCircleShape(x1, y1, x2, y2, isShift) {
        let w = x2 - x1, h = y2 - y1;
        if (isShift || isAngleConstrain) {
            const side = Math.max(Math.abs(w), Math.abs(h));
            w = (w < 0 ? -1 : 1) * side; h = (h < 0 ? -1 : 1) * side;
        }
        const aw = Math.abs(w), ah = Math.abs(h);
        if (aw < 2 || ah < 2) return null;
        return { type: 'circle', x: w < 0 ? x1 + w : x1, y: h < 0 ? y1 + h : y1, w: aw, h: ah,
                 color: currentColor, size: penSize(), fill: false };
    }

    // 四角形または直線（水平線/垂直線）を自動判別してシェイプを生成
    // ※斜めドラッグ時は前と同じように左上から右下への四角形を描画
    function getRectOrLineShape(px, py, isAlt, isShift) {
        // マグネット吸着前の生のドラッグ量を先に計算
        const rawDx = Math.abs(px - startX) * viewScale;
        const rawDy = Math.abs(py - startY) * viewScale;
        const rawDist = Math.hypot(px - startX, py - startY) * viewScale;

        if (rawDist < 4) return null;

        // Altキーまたは直線固定モードなら直線（マグネット吸着 / 45°制限を使う）
        if (isAlt || rectSubMode === 'line') {
            const mag = getLineEndPoint(startX, startY, px, py, false, isShift);
            return { type: 'line', x1: startX, y1: startY, x2: mag.x, y2: mag.y, color: currentColor, size: penSize() };
        }

        // 四角固定モードなら四角形（吸着なし）
        if (rectSubMode === 'rect') {
            return makeRectShape(startX, startY, px, py, isShift);
        }

        // --- スマート自動判別 (rectSubMode === 'auto') ---

        // 両方向とも画面上で 6px 以上ドラッグされた場合は、
        // マグネット吸着を無視して四角形として扱う（細長い四角が直線に変換されるのを防ぐ）
        const RECT_LOCK_THRESHOLD = 6;
        if (rawDx >= RECT_LOCK_THRESHOLD && rawDy >= RECT_LOCK_THRESHOLD) {
            return makeRectShape(startX, startY, px, py, isShift);
        }

        // 吸着ON時のみ、片方の軸がごく小さい（6px未満）場合に真横・真縦の直線へ吸着する
        if (isMagnetEnabled) {
            // 1. 横に引いていて縦のブレがごく小さい場合 → 水平線（直線）
            if (rawDy < RECT_LOCK_THRESHOLD && rawDx > 18) {
                return { type: 'line', x1: startX, y1: startY, x2: px, y2: startY, color: currentColor, size: penSize() };
            }

            // 2. 縦に引いていて横のブレがごく小さい場合 → 垂直線（直線）
            if (rawDx < RECT_LOCK_THRESHOLD && rawDy > 18) {
                return { type: 'line', x1: startX, y1: startY, x2: startX, y2: py, color: currentColor, size: penSize() };
            }
        }

        // 3. それ以外（斜めにドラッグした場合など） → 四角形（ボックス）を描画
        return makeRectShape(startX, startY, px, py, isShift);
    }

    function draw(e) {
        // マウスによるパンニング (e.button または MouseEvent 判定)
        if (isPanning && e instanceof MouseEvent) {
            const dx = e.clientX - lastMouseX;
            const dy = e.clientY - lastMouseY;
            viewX += dx; viewY += dy;
            lastMouseX = e.clientX; lastMouseY = e.clientY;
            applyTransform();
            return;
        }

        const pos = getPos(e);
        if (currentTool === 'move') {
            if (isDragging && selectedShape) {
                const dx = pos.x - dragStartX;
                const dy = pos.y - dragStartY;
                if (dx !== 0 || dy !== 0) {
                    dragStartX = pos.x; dragStartY = pos.y;
                    moveShape(selectedShape, dx, dy);
                    hasMovedShape = true;
                    // selectedShape はキャッシュに含まれないため、キャッシュは有効のまま
                    if (!rafPending) {
                        rafPending = true;
                        requestAnimationFrame(() => { composite(); rafPending = false; });
                    }
                }
            } else if (!isDragging) {
                if (e.target === canvas) canvas.style.cursor = hitTest(pos.x, pos.y) ? 'move' : 'default';
            }
            return;
        }
        if (currentTool === 'fill') {
            if (e.target === canvas) canvas.style.cursor = findShapeToFill(pos.x, pos.y) ? 'pointer' : 'crosshair';
            return;
        }
        if (!isDrawing) return;
        lastPos = pos;
        lastKeyModifiers = { alt: !!e.altKey, shift: !!e.shiftKey };

        // ペンシルのポイントは同期的に追加（全 mousemove イベントを捕捉）
        if (currentTool === 'pencil') {
            currentPath.push(pos);
        }

        // プレビュー描画は rAF でスロットル
        if (currentTool === 'pencil') {
            schedulePreview({ type:'pencil', points:currentPath, color:currentColor, size: penSize() });
        } else if (currentTool === 'line') {
            const mag = getLineEndPoint(startX, startY, pos.x, pos.y, true, e.shiftKey);
            schedulePreview({ type:'line', x1:startX, y1:startY, x2:mag.x, y2:mag.y, color:currentColor, size: penSize() });
        } else if (currentTool === 'rect') {
            const shape = getRectOrLineShape(pos.x, pos.y, e.altKey, e.shiftKey);
            if (shape) schedulePreview(shape);
        } else if (currentTool === 'circle') {
            const shape = makeCircleShape(startX, startY, pos.x, pos.y, e.shiftKey);
            if (shape) schedulePreview(shape);
        }
    }

    function stopDraw() {
        if (isPanning) {
            isPanning = false;
            canvas.style.cursor = (currentTool === 'move') ? 'default' : 'crosshair';
            return;
        }
        if (currentTool === 'move') {
            if (isDragging && selectedShape && hasMovedShape) {
                shapesCacheValid = false;
                saveUndoState();
            }
            isDragging = false;
            hasMovedShape = false;
            canvas.style.cursor = selectedShape ? 'move' : 'default';
            return;
        }
        if (!isDrawing) return;
        isDrawing = false;
        if (currentTool === 'pencil') {
            // タップだけの時は点を打つ
            if (currentPath.length === 1) currentPath.push({ x: currentPath[0].x + 0.01, y: currentPath[0].y });
            if (currentPath.length >= 2) {
                shapes.push({ type:'pencil', points:[...currentPath], color:currentColor, size: penSize() });
                shapesCacheValid = false;
                composite(); saveUndoState();
            } else {
                composite();
            }
            currentPath = [];
        } else if (currentTool === 'line') {
            const mag = getLineEndPoint(startX, startY, lastPos.x, lastPos.y, true, lastKeyModifiers.shift);
            if (mag.x !== startX || mag.y !== startY) {
                shapes.push({ type:'line', x1:startX, y1:startY, x2:mag.x, y2:mag.y, color:currentColor, size: penSize() });
                shapesCacheValid = false;
                composite(); saveUndoState();
            } else {
                composite();
            }
        } else if (currentTool === 'rect') {
            const shape = getRectOrLineShape(lastPos.x, lastPos.y, lastKeyModifiers.alt, lastKeyModifiers.shift);
            if (shape) {
                shapes.push(shape);
                shapesCacheValid = false;
                composite(); saveUndoState();
            } else {
                composite();
            }
        } else if (currentTool === 'circle') {
            const shape = makeCircleShape(startX, startY, lastPos.x, lastPos.y, lastKeyModifiers.shift);
            if (shape) {
                shapes.push(shape);
                shapesCacheValid = false;
                composite(); saveUndoState();
            } else {
                composite();
            }
        }
    }

    // === Image / Save / Clear ===
    // 複数画像: pages[i] = { file, state }  state は離脱時に保存(描画内容など。画素データは持たない)
    let pages = [], pageIdx = -1, pageLoadSeq = 0;
    function stashCurrentPage() {
        if (activeTextCommit) activeTextCommit();
        const pg = pages[pageIdx]; if (!pg || !backgroundImage) return;
        pg.state = {
            img: backgroundImage, w: canvas.width, h: canvas.height, bgOpacity,
            sizeUnit, shapes, undoStack, redoStack, edited: editedSinceSave
        };
    }
    function updatePagerUI() {
        const pager = document.getElementById('image-pager');
        if (!pager) return;
        pager.classList.toggle('hidden', pages.length < 2);
        const lbl = document.getElementById('pager-label');
        if (lbl) lbl.textContent = `${pageIdx + 1}/${pages.length}`;
        const prevBtn = document.getElementById('btn-page-prev');
        const nextBtn = document.getElementById('btn-page-next');
        if (prevBtn) prevBtn.disabled = pageIdx <= 0;
        if (nextBtn) nextBtn.disabled = pageIdx >= pages.length - 1;
        const el = document.getElementById('upload-filename');
        const f = pages[pageIdx] && pages[pageIdx].file;
        if (el && f) { el.textContent = f.name; el.title = f.name; }
    }
    function showPage(i) {
        if (i < 0 || i >= pages.length) return;
        if (activeTextCommit) activeTextCommit();
        if (i !== pageIdx) stashCurrentPage();
        pageIdx = i;
        const pg = pages[i];
        updatePagerUI();
        showPageMessage('');
        if (pg.state) {
            pageLoadSeq++;
            const st = pg.state;
            backgroundImage = st.img; bgOpacity = st.bgOpacity; updateOpacityUI();
            canvas.width = baseCanvas.width = shapesCache.width = st.w;
            canvas.height = baseCanvas.height = shapesCache.height = st.h;
            baseCtx.drawImage(st.img, 0, 0, st.w, st.h);
            sizeUnit = st.sizeUnit;
            pageReady = true;
            shapes = st.shapes; undoStack = st.undoStack; redoStack = st.redoStack; editedSinceSave = !!st.edited; selectedShape = null; currentPath = [];
            fitToScreen();
            shapesCacheValid = false;
            updateUndoBtn();
            composite();
            dropZone.classList.add('hidden');
            return;
        }
        const seq = ++pageLoadSeq;
        // 読み込みが終わるまで編集不可にし、前のページのデータと切り離す
        pageReady = false;
        backgroundImage = null;
        shapes = []; selectedShape = null; currentPath = [];
        undoStack = []; redoStack = []; editedSinceSave = false;
        isDrawing = false; isDragging = false;
        shapesCacheValid = false;
        toggleOpacityPopup(false);
        updateOpacityUI();
        updateUndoBtn();

        if (!pg.url) pg.url = URL.createObjectURL(pg.file);
        const img = new Image();
        img.onload = () => {
            if (seq !== pageLoadSeq) return;
            if (!img.width || !img.height) { img.onerror(); return; }
            const MAX = 3000;
            const ratio = Math.min(1, MAX / Math.max(img.width, img.height));
            const w = Math.max(1, Math.round(img.width * ratio));
            const h = Math.max(1, Math.round(img.height * ratio));
            backgroundImage = img;
            pageReady = true;
            bgOpacity = 1.0;
            updateOpacityUI();
            canvas.width = baseCanvas.width = shapesCache.width = w;
            canvas.height = baseCanvas.height = shapesCache.height = h;
            baseCtx.drawImage(img, 0, 0, w, h);
            // ビューを画面サイズに合わせてリセット＆自動フィット
            fitToScreen();
            sizeUnit = Math.max(1, 0.35 / viewScale);
            saveUndoState();
            editedSinceSave = false; // 読み込み直後は未編集
            composite();
            dropZone.classList.add('hidden');
            if (ratio < 1) showStatus(`${img.width}×${img.height} → ${w}×${h} に縮小して開きました`, 5000);
        };
        img.onerror = () => {
            if (seq !== pageLoadSeq) return;
            bgOpacity = 1.0;
            baseCtx.clearRect(0, 0, baseCanvas.width, baseCanvas.height);
            composite();
            dropZone.classList.add('hidden');
            showPageMessage(`読み込めない画像です: ${pg.file.name}`);
        };
        img.src = pg.url;
    }

    // 画像を開かずに白紙から描き始める
    function startBlank() {
        dropZone.classList.add('hidden');
        // 白紙に白では見えないので黒に切り替える
        if (currentColor === '#ffffff') document.querySelector('.color-btn[data-color="#1e1e1e"]').click();
    }

    // 未保存の編集があるか（全ページ + 入力途中のテキスト）
    function hasUnsavedEdits() {
        const input = document.getElementById('temp-text-input');
        if (input && input.value) return true;
        if (editedSinceSave && shapes.length > 0) return true;
        return pages.some((pg, i) => i !== pageIdx && pg.state && pg.state.edited && pg.state.shapes.length > 0);
    }
    // ページを閉じる・再読み込みする前に警告
    window.addEventListener('beforeunload', e => {
        if (!hasUnsavedEdits()) return;
        e.preventDefault();
        e.returnValue = '';
    });
    // files: FileList/配列。画像のみ抽出し、名前順で読み込む(複数・フォルダ対応)
    function handleImages(files) {
        const list = Array.from(files || []).filter(f => f.type.startsWith('image/') ||
            /\.(png|jpe?g|gif|webp|bmp|heic|heif)$/i.test(f.name));
        if (!list.length) return;
        if (hasUnsavedEdits() && !confirm('保存していない編集があります。破棄して新しい画像を開きますか？')) return;
        list.sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }));
        if (activeTextCommit) activeTextCommit();
        pages.forEach(pg => { if (pg.url) URL.revokeObjectURL(pg.url); });
        pages = list.map(file => ({ file, state: null }));
        pageIdx = -1;
        showPage(0);
    }
    function saveImage() {
        if (!pageReady) { showStatus('保存できる画像がありません', 2500); return; }
        if (activeTextCommit) activeTextCommit();
        const prevSelected = selectedShape;
        if (prevSelected) {
            selectedShape = null;
            shapesCacheValid = false;
        }
        composite();
        const dataUrl = canvas.toDataURL();
        if (prevSelected) {
            selectedShape = prevSelected;
            shapesCacheValid = false;
            composite();
        }
        const a = document.createElement('a');
        a.download = `paint-edit-${Date.now()}.png`;
        a.href = dataUrl; a.click();
        editedSinceSave = false;
    }

    function clearCanvas() {
        if (!pageReady) return;
        if (!confirm('キャンバスをクリアしますか？')) return;
        if (activeTextCommit) activeTextCommit();
        shapes = []; selectedShape = null; currentPath = [];
        shapesCacheValid = false;
        composite(); saveUndoState();
    }

    function updateToolStatusUI() {
        const lbl = { pencil: 'Pencil', line: 'Line (Magnet)', rect: 'Rect / Line', circle: 'Circle', fill: 'Fill', text: 'Text', move: 'Move' };
        let statusText = `Mode: ${lbl[currentTool] || currentTool}`;
        const rectBtn = document.getElementById('btn-rect');
        const lineBtn = document.getElementById('btn-line');

        if (lineBtn) lineBtn.title = '直線 (弱めマグネット: 水平/垂直/45°)';

        if (currentTool === 'rect') {
            if (rectSubMode === 'auto') {
                statusText = 'Mode: □ / ／ (Auto Magnet)';
                if (rectBtn) rectBtn.title = '四角 / 線 (自動マグネット - 再タップで直線固定)';
            } else if (rectSubMode === 'line') {
                statusText = 'Mode: Line (Magnet)';
                if (rectBtn) rectBtn.title = '直線 (マグネット固定 - 再タップで四角固定)';
            } else if (rectSubMode === 'rect') {
                statusText = 'Mode: Rectangle';
                if (rectBtn) rectBtn.title = '四角形 (固定 - 再タップで自動判別)';
            }
        }

        const el = document.getElementById('tool-status');
        if (el) el.innerText = statusText;
    }

    // === Event Listeners ===
    toolBtns.forEach(btn => {
        btn.addEventListener('click', () => {
            if (activeTextCommit) activeTextCommit();
            const map = {'btn-pencil':'pencil','btn-line':'line','btn-rect':'rect','btn-circle':'circle','btn-fill':'fill','btn-text':'text','btn-move':'move'};
            const clickedTool = map[btn.id] || 'pencil';

            if (clickedTool === 'rect' && currentTool === 'rect') {
                // すでにrect選択中に再タップでサブモード切替 (auto -> line -> rect -> auto)
                if (rectSubMode === 'auto') rectSubMode = 'line';
                else if (rectSubMode === 'line') rectSubMode = 'rect';
                else rectSubMode = 'auto';
            } else {
                toolBtns.forEach(b => b.classList.remove('active'));
                btn.classList.add('active');
                currentTool = clickedTool;
                if (currentTool === 'rect') rectSubMode = 'auto';
            }

            updateToolStatusUI();

            if (currentTool === 'move') {
                if (selectedShape) shapesCacheValid = false;
                selectedShape = null; composite();
                canvas.style.cursor = 'default';
                canvas.style.touchAction = 'none'; // 移動ツールも pan は不要
            } else {
                if (selectedShape) {
                    selectedShape = null;
                    shapesCacheValid = false;
                    composite();
                }
                canvas.style.touchAction = 'none';
                canvas.style.cursor = 'crosshair';
            }
        });
    });

    function updateColorLinkedUI() {
        const isDark = currentColor.toLowerCase() === '#1e1e1e' || currentColor.toLowerCase() === '#000000';
        if (textSizeIcon) {
            textSizeIcon.style.color = currentColor;
            // 黒などの暗色選択時も背景に埋もれないよう薄い輪郭を付ける
            textSizeIcon.style.filter = isDark ? 'drop-shadow(0 0 1.5px rgba(255, 255, 255, 0.9))' : 'none';
        }
        if (brushPreviewDot) {
            brushPreviewDot.style.backgroundColor = currentColor;
            brushPreviewDot.style.boxShadow = isDark ? '0 0 0 1px rgba(255, 255, 255, 0.55)' : 'none';
        }
    }

    colorBtns.forEach(btn => {
        btn.addEventListener('click', () => {
            colorBtns.forEach(b => b.classList.remove('active'));
            btn.classList.add('active');
            currentColor = btn.dataset.color;
            updateColorLinkedUI();
        });
    });
    updateColorLinkedUI();

    function updateBrushUI() {
        brushSizeVal.innerText = `${currentSize}px`;
        if (brushPreviewDot) {
            const dotSize = Math.max(4, Math.min(18, 3 + currentSize * 0.55));
            brushPreviewDot.style.width = `${dotSize}px`;
            brushPreviewDot.style.height = `${dotSize}px`;
        }
    }

    brushSizeInput.addEventListener('input', e => {
        currentSize = parseInt(e.target.value);
        updateBrushUI();
    });
    updateBrushUI();

    function updateTextSizeUI() {
        if (textSizeVal) textSizeVal.textContent = `${currentTextSize}px`;
    }
    function setTextSize(newSize) {
        currentTextSize = Math.max(8, Math.min(120, newSize));
        store.set('paint-text-size', String(currentTextSize));
        updateTextSizeUI();
        if (activeTextUpdateSize) activeTextUpdateSize(currentTextSize);
    }
    updateTextSizeUI();

    if (btnAngleSnap) {
        btnAngleSnap.classList.toggle('active', isAngleConstrain);
        btnAngleSnap.addEventListener('click', () => {
            isAngleConstrain = !isAngleConstrain;
            btnAngleSnap.classList.toggle('active', isAngleConstrain);
        });
    }
    if (btnMagnet) {
        btnMagnet.classList.toggle('active', isMagnetEnabled);
        btnMagnet.addEventListener('click', () => {
            isMagnetEnabled = !isMagnetEnabled;
            store.set('paint-magnet', isMagnetEnabled ? '1' : '0');
            btnMagnet.classList.toggle('active', isMagnetEnabled);
        });
    }

    // 画像の拡大縮小ボタン (表示エリア中央を基準)
    function stepZoom(factor) {
        const area = document.querySelector('.canvas-area');
        const r = area ? area.getBoundingClientRect() : null;
        if (r) setZoom(viewScale * factor, r.left + r.width / 2, r.top + r.height / 2);
        else setZoom(viewScale * factor);
    }
    document.getElementById('btn-zoom-dec').addEventListener('click', () => stepZoom(1 / 1.1));
    document.getElementById('btn-zoom-inc').addEventListener('click', () => stepZoom(1.1));
    document.getElementById('btn-brush-dec').addEventListener('click', () => {
        brushSizeInput.value = Math.max(1, parseInt(brushSizeInput.value) - 1);
        brushSizeInput.dispatchEvent(new Event('input'));
    });
    document.getElementById('btn-brush-inc').addEventListener('click', () => {
        brushSizeInput.value = Math.min(50, parseInt(brushSizeInput.value) + 1);
        brushSizeInput.dispatchEvent(new Event('input'));
    });
    const btnTextDec = document.getElementById('btn-text-dec');
    const btnTextInc = document.getElementById('btn-text-inc');
    if (btnTextDec) btnTextDec.addEventListener('click', () => setTextSize(currentTextSize - 2));
    if (btnTextInc) btnTextInc.addEventListener('click', () => setTextSize(currentTextSize + 2));

    btnUpload.addEventListener('click', () => imageInput.click());
    imageInput.addEventListener('change', e => {
        handleImages(e.target.files);
        // 同じファイルを再選択できるようにリセット
        e.target.value = '';
    });
    const folderInput = document.getElementById('folder-upload');
    const btnFolder = document.getElementById('btn-folder');
    if (btnFolder && folderInput) {
        btnFolder.addEventListener('click', () => folderInput.click());
        folderInput.addEventListener('change', e => { handleImages(e.target.files); e.target.value = ''; });
    }
    const btnPrev = document.getElementById('btn-page-prev'), btnNext = document.getElementById('btn-page-next');
    if (btnPrev) btnPrev.addEventListener('click', () => showPage(pageIdx - 1));
    if (btnNext) btnNext.addEventListener('click', () => showPage(pageIdx + 1));
    // === 透過ボタン & ポップアップのイベント ===
    if (btnOpacity) {
        let opacityDownX = 0, opacityDownY = 0;
        const cancelLongPress = () => {
            if (longPressTimer) {
                clearTimeout(longPressTimer);
                longPressTimer = null;
            }
        };

        // ポインターイベントで長押し検知（Android・スマホ・PC対応）
        btnOpacity.addEventListener('pointerdown', e => {
            if (btnOpacity.disabled) return;
            opacityDownX = e.clientX;
            opacityDownY = e.clientY;
            isLongPressTriggered = false;
            longPressTimer = setTimeout(() => {
                isLongPressTriggered = true;
                toggleOpacityPopup(true);
                if (navigator.vibrate) {
                    try { navigator.vibrate(30); } catch (_) {}
                }
            }, 450);
        });

        btnOpacity.addEventListener('pointermove', e => {
            if (longPressTimer && Math.hypot(e.clientX - opacityDownX, e.clientY - opacityDownY) > 8) {
                cancelLongPress();
            }
        });
        btnOpacity.addEventListener('pointerup', cancelLongPress);
        btnOpacity.addEventListener('pointerleave', cancelLongPress);
        btnOpacity.addEventListener('pointercancel', cancelLongPress);

        // クリック（長押しでなければサイクル切替: 10%刻みで 100% -> 90% -> ... -> 0% -> 100%）
        btnOpacity.addEventListener('click', e => {
            if (btnOpacity.disabled) return;
            if (isLongPressTriggered) {
                isLongPressTriggered = false;
                return;
            }
            cycleBackgroundOpacity();
            if (navigator.vibrate) {
                try { navigator.vibrate(15); } catch (_) {}
            }
        });

        // 右クリックでポップアップ表示 (PC用)
        btnOpacity.addEventListener('contextmenu', e => {
            if (!btnOpacity.disabled) {
                e.preventDefault();
                toggleOpacityPopup(true);
            }
        });
    }

    if (opacityRange) {
        opacityRange.addEventListener('input', e => {
            const val = parseInt(e.target.value, 10) / 100;
            setBackgroundOpacity(val);
        });
    }
    if (btnCloseOpacity) {
        btnCloseOpacity.addEventListener('click', () => toggleOpacityPopup(false));
    }
    presetBtns.forEach(btn => {
        btn.addEventListener('click', () => {
            const val = parseFloat(btn.dataset.val);
            setBackgroundOpacity(val);
            if (navigator.vibrate) {
                try { navigator.vibrate(15); } catch (_) {}
            }
        });
    });

    // 外側タップでポップアップを閉じる（Androidスマホ対応）
    document.addEventListener('pointerdown', e => {
        if (opacityPopup && !opacityPopup.classList.contains('hidden')) {
            if (!opacityPopup.contains(e.target) && !btnOpacity.contains(e.target)) {
                toggleOpacityPopup(false);
            }
        }
    });

    btnSave.addEventListener('click', saveImage);
    btnClear.addEventListener('click', clearCanvas);
    if (btnUndo) btnUndo.addEventListener('click', undo);
    if (btnRedo) btnRedo.addEventListener('click', redo);
    if (btnDeleteShape) btnDeleteShape.addEventListener('click', deleteSelected);
    if (btnGrid) btnGrid.addEventListener('click', () => setGridVisible(!showGrid));
    setGridVisible(showGrid);

    document.addEventListener('keydown', e => {
        // テキスト入力中はショートカットを無視
        const tag = (e.target && e.target.tagName) || '';
        if (tag === 'INPUT' || tag === 'TEXTAREA' || (e.target && e.target.isContentEditable)) return;

        // G キーでグリッド切替
        if (!e.ctrlKey && !e.metaKey && !e.altKey && (e.key === 'g' || e.key === 'G')) {
            e.preventDefault();
            setGridVisible(!showGrid);
        }
        if ((e.ctrlKey || e.metaKey) && !e.shiftKey && (e.key === 'z' || e.key === 'Z')) {
            e.preventDefault();
            undo();
        }
        // Ctrl+Y / Ctrl+Shift+Z でやり直し
        if ((e.ctrlKey || e.metaKey) && (e.key === 'y' || e.key === 'Y' || (e.shiftKey && (e.key === 'z' || e.key === 'Z')))) {
            e.preventDefault();
            redo();
        }
        if ((e.key === 'Delete' || e.key === 'Backspace') && selectedShape && currentTool === 'move') {
            e.preventDefault();
            deleteSelected();
        }
    });

    // Drag & Drop
    window.addEventListener('dragover', e => { e.preventDefault(); });
    window.addEventListener('drop', e => { 
        e.preventDefault(); 
        if (e.dataTransfer.files && e.dataTransfer.files.length > 0) {
            handleImages(e.dataTransfer.files); 
        }
    });
    dropZone.addEventListener('click', (e) => { 
        e.stopPropagation();
        imageInput.click(); 
    });

    const btnBlank = document.getElementById('btn-blank');
    if (btnBlank) btnBlank.addEventListener('click', e => { e.stopPropagation(); startBlank(); });

    // Mouse
    canvas.addEventListener('mousedown', startDraw);
    window.addEventListener('mousemove', draw);
    window.addEventListener('mouseup', stopDraw);
    canvas.addEventListener('contextmenu', e => e.preventDefault());

    // キャンバス外側のエリアでも右クリックまたはホイールクリックで画像全体をドラッグ移動可能に
    const canvasArea = document.querySelector('.canvas-area');
    if (canvasArea) {
        canvasArea.addEventListener('mousedown', e => {
            if (e.target !== canvas && (e.button === 2 || e.button === 1)) {
                isPanning = true;
                lastMouseX = e.clientX;
                lastMouseY = e.clientY;
                canvas.style.cursor = 'move';
            }
        });
        canvasArea.addEventListener('contextmenu', e => e.preventDefault());
    }

    // --- Momentum Panning ---
    function stopMomentum() { if (momentumID) { cancelAnimationFrame(momentumID); momentumID = null; } }
    function startMomentum() {
        if (Math.abs(velX) < 0.1 && Math.abs(velY) < 0.1) {
            velX = 0; velY = 0; return;
        }
        viewX += velX;
        viewY += velY;
        applyTransform();
        velX *= 0.97; velY *= 0.97; // 摩擦を少し減らしてより滑らかな慣性に
        momentumID = requestAnimationFrame(startMomentum);
    }

    function updateVelocity(dx, dy, dt) {
        if (dt <= 0) return;
        const currentVelX = (dx / dt) * 16.6;
        const currentVelY = (dy / dt) * 16.6;
        if (Math.abs(velX) < 0.1 && Math.abs(velY) < 0.1) {
            velX = currentVelX; velY = currentVelY;
        } else {
            // ローパスフィルタで速度変化を滑らかにする
            velX = velX * 0.7 + currentVelX * 0.3;
            velY = velY * 0.7 + currentVelY * 0.3;
        }
    }

    // --- Touch（1本指=描画/移動/余白パン、2本指=ピンチズーム＆パン） ---
    function onTouchStart(e) {
        if (e.target && e.target.id === 'temp-text-input') return;
        if (e.target.closest && e.target.closest('.delete-shape-btn')) return;
        if (dropZone && !dropZone.classList.contains('hidden') && dropZone.contains(e.target)) return;

        stopMomentum();
        if (e.touches.length === 1) {
            const t = e.touches[0];
            lastTouchX = t.clientX; lastTouchY = t.clientY;
            lastTouchTime = Date.now();
            velX = 0; velY = 0;

            // タッチ位置がキャンバス枠内かどうかを判定
            const rect = canvas.getBoundingClientRect();
            const isInsideCanvas = (
                t.clientX >= rect.left && t.clientX <= rect.right &&
                t.clientY >= rect.top && t.clientY <= rect.bottom
            );

            if (currentTool === 'move') {
                e.preventDefault();
                const pos = getPos(e);
                const hit = isInsideCanvas ? hitTest(pos.x, pos.y) : null;
                if (hit) {
                    const prevSelected = selectedShape;
                    selectedShape = hit; isDragging = true; hasMovedShape = false;
                    dragOrigin = {...hit};
                    dragStartX = pos.x; dragStartY = pos.y;
                    canvas.style.cursor = 'grabbing';
                    if (prevSelected !== selectedShape) shapesCacheValid = false;
                    composite();
                } else {
                    // 背景や余白タッチならパンモードへ
                    const prevSelected = selectedShape;
                    selectedShape = null; isDragging = false; hasMovedShape = false;
                    isPanning = true;
                    if (prevSelected !== null) shapesCacheValid = false;
                    composite();
                }
                return;
            }

            // 描画ツールの場合:
            // キャンバス内（かつドロップゾーン非表示）なら描画開始、余白（キャンバス外）ならパンを開始
            if (isInsideCanvas && pageReady && (!dropZone || dropZone.classList.contains('hidden'))) {
                e.preventDefault();
                if (currentTool === 'fill' || currentTool === 'text') {
                    // 2本指ズームの1本目かもしれないので、指を離すまで実行しない
                    pendingTap = { x: t.clientX, y: t.clientY };
                } else {
                    startDraw(e);
                }
            } else {
                // 余白を触った場合は描画せずパン
                e.preventDefault();
                isPanning = true;
                isDrawing = false;
            }
        } else if (e.touches.length >= 2) {
            e.preventDefault();
            lastPinchDistance = getDist(e.touches);
            lastPinchCenter   = getCenter(e.touches);
            if (isDrawing) {
                // 2本指以上で触れた場合、意図しない描画のあとを残さずキャンセルする
                isDrawing = false;
                currentPath = [];
                composite(); // 未確定のプレビュー線を消去
            }
            pendingTap = null;
            if (isDragging && hasMovedShape && selectedShape && dragOrigin) {
                // 移動中に2本指操作になったら、移動前の位置に戻す
                Object.assign(selectedShape, dragOrigin);
                composite();
            }
            isPanning = false; isDragging = false; hasMovedShape = false;
        }
    }

    function onTouchMove(e) {
        const inSidebar = e.target && e.target.closest && e.target.closest('.sidebar');
        const isCanvasActive = isDrawing || isPanning || isDragging || (e.touches.length >= 2 && lastPinchDistance !== null);

        // ツールバー（.sidebar）内での1本指タッチ移動（横スクロールやスライダー操作）はブラウザ標準動作を妨げない
        if (inSidebar && !isCanvasActive && e.touches.length === 1) {
            return;
        }

        // キャンバス操作中や2本指ピンチ時はブラウザデフォルトのスクロール・ピンチズーム・pull-to-refreshをブロック
        if (e.cancelable) e.preventDefault();
        if (pendingTap && e.touches.length === 1 &&
            Math.hypot(e.touches[0].clientX - pendingTap.x, e.touches[0].clientY - pendingTap.y) > 12) pendingTap = null;
        if (!isCanvasActive) return;

        if (e.touches.length === 1) {
            const t = e.touches[0];
            const now = Date.now();
            const dt = now - lastTouchTime;
            const dx = t.clientX - lastTouchX;
            const dy = t.clientY - lastTouchY;

            if (isPanning) {
                // 指と等倍(1.0)でダイレクトに動かす
                viewX += dx;
                viewY += dy;
                applyTransform();
                updateVelocity(dx, dy, dt);
                lastTouchX = t.clientX; lastTouchY = t.clientY;
                lastTouchTime = now;
                return;
            }

            if (currentTool === 'move') {
                if (isDragging && selectedShape) {
                    draw(e); // シェイプ移動
                }
                lastTouchX = t.clientX; lastTouchY = t.clientY;
                lastTouchTime = now;
                return;
            }

            // ペンシルツール: タッチ間を補間して滑らかにする
            if (currentTool === 'pencil' && isDrawing) {
                const pos = clientToCanvas(t.clientX, t.clientY);
                if (currentPath.length > 0) {
                    const prev = currentPath[currentPath.length - 1];
                    const segDist = Math.hypot(pos.x - prev.x, pos.y - prev.y);
                    const INTERPOLATION_THRESHOLD = 8;
                    if (segDist > INTERPOLATION_THRESHOLD) {
                        const steps = Math.ceil(segDist / INTERPOLATION_THRESHOLD);
                        for (let si = 1; si < steps; si++) {
                            const frac = si / steps;
                            currentPath.push({
                                x: prev.x + (pos.x - prev.x) * frac,
                                y: prev.y + (pos.y - prev.y) * frac
                            });
                        }
                    }
                }
                currentPath.push(pos);
                lastPos = pos;
                schedulePreview({ type:'pencil', points:currentPath, color:currentColor, size: penSize() });
            } else if (isDrawing) {
                draw(e);
            }
            lastTouchX = t.clientX; lastTouchY = t.clientY;
        } else if (e.touches.length === 2 && lastPinchDistance !== null && lastPinchCenter !== null) {
            const d = getDist(e.touches), c = getCenter(e.touches);
            const deltaX = c.x - lastPinchCenter.x;
            const deltaY = c.y - lastPinchCenter.y;
            
            // 指の距離比から新しいスケールを計算（ブレなくスムーズに吸い付く）
            const scaleFactor = d / lastPinchDistance;
            const oldS = viewScale;
            const newScale = Math.max(MIN_ZOOM, Math.min(MAX_ZOOM, oldS * scaleFactor));
            
            // ズーム中心(c.x, c.y)を固定したままスケール変化と中心移動を同時に適用
            const container = document.getElementById('canvas-container');
            if (container && oldS > 0) {
                const rect = container.getBoundingClientRect();
                viewX += deltaX + (c.x - rect.left) * (1 - newScale / oldS);
                viewY += deltaY + (c.y - rect.top)  * (1 - newScale / oldS);
                viewScale = currentZoom = newScale;
                applyTransform();
            }

            lastPinchCenter = c;
            lastPinchDistance = d;
        }
    }

    function onTouchEnd(e) {
        if (isPanning) {
            isPanning = false;
            // 指を止めてから離した場合は慣性をリセット
            if (Date.now() - lastTouchTime > 50) {
                velX = 0; velY = 0;
            }
            startMomentum();
        }
        if (e.touches.length < 2) { 
            lastPinchDistance = null; 
            lastPinchCenter = null; 
        }
        if (e.touches.length === 0) { 
            isPanning = false; 
            stopDraw(); 
            const tap = pendingTap;
            pendingTap = null;
            if (tap && e.type === 'touchend' && pageReady) {
                const pos = clientToCanvas(tap.x, tap.y);
                if (currentTool === 'fill') fillShapeAt(pos.x, pos.y);
                else if (currentTool === 'text') addTextInput(pos.x, pos.y);
            }
        }
    }

    // キャンバスおよび余白エリア全体でタッチイベントを受け付ける
    const touchTarget = canvasArea || canvas;
    touchTarget.addEventListener('touchstart', onTouchStart, { passive: false });
    window.addEventListener('touchmove', onTouchMove, { passive: false });
    window.addEventListener('touchend', onTouchEnd, { passive: false });
    window.addEventListener('touchcancel', onTouchEnd, { passive: false });

    // Wheel Zoom & Pan (2-finger touchpad support on PC)
    document.querySelector('.canvas-area').addEventListener('wheel', e => {
        e.preventDefault();
        if (e.ctrlKey) {
            // ピンチズーム or Ctrl+Wheel: deltaYをピクセル換算して滑らかに
            // deltaMode: 0=px, 1=line, 2=page
            const delta = e.deltaMode === 1 ? e.deltaY * 20
                        : e.deltaMode === 2 ? e.deltaY * 300
                        : e.deltaY;
            // タッチパッドは小さい値が連続して来るので線形スケールで感度調整
            const factor = Math.exp(-delta * 0.003);
            setZoom(viewScale * factor, e.clientX, e.clientY);
        } else {
            // 2本指スワイプ (パン)
            const mult = e.deltaMode === 1 ? 20 : e.deltaMode === 2 ? 300 : 1;
            viewX -= e.deltaX * mult;
            viewY -= e.deltaY * mult;
            applyTransform();
        }
    }, { passive:false });

    // === ツールバー各段の横スクロール補助（スマホ見切れ時のスワイプ＆PCドラッグ・ホイール対応） ===
    document.querySelectorAll('.toolbar-row').forEach(row => {
        let isRowMouseDown = false;
        let rowStartX = 0;
        let rowScrollLeft = 0;
        let rowMoved = false;

        // タッチ操作: ネイティブ横スクロールを優先しつつ、動かない環境ではJSで補助
        let touchStartX = 0;
        let touchLastX = 0;
        let touchStartScroll = 0;
        let manualTouchScroll = false;

        row.addEventListener('touchstart', e => {
            if (e.touches.length !== 1) return;
            touchStartX = touchLastX = e.touches[0].clientX;
            touchStartScroll = row.scrollLeft;
            manualTouchScroll = false;
            rowMoved = false;
        }, { passive: true });

        row.addEventListener('touchmove', e => {
            if (e.touches.length !== 1) return;
            if (row.scrollWidth <= row.clientWidth) return;
            const curX = e.touches[0].clientX;
            const totalDx = touchStartX - curX;
            const stepDx = touchLastX - curX;
            touchLastX = curX;

            if (Math.abs(totalDx) > 6) rowMoved = true;

            // ネイティブスクロールがまだ動いておらず、指が一定以上動いた場合はJSで横スクロール
            if (manualTouchScroll || (Math.abs(totalDx) > 8 && Math.abs(row.scrollLeft - touchStartScroll) < 1)) {
                const maxScroll = row.scrollWidth - row.clientWidth;
                const canScrollRight = totalDx > 0 && row.scrollLeft < maxScroll;
                const canScrollLeft  = totalDx < 0 && row.scrollLeft > 0;
                if (manualTouchScroll || canScrollRight || canScrollLeft) {
                    manualTouchScroll = true;
                    row.scrollLeft += stepDx;
                }
            }
        }, { passive: true });

        const resetRowMovedSoon = () => {
            if (rowMoved) {
                setTimeout(() => { rowMoved = false; }, 100);
            }
        };
        row.addEventListener('touchend', resetRowMovedSoon, { passive: true });
        row.addEventListener('touchcancel', () => { rowMoved = false; }, { passive: true });

        // マウスドラッグでの横スクロール（PCで狭いウィンドウ幅で使用する場合にも対応）
        row.addEventListener('mousedown', e => {
            if (e.button !== 0) return;
            if (row.scrollWidth <= row.clientWidth) return;
            isRowMouseDown = true;
            rowMoved = false;
            rowStartX = e.clientX;
            rowScrollLeft = row.scrollLeft;
        });

        window.addEventListener('mousemove', e => {
            if (!isRowMouseDown) return;
            const dx = e.clientX - rowStartX;
            if (Math.abs(dx) > 5) {
                rowMoved = true;
                row.scrollLeft = rowScrollLeft - dx;
            }
        });

        window.addEventListener('mouseup', () => {
            if (isRowMouseDown) {
                isRowMouseDown = false;
                resetRowMovedSoon();
            }
        });

        // スクロール操作（ドラッグ）だった場合は直後のボタンclick誤発火をキャンセル
        row.addEventListener('click', e => {
            if (rowMoved) {
                e.stopPropagation();
                e.preventDefault();
                rowMoved = false;
            }
        }, true);

        // ホイールで横スクロール
        row.addEventListener('wheel', e => {
            if (row.scrollWidth <= row.clientWidth) return;
            if (Math.abs(e.deltaY) > Math.abs(e.deltaX)) {
                row.scrollLeft += e.deltaY;
                e.preventDefault();
            }
        }, { passive: false });
    });

    window.addEventListener('resize', handleAreaResize);

    // Webフォントが後から届いた時に、描画済みの文字へ反映する
    if (document.fonts && document.fonts.addEventListener) {
        document.fonts.addEventListener('loadingdone', () => {
            if (!shapes.some(s => s.type === 'text')) return;
            shapesCacheValid = false;
            composite();
        });
    }
});
