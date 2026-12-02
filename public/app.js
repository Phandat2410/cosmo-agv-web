// ==========================================
// 1. CẤU HÌNH HỆ THỐNG & RING BUFFER
// ==========================================
const MAX_POINTS = 1000;
let serialPort = null;
let serialReader = null;
let keepReading = false;
let currentMode = "MANUAL";
let currentTrajectory = "CIRCLE";
let simTimer = null;
let needsChartRender = false;
let relaySocket = null;
let camRelaySocket = null;
let isSyncingChartScale = false;

// Lưu dữ liệu telemetry gần nhất để vẽ HUD khi ghi video
let latestTelemetry = {
  t: 0, xref: 0, yref: 0, x: 0, y: 0,
  ex: 0, ey: 0, eth: 0, vc: 0, wc: 0, v: 0, w: 0
};

// ==========================================
// 2. CẤU HÌNH CAMERA (MÁY NÀY & LAPTOP KHÁC QUA LINK/QR) + BẮT ĐIỂM
// ==========================================
const STORAGE_KEY_CAM = "cosmo_agv_cam_calib_v3";

let localCameraStream = null;
let remoteCameraConnected = false;
let remoteWebRtcActive = false;
let remotePeerConn = null;
let remoteFallbackTimer = null;
let remoteFallbackImg = new Image();
let hasRemoteFallbackFrame = false;

// Nguồn camera đang chọn: "LOCAL" hoặc "REMOTE"
let activeCamSource = "LOCAL";
// Trạng thái bật hiển thị Camera lên Trang chủ
let isCameraDisplayOn = false;

let camOpacity = 0.85;
let pickedMarker = null;
let nativeCamWidth = 1280;
let nativeCamHeight = 720;

// Trạng thái bắt điểm trong Cài đặt
let sequentialPickStep = -1; // -1: tắt, 0..3: đang chờ click điểm 1..4
let activeDragCornerIdx = -1;
let hoverPointerPos = null; // { u, v } để hiện kính lúp căn điểm

// Giới hạn vùng hoạt động thực tế (cm) của camera
let camBounds = {
  xMin: -150,
  xMax: 150,
  yMin: -120,
  yMax: 120
};

// 4 điểm góc chuẩn hóa [0..1] trên khung hình camera gốc:
// 0: Top-Left (xMin, yMax)
// 1: Top-Right (xMax, yMax)
// 2: Bottom-Right (xMax, yMin)
// 3: Bottom-Left (xMin, yMin)
let calibCorners = [
  { u: 0.0, v: 0.0 },
  { u: 1.0, v: 0.0 },
  { u: 1.0, v: 1.0 },
  { u: 0.0, v: 1.0 }
];

function loadSavedCalibration() {
  try {
    const raw = localStorage.getItem(STORAGE_KEY_CAM);
    if (!raw) return;
    const saved = JSON.parse(raw);
    if (saved.bounds) camBounds = { ...camBounds, ...saved.bounds };
    if (Array.isArray(saved.corners) && saved.corners.length === 4) {
      calibCorners = saved.corners;
    }
  } catch (_) {}
}

function saveCalibration() {
  try {
    localStorage.setItem(STORAGE_KEY_CAM, JSON.stringify({
      bounds: camBounds,
      corners: calibCorners
    }));
  } catch (_) {}
}

loadSavedCalibration();

// Canvas nguồn giữ nguyên tỷ lệ khung hình thật của Camera
const srcVideoCanvas = document.createElement("canvas");
srcVideoCanvas.width = nativeCamWidth;
srcVideoCanvas.height = nativeCamHeight;
const srcVideoCtx = srcVideoCanvas.getContext("2d", { willReadFrequently: true });

// Canvas đích giữ đúng tỷ lệ hình học thực tế (spanX : spanY)
const dstWarpCanvas = document.createElement("canvas");
dstWarpCanvas.width = 640;
dstWarpCanvas.height = 512;
const dstWarpCtx = dstWarpCanvas.getContext("2d");

function syncWarpCanvasAspect() {
  const spanX = Math.max(1, camBounds.xMax - camBounds.xMin);
  const spanY = Math.max(1, camBounds.yMax - camBounds.yMin);
  const maxDim = 640;
  if (spanX >= spanY) {
    dstWarpCanvas.width = maxDim;
    dstWarpCanvas.height = Math.max(64, Math.round((maxDim * spanY) / spanX));
  } else {
    dstWarpCanvas.height = maxDim;
    dstWarpCanvas.width = Math.max(64, Math.round((maxDim * spanX) / spanY));
  }
}
syncWarpCanvasAspect();

const recordCanvas = document.createElement("canvas");
recordCanvas.width = 960;
recordCanvas.height = 768;
const recordCtx = recordCanvas.getContext("2d");

let mediaRecorder = null;
let recordedChunks = [];
let recStartTime = 0;
let recTimerInterval = null;

// Tạo mã phiên độc lập cho Joystick & mã phiên ngẫu nhiên riêng cho Camera từ laptop khác
const sessionId = "cosmo-" + Math.random().toString(36).substring(2, 8);
let camSessionId = "cosmo-cam" + Math.random().toString(36).substring(2, 7);

function hasActiveVideoFeed() {
  if (activeCamSource === "LOCAL") {
    return Boolean(localCameraStream);
  }
  return Boolean(remoteCameraConnected && (remoteWebRtcActive || hasRemoteFallbackFrame));
}

// ==========================================
// 3. KHỞI TẠO 4 ĐỒ THỊ CHART.JS (TỶ LỆ ĐẲNG HƯỚNG 1:1)
// ==========================================
const baseLineOptions = (yLabel) => ({
  responsive: true,
  maintainAspectRatio: false,
  animation: false,
  elements: { point: { radius: 0 }, line: { borderWidth: 1.8 } },
  scales: {
    x: {
      title: { display: true, text: "Time (s)", font: { size: 11 } },
      ticks: { maxTicksLimit: 8 }
    },
    y: {
      title: { display: true, text: yLabel, font: { size: 11 } }
    }
  },
  plugins: {
    legend: { position: "top", labels: { boxWidth: 14, font: { size: 11 } } }
  }
});

// Plugin bảo toàn tỷ lệ đẳng hướng (1 cm X = 1 cm Y) và căn lớp Camera vào đúng vùng [xMin..xMax, yMin..yMax]
const cameraAlignPlugin = {
  id: "cameraAlignPlugin",
  afterDraw(chart) {
    const area = chart.chartArea;
    const xScale = chart.scales.x;
    const yScale = chart.scales.y;
    if (!area || !xScale || !yScale) return;

    const areaW = Math.max(1, area.right - area.left);
    const areaH = Math.max(1, area.bottom - area.top);

    const spanX = Math.max(1, camBounds.xMax - camBounds.xMin);
    const spanY = Math.max(1, camBounds.yMax - camBounds.yMin);
    const centerX = (camBounds.xMin + camBounds.xMax) / 2;
    const centerY = (camBounds.yMin + camBounds.yMax) / 2;

    const scalePxPerCm = Math.min(areaW / spanX, areaH / spanY);
    const targetXMin = centerX - (areaW / scalePxPerCm) / 2;
    const targetXMax = centerX + (areaW / scalePxPerCm) / 2;
    const targetYMin = centerY - (areaH / scalePxPerCm) / 2;
    const targetYMax = centerY + (areaH / scalePxPerCm) / 2;

    if (
      !isSyncingChartScale &&
      (Math.abs(xScale.min - targetXMin) > 0.5 ||
        Math.abs(xScale.max - targetXMax) > 0.5 ||
        Math.abs(yScale.min - targetYMin) > 0.5 ||
        Math.abs(yScale.max - targetYMax) > 0.5)
    ) {
      isSyncingChartScale = true;
      chart.options.scales.x.min = Number(targetXMin.toFixed(2));
      chart.options.scales.x.max = Number(targetXMax.toFixed(2));
      chart.options.scales.y.min = Number(targetYMin.toFixed(2));
      chart.options.scales.y.max = Number(targetYMax.toFixed(2));
      requestAnimationFrame(() => {
        chart.update("none");
        isSyncingChartScale = false;
      });
    }

    const camCanvas = document.getElementById("cameraOverlayCanvas");
    if (!camCanvas) return;

    const leftPx = xScale.getPixelForValue(camBounds.xMin);
    const rightPx = xScale.getPixelForValue(camBounds.xMax);
    const topPx = yScale.getPixelForValue(camBounds.yMax);
    const bottomPx = yScale.getPixelForValue(camBounds.yMin);

    camCanvas.style.left = `${leftPx}px`;
    camCanvas.style.top = `${topPx}px`;
    camCanvas.style.width = `${Math.max(1, rightPx - leftPx)}px`;
    camCanvas.style.height = `${Math.max(1, bottomPx - topPx)}px`;
  }
};

