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
let isSyncingChartScale = false;

// Lưu dữ liệu telemetry gần nhất để vẽ HUD khi ghi video
let latestTelemetry = {
  t: 0, xref: 0, yref: 0, x: 0, y: 0,
  ex: 0, ey: 0, eth: 0, vc: 0, wc: 0, v: 0, w: 0
};

// ==========================================
// 2. CẤU HÌNH CAMERA & HIỆU CHỈNH 4 ĐIỂM GÓC (GIỮ ĐÚNG TỶ LỆ 1:1)
// ==========================================
const STORAGE_KEY_CAM = "cosmo_agv_cam_calib_v2";

let cameraStream = null;
let isCalibratingOverlay = false;
let camOpacity = 0.85;
let pickedMarker = null;
let nativeCamWidth = 1280;
let nativeCamHeight = 720;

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

// Canvas nguồn giữ nguyên tỷ lệ khung hình thật của Camera (không ép 4:3)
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

// Tạo mã phiên độc lập ngẫu nhiên (vd: cosmo-7hpfez)
const sessionId = "cosmo-" + Math.random().toString(36).substring(2, 8);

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

// Plugin bảo toàn tỷ lệ đẳng hướng (1 cm X = 1 cm Y) và căn lớp Camera không bóp méo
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

    // Tính tỷ lệ px/cm đồng nhất cho cả 2 trục X và Y để hình ảnh & quỹ đạo không bị méo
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
    const calibCanvas = document.getElementById("calibrationCanvas");

    if (isCalibratingOverlay) {
      // Khi đang bắt điểm 4 góc trên Trang chủ: giữ nguyên tỷ lệ gốc (contain) của camera
      const videoAspect = (srcVideoCanvas.width || 16) / (srcVideoCanvas.height || 9);
      let fitW = areaW;
      let fitH = areaH;
      if (areaW / areaH > videoAspect) {
        fitH = areaH;
        fitW = areaH * videoAspect;
      } else {
        fitW = areaW;
        fitH = areaW / videoAspect;
      }
      const fitLeft = area.left + (areaW - fitW) / 2;
      const fitTop = area.top + (areaH - fitH) / 2;

      [camCanvas, calibCanvas].forEach(el => {
        if (!el) return;
        el.style.left = `${fitLeft}px`;
        el.style.top = `${fitTop}px`;
        el.style.width = `${fitW}px`;
        el.style.height = `${fitH}px`;
      });

      if (calibCanvas && (calibCanvas.width !== Math.round(fitW) || calibCanvas.height !== Math.round(fitH))) {
        calibCanvas.width = Math.max(1, Math.round(fitW));
        calibCanvas.height = Math.max(1, Math.round(fitH));
      }
    } else {
      // Chế độ hiển thị bình thường: đặt ảnh camera đã hiệu chỉnh vào đúng khung [xMin..xMax, yMin..yMax] theo tỷ lệ thật 1:1
      const leftPx = xScale.getPixelForValue(camBounds.xMin);
      const rightPx = xScale.getPixelForValue(camBounds.xMax);
      const topPx = yScale.getPixelForValue(camBounds.yMax);
      const bottomPx = yScale.getPixelForValue(camBounds.yMin);

      const boxW = Math.max(1, rightPx - leftPx);
      const boxH = Math.max(1, bottomPx - topPx);

      if (camCanvas) {
        camCanvas.style.left = `${leftPx}px`;
        camCanvas.style.top = `${topPx}px`;
        camCanvas.style.width = `${boxW}px`;
        camCanvas.style.height = `${boxH}px`;
      }
    }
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

// Đẩy 1 mẫu dữ liệu mới vào Ring Buffer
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
// 4. THUẬT TOÁN BIẾN ĐỔI PHỐI CẢNH (HOMOGRAPHY) & BẢO TOÀN TỶ LỆ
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

