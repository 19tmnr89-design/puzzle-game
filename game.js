// ===== ジグソーパズル ゲームロジック =====

const PUZZLE_ROWS = 7;
const PUZZLE_COLS = 7;
const TOTAL_PIECES = PUZZLE_ROWS * PUZZLE_COLS;
const SNAP_THRESHOLD = 28; // px

// 用意されている画像（ファイルを増やしたらここに追加）
const AVAILABLE_IMAGES = [
  { src: 'image_girls.jpg',      name: 'おんなのこたち' },
  { src: 'image_micky.jpg',      name: 'ミッキー'       },
  { src: 'image_nimo.jpg',       name: 'ニモ'           },
  { src: 'image_baloon.jpg',     name: 'バルーン'       },
  { src: 'image_smallworld.jpg', name: 'スモールワールド' },
  { src: 'image_happyride.jpg',  name: 'ハッピーライド' },
];

const STATE = {
  image: null,
  pieces: [],
  started: false,
  completed: false,
  placedCount: 0,
  draggingPiece: null,
  dragOffset: { x: 0, y: 0 },
  muted: false,
};

const $ = (id) => document.getElementById(id);

// ===== Audio (Web Audio API) =====
let audioCtx = null;
function getCtx() {
  if (!audioCtx) audioCtx = new (window.AudioContext || window.webkitAudioContext)();
  return audioCtx;
}

function playTone(freq, type = 'sine', dur = 0.18, gain = 0.15) {
  if (STATE.muted) return;
  try {
    const ctx = getCtx();
    const osc = ctx.createOscillator();
    const g = ctx.createGain();
    osc.connect(g); g.connect(ctx.destination);
    osc.type = type;
    osc.frequency.setValueAtTime(freq, ctx.currentTime);
    g.gain.setValueAtTime(gain, ctx.currentTime);
    g.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + dur);
    osc.start(ctx.currentTime);
    osc.stop(ctx.currentTime + dur);
  } catch (e) {}
}

// 木琴・ベル系の効果音
function playGrab()    { playTone(880, 'triangle', 0.08, 0.12); }
function playDrop()    { playTone(330, 'sine',     0.10, 0.08); }
function playSnap() {
  // チリン♪ (3和音重ね)
  playTone(880,  'triangle', 0.18, 0.12);
  setTimeout(() => playTone(1320, 'triangle', 0.20, 0.10), 60);
  setTimeout(() => playTone(1760, 'sine',     0.25, 0.08), 120);
}
function playFanfare() {
  if (STATE.muted) return;
  // C-E-G-C-G-C-E-G-C
  const notes = [523, 659, 784, 1047, 784, 1047, 1319, 1568, 2093];
  notes.forEach((f, i) => setTimeout(() => playTone(f, 'triangle', 0.30, 0.15), i * 110));
}

// ===== BGM (mp3ループ再生) =====
const bgmAudio = new Audio('bgm.mp3');
bgmAudio.loop = true;
bgmAudio.volume = 0.45;
bgmAudio.preload = 'auto';

function startBGM() {
  if (STATE.muted) return;
  // モダンブラウザは play() に user gesture が必要だが、
  // start ボタンクリック内から呼ばれるので OK
  const p = bgmAudio.play();
  if (p && p.catch) p.catch((e) => console.warn('BGM play failed:', e));
}

function stopBGM() {
  bgmAudio.pause();
}

// ===== 画像の読み込み・分割 =====
function loadImage(src) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    // crossOrigin は付けない（file:// で開いたとき onerror になるため）
    img.onload  = () => resolve(img);
    img.onerror = (e) => reject(new Error('画像の読み込みに失敗: ' + src));
    img.src = src;
  });
}