// Đồ thị 1: Quỹ đạo bám (Scatter X-Y đẳng hướng)
const chartTrajectory = new Chart(document.getElementById("chartTrajectory"), {
  type: "scatter",
  plugins: [cameraAlignPlugin],
  data: {
    datasets: [
      {
        label: "Reference",
        data: [],
        borderColor: "#2563eb",
        backgroundColor: "#2563eb",
        showLine: true,
        borderWidth: 2.2,
        pointRadius: 0
      },
      {
        label: "Tracking",
        data: [],
        borderColor: "#ef4444",
        backgroundColor: "#ef4444",
        showLine: true,
        borderWidth: 2.2,
        pointRadius: 0
      },
      {
        label: "Vị trí hiện tại",
        data: [],
        borderColor: "#ffffff",
        backgroundColor: "#10b981",
        showLine: false,
        borderWidth: 2,
        pointRadius: 5
      },
      {
        label: "Điểm chọn",
        data: [],
        borderColor: "#f59e0b",
        backgroundColor: "#f59e0b",
        pointStyle: "crossRot",
        showLine: false,
        borderWidth: 2.5,
        pointRadius: 7
      }
    ]
  },
  options: {
    responsive: true,
    maintainAspectRatio: false,
    animation: false,
    scales: {
      x: {
        title: { display: true, text: "X (cm)", font: { size: 11 } },
        min: camBounds.xMin,
        max: camBounds.xMax,
        grid: { color: "rgba(148, 163, 184, 0.25)" }
      },
      y: {
        title: { display: true, text: "Y (cm)", font: { size: 11 } },
        min: camBounds.yMin,
        max: camBounds.yMax,
        grid: { color: "rgba(148, 163, 184, 0.25)" }
      }
    },
    plugins: {
      legend: { position: "top", labels: { boxWidth: 14, font: { size: 11 } } }
    }
  }
});

// Đồ thị 2: Sai số bám
const chartErrors = new Chart(document.getElementById("chartErrors"), {
  type: "line",
  data: {
    labels: [],
    datasets: [
      { label: "ex", data: [], borderColor: "#16a34a" },
      { label: "ey", data: [], borderColor: "#c026d3" },
      { label: "eth", data: [], borderColor: "#06b6d4" }
    ]
  },
  options: baseLineOptions("ex (cm), ey (cm), eth (deg)")
});

// Đồ thị 3: Vận tốc đặt
const chartDesiredVel = new Chart(document.getElementById("chartDesiredVel"), {
  type: "line",
  data: {
    labels: [],
    datasets: [
      { label: "Vc", data: [], borderColor: "#22c55e" },
      { label: "Wc", data: [], borderColor: "#2563eb" }
    ]
  },
  options: baseLineOptions("Vc (m/s), Wc (rad/s)")
});

// Đồ thị 4: Vận tốc thực tế
const chartRealVel = new Chart(document.getElementById("chartRealVel"), {
  type: "line",
  data: {
    labels: [],
    datasets: [
      { label: "v", data: [], borderColor: "#ef4444" },
      { label: "w", data: [], borderColor: "#0ea5e9" }
    ]
  },
  options: baseLineOptions("v (m/s), w (rad/s)")
});

function pushTelemetryPoint(d) {
  latestTelemetry = d;

  const refArr = chartTrajectory.data.datasets[0].data;
  const trkArr = chartTrajectory.data.datasets[1].data;
  refArr.push({ x: d.xref, y: d.yref });
  trkArr.push({ x: d.x, y: d.y });
  chartTrajectory.data.datasets[2].data = [{ x: d.x, y: d.y }];
  if (refArr.length > MAX_POINTS) { refArr.shift(); trkArr.shift(); }

  chartErrors.data.labels.push(d.t.toFixed(1));
  chartErrors.data.datasets[0].data.push(d.ex);
  chartErrors.data.datasets[1].data.push(d.ey);
  chartErrors.data.datasets[2].data.push(d.eth);
  if (chartErrors.data.labels.length > MAX_POINTS) {
    chartErrors.data.labels.shift();
    chartErrors.data.datasets.forEach(ds => ds.data.shift());
  }

  chartDesiredVel.data.labels.push(d.t.toFixed(1));
  chartDesiredVel.data.datasets[0].data.push(d.vc);
  chartDesiredVel.data.datasets[1].data.push(d.wc);
  if (chartDesiredVel.data.labels.length > MAX_POINTS) {
    chartDesiredVel.data.labels.shift();
    chartDesiredVel.data.datasets.forEach(ds => ds.data.shift());
  }

  chartRealVel.data.labels.push(d.t.toFixed(1));
  chartRealVel.data.datasets[0].data.push(d.v);
  chartRealVel.data.datasets[1].data.push(d.w);
  if (chartRealVel.data.labels.length > MAX_POINTS) {
    chartRealVel.data.labels.shift();
    chartRealVel.data.datasets.forEach(ds => ds.data.shift());
  }

  document.getElementById("coordReadout").textContent = `X: ${d.x.toFixed(1)} cm | Y: ${d.y.toFixed(1)} cm`;
  document.getElementById("errReadout").textContent = `ex: ${d.ex.toFixed(1)} | ey: ${d.ey.toFixed(1)} | eth: ${d.eth.toFixed(1)}°`;
  document.getElementById("desiredVelReadout").textContent = `Vc: ${d.vc.toFixed(2)} m/s | Wc: ${d.wc.toFixed(2)} rad/s`;
  document.getElementById("realVelReadout").textContent = `v: ${d.v.toFixed(2)} m/s | w: ${d.w.toFixed(2)} rad/s`;

  needsChartRender = true;
}

setInterval(() => {
  if (!needsChartRender) return;
  chartTrajectory.update("none");
  chartErrors.update("none");
  chartDesiredVel.update("none");
  chartRealVel.update("none");
  needsChartRender = false;
}, 40);

function resetAllCharts() {
  chartTrajectory.data.datasets[0].data = [];
  chartTrajectory.data.datasets[1].data = [];
  chartTrajectory.data.datasets[2].data = [];
  [chartErrors, chartDesiredVel, chartRealVel].forEach(c => {
    c.data.labels = [];
    c.data.datasets.forEach(ds => ds.data = []);
  });
  needsChartRender = true;
}

// ==========================================
// 4. THUẬT TOÁN BIẾN ĐỔI PHỐI CẢNH & BẮT ĐIỂM TRONG CÀI ĐẶT
// ==========================================
function computeRectToQuadHomography(W, H, quad) {
  const pts = [
    { x: 0, y: 0, u: quad[0].u, v: quad[0].v },
    { x: W, y: 0, u: quad[1].u, v: quad[1].v },
    { x: W, y: H, u: quad[2].u, v: quad[2].v },
    { x: 0, y: H, u: quad[3].u, v: quad[3].v }
  ];

  const A = [];
  const B = [];
  for (const p of pts) {
    A.push([p.x, p.y, 1, 0, 0, 0, -p.u * p.x, -p.u * p.y]);
    B.push(p.u);
    A.push([0, 0, 0, p.x, p.y, 1, -p.v * p.x, -p.v * p.y]);
    B.push(p.v);
  }

  const n = 8;
  for (let i = 0; i < n; i++) {
    let maxRow = i;
    for (let k = i + 1; k < n; k++) {
      if (Math.abs(A[k][i]) > Math.abs(A[maxRow][i])) maxRow = k;
    }
    [A[i], A[maxRow]] = [A[maxRow], A[i]];
    [B[i], B[maxRow]] = [B[maxRow], B[i]];

    const pivot = A[i][i] || 1e-12;
    for (let j = i; j < n; j++) A[i][j] /= pivot;
    B[i] /= pivot;

    for (let k = 0; k < n; k++) {
      if (k === i) continue;
      const factor = A[k][i];
      for (let j = i; j < n; j++) A[k][j] -= factor * A[i][j];
      B[k] -= factor * B[i];
    }
  }

  return [B[0], B[1], B[2], B[3], B[4], B[5], B[6], B[7], 1];
}

function isFullFrameDefault() {
  const eps = 0.002;
  return (
    Math.abs(calibCorners[0].u - 0) < eps &&
    Math.abs(calibCorners[0].v - 0) < eps &&
    Math.abs(calibCorners[1].u - 1) < eps &&
    Math.abs(calibCorners[1].v - 0) < eps &&
    Math.abs(calibCorners[2].u - 1) < eps &&
    Math.abs(calibCorners[2].v - 1) < eps &&
    Math.abs(calibCorners[3].u - 0) < eps &&
    Math.abs(calibCorners[3].v - 1) < eps
  );
}