function renderWarpedCameraFrame(videoEl) {
  // Đồng bộ kích thước canvas nguồn đúng với độ phân giải thật của Camera (vd: 1280x720 -> 960x540)
  if (videoEl.videoWidth > 0 && videoEl.videoHeight > 0) {
    const scaleDown = Math.min(1, 960 / Math.max(videoEl.videoWidth, videoEl.videoHeight));
    const targetSrcW = Math.round(videoEl.videoWidth * scaleDown);
    const targetSrcH = Math.round(videoEl.videoHeight * scaleDown);
    if (srcVideoCanvas.width !== targetSrcW || srcVideoCanvas.height !== targetSrcH) {
      srcVideoCanvas.width = targetSrcW;
      srcVideoCanvas.height = targetSrcH;
    }
  }

  const srcW = srcVideoCanvas.width;
  const srcH = srcVideoCanvas.height;
  srcVideoCtx.drawImage(videoEl, 0, 0, srcW, srcH);

  // Nếu đang bắt điểm trên Trang chủ hoặc 4 góc đang phủ toàn khung hình gốc -> copy trực tiếp siêu nét, 0% méo
  if (isCalibratingOverlay || isFullFrameDefault()) {
    if (dstWarpCanvas.width !== srcW || dstWarpCanvas.height !== srcH) {
      dstWarpCanvas.width = srcW;
      dstWarpCanvas.height = srcH;
    }
    dstWarpCtx.drawImage(srcVideoCanvas, 0, 0, srcW, srcH);
    return;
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
}

// Vẽ khung 4 điểm góc lên canvas hiệu chỉnh (giữ đúng tỷ lệ gốc)
function drawCalibrationOverlay(canvasEl, drawVideoBg) {
  if (!canvasEl) return;
  const ctx = canvasEl.getContext("2d");
  const w = canvasEl.width;
  const h = canvasEl.height;
  if (w <= 1 || h <= 1) return;

  ctx.clearRect(0, 0, w, h);

  if (drawVideoBg) {
    if (cameraStream) {
      ctx.drawImage(srcVideoCanvas, 0, 0, w, h);
    } else {
      ctx.fillStyle = "#0f172a";
      ctx.fillRect(0, 0, w, h);
      ctx.fillStyle = "#94a3b8";
      ctx.font = "14px sans-serif";
      ctx.textAlign = "center";
      ctx.fillText("Bật Camera để xem trước đúng tỷ lệ và kéo 4 góc vùng hoạt động", w / 2, h / 2);
    }
  }

  const pts = calibCorners.map(c => ({ x: c.u * w, y: c.v * h }));

  ctx.save();
  ctx.beginPath();
  ctx.moveTo(pts[0].x, pts[0].y);
  for (let i = 1; i < 4; i++) ctx.lineTo(pts[i].x, pts[i].y);
  ctx.closePath();
  ctx.fillStyle = "rgba(16, 185, 129, 0.14)";
  ctx.fill();
  ctx.lineWidth = 2.5;
  ctx.strokeStyle = "#10b981";
  ctx.stroke();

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
  ctx.strokeStyle = "rgba(56, 189, 248, 0.8)";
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
    ctx.beginPath();
    ctx.arc(p.x, p.y, 10, 0, Math.PI * 2);
    ctx.fillStyle = idx === 0 ? "#ef4444" : "#3b82f6";
    ctx.fill();
    ctx.lineWidth = 2.5;
    ctx.strokeStyle = "#ffffff";
    ctx.stroke();

    ctx.font = "bold 11px monospace";
    const textW = ctx.measureText(labels[idx]).width;
    const labelX = Math.min(Math.max(6, p.x - textW / 2), w - textW - 10);
    const labelY = p.y > 26 ? p.y - 14 : p.y + 24;

    ctx.fillStyle = "rgba(15, 23, 42, 0.85)";
    ctx.fillRect(labelX - 4, labelY - 11, textW + 8, 15);
    ctx.fillStyle = "#f8fafc";
    ctx.textAlign = "left";
    ctx.fillText(labels[idx], labelX, labelY);
  });
  ctx.restore();
}