async function setupPuzzleImage(src) {
  try {
    const img = await loadImage(src);
    STATE.image = img;

    // 画面に表示している <img id="frame-preview"> の load を確実に待つ
    const fp = $('frame-preview');
    await new Promise((resolve) => {
      const done = () => resolve();
      fp.onload  = done;
      fp.onerror = done;
      fp.src = src;
      // すでにキャッシュ済みで load イベントが発火しないケース
      if (fp.complete && fp.naturalWidth > 0) resolve();
    });

    // <img> がレイアウト後にサイズを持つまで待つ（最大 30 フレーム ≒ 0.5 秒）
    let attempts = 0;
    while (fp.getBoundingClientRect().width < 10 && attempts < 30) {
      await new Promise(r => requestAnimationFrame(r));
      attempts++;
    }
    // さらに 1 フレーム待ってレイアウト確定
    await new Promise(r => requestAnimationFrame(r));

    preparePieces();
  } catch (e) {
    console.error(e);
    alert('画像の読み込みに失敗しました。📷ボタンから画像を選んでください。');
  }
}

function getFrameContentRect() {
  // frame の中で、画像が実際に表示されている領域を計算
  const frame = $('frame');
  const img = $('frame-preview');
  const frameRect = frame.getBoundingClientRect();
  const imgRect   = img.getBoundingClientRect();
  const layerRect = $('pieces-layer').getBoundingClientRect();
  return {
    // pieces-layer 座標系における画像の表示位置
    x: imgRect.left - layerRect.left,
    y: imgRect.top  - layerRect.top,
    w: imgRect.width,
    h: imgRect.height,
  };
}

function preparePieces() {
  // 既存のピースをクリア
  $('pieces-layer').innerHTML = '';
  STATE.pieces = [];
  STATE.placedCount = 0;
  STATE.completed = false;
  updateProgress();

  const img = STATE.image;
  if (!img) return;

  const content = getFrameContentRect();

  // フレームがまだサイズを持っていない場合は少し待って再試行
  if (content.w < 10 || content.h < 10) {
    console.warn('frame-preview rect not ready, retrying...', content);
    setTimeout(preparePieces, 100);
    return;
  }

  const pieceW = content.w / PUZZLE_COLS;
  const pieceH = content.h / PUZZLE_ROWS;

  // グリッドラインの位置調整
  const grid = $('grid-lines');
  grid.style.left   = content.x + 'px';
  grid.style.top    = content.y + 'px';
  grid.style.width  = content.w + 'px';
  grid.style.height = content.h + 'px';
  grid.style.backgroundSize = `${pieceW}px ${pieceH}px`;

  const layer = $('pieces-layer');

  // 元画像の各セルを切り出してピースの背景にする
  const srcCellW = img.naturalWidth  / PUZZLE_COLS;
  const srcCellH = img.naturalHeight / PUZZLE_ROWS;

  for (let r = 0; r < PUZZLE_ROWS; r++) {
    for (let c = 0; c < PUZZLE_COLS; c++) {
      const piece = {
        row: r, col: c,
        targetX: content.x + c * pieceW,
        targetY: content.y + r * pieceH,
        currentX: content.x + c * pieceW,
        currentY: content.y + r * pieceH,
        width: pieceW,
        height: pieceH,
        placed: false,
        element: null,
      };

      const el = document.createElement('div');
      el.className = 'piece';
      el.style.width  = pieceW + 'px';
      el.style.height = pieceH + 'px';
      el.style.left = piece.currentX + 'px';
      el.style.top  = piece.currentY + 'px';
      el.style.backgroundImage = `url(${img.src})`;
      el.style.backgroundSize = `${img.naturalWidth * (pieceW / srcCellW)}px ${img.naturalHeight * (pieceH / srcCellH)}px`;
      el.style.backgroundPosition = `-${c * pieceW}px -${r * pieceH}px`;

      el.dataset.idx = STATE.pieces.length;
      el.addEventListener('pointerdown', onPieceDown);

      piece.element = el;
      STATE.pieces.push(piece);
      layer.appendChild(el);
    }
  }
}