function pullSourceFrameToCanvas() {
  if (activeCamSource === "LOCAL") {
    const videoEl = document.getElementById("cameraVideo");
    if (!localCameraStream || !videoEl || videoEl.readyState < 2) return false;
    if (videoEl.videoWidth > 0 && videoEl.videoHeight > 0) {
      updatePreviewAspectRatio(videoEl.videoWidth, videoEl.videoHeight);
      const scaleDown = Math.min(1, 960 / Math.max(videoEl.videoWidth, videoEl.videoHeight));
      const tw = Math.round(videoEl.videoWidth * scaleDown);
      const th = Math.round(videoEl.videoHeight * scaleDown);
      if (srcVideoCanvas.width !== tw || srcVideoCanvas.height !== th) {
        srcVideoCanvas.width = tw;
        srcVideoCanvas.height = th;
      }
    }
    srcVideoCtx.drawImage(videoEl, 0, 0, srcVideoCanvas.width, srcVideoCanvas.height);
    return true;
  }

  // Nguồn từ Laptop khác (WebRTC ưu tiên, tự chuyển WebSocket JPEG nếu mạng chặn P2P)
  const remoteVid = document.getElementById("remoteCameraVideo");
  if (remoteWebRtcActive && remoteVid && remoteVid.readyState >= 2) {
    if (remoteVid.videoWidth > 0 && remoteVid.videoHeight > 0) {
      updatePreviewAspectRatio(remoteVid.videoWidth, remoteVid.videoHeight);
      const scaleDown = Math.min(1, 960 / Math.max(remoteVid.videoWidth, remoteVid.videoHeight));
      const tw = Math.round(remoteVid.videoWidth * scaleDown);
      const th = Math.round(remoteVid.videoHeight * scaleDown);
      if (srcVideoCanvas.width !== tw || srcVideoCanvas.height !== th) {
        srcVideoCanvas.width = tw;
        srcVideoCanvas.height = th;
      }
    }
    srcVideoCtx.drawImage(remoteVid, 0, 0, srcVideoCanvas.width, srcVideoCanvas.height);
    return true;
  }

  if (hasRemoteFallbackFrame && remoteFallbackImg.complete && remoteFallbackImg.naturalWidth > 0) {
    const w = remoteFallbackImg.naturalWidth;
    const h = remoteFallbackImg.naturalHeight;
    updatePreviewAspectRatio(w, h);
    if (srcVideoCanvas.width !== w || srcVideoCanvas.height !== h) {
      srcVideoCanvas.width = w;
      srcVideoCanvas.height = h;
    }
    srcVideoCtx.drawImage(remoteFallbackImg, 0, 0, w, h);
    return true;
  }

  return false;
}

function renderWarpedCameraFrame() {
  const hasFrame = pullSourceFrameToCanvas();
  if (!hasFrame) return false;

  const srcW = srcVideoCanvas.width;
  const srcH = srcVideoCanvas.height;

  if (isFullFrameDefault()) {
    if (dstWarpCanvas.width !== srcW || dstWarpCanvas.height !== srcH) {
      dstWarpCanvas.width = srcW;
      dstWarpCanvas.height = srcH;
    }
    dstWarpCtx.drawImage(srcVideoCanvas, 0, 0, srcW, srcH);
    return true;
  }

  syncWarpCanvasAspect();
  const dstW = dstWarpCanvas.width;
  const dstH = dstWarpCanvas.height;

  const H = computeRectToQuadHomography(dstW, dstH, calibCorners);
  const srcImg = srcVideoCtx.getImageData(0, 0, srcW, srcH);
  const src32 = new Uint32Array(srcImg.data.buffer);

  const dstImg = dstWarpCtx.createImageData(dstW, dstH);
  const dst32 = new Uint32Array(dstImg.data.buffer);

  const h0 = H[0] * srcW, h1 = H[1] * srcW, h2 = H[2] * srcW;
  const h3 = H[3] * srcH, h4 = H[4] * srcH, h5 = H[5] * srcH;
  const h6 = H[6], h7 = H[7], h8 = H[8];

  for (let y = 0; y < dstH; y++) {
    let numU = h1 * y + h2;
    let numV = h4 * y + h5;
    let den = h7 * y + h8;
    const rowOffset = y * dstW;

    for (let x = 0; x < dstW; x++) {
      const invDen = 1.0 / (den || 1e-9);
      const sx = (numU * invDen) | 0;
      const sy = (numV * invDen) | 0;

      if (sx >= 0 && sx < srcW && sy >= 0 && sy < srcH) {
        dst32[rowOffset + x] = src32[sy * srcW + sx];
      } else {
        dst32[rowOffset + x] = 0xff1e293b;
      }

      numU += h0;
      numV += h3;
      den += h6;
    }
  }

  dstWarpCtx.putImageData(dstImg, 0, 0);
  return true;
}

// Vẽ khung bắt điểm 4 góc trong tab Cài đặt (có kính lúp phóng đại 2.5x khi kéo/bắt điểm)
function drawSettingsCalibrationCanvas() {
  const canvasEl = document.getElementById("settingsCalibCanvas");
  if (!canvasEl) return;
  const ctx = canvasEl.getContext("2d");
  const w = canvasEl.width;
  const h = canvasEl.height;
  if (w <= 1 || h <= 1) return;

  ctx.clearRect(0, 0, w, h);

  const feedAvailable = hasActiveVideoFeed();
  if (feedAvailable) {
    ctx.drawImage(srcVideoCanvas, 0, 0, w, h);
  } else {
    ctx.fillStyle = "#0f172a";
    ctx.fillRect(0, 0, w, h);
    // Vẽ lưới tọa độ mẫu để vẫn có thể thử kéo 4 điểm ngay cả khi chưa bật camera
    ctx.strokeStyle = "rgba(148, 163, 184, 0.16)";
    ctx.lineWidth = 1;
    const step = 32;
    for (let gx = step; gx < w; gx += step) {
      ctx.beginPath(); ctx.moveTo(gx, 0); ctx.lineTo(gx, h); ctx.stroke();
    }
    for (let gy = step; gy < h; gy += step) {
      ctx.beginPath(); ctx.moveTo(0, gy); ctx.lineTo(w, gy); ctx.stroke();
    }
    ctx.fillStyle = "#94a3b8";
    ctx.font = "13px sans-serif";
    ctx.textAlign = "center";
    ctx.fillText("Bật Camera (máy này hoặc laptop khác) để thấy hình ảnh thực tế và bắt điểm", w / 2, h / 2);
  }

  const pts = calibCorners.map(c => ({ x: c.u * w, y: c.v * h }));

  ctx.save();
  // Đa giác vùng hoạt động thực tế
  ctx.beginPath();
  ctx.moveTo(pts[0].x, pts[0].y);
  for (let i = 1; i < 4; i++) ctx.lineTo(pts[i].x, pts[i].y);
  ctx.closePath();
  ctx.fillStyle = "rgba(16, 185, 129, 0.14)";
  ctx.fill();
  ctx.lineWidth = 2.5;
  ctx.strokeStyle = "#10b981";
  ctx.stroke();

  // Đường chữ thập nối tâm 4 cạnh giúp căn thẳng hàng với gạch nền
  const midTop = { x: (pts[0].x + pts[1].x) / 2, y: (pts[0].y + pts[1].y) / 2 };
  const midBot = { x: (pts[3].x + pts[2].x) / 2, y: (pts[3].y + pts[2].y) / 2 };
  const midLeft = { x: (pts[0].x + pts[3].x) / 2, y: (pts[0].y + pts[3].y) / 2 };
  const midRight = { x: (pts[1].x + pts[2].x) / 2, y: (pts[1].y + pts[2].y) / 2 };

  ctx.beginPath();
  ctx.setLineDash([5, 5]);
  ctx.moveTo(midTop.x, midTop.y);
  ctx.lineTo(midBot.x, midBot.y);
  ctx.moveTo(midLeft.x, midLeft.y);
  ctx.lineTo(midRight.x, midRight.y);
  ctx.strokeStyle = "rgba(56, 189, 248, 0.85)";
  ctx.lineWidth = 1.5;
  ctx.stroke();
  ctx.setLineDash([]);

  const labels = [
    `1 (${camBounds.xMin},${camBounds.yMax})`,
    `2 (${camBounds.xMax},${camBounds.yMax})`,
    `3 (${camBounds.xMax},${camBounds.yMin})`,
    `4 (${camBounds.xMin},${camBounds.yMin})`
  ];

  pts.forEach((p, idx) => {
    const isTarget = idx === activeDragCornerIdx || idx === sequentialPickStep;
    const radius = isTarget ? 12 : 9.5;

    ctx.beginPath();
    ctx.arc(p.x, p.y, radius, 0, Math.PI * 2);
    ctx.fillStyle = isTarget ? "#f59e0b" : (idx === 0 ? "#ef4444" : "#3b82f6");
    ctx.fill();
    ctx.lineWidth = 2.5;
    ctx.strokeStyle = "#ffffff";
    ctx.stroke();

    // Tâm chữ thập bên trong nút tròn để căn chính xác từng pixel
    ctx.beginPath();
    ctx.moveTo(p.x - 4, p.y);
    ctx.lineTo(p.x + 4, p.y);
    ctx.moveTo(p.x, p.y - 4);
    ctx.lineTo(p.x, p.y + 4);
    ctx.strokeStyle = "#ffffff";
    ctx.lineWidth = 1.5;
    ctx.stroke();

    ctx.font = "bold 11px monospace";
    const textW = ctx.measureText(labels[idx]).width;
    const labelX = Math.min(Math.max(6, p.x - textW / 2), w - textW - 10);
    const labelY = p.y > 26 ? p.y - 14 : p.y + 24;

    ctx.fillStyle = "rgba(15, 23, 42, 0.88)";
    ctx.fillRect(labelX - 4, labelY - 11, textW + 8, 15);
    ctx.fillStyle = "#f8fafc";
    ctx.textAlign = "left";
    ctx.fillText(labels[idx], labelX, labelY);
  });

  // Vẽ kính lúp phóng đại 2.5x ở góc đối diện khi đang kéo điểm hoặc đang bắt điểm tuần tự
  const focusNorm = activeDragCornerIdx !== -1
    ? calibCorners[activeDragCornerIdx]
    : (sequentialPickStep !== -1 && hoverPointerPos ? hoverPointerPos : null);

  if (focusNorm && feedAvailable) {
    const loupeSize = 116;
    const margin = 12;
    const loupeX = focusNorm.u < 0.5 ? (w - loupeSize - margin) : margin;
    const loupeY = margin;

    const srcW = srcVideoCanvas.width;
    const srcH = srcVideoCanvas.height;
    const cropW = srcW * 0.16;
    const cropH = srcH * 0.16;
    const sx = Math.min(Math.max(0, focusNorm.u * srcW - cropW / 2), srcW - cropW);
    const sy = Math.min(Math.max(0, focusNorm.v * srcH - cropH / 2), srcH - cropH);

    ctx.save();
    ctx.beginPath();
    ctx.arc(loupeX + loupeSize / 2, loupeY + loupeSize / 2, loupeSize / 2, 0, Math.PI * 2);
    ctx.clip();
    ctx.drawImage(srcVideoCanvas, sx, sy, cropW, cropH, loupeX, loupeY, loupeSize, loupeSize);

    // Chữ thập tâm kính lúp
    const cx = loupeX + ((focusNorm.u * srcW - sx) / cropW) * loupeSize;
    const cy = loupeY + ((focusNorm.v * srcH - sy) / cropH) * loupeSize;
    ctx.strokeStyle = "#f59e0b";
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.moveTo(cx - 14, cy); ctx.lineTo(cx + 14, cy);
    ctx.moveTo(cx, cy - 14); ctx.lineTo(cx, cy + 14);
    ctx.stroke();
    ctx.restore();

    ctx.beginPath();
    ctx.arc(loupeX + loupeSize / 2, loupeY + loupeSize / 2, loupeSize / 2, 0, Math.PI * 2);
    ctx.strokeStyle = "#f59e0b";
    ctx.lineWidth = 2.5;
    ctx.stroke();
  }

  ctx.restore();
}