function attachCornerDragHandlers(canvasEl) {
  let draggingIdx = -1;

  const getNormPos = (e) => {
    const rect = canvasEl.getBoundingClientRect();
    const u = Math.min(1, Math.max(0, (e.clientX - rect.left) / rect.width));
    const v = Math.min(1, Math.max(0, (e.clientY - rect.top) / rect.height));
    return { u, v };
  };

  canvasEl.addEventListener("pointerdown", (e) => {
    const { u, v } = getNormPos(e);
    let minDist = 0.08;
    draggingIdx = -1;
    calibCorners.forEach((c, idx) => {
      const d = Math.hypot(c.u - u, c.v - v);
      if (d < minDist) {
        minDist = d;
        draggingIdx = idx;
      }
    });
    if (draggingIdx !== -1) {
      canvasEl.setPointerCapture(e.pointerId);
    }
  });

  canvasEl.addEventListener("pointermove", (e) => {
    if (draggingIdx === -1) return;
    const { u, v } = getNormPos(e);
    calibCorners[draggingIdx] = { u, v };
    updateCalibReadout();
  });

  const stopDrag = () => {
    if (draggingIdx !== -1) {
      draggingIdx = -1;
      saveCalibration();
    }
  };

  canvasEl.addEventListener("pointerup", stopDrag);
  canvasEl.addEventListener("pointercancel", stopDrag);
}

function updateCalibReadout() {
  const el = document.getElementById("calibCornerReadout");
  if (!el) return;
  const fmt = (c) => `(${Math.round(c.u * 100)}%,${Math.round(c.v * 100)}%)`;
  el.textContent = `1:${fmt(calibCorners[0])} 2:${fmt(calibCorners[1])} 3:${fmt(calibCorners[2])} 4:${fmt(calibCorners[3])}`;
}

// Vòng lặp kết xuất Camera + Ghi hình 30 FPS
function cameraRenderLoop() {
  const videoEl = document.getElementById("cameraVideo");
  const overlayCanvas = document.getElementById("cameraOverlayCanvas");
  const homeCalibCanvas = document.getElementById("calibrationCanvas");
  const settingsCalibCanvas = document.getElementById("settingsCalibCanvas");

  if (cameraStream && videoEl && videoEl.readyState >= 2) {
    renderWarpedCameraFrame(videoEl);

    if (overlayCanvas) {
      if (overlayCanvas.width !== dstWarpCanvas.width || overlayCanvas.height !== dstWarpCanvas.height) {
        overlayCanvas.width = dstWarpCanvas.width;
        overlayCanvas.height = dstWarpCanvas.height;
      }
      const oCtx = overlayCanvas.getContext("2d");
      oCtx.clearRect(0, 0, overlayCanvas.width, overlayCanvas.height);
      oCtx.globalAlpha = camOpacity;
      oCtx.drawImage(dstWarpCanvas, 0, 0);
      oCtx.globalAlpha = 1.0;
    }

    if (mediaRecorder && mediaRecorder.state === "recording") {
      renderRecordingFrame();
    }
  }

  if (isCalibratingOverlay && homeCalibCanvas) {
    drawCalibrationOverlay(homeCalibCanvas, false);
  }

  if (settingsCalibCanvas) {
    drawCalibrationOverlay(settingsCalibCanvas, true);
  }

  requestAnimationFrame(cameraRenderLoop);
}