// ===== スタート（ピース散布演出） =====
function startGame() {
  if (!STATE.image) {
    alert('まず画像を選んでください📷');
    return;
  }
  if (STATE.started) return;
  STATE.started = true;
  $('frame').classList.add('playing');

  // BGM開始
  getCtx(); // ユーザー操作後に AudioContext を起動
  startBGM();

  const tray = $('tray');
  const layer = $('pieces-layer');
  const trayRect  = tray.getBoundingClientRect();
  const layerRect = layer.getBoundingClientRect();

  // tray の使える範囲
  const margin = 18;
  const minX = trayRect.left - layerRect.left + margin;
  const minY = trayRect.top  - layerRect.top  + margin + 22; // ラベル分
  const maxX = trayRect.right - layerRect.left - margin;
  const maxY = trayRect.bottom - layerRect.top - margin;

  // ピースを順番に散らす（フワッと）
  const order = [...STATE.pieces.map((_, i) => i)];
  shuffle(order);

  order.forEach((idx, k) => {
    const p = STATE.pieces[idx];
    setTimeout(() => {
      const tx = minX + Math.random() * Math.max(0, (maxX - minX - p.width));
      const ty = minY + Math.random() * Math.max(0, (maxY - minY - p.height));
      const rot = (Math.random() - 0.5) * 30;
      p.currentX = tx;
      p.currentY = ty;
      p.element.style.transition = 'left .9s cubic-bezier(.4,1.4,.5,1), top .9s cubic-bezier(.4,1.4,.5,1), transform .9s';
      p.element.style.left = tx + 'px';
      p.element.style.top  = ty + 'px';
      p.element.style.transform = `rotate(${rot}deg)`;
      // ポーン♪
      if (k % 4 === 0) playTone(660 + Math.random() * 500, 'triangle', 0.07, 0.04);
      setTimeout(() => p.element.style.transition = '', 950);
    }, k * 22);
  });
}

function shuffle(arr) {
  for (let i = arr.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [arr[i], arr[j]] = [arr[j], arr[i]];
  }
  return arr;
}

// ===== ドラッグ＆ドロップ =====
function onPieceDown(e) {
  if (!STATE.started || STATE.completed) return;
  const idx = parseInt(e.currentTarget.dataset.idx);
  const p = STATE.pieces[idx];
  if (p.placed) return;

  e.preventDefault();
  STATE.draggingPiece = idx;

  const layerRect = $('pieces-layer').getBoundingClientRect();
  STATE.dragOffset.x = e.clientX - (layerRect.left + p.currentX);
  STATE.dragOffset.y = e.clientY - (layerRect.top  + p.currentY);

  p.element.classList.add('dragging');
  // 最前面に移動
  p.element.parentNode.appendChild(p.element);

  playGrab();

  document.addEventListener('pointermove', onPieceMove);
  document.addEventListener('pointerup',   onPieceUp);
  document.addEventListener('pointercancel', onPieceUp);
}

function onPieceMove(e) {
  if (STATE.draggingPiece === null) return;
  const p = STATE.pieces[STATE.draggingPiece];
  const layerRect = $('pieces-layer').getBoundingClientRect();
  p.currentX = e.clientX - layerRect.left - STATE.dragOffset.x;
  p.currentY = e.clientY - layerRect.top  - STATE.dragOffset.y;
  p.element.style.left = p.currentX + 'px';
  p.element.style.top  = p.currentY + 'px';
}