function initSettingsCalibrationHandlers() {
  const canvasEl = document.getElementById("settingsCalibCanvas");
  if (!canvasEl) return;

  const getNormPos = (e) => {
    const rect = canvasEl.getBoundingClientRect();
    const u = Math.min(1, Math.max(0, (e.clientX - rect.left) / rect.width));
    const v = Math.min(1, Math.max(0, (e.clientY - rect.top) / rect.height));
    return { u, v };
  };

  canvasEl.addEventListener("pointerdown", (e) => {
    const { u, v } = getNormPos(e);

    // Chế độ bắt lần lượt 4 điểm (1 -> 2 -> 3 -> 4)
    if (sequentialPickStep >= 0 && sequentialPickStep < 4) {
      calibCorners[sequentialPickStep] = { u, v };
      updateCalibReadout();
      saveCalibration();
      sequentialPickStep++;

      if (sequentialPickStep >= 4) {
        finishSequentialPick();
        appendLog("[CAM] Đã hoàn tất bắt 4 điểm góc vùng hoạt động camera.");
      } else {
        updateSequentialPickPrompt();
      }
      return;
    }

    // Chế độ kéo thả trực tiếp 1 trong 4 điểm góc
    let minDist = 0.09;
    activeDragCornerIdx = -1;
    calibCorners.forEach((c, idx) => {
      const d = Math.hypot(c.u - u, c.v - v);
      if (d < minDist) {
        minDist = d;
        activeDragCornerIdx = idx;
      }
    });

    if (activeDragCornerIdx !== -1) {
      canvasEl.setPointerCapture(e.pointerId);
    }
  });

  canvasEl.addEventListener("pointermove", (e) => {
    const { u, v } = getNormPos(e);
    hoverPointerPos = { u, v };

    if (activeDragCornerIdx !== -1) {
      calibCorners[activeDragCornerIdx] = { u, v };
      updateCalibReadout();
      return;
    }

    if (sequentialPickStep !== -1) {
      canvasEl.style.cursor = "crosshair";
      return;
    }

    const nearAny = calibCorners.some(c => Math.hypot(c.u - u, c.v - v) < 0.06);
    canvasEl.style.cursor = nearAny ? "grab" : "default";
  });

  const stopDrag = () => {
    if (activeDragCornerIdx !== -1) {
      activeDragCornerIdx = -1;
      saveCalibration();
    }
  };

  canvasEl.addEventListener("pointerup", stopDrag);
  canvasEl.addEventListener("pointercancel", stopDrag);
  canvasEl.addEventListener("pointerleave", () => {
    hoverPointerPos = null;
  });
}

function startSequentialPick() {
  sequentialPickStep = 0;
  document.getElementById("settingsCalibBox").classList.add("picking-active");
  const btn = document.getElementById("btnSequentialPick");
  btn.textContent = "Hủy bắt điểm";
  btn.classList.replace("btn-start", "btn-stop");
  updateSequentialPickPrompt();
}

function finishSequentialPick() {
  sequentialPickStep = -1;
  document.getElementById("settingsCalibBox").classList.remove("picking-active");
  const btn = document.getElementById("btnSequentialPick");
  btn.textContent = "Bắt lần lượt 4 điểm";
  btn.classList.replace("btn-stop", "btn-start");
  document.getElementById("calibGuideText").textContent = "Kéo 4 điểm góc (1→4) hoặc bấm \"Bắt lần lượt 4 điểm\"";
}

function updateSequentialPickPrompt() {
  const names = [
    `Click chọn Điểm 1: Trên-Trái (${camBounds.xMin}, ${camBounds.yMax})`,
    `Click chọn Điểm 2: Trên-Phải (${camBounds.xMax}, ${camBounds.yMax})`,
    `Click chọn Điểm 3: Dưới-Phải (${camBounds.xMax}, ${camBounds.yMin})`,
    `Click chọn Điểm 4: Dưới-Trái (${camBounds.xMin}, ${camBounds.yMin})`
  ];
  document.getElementById("calibGuideText").textContent = names[sequentialPickStep] || "";
}

function updateCalibReadout() {
  const el = document.getElementById("calibCornerReadout");
  if (!el) return;
  const fmt = (c) => `(${Math.round(c.u * 100)}%,${Math.round(c.v * 100)}%)`;
  el.textContent = `1:${fmt(calibCorners[0])} 2:${fmt(calibCorners[1])} 3:${fmt(calibCorners[2])} 4:${fmt(calibCorners[3])}`;
}

// Vòng lặp kết xuất Camera + Ghi hình 30 FPS
function cameraRenderLoop() {
  const overlayCanvas = document.getElementById("cameraOverlayCanvas");
  const frameReady = renderWarpedCameraFrame();

  if (frameReady && overlayCanvas && isCameraDisplayOn) {
    if (overlayCanvas.width !== dstWarpCanvas.width || overlayCanvas.height !== dstWarpCanvas.height) {
      overlayCanvas.width = dstWarpCanvas.width;
      overlayCanvas.height = dstWarpCanvas.height;
    }
    const oCtx = overlayCanvas.getContext("2d");
    oCtx.clearRect(0, 0, overlayCanvas.width, overlayCanvas.height);
    oCtx.globalAlpha = camOpacity;
    oCtx.drawImage(dstWarpCanvas, 0, 0);
    oCtx.globalAlpha = 1.0;

    if (mediaRecorder && mediaRecorder.state === "recording") {
      renderRecordingFrame();
    }
  }

  // Luôn cập nhật khung bắt điểm trong Cài đặt
  drawSettingsCalibrationCanvas();

  requestAnimationFrame(cameraRenderLoop);
}

// Tổng hợp video đầu ra giữ nguyên tỷ lệ thật của vùng hoạt động
function renderRecordingFrame() {
  const W = recordCanvas.width;
  const H = recordCanvas.height;
  const hudH = 38;
  const viewH = H - hudH;

  recordCtx.fillStyle = "#0f172a";
  recordCtx.fillRect(0, 0, W, H);

  recordCtx.drawImage(dstWarpCanvas, 0, hudH, W, viewH);

  recordCtx.fillStyle = "rgba(15, 23, 42, 0.92)";
  recordCtx.fillRect(0, 0, W, hudH);
  recordCtx.fillStyle = "#f8fafc";
  recordCtx.font = "bold 14px monospace";
  recordCtx.textAlign = "left";
  const d = latestTelemetry;
  const hudText = `COSMO AGV | t=${d.t.toFixed(1)}s | X=${d.x.toFixed(1)}cm Y=${d.y.toFixed(1)}cm | ex=${d.ex.toFixed(1)} ey=${d.ey.toFixed(1)} | v=${d.v.toFixed(2)}m/s w=${d.w.toFixed(2)}rad/s`;
  recordCtx.fillText(hudText, 12, 24);

  const includeOverlay = document.getElementById("chkRecordOverlay").checked;
  if (!includeOverlay) return;

  const spanX = (camBounds.xMax - camBounds.xMin) || 1;
  const spanY = (camBounds.yMax - camBounds.yMin) || 1;
  const toPx = (x, y) => ({
    px: ((x - camBounds.xMin) / spanX) * W,
    py: hudH + viewH - ((y - camBounds.yMin) / spanY) * viewH
  });

  const origin = toPx(0, 0);
  recordCtx.strokeStyle = "rgba(255, 255, 255, 0.35)";
  recordCtx.lineWidth = 1;
  recordCtx.setLineDash([6, 6]);
  recordCtx.beginPath();
  recordCtx.moveTo(0, origin.py);
  recordCtx.lineTo(W, origin.py);
  recordCtx.moveTo(origin.px, hudH);
  recordCtx.lineTo(origin.px, H);
  recordCtx.stroke();
  recordCtx.setLineDash([]);

  const drawPath = (pts, color, width) => {
    if (!pts || pts.length < 2) return;
    recordCtx.beginPath();
    const p0 = toPx(pts[0].x, pts[0].y);
    recordCtx.moveTo(p0.px, p0.py);
    for (let i = 1; i < pts.length; i++) {
      const p = toPx(pts[i].x, pts[i].y);
      recordCtx.lineTo(p.px, p.py);
    }
    recordCtx.strokeStyle = color;
    recordCtx.lineWidth = width;
    recordCtx.stroke();
  };

  drawPath(chartTrajectory.data.datasets[0].data, "#3b82f6", 3);
  drawPath(chartTrajectory.data.datasets[1].data, "#ef4444", 3);

  const curPt = toPx(latestTelemetry.x, latestTelemetry.y);
  recordCtx.beginPath();
  recordCtx.arc(curPt.px, curPt.py, 7, 0, Math.PI * 2);
  recordCtx.fillStyle = "#10b981";
  recordCtx.fill();
  recordCtx.lineWidth = 2;
  recordCtx.strokeStyle = "#ffffff";
  recordCtx.stroke();
}