// Tổng hợp video đầu ra giữ nguyên tỷ lệ thật của vùng hoạt động (không bóp méo)
function renderRecordingFrame() {
  const W = recordCanvas.width;
  const H = recordCanvas.height;
  const hudH = 38;
  const viewH = H - hudH;

  recordCtx.fillStyle = "#0f172a";
  recordCtx.fillRect(0, 0, W, H);

  // 1. Vẽ ảnh camera đã hiệu chỉnh vào vùng dưới thanh HUD với tỷ lệ chuẩn
  recordCtx.drawImage(dstWarpCanvas, 0, hudH, W, viewH);

  // 2. Vẽ thanh thông số HUD ở mép trên video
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

  // 3. Vẽ trục tọa độ 0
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

  // 4. Vẽ đường Reference (xanh) và Tracking thực tế từ máy gửi (đỏ)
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
// 5. QUẢN LÝ THIẾT BỊ CAMERA & LƯU VIDEO KHI BẤM START
// ==========================================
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

// Tự động tính Xmin/Xmax theo đúng tỷ lệ khung hình gốc của Camera dựa trên Ymin..Ymax
function matchBoundsToNativeCameraAspect() {
  const yMin = parseFloat(document.getElementById("camYMin").value);
  const yMax = parseFloat(document.getElementById("camYMax").value);
  if (Number.isNaN(yMin) || Number.isNaN(yMax) || yMax <= yMin) return;

  const videoEl = document.getElementById("cameraVideo");
  const w = (videoEl && videoEl.videoWidth) ? videoEl.videoWidth : nativeCamWidth;
  const h = (videoEl && videoEl.videoHeight) ? videoEl.videoHeight : nativeCamHeight;
  const aspect = w / h;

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
  appendLog(`[CAM] Đã khớp khung tọa độ theo tỷ lệ gốc camera (${w}×${h}): X=[${newXMin}, ${newXMax}] cm.`);
}

async function startCamera() {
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

    cameraStream = await navigator.mediaDevices.getUserMedia(constraints);
    const videoEl = document.getElementById("cameraVideo");
    videoEl.srcObject = cameraStream;
    await videoEl.play();

    if (videoEl.videoWidth && videoEl.videoHeight) {
      updatePreviewAspectRatio(videoEl.videoWidth, videoEl.videoHeight);
    }

    await refreshCameraDevices();

    document.getElementById("cameraOverlayCanvas").classList.remove("hidden");
    document.getElementById("btnCalibrateOverlay").classList.remove("hidden");

    const camBadge = document.getElementById("camStatusBadge");
    camBadge.textContent = "Camera đang hoạt động";
    camBadge.classList.add("connected");

    const btnCam = document.getElementById("btnToggleCamera");
    btnCam.textContent = "Tắt Camera";
    btnCam.classList.replace("btn-primary", "btn-stop");

    chartTrajectory.update("none");
    appendLog(`[CAM] Đã kết nối camera (${videoEl.videoWidth}×${videoEl.videoHeight}) và giữ nguyên tỷ lệ thực.`);
  } catch (err) {
    appendLog(`[ERR] Không thể mở camera: ${err.message}`);
  }
}

function stopCamera() {
  stopVideoRecording(true);
  if (cameraStream) {
    cameraStream.getTracks().forEach(t => t.stop());
    cameraStream = null;
  }

  setCalibrateOverlayMode(false);
  document.getElementById("cameraOverlayCanvas").classList.add("hidden");
  document.getElementById("btnCalibrateOverlay").classList.add("hidden");

  const camBadge = document.getElementById("camStatusBadge");
  camBadge.textContent = "Chưa bật Camera";
  camBadge.classList.remove("connected");

  const btnCam = document.getElementById("btnToggleCamera");
  btnCam.textContent = "Bật Camera";
  btnCam.classList.replace("btn-stop", "btn-primary");
  appendLog("[CAM] Đã ngắt kết nối camera.");
}