function onPieceUp() {
  if (STATE.draggingPiece === null) return;
  const idx = STATE.draggingPiece;
  const p = STATE.pieces[idx];
  STATE.draggingPiece = null;

  p.element.classList.remove('dragging');

  // スナップ判定
  const dx = p.currentX - p.targetX;
  const dy = p.currentY - p.targetY;
  const dist = Math.sqrt(dx*dx + dy*dy);

  if (dist < SNAP_THRESHOLD) {
    // 正解！スナップ
    p.placed = true;
    p.currentX = p.targetX;
    p.currentY = p.targetY;
    p.element.style.transition = 'left .15s ease-out, top .15s ease-out, transform .15s';
    p.element.style.left = p.targetX + 'px';
    p.element.style.top  = p.targetY + 'px';
    p.element.style.transform = 'rotate(0deg)';
    p.element.classList.add('placed');

    // バウンス
    setTimeout(() => {
      p.element.classList.add('snapping');
      setTimeout(() => p.element.classList.remove('snapping'), 360);
      p.element.style.transition = '';
    }, 160);

    playSnap();
    STATE.placedCount++;
    updateProgress();

    if (STATE.placedCount === TOTAL_PIECES) {
      setTimeout(complete, 400);
    }
  } else {
    // ハマらなかった
    p.element.style.transform = `rotate(${(Math.random() - 0.5) * 14}deg)`;
    playDrop();
  }

  document.removeEventListener('pointermove', onPieceMove);
  document.removeEventListener('pointerup',   onPieceUp);
  document.removeEventListener('pointercancel', onPieceUp);
}

// ===== 進捗表示 =====
function updateProgress() {
  $('progress').textContent = `${STATE.placedCount} / ${TOTAL_PIECES}`;
}

// ===== 完成 =====
function complete() {
  STATE.completed = true;
  stopBGM();
  playFanfare();
  $('complete-msg').classList.remove('hidden');
  launchConfetti();
}

// ===== 紙吹雪 =====
function launchConfetti() {
  const canvas = $('confetti-canvas');
  canvas.width = window.innerWidth;
  canvas.height = window.innerHeight;
  const ctx = canvas.getContext('2d');

  const colors = ['#F2A6B5', '#FFD89A', '#B8E0D2', '#C7B8EA', '#FFC89A', '#F8C4CD', '#FFE9D6'];
  const N = 220;
  const parts = Array.from({ length: N }, () => ({
    x: Math.random() * canvas.width,
    y: -20 - Math.random() * 200,
    vy: 2 + Math.random() * 4,
    vx: (Math.random() - 0.5) * 3,
    r: 5 + Math.random() * 8,
    alpha: 1,
    color: colors[Math.floor(Math.random() * colors.length)],
    rot: Math.random() * Math.PI * 2,
    rotV: (Math.random() - 0.5) * 0.2,
    shape: ['circle', 'square', 'heart', 'star'][Math.floor(Math.random() * 4)],
  }));

  let frame = 0;
  function tick() {
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    let alive = false;
    parts.forEach(p => {
      if (p.alpha <= 0) return;
      alive = true;
      p.x += p.vx;
      p.y += p.vy;
      p.vy += 0.05;
      p.rot += p.rotV;
      if (p.y > canvas.height * 0.85) p.alpha -= 0.012;

      ctx.save();
      ctx.globalAlpha = Math.max(0, p.alpha);
      ctx.translate(p.x, p.y);
      ctx.rotate(p.rot);
      ctx.fillStyle = p.color;

      if (p.shape === 'circle') {
        ctx.beginPath();
        ctx.arc(0, 0, p.r, 0, Math.PI * 2);
        ctx.fill();
      } else if (p.shape === 'square') {
        ctx.fillRect(-p.r, -p.r * 0.6, p.r * 2, p.r * 1.2);
      } else if (p.shape === 'heart') {
        const s = p.r * 0.6;
        ctx.beginPath();
        ctx.moveTo(0, s * 0.4);
        ctx.bezierCurveTo(s, -s * 0.4, s * 2, s, 0, s * 2);
        ctx.bezierCurveTo(-s * 2, s, -s, -s * 0.4, 0, s * 0.4);
        ctx.fill();
      } else { // star
        ctx.beginPath();
        for (let i = 0; i < 5; i++) {
          const a = (i * 4 * Math.PI) / 5 - Math.PI / 2;
          const b = ((i * 4 + 2) * Math.PI) / 5 - Math.PI / 2;
          ctx.lineTo(Math.cos(a) * p.r, Math.sin(a) * p.r);
          ctx.lineTo(Math.cos(b) * p.r * 0.4, Math.sin(b) * p.r * 0.4);
        }
        ctx.closePath();
        ctx.fill();
      }
      ctx.restore();
    });
    frame++;
    if (alive && frame < 600) requestAnimationFrame(tick);
    else ctx.clearRect(0, 0, canvas.width, canvas.height);
  }
  tick();
}