// ==========================================
// 5. QUẢN LÝ CAMERA MÁY NÀY, CAMERA LAPTOP KHÁC & ĐỒNG BỘ NÚT TRANG CHỦ
// ==========================================
function syncCameraUIState() {
  const overlayCanvas = document.getElementById("cameraOverlayCanvas");
  const homeBtn = document.getElementById("btnHomeToggleCamera");
  const settingsBtn = document.getElementById("btnToggleCamera");
  const camBadge = document.getElementById("camStatusBadge");

  if (isCameraDisplayOn && hasActiveVideoFeed()) {
    overlayCanvas.classList.remove("hidden");
    homeBtn.textContent = "Tắt Camera";
    homeBtn.classList.add("active-cam");
  } else {
    overlayCanvas.classList.add("hidden");
    homeBtn.textContent = "Bật Camera";
    homeBtn.classList.remove("active-cam");
  }

  if (localCameraStream) {
    settingsBtn.textContent = "Tắt Camera";
    settingsBtn.classList.replace("btn-primary", "btn-stop");
  } else {
    settingsBtn.textContent = "Bật Camera";
    settingsBtn.classList.replace("btn-stop", "btn-primary");
  }

  if (activeCamSource === "REMOTE" && remoteCameraConnected) {
    camBadge.textContent = isCameraDisplayOn ? "Đang hiện Camera Laptop khác" : "Laptop Camera sẵn sàng (Đang ẩn)";
    camBadge.classList.add("connected");
  } else if (localCameraStream) {
    camBadge.textContent = isCameraDisplayOn ? "Camera máy này đang bật" : "Camera máy này (Đang ẩn)";
    camBadge.classList.add("connected");
  } else {
    camBadge.textContent = "Chưa bật Camera";
    camBadge.classList.remove("connected");
  }

  chartTrajectory.update("none");
}

async function refreshCameraDevices() {
  if (!navigator.mediaDevices || !navigator.mediaDevices.enumerateDevices) return;
  try {
    const devices = await navigator.mediaDevices.enumerateDevices();
    const videoInputs = devices.filter(d => d.kind === "videoinput");
    const select = document.getElementById("cameraDeviceSelect");
    const prevVal = select.value;
    select.innerHTML = "";

    if (videoInputs.length === 0) {
      select.innerHTML = '<option value="">-- Không tìm thấy Camera --</option>';
      return;
    }

    videoInputs.forEach((dev, idx) => {
      const opt = document.createElement("option");
      opt.value = dev.deviceId;
      opt.textContent = dev.label || `Camera #${idx + 1}`;
      select.appendChild(opt);
    });

    if (prevVal) select.value = prevVal;
  } catch (_) {}
}

function updatePreviewAspectRatio(w, h) {
  if (!w || !h) return;
  if (nativeCamWidth === w && nativeCamHeight === h) return;
  nativeCamWidth = w;
  nativeCamHeight = h;

  const box = document.getElementById("settingsCalibBox");
  const canvas = document.getElementById("settingsCalibCanvas");
  if (box) box.style.aspectRatio = `${w} / ${h}`;
  if (canvas) {
    const scaleDown = Math.min(1, 800 / Math.max(w, h));
    canvas.width = Math.round(w * scaleDown);
    canvas.height = Math.round(h * scaleDown);
  }

  const badge = document.getElementById("camNativeResBadge");
  if (badge) {
    const ratio = (w / h).toFixed(2);
    badge.textContent = `Tỷ lệ gốc: ${w}×${h} (${ratio}:1)`;
  }
}

function matchBoundsToNativeCameraAspect() {
  const yMin = parseFloat(document.getElementById("camYMin").value);
  const yMax = parseFloat(document.getElementById("camYMax").value);
  if (Number.isNaN(yMin) || Number.isNaN(yMax) || yMax <= yMin) return;

  const aspect = nativeCamWidth / nativeCamHeight;
  const spanY = yMax - yMin;
  const spanX = spanY * aspect;
  const centerX = (camBounds.xMin + camBounds.xMax) / 2;

  const newXMin = Math.round(centerX - spanX / 2);
  const newXMax = Math.round(centerX + spanX / 2);

  document.getElementById("camXMin").value = newXMin;
  document.getElementById("camXMax").value = newXMax;

  calibCorners = [
    { u: 0.0, v: 0.0 },
    { u: 1.0, v: 0.0 },
    { u: 1.0, v: 1.0 },
    { u: 0.0, v: 1.0 }
  ];
  updateCalibReadout();
  applyCameraBoundsFromInputs();
  appendLog(`[CAM] Đã khớp khung tọa độ theo tỷ lệ gốc camera (${nativeCamWidth}×${nativeCamHeight}): X=[${newXMin}, ${newXMax}] cm.`);
}

async function startLocalCamera() {
  if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
    appendLog("[ERR] Trình duyệt không hỗ trợ truy cập Camera.");
    return;
  }

  try {
    const deviceId = document.getElementById("cameraDeviceSelect").value;
    const constraints = {
      video: deviceId
        ? { deviceId: { exact: deviceId }, width: { ideal: 1280 }, height: { ideal: 720 } }
        : { width: { ideal: 1280 }, height: { ideal: 720 } },
      audio: false
    };

    localCameraStream = await navigator.mediaDevices.getUserMedia(constraints);
    const videoEl = document.getElementById("cameraVideo");
    videoEl.srcObject = localCameraStream;
    await videoEl.play();

    if (videoEl.videoWidth && videoEl.videoHeight) {
      updatePreviewAspectRatio(videoEl.videoWidth, videoEl.videoHeight);
    }

    await refreshCameraDevices();
    activeCamSource = "LOCAL";
    setCameraSourceTab("LOCAL");
    isCameraDisplayOn = true;
    syncCameraUIState();

    appendLog(`[CAM] Đã bật camera máy này (${videoEl.videoWidth}×${videoEl.videoHeight}).`);
  } catch (err) {
    appendLog(`[ERR] Không thể mở camera: ${err.message}`);
  }
}

function stopLocalCamera() {
  stopVideoRecording(true);
  if (localCameraStream) {
    localCameraStream.getTracks().forEach(t => t.stop());
    localCameraStream = null;
  }
  if (activeCamSource === "LOCAL") {
    isCameraDisplayOn = false;
  }
  syncCameraUIState();
  appendLog("[CAM] Đã tắt camera máy này.");
}

// Nút Bật / Tắt Camera gọn gàng trên Trang chủ
async function handleHomeToggleCamera() {
  if (isCameraDisplayOn && hasActiveVideoFeed()) {
    // Tắt hiển thị camera
    if (activeCamSource === "LOCAL" && localCameraStream) {
      stopLocalCamera();
    } else {
      isCameraDisplayOn = false;
      stopVideoRecording(true);
      syncCameraUIState();
      appendLog("[CAM] Đã ẩn lớp camera trên Trang chủ.");
    }
    return;
  }

  // Bật hiển thị camera: ưu tiên camera laptop khác nếu đang kết nối, ngược lại bật camera máy này
  if (remoteCameraConnected) {
    activeCamSource = "REMOTE";
    setCameraSourceTab("REMOTE");
    isCameraDisplayOn = true;
    syncCameraUIState();
    appendLog("[CAM] Đã bật hiển thị camera từ laptop khác.");
  } else {
    await startLocalCamera();
  }
}

function setCameraSourceTab(src) {
  activeCamSource = src;
  document.querySelectorAll(".cam-src-btn").forEach(b => {
    b.classList.toggle("active", b.dataset.camsrc === src);
  });
  document.getElementById("cam-panel-local").classList.toggle("active", src === "LOCAL");
  document.getElementById("cam-panel-remote").classList.toggle("active", src === "REMOTE");
}