function setCalibrateOverlayMode(active) {
  isCalibratingOverlay = active;
  const calibCanvas = document.getElementById("calibrationCanvas");
  const hint = document.getElementById("calibHint");
  const btnStartCal = document.getElementById("btnCalibrateOverlay");
  const btnDoneCal = document.getElementById("btnDoneCalibrate");

  if (active) {
    calibCanvas.classList.remove("hidden");
    hint.classList.remove("hidden");
    btnStartCal.classList.add("hidden");
    btnDoneCal.classList.remove("hidden");
    chartTrajectory.update("none");
  } else {
    calibCanvas.classList.add("hidden");
    hint.classList.add("hidden");
    if (cameraStream) btnStartCal.classList.remove("hidden");
    btnDoneCal.classList.add("hidden");
    saveCalibration();
    chartTrajectory.update("none");
  }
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

// Bắt đầu quay video tự động khi bấm nút START (giữ nguyên tỷ lệ hình ảnh)
function startVideoRecording() {
  if (!cameraStream) {
    appendLog("[INFO] Camera chưa bật — chỉ gửi lệnh START mà không ghi hình.");
    return;
  }
  if (mediaRecorder && mediaRecorder.state === "recording") return;

  try {
    // Cập nhật kích thước recordCanvas khớp đúng tỷ lệ spanX : spanY của vùng hoạt động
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
// 6. QUẢN LÝ WEB SERIAL API (CỔNG COM)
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
// 7. BỘ MÔ PHỎNG QUỸ ĐẠO (KIỂM THỬ OFFLINE)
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
// 8. KẾT NỐI WEBSOCKET NHẬN LỆNH TỪ ĐIỆN THOẠI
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
// 9. GẮN SỰ KIỆN GIAO DIỆN & KHỞI CHẠY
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
  attachCornerDragHandlers(settingsCanvas);
  attachCornerDragHandlers(document.getElementById("calibrationCanvas"));

  // Click lên khung đồ thị quỹ đạo để bắt điểm tọa độ thực tế (cm) theo trục đẳng hướng
  const trajCanvas = document.getElementById("chartTrajectory");
  trajCanvas.addEventListener("click", (e) => {
    if (isCalibratingOverlay) return;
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

  // Tạo QR code trỏ tới trang joystick kèm mã phiên
  document.getElementById("sessionCodeText").textContent = sessionId;
  const joystickUrl = `${window.location.origin}/joystick.html?session=${sessionId}`;
  if (typeof QRCode !== "undefined") {
    new QRCode(document.getElementById("qrcodeBox"), {
      text: joystickUrl,
      width: 140,
      height: 140
    });
  }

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

  // Nút Kết nối COM & Mô phỏng
  document.getElementById("btnConnectSerial").addEventListener("click", () => {
    serialPort ? disconnectSerial() : connectSerial();
  });
  document.getElementById("btnToggleSim").addEventListener("click", toggleSimulation);
  document.getElementById("btnClearLog").addEventListener("click", () => {
    document.getElementById("serialConsole").textContent = "";
  });

  // Điều khiển Camera & Bắt điểm vùng hoạt động
  document.getElementById("btnToggleCamera").addEventListener("click", () => {
    cameraStream ? stopCamera() : startCamera();
  });

  document.getElementById("cameraDeviceSelect").addEventListener("change", () => {
    if (cameraStream) {
      stopCamera();
      startCamera();
    }
  });

  document.getElementById("camOpacitySlider").addEventListener("input", (e) => {
    const val = parseInt(e.target.value, 10);
    camOpacity = val / 100;
    document.getElementById("camOpacityVal").textContent = `${val}%`;
  });

  document.getElementById("btnApplyCamBounds").addEventListener("click", applyCameraBoundsFromInputs);
  document.getElementById("btnMatchNativeAspect").addEventListener("click", matchBoundsToNativeCameraAspect);

  document.getElementById("btnResetCalib").addEventListener("click", () => {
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

  document.getElementById("btnCalibrateOverlay").addEventListener("click", () => {
    setCalibrateOverlayMode(true);
  });

  document.getElementById("btnDoneCalibrate").addEventListener("click", () => {
    setCalibrateOverlayMode(false);
    appendLog("[CAM] Đã khóa vùng hoạt động camera khớp tỷ lệ 1:1 với quỹ đạo bám.");
  });

  document.getElementById("btnGoCalibrateHome").addEventListener("click", async () => {
    if (!cameraStream) await startCamera();
    document.querySelectorAll(".tab-btn, .view-section").forEach(el => el.classList.remove("active"));
    document.querySelector('.tab-btn[data-target="view-home"]').classList.add("active");
    document.getElementById("view-home").classList.add("active");
    setCalibrateOverlayMode(true);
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
  requestAnimationFrame(cameraRenderLoop);
});