// ===== リセット =====
function resetGame() {
  STATE.started = false;
  STATE.completed = false;
  STATE.placedCount = 0;
  $('frame').classList.remove('playing');
  $('complete-msg').classList.add('hidden');
  stopBGM();
  if (STATE.image) preparePieces();
  else updateProgress();
}

// ===== 画像差し替え（自分の画像をアップロード） =====
function handleImageInput(e) {
  const file = e.target.files && e.target.files[0];
  if (!file) return;
  const url = URL.createObjectURL(file);
  hidePicker();
  resetGame();
  setupPuzzleImage(url);
  // 同じファイルを再度選んでもイベントが発火するようにリセット
  e.target.value = '';
}

// ===== 画像ピッカー =====
function buildPickerGrid() {
  const grid = $('picker-grid');
  grid.innerHTML = '';

  AVAILABLE_IMAGES.forEach(item => {
    const tile = document.createElement('div');
    tile.className = 'picker-tile';
    tile.innerHTML = `
      <img src="${item.src}" alt="${item.name}" loading="lazy">
      <div class="picker-tile-label">${item.name}</div>
    `;
    tile.addEventListener('click', () => choosePicker(item.src));
    grid.appendChild(tile);
  });

  // 自分の画像をアップロードするタイル
  const upload = document.createElement('div');
  upload.className = 'picker-tile upload';
  upload.innerHTML = `
    <div class="upload-content">
      <span class="upload-icon">📷</span>
      じぶんの<br>がぞう
    </div>
  `;
  upload.addEventListener('click', () => $('img-input').click());
  grid.appendChild(upload);
}

function showPicker() {
  $('image-picker').classList.remove('hidden');
  // すでに画像が選ばれていれば閉じるボタンを出す
  $('picker-close').classList.toggle('hidden', !STATE.image);
}

function hidePicker() {
  $('image-picker').classList.add('hidden');
}

async function choosePicker(src) {
  hidePicker();
  resetGame();
  await setupPuzzleImage(src);
}

// ===== 起動 =====
document.addEventListener('DOMContentLoaded', () => {
  buildPickerGrid();
  showPicker(); // 起動時にまず画像を選ばせる

  $('start-btn').addEventListener('click', () => {
    getCtx();
    startGame();
  });
  $('reset-btn').addEventListener('click', resetGame);
  $('play-again').addEventListener('click', () => {
    resetGame();
    showPicker(); // 完成後はまた画像選択へ
  });
  $('picker-btn').addEventListener('click', showPicker);
  $('picker-close').addEventListener('click', hidePicker);
  $('img-input').addEventListener('change', handleImageInput);
  $('mute-btn').addEventListener('click', () => {
    STATE.muted = !STATE.muted;
    $('mute-btn').textContent = STATE.muted ? '🔇' : '🔊';
    if (STATE.muted) stopBGM();
    else if (STATE.started && !STATE.completed) startBGM();
  });

  // ウィンドウリサイズ時にピース位置を再計算
  let resizeTimer = null;
  window.addEventListener('resize', () => {
    if (STATE.started) return; // プレイ中は触らない
    clearTimeout(resizeTimer);
    resizeTimer = setTimeout(() => {
      if (STATE.image) preparePieces();
    }, 200);
  });
});