function applyCameraBoundsFromInputs() {
  const xMin = parseFloat(document.getElementById("camXMin").value);
  const xMax = parseFloat(document.getElementById("camXMax").value);
  const yMin = parseFloat(document.getElementById("camYMin").value);
  const yMax = parseFloat(document.getElementById("camYMax").value);

  if (Number.isNaN(xMin) || Number.isNaN(xMax) || Number.isNaN(yMin) || Number.isNaN(yMax)) return;
  if (xMax <= xMin || yMax <= yMin) {
    appendLog("[WARN] Giá trị Xmax phải lớn hơn Xmin và Ymax phải lớn hơn Ymin.");
    return;
  }

  camBounds = { xMin, xMax, yMin, yMax };
  syncWarpCanvasAspect();
  chartTrajectory.options.scales.x.min = xMin;
  chartTrajectory.options.scales.x.max = xMax;
  chartTrajectory.options.scales.y.min = yMin;
  chartTrajectory.options.scales.y.max = yMax;
  chartTrajectory.update("none");
  saveCalibration();
  appendLog(`[CAM] Đã cập nhật hệ tọa độ 1:1: X=[${xMin}, ${xMax}] cm, Y=[${yMin}, ${yMax}] cm.`);
}

// ==========================================
// 6. KẾT NỐI CAMERA LAPTOP KHÁC QUA LINK NGẪU NHIÊN / QR (WEBRTC + FALLBACK)
// ==========================================
let camQrInstance = null;

function renderRemoteCameraLinkAndQR() {
  const camUrl = `${window.location.origin}/camera.html?session=${camSessionId}`;
  const inputEl = document.getElementById("remoteCamUrlInput");
  if (inputEl) inputEl.value = camUrl;

  const qrBox = document.getElementById("camQrcodeBox");
  if (qrBox && typeof QRCode !== "undefined") {
    qrBox.innerHTML = "";
    camQrInstance = new QRCode(qrBox, {
      text: camUrl,
      width: 112,
      height: 112
    });
  }
}

function closeRemotePeerConnection() {
  clearTimeout(remoteFallbackTimer);
  remoteWebRtcActive = false;
  if (remotePeerConn) {
    try { remotePeerConn.close(); } catch (_) {}
    remotePeerConn = null;
  }
  const remoteVid = document.getElementById("remoteCameraVideo");
  if (remoteVid) remoteVid.srcObject = null;
}

async function startWebRtcOfferToCameraLaptop() {
  closeRemotePeerConnection();

  try {
    remotePeerConn = new RTCPeerConnection({
      iceServers: [
        { urls: "stun:stun.l.google.com:19302" },
        { urls: "stun:stun1.l.google.com:19302" }
      ]
    });

    remotePeerConn.addTransceiver("video", { direction: "recvonly" });

    remotePeerConn.ontrack = async (event) => {
      const stream = event.streams[0];
      if (!stream) return;
      const remoteVid = document.getElementById("remoteCameraVideo");
      remoteVid.srcObject = stream;
      try { await remoteVid.play(); } catch (_) {}

      remoteWebRtcActive = true;
      hasRemoteFallbackFrame = false;
      activeCamSource = "REMOTE";
      setCameraSourceTab("REMOTE");
      isCameraDisplayOn = true;
      syncCameraUIState();

      const statusEl = document.getElementById("remoteCamStatusText");
      statusEl.textContent = "Đã kết nối video trực tiếp từ laptop khác!";
      statusEl.style.color = "#059669";
      appendLog("[CAM-REMOTE] Đã nhận luồng video WebRTC trực tiếp từ laptop khác.");
    };

    remotePeerConn.onicecandidate = (event) => {
      if (event.candidate && camRelaySocket && camRelaySocket.readyState === WebSocket.OPEN) {
        camRelaySocket.send(JSON.stringify({
          type: "rtc_ice",
          target: "camera",
          candidate: event.candidate
        }));
      }
    };

    remotePeerConn.oniceconnectionstatechange = () => {
      if (!remotePeerConn) return;
      const st = remotePeerConn.iceConnectionState;
      if (st === "failed" || st === "disconnected") {
        requestCameraFallbackStream();
      }
    };

    const offer = await remotePeerConn.createOffer();
    await remotePeerConn.setLocalDescription(offer);

    if (camRelaySocket && camRelaySocket.readyState === WebSocket.OPEN) {
      camRelaySocket.send(JSON.stringify({
        type: "rtc_offer",
        target: "camera",
        sdp: offer
      }));
    }

    // Nếu sau 6 giây WebRTC chưa thông do tường lửa mạng, tự bật luồng dự phòng qua WebSocket
    remoteFallbackTimer = setTimeout(() => {
      if (!remoteWebRtcActive && remoteCameraConnected) {
        requestCameraFallbackStream();
      }
    }, 6000);
  } catch (err) {
    appendLog(`[WARN] WebRTC khởi tạo chưa thành công, chuyển luồng dự phòng: ${err.message}`);
    requestCameraFallbackStream();
  }
}

function requestCameraFallbackStream() {
  if (camRelaySocket && camRelaySocket.readyState === WebSocket.OPEN) {
    camRelaySocket.send(JSON.stringify({
      type: "cam_fallback_start",
      target: "camera"
    }));
  }
}

function initRemoteCameraWebSocket() {
  if (camRelaySocket) {
    try { camRelaySocket.close(); } catch (_) {}
  }

  const currentCamSession = camSessionId;
  try {
    const proto = window.location.protocol === "https:" ? "wss:" : "ws:";
    const wsUrl = `${proto}//${window.location.host}/ws?session=${encodeURIComponent(currentCamSession)}&role=pc`;
    camRelaySocket = new WebSocket(wsUrl);

    const statusEl = document.getElementById("remoteCamStatusText");

    camRelaySocket.onmessage = async (event) => {
      try {
        const msg = JSON.parse(event.data);

        if (msg.type === "cam_status") {
          remoteCameraConnected = Boolean(msg.cameraConnected);
          if (remoteCameraConnected) {
            statusEl.textContent = "Laptop camera đã kết nối — Đang đồng bộ hình ảnh...";
            statusEl.style.color = "#2563eb";
            await startWebRtcOfferToCameraLaptop();
          } else {
            closeRemotePeerConnection();
            hasRemoteFallbackFrame = false;
            statusEl.textContent = "Đang chờ laptop khác mở link camera...";
            statusEl.style.color = "";
            if (activeCamSource === "REMOTE") {
              isCameraDisplayOn = false;
            }
            syncCameraUIState();
          }
        }

        if (msg.type === "cam_ready") {
          remoteCameraConnected = true;
          await startWebRtcOfferToCameraLaptop();
        }

        if (msg.type === "rtc_answer" && remotePeerConn && msg.sdp) {
          await remotePeerConn.setRemoteDescription(new RTCSessionDescription(msg.sdp));
        }

        if (msg.type === "rtc_ice" && remotePeerConn && msg.candidate) {
          await remotePeerConn.addIceCandidate(new RTCIceCandidate(msg.candidate));
        }

        if (msg.type === "cam_frame" && msg.dataUrl) {
          remoteCameraConnected = true;
          remoteFallbackImg.onload = () => {
            hasRemoteFallbackFrame = true;
            if (!isCameraDisplayOn && activeCamSource === "REMOTE") {
              isCameraDisplayOn = true;
              syncCameraUIState();
            }
          };
          remoteFallbackImg.src = msg.dataUrl;
          statusEl.textContent = "Đã kết nối camera từ laptop khác (Chế độ tương thích mạng)";
          statusEl.style.color = "#059669";
          if (activeCamSource !== "REMOTE" && !localCameraStream) {
            activeCamSource = "REMOTE";
            setCameraSourceTab("REMOTE");
            isCameraDisplayOn = true;
            syncCameraUIState();
          }
        }
      } catch (_) {}
    };

    camRelaySocket.onclose = () => {
      if (camSessionId === currentCamSession) {
        setTimeout(initRemoteCameraWebSocket, 2500);
      }
    };
  } catch (err) {
    appendLog(`[WARN] Kênh camera từ xa chưa sẵn sàng: ${err.message}`);
  }
}

// ==========================================
// 7. GHI VIDEO TỰ ĐỘNG KHI BẤM START
// ==========================================
function startVideoRecording() {
  if (!isCameraDisplayOn || !hasActiveVideoFeed()) {
    appendLog("[INFO] Camera đang tắt — chỉ gửi lệnh START mà không ghi hình.");
    return;
  }
  if (mediaRecorder && mediaRecorder.state === "recording") return;

  try {
    const spanX = Math.max(1, camBounds.xMax - camBounds.xMin);
    const spanY = Math.max(1, camBounds.yMax - camBounds.yMin);
    const recW = 960;
    const recViewH = Math.round((recW * spanY) / spanX);
    recordCanvas.width = recW;
    recordCanvas.height = recViewH + 38;

    recordedChunks = [];
    renderRecordingFrame();
    const stream = recordCanvas.captureStream(30);

    const mimeCandidates = [
      "video/mp4;codecs=avc1",
      "video/webm;codecs=vp9",
      "video/webm;codecs=vp8",
      "video/webm"
    ];
    const selectedMime = mimeCandidates.find(m => MediaRecorder.isTypeSupported(m)) || "";

    mediaRecorder = selectedMime
      ? new MediaRecorder(stream, { mimeType: selectedMime, videoBitsPerSecond: 4000000 })
      : new MediaRecorder(stream);

    mediaRecorder.ondataavailable = (e) => {
      if (e.data && e.data.size > 0) recordedChunks.push(e.data);
    };

    mediaRecorder.onstop = () => {
      if (recordedChunks.length === 0) return;
      const blobType = mediaRecorder.mimeType || "video/webm";
      const ext = blobType.includes("mp4") ? "mp4" : "webm";
      const blob = new Blob(recordedChunks, { type: blobType });
      const url = URL.createObjectURL(blob);

      const now = new Date();
      const pad = (n) => String(n).padStart(2, "0");
      const stamp = `${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}_${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}`;
      const filename = `COSMO_AGV_${stamp}.${ext}`;

      const a = document.createElement("a");
      a.href = url;
      a.download = filename;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      setTimeout(() => URL.revokeObjectURL(url), 5000);

      appendLog(`[REC] Đã lưu video vận hành (${recordCanvas.width}×${recordCanvas.height}): ${filename}`);
      recordedChunks = [];
    };

    mediaRecorder.start(500);
    recStartTime = Date.now();
    const recBadge = document.getElementById("recStatusBadge");
    const recTimer = document.getElementById("recTimerText");
    recBadge.classList.remove("hidden");
    recTimer.textContent = "REC 00:00";

    clearInterval(recTimerInterval);
    recTimerInterval = setInterval(() => {
      const sec = Math.floor((Date.now() - recStartTime) / 1000);
      const mm = String(Math.floor(sec / 60)).padStart(2, "0");
      const ss = String(sec % 60).padStart(2, "0");
      recTimer.textContent = `REC ${mm}:${ss}`;
    }, 500);

    appendLog("[REC] Bắt đầu ghi video quỹ đạo thực tế...");
  } catch (err) {
    appendLog(`[ERR] Không thể ghi video: ${err.message}`);
  }
}

function stopVideoRecording(silent = false) {
  clearInterval(recTimerInterval);
  document.getElementById("recStatusBadge").classList.add("hidden");

  if (mediaRecorder && mediaRecorder.state === "recording") {
    mediaRecorder.stop();
  } else if (!silent) {
    // Không có phiên ghi nào đang chạy
  }
}

// ==========================================
// 8. QUẢN LÝ WEB SERIAL API (CỔNG COM)
// ==========================================
function appendLog(msg) {
  const box = document.getElementById("serialConsole");
  box.textContent += "\n" + msg;
  box.scrollTop = box.scrollHeight;
}

async function connectSerial() {
  if (!("serial" in navigator)) {
    document.getElementById("serialWarning").classList.remove("hidden");
    return;
  }

  try {
    serialPort = await navigator.serial.requestPort();
    const baudRate = parseInt(document.getElementById("baudRateSelect").value, 10);
    await serialPort.open({ baudRate });

    updateConnectionUI(true, baudRate);
    appendLog(`[INFO] Đã mở cổng COM ở tốc độ ${baudRate} bps.`);
    keepReading = true;
    readSerialLoop();
  } catch (err) {
    appendLog(`[ERR] Không thể kết nối: ${err.message}`);
  }
}

async function disconnectSerial() {
  keepReading = false;
  if (serialReader) {
    try { await serialReader.cancel(); } catch (_) {}
  }
  if (serialPort) {
    try { await serialPort.close(); } catch (_) {}
    serialPort = null;
  }
  updateConnectionUI(false);
  appendLog("[INFO] Đã ngắt kết nối cổng COM.");
}

async function readSerialLoop() {
  const decoder = new TextDecoderStream();
  serialPort.readable.pipeTo(decoder.writable);
  const inputStream = decoder.readable;
  serialReader = inputStream.getReader();

  let lineBuffer = "";
  try {
    while (keepReading) {
      const { value, done } = await serialReader.read();
      if (done) break;
      if (value) {
        lineBuffer += value;
        const lines = lineBuffer.split("\n");
        lineBuffer = lines.pop();
        for (const rawLine of lines) {
          parseTelemetryLine(rawLine.trim());
        }
      }
    }
  } catch (err) {
    appendLog(`[ERR] Mất kết nối đọc dữ liệu: ${err.message}`);
  } finally {
    serialReader.releaseLock();
  }
}

function parseTelemetryLine(line) {
  if (!line) return;
  const parts = line.split(",").map(Number);
  if (parts.length === 12 && parts.every(n => !Number.isNaN(n))) {
    pushTelemetryPoint({
      t: parts[0],
      xref: parts[1], yref: parts[2],
      x: parts[3], y: parts[4],
      ex: parts[5], ey: parts[6], eth: parts[7],
      vc: parts[8], wc: parts[9],
      v: parts[10], w: parts[11]
    });
  } else {
    appendLog(`[RX] ${line}`);
  }
}

async function sendSerialCommand(payloadObj) {
  const jsonStr = JSON.stringify(payloadObj) + "\n";
  appendLog(`[TX] ${jsonStr.trim()}`);

  if (!serialPort || !serialPort.writable) return;
  const writer = serialPort.writable.getWriter();
  try {
    await writer.write(new TextEncoder().encode(jsonStr));
  } finally {
    writer.releaseLock();
  }
}

function updateConnectionUI(connected, baudRate = 115200) {
  const dot = document.getElementById("connDot");
  const badge = document.getElementById("comStatusBadge");
  const btn = document.getElementById("btnConnectSerial");

  if (connected) {
    dot.classList.add("connected");
    badge.classList.add("connected");
    badge.textContent = `COM (${baudRate})`;
    btn.textContent = "Ngắt kết nối";
    btn.classList.replace("btn-primary", "btn-stop");
  } else {
    dot.classList.remove("connected");
    badge.classList.remove("connected");
    badge.textContent = "Chưa kết nối COM";
    btn.textContent = "Kết nối";
    btn.classList.replace("btn-stop", "btn-primary");
  }
}

// ==========================================
// 9. BỘ MÔ PHỎNG QUỸ ĐẠO (KIỂM THỬ OFFLINE)
// ==========================================
function toggleSimulation() {
  const btn = document.getElementById("btnToggleSim");
  if (simTimer) {
    clearInterval(simTimer);
    simTimer = null;
    btn.textContent = "Chạy mô phỏng quỹ đạo";
    appendLog("[SIM] Đã dừng mô phỏng.");
    return;
  }

  resetAllCharts();
  btn.textContent = "Dừng mô phỏng";
  appendLog("[SIM] Bắt đầu mô phỏng bám quỹ đạo tròn R=100cm...");

  let t = 0;
  const R = 100;
  const wRef = 0.06;
  let x = 0, y = 0;

  simTimer = setInterval(() => {
    t += 0.1;
    const angle = Math.PI / 2 - wRef * t;
    const xref = R * Math.cos(angle);
    const yref = R * Math.sin(angle);

    const alpha = Math.min(1, t / 22);
    x = xref * alpha;
    y = yref * alpha;

    const ex = xref - x;
    const ey = yref - y;
    const eth = Math.max(0, 90 * (1 - alpha));

    const noise = (Math.random() - 0.5) * 0.015;
    const vc = t < 22 ? 0.12 - 0.06 * (t / 22) : 0.06;
    const wc = (t < 22 ? 0.21 - 0.15 * (t / 22) : 0.06) + noise;

    pushTelemetryPoint({
      t, xref, yref, x, y, ex, ey, eth,
      vc, wc,
      v: vc + (Math.random() - 0.5) * 0.003,
      w: wc + (Math.random() - 0.5) * 0.01
    });
  }, 100);
}

// ==========================================
// 10. KẾT NỐI WEBSOCKET NHẬN LỆNH TỪ ĐIỆN THOẠI JOYSTICK
// ==========================================
function initPhoneWebSocket() {
  try {
    const proto = window.location.protocol === "https:" ? "wss:" : "ws:";
    const wsUrl = `${proto}//${window.location.host}/ws?session=${encodeURIComponent(sessionId)}&role=pc`;
    relaySocket = new WebSocket(wsUrl);

    const statusText = document.getElementById("qrStatusText");
    const joyBadge = document.getElementById("joystickDataBadge");

    relaySocket.onmessage = (event) => {
      try {
        const msg = JSON.parse(event.data);

        if (msg.type === "status") {
          if (msg.phoneConnected) {
            statusText.textContent = "Điện thoại đã kết nối sẵn sàng!";
            statusText.style.color = "#059669";
          } else {
            statusText.textContent = "Đang chờ điện thoại quét mã...";
            statusText.style.color = "";
            joyBadge.textContent = "Chưa có dữ liệu Joystick";
          }
        }

        if (msg.type === "joy") {
          joyBadge.textContent = `v: ${msg.v.toFixed(2)} m/s | w: ${msg.w.toFixed(2)} rad/s`;
          if (currentMode === "MANUAL") {
            sendSerialCommand({
              mode: "MANUAL",
              v: msg.v,
              w: msg.w
            });
          }
        }

        if (msg.type === "estop") {
          stopVideoRecording();
          sendSerialCommand({ cmd: "STOP" });
        }
      } catch (_) {}
    };

    relaySocket.onclose = () => {
      setTimeout(initPhoneWebSocket, 2000);
    };
  } catch (err) {
    appendLog(`[WARN] WebSocket chưa sẵn sàng: ${err.message}`);
  }
}

// ==========================================
// 11. GẮN SỰ KIỆN GIAO DIỆN & KHỞI CHẠY
// ==========================================
document.addEventListener("DOMContentLoaded", () => {
  if (!("serial" in navigator)) {
    document.getElementById("serialWarning").classList.remove("hidden");
  }

  document.getElementById("camXMin").value = camBounds.xMin;
  document.getElementById("camXMax").value = camBounds.xMax;
  document.getElementById("camYMin").value = camBounds.yMin;
  document.getElementById("camYMax").value = camBounds.yMax;
  updateCalibReadout();

  const settingsCanvas = document.getElementById("settingsCalibCanvas");
  settingsCanvas.width = 640;
  settingsCanvas.height = 360;
  initSettingsCalibrationHandlers();

  // Click lên khung đồ thị quỹ đạo trên Trang chủ để xem tọa độ (cm)
  const trajCanvas = document.getElementById("chartTrajectory");
  trajCanvas.addEventListener("click", (e) => {
    const area = chartTrajectory.chartArea;
    const xScale = chartTrajectory.scales.x;
    const yScale = chartTrajectory.scales.y;
    if (!area || !xScale || !yScale) return;

    const rect = trajCanvas.getBoundingClientRect();
    const px = e.clientX - rect.left;
    const py = e.clientY - rect.top;

    if (px < area.left || px > area.right || py < area.top || py > area.bottom) return;

    const realX = xScale.getValueForPixel(px);
    const realY = yScale.getValueForPixel(py);

    pickedMarker = { x: realX, y: realY };
    chartTrajectory.data.datasets[3].data = [pickedMarker];
    chartTrajectory.update("none");

    const badge = document.getElementById("pickedPointReadout");
    badge.textContent = `Điểm chọn: X=${realX.toFixed(1)} cm, Y=${realY.toFixed(1)} cm`;
    badge.classList.remove("hidden");
  });

  // Tạo QR code cho Joystick điện thoại
  document.getElementById("sessionCodeText").textContent = sessionId;
  const joystickUrl = `${window.location.origin}/joystick.html?session=${sessionId}`;
  if (typeof QRCode !== "undefined") {
    new QRCode(document.getElementById("qrcodeBox"), {
      text: joystickUrl,
      width: 140,
      height: 140
    });
  }

  // Tạo Link ngẫu nhiên & QR code cho Camera từ laptop khác
  renderRemoteCameraLinkAndQR();

  // Chuyển Tab Trang chủ / Cài đặt
  document.querySelectorAll(".tab-btn").forEach(btn => {
    btn.addEventListener("click", () => {
      document.querySelectorAll(".tab-btn, .view-section").forEach(el => el.classList.remove("active"));
      btn.classList.add("active");
      document.getElementById(btn.dataset.target).classList.add("active");
      if (btn.dataset.target === "view-home") {
        chartTrajectory.update("none");
      }
    });
  });

  // Nút START / STOP / RESET trên thanh điều hướng
  document.getElementById("btnStart").addEventListener("click", () => {
    sendSerialCommand({ cmd: "START" });
    startVideoRecording();
  });

  document.getElementById("btnStop").addEventListener("click", () => {
    sendSerialCommand({ cmd: "STOP" });
    stopVideoRecording();
  });

  document.getElementById("btnReset").addEventListener("click", () => {
    stopVideoRecording();
    resetAllCharts();
    pickedMarker = null;
    chartTrajectory.data.datasets[3].data = [];
    document.getElementById("pickedPointReadout").classList.add("hidden");
    sendSerialCommand({ cmd: "RESET" });
  });

  // Nút Bật / Tắt Camera gọn gàng trên Trang chủ
  document.getElementById("btnHomeToggleCamera").addEventListener("click", handleHomeToggleCamera);

  // Nút Kết nối COM & Mô phỏng
  document.getElementById("btnConnectSerial").addEventListener("click", () => {
    serialPort ? disconnectSerial() : connectSerial();
  });
  document.getElementById("btnToggleSim").addEventListener("click", toggleSimulation);
  document.getElementById("btnClearLog").addEventListener("click", () => {
    document.getElementById("serialConsole").textContent = "";
  });

  // Chuyển nguồn Camera trong Cài đặt: Máy này / Laptop khác
  document.querySelectorAll(".cam-src-btn").forEach(btn => {
    btn.addEventListener("click", () => {
      const src = btn.dataset.camsrc;
      setCameraSourceTab(src);
      if (src === "REMOTE" && remoteCameraConnected) {
        isCameraDisplayOn = true;
      } else if (src === "LOCAL" && localCameraStream) {
        isCameraDisplayOn = true;
      }
      syncCameraUIState();
    });
  });

  // Điều khiển Camera máy này trong Cài đặt
  document.getElementById("btnToggleCamera").addEventListener("click", () => {
    localCameraStream ? stopLocalCamera() : startLocalCamera();
  });

  document.getElementById("cameraDeviceSelect").addEventListener("change", () => {
    if (localCameraStream) {
      stopLocalCamera();
      startLocalCamera();
    }
  });

  // Sao chép link & tạo link ngẫu nhiên mới cho Camera laptop khác
  document.getElementById("btnCopyCamLink").addEventListener("click", async () => {
    const input = document.getElementById("remoteCamUrlInput");
    const btn = document.getElementById("btnCopyCamLink");
    try {
      await navigator.clipboard.writeText(input.value);
    } catch (_) {
      input.select();
      document.execCommand("copy");
    }
    const orig = btn.textContent;
    btn.textContent = "Đã chép!";
    setTimeout(() => { btn.textContent = orig; }, 1600);
  });

  document.getElementById("btnRegenCamLink").addEventListener("click", () => {
    closeRemotePeerConnection();
    remoteCameraConnected = false;
    hasRemoteFallbackFrame = false;
    camSessionId = "cosmo-cam" + Math.random().toString(36).substring(2, 7);
    renderRemoteCameraLinkAndQR();
    document.getElementById("remoteCamStatusText").textContent = "Đang chờ laptop khác mở link camera mới...";
    document.getElementById("remoteCamStatusText").style.color = "";
    syncCameraUIState();
    initRemoteCameraWebSocket();
    appendLog(`[CAM-REMOTE] Đã tạo link kết nối camera mới: ${camSessionId}`);
  });

  // Độ mờ lớp camera & thiết lập bắt điểm trong Cài đặt
  document.getElementById("camOpacitySlider").addEventListener("input", (e) => {
    const val = parseInt(e.target.value, 10);
    camOpacity = val / 100;
    document.getElementById("camOpacityVal").textContent = `${val}%`;
  });

  document.getElementById("btnApplyCamBounds").addEventListener("click", applyCameraBoundsFromInputs);
  document.getElementById("btnMatchNativeAspect").addEventListener("click", matchBoundsToNativeCameraAspect);

  document.getElementById("btnSequentialPick").addEventListener("click", () => {
    if (sequentialPickStep !== -1) {
      finishSequentialPick();
    } else {
      startSequentialPick();
    }
  });

  document.getElementById("btnResetCalib").addEventListener("click", () => {
    finishSequentialPick();
    calibCorners = [
      { u: 0.0, v: 0.0 },
      { u: 1.0, v: 0.0 },
      { u: 1.0, v: 1.0 },
      { u: 0.0, v: 1.0 }
    ];
    updateCalibReadout();
    saveCalibration();
    appendLog("[CAM] Đã đặt lại 4 điểm góc phủ toàn bộ khung hình gốc.");
  });

  // Chuyển chế độ Thủ công / Tự động và đồng bộ sang điện thoại
  document.querySelectorAll(".mode-btn").forEach(btn => {
    btn.addEventListener("click", () => {
      document.querySelectorAll(".mode-btn, .mode-panel").forEach(el => el.classList.remove("active"));
      btn.classList.add("active");
      currentMode = btn.dataset.mode;
      document.getElementById(currentMode === "MANUAL" ? "panel-manual" : "panel-auto").classList.add("active");
      sendSerialCommand({ mode: currentMode });

      if (relaySocket && relaySocket.readyState === WebSocket.OPEN) {
        relaySocket.send(JSON.stringify({ type: "mode", mode: currentMode }));
      }
    });
  });

  // Chọn quỹ đạo Vòng tròn / SỐ 8
  document.querySelectorAll(".traj-btn").forEach(btn => {
    btn.addEventListener("click", () => {
      document.querySelectorAll(".traj-btn").forEach(el => el.classList.remove("active"));
      btn.classList.add("active");
      currentTrajectory = btn.dataset.traj;
    });
  });

  // Gửi tham số quỹ đạo Tự động
  document.getElementById("btnSendTrajectory").addEventListener("click", () => {
    const radius = parseFloat(document.getElementById("inputRadius").value) || 100;
    const vRef = parseFloat(document.getElementById("inputRefVel").value) || 0.06;
    sendSerialCommand({
      mode: "AUTO",
      traj: currentTrajectory,
      R: radius,
      v: vRef
    });
  });

  if ("serial" in navigator) {
    navigator.serial.addEventListener("disconnect", () => {
      disconnectSerial();
    });
  }

  refreshCameraDevices();
  initPhoneWebSocket();
  initRemoteCameraWebSocket();
  requestAnimationFrame(cameraRenderLoop);
});
