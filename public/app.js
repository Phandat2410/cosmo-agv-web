import {Safety} from "./core/safety.js";
import {SerialQueue} from "./core/serial.js";
import {parseLine} from "./core/protocol.js";
const safety = new Safety();
const serialQueue = new SerialQueue(err => { safety.lock("FAULT"); controlLease=null; publishControl(); appendLog("[ERR] " + err.message); });
let readTask, serialBusy=false, lastTelemetryAt=-Infinity, lastCameraAt=-Infinity;
const randomHex=()=>Array.from(crypto.getRandomValues(new Uint8Array(16)),n=>n.toString(16).padStart(2,"0")).join("");
const ownerToken=randomHex();
const robotSession=randomHex();
let controlLease=null,phoneConnected=false;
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
// 2. CẤU HÌNH CAMERA CỐ ĐỊNH TỶ LỆ & ĐIỂM CHỌN TRONG CÀI ĐẶT
// ==========================================
const STORAGE_KEY_CAM = "cosmo_agv_cam_calib_v4";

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
let nativeCamWidth = 1280;
let nativeCamHeight = 720;

// Chế độ khóa tỷ lệ khung hình cố định: "16:9" | "4:3" | "1:1" | "NATIVE"
let lockedAspectMode = "16:9";
let lastEditedAxis = "Y";

// Trạng thái bắt điểm 4 góc & Điểm chọn (chỉ nằm trong tab Cài đặt)
let sequentialPickStep = -1; // -1: tắt, 0..3: đang chờ click góc 1..4
let activeDragCornerIdx = -1;
let isPickingTestPoint = false;
let isDraggingPickedPoint = false;
let pickedPointNorm = null; // { u, v } tọa độ chuẩn hóa [0..1] trên khung camera cố định tỷ lệ
let hoverPointerPos = null; // { u, v } để hiện kính lúp 2.5x căn điểm

// Giới hạn vùng hoạt động thực tế (cm) mặc định chuẩn 16:9 (320 x 180 cm)
let camBounds = {
  xMin: -160,
  xMax: 160,
  yMin: -90,
  yMax: 90
};

// 4 điểm góc chuẩn hóa [0..1] trên khung hình camera cố định tỷ lệ:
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

function getLockedAspectRatio() {
  if (lockedAspectMode === "16:9") return 16 / 9;
  if (lockedAspectMode === "4:3") return 4 / 3;
  if (lockedAspectMode === "1:1") return 1.0;
  if (lockedAspectMode === "NATIVE") {
    return (nativeCamWidth && nativeCamHeight) ? (nativeCamWidth / nativeCamHeight) : (16 / 9);
  }
  return 16 / 9;
}

function getLockedAspectLabel() {
  if (lockedAspectMode === "NATIVE") {
    return `Gốc Cam (${nativeCamWidth}×${nativeCamHeight})`;
  }
  return lockedAspectMode;
}

function loadSavedCalibration() {
  try {
    const raw = localStorage.getItem(STORAGE_KEY_CAM);
    if (!raw) return;
    const saved = JSON.parse(raw);
    if (saved.aspectMode && ["16:9", "4:3", "1:1", "NATIVE"].includes(saved.aspectMode)) {
      lockedAspectMode = saved.aspectMode;
    }
    if (saved.bounds) camBounds = { ...camBounds, ...saved.bounds };
    if (Array.isArray(saved.corners) && saved.corners.length === 4) {
      calibCorners = saved.corners;
    }
    if (saved.pickedPoint && typeof saved.pickedPoint.u === "number" && typeof saved.pickedPoint.v === "number") {
      pickedPointNorm = saved.pickedPoint;
    }
  } catch (_) {}
}

function saveCalibration() {
  try {
    localStorage.setItem(STORAGE_KEY_CAM, JSON.stringify({
      aspectMode: lockedAspectMode,
      bounds: camBounds,
      corners: calibCorners,
      pickedPoint: pickedPointNorm
    }));
  } catch (_) {}
}

loadSavedCalibration();

// Canvas nguồn khóa đúng tỷ lệ khung hình đã chọn (không bao giờ bị bóp méo)
const srcVideoCanvas = document.createElement("canvas");
srcVideoCanvas.width = 960;
srcVideoCanvas.height = 540;
const srcVideoCtx = srcVideoCanvas.getContext("2d", { willReadFrequently: true });

// Canvas đích giữ đúng tỷ lệ hình học thực tế (spanX : spanY)
const dstWarpCanvas = document.createElement("canvas");
dstWarpCanvas.width = 640;
dstWarpCanvas.height = 360;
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
recordCanvas.height = 578;
const recordCtx = recordCanvas.getContext("2d");

let mediaRecorder = null;
let recordedChunks = [];
let recStartTime = 0;
let recTimerInterval = null;

// Tạo mã phiên độc lập cho Joystick & mã phiên ngẫu nhiên riêng cho Camera từ laptop khác
const sessionId = "cosmo-" + randomHex();
let camSessionId = "cosmo-cam" + randomHex();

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

// Plugin bảo toàn tỷ lệ đẳng hướng (1 cm X = 1 cm Y) và khóa lớp Camera vào đúng vùng [xMin..xMax, yMin..yMax]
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

// Đồ thị 1: Quỹ đạo bám (Scatter X-Y đẳng hướng, gọn gàng trên Trang chủ)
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
}, 100);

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
// 4. THUẬT TOÁN PHỐI CẢNH, KHÓA KHUNG TỶ LỆ & ĐIỂM CHỌN (CÀI ĐẶT)
// ==========================================
function computeRectToQuadHomography(W, H, quad) {
  if(!quad||quad.length!==4||!quad.every(p=>Number.isFinite(p.u)&&Number.isFinite(p.v)))return null;
  const cross=quad.map((a,i)=>{const b=quad[(i+1)%4],c=quad[(i+2)%4];return (b.u-a.u)*(c.v-b.v)-(b.v-a.v)*(c.u-b.u);});
  if(!cross.every(v=>v>1e-6))return null;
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

    const pivot = A[i][i];
    if(Math.abs(pivot)<1e-12)return null;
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

function invert3x3(m) {
  const [a, b, c, d, e, f, g, h, i] = m;
  const c00 = e * i - f * h;
  const c01 = -(d * i - f * g);
  const c02 = d * h - e * g;
  const c10 = -(b * i - c * h);
  const c11 = a * i - c * g;
  const c12 = -(a * h - b * g);
  const c20 = b * f - c * e;
  const c21 = -(a * f - c * d);
  const c22 = a * e - b * d;
  const det = a * c00 + b * c01 + c * c02;
  if (Math.abs(det) < 1e-12) return null;
  const invDet = 1.0 / det;
  return [
    c00 * invDet, c10 * invDet, c20 * invDet,
    c01 * invDet, c11 * invDet, c21 * invDet,
    c02 * invDet, c12 * invDet, c22 * invDet
  ];
}

// Chuyển đổi tọa độ điểm chọn (u, v) trên khung camera sang tọa độ thực tế (X, Y) theo cm
function cameraNormToRealCm(u, v) {
  const H = computeRectToQuadHomography(1, 1, calibCorners);
  if(!H)return {x:NaN,y:NaN,s:NaN,t:NaN,insideBounds:false};
  const Hinv = invert3x3(H);
  let s = u;
  let t = v;
  if (Hinv) {
    const den = Hinv[6] * u + Hinv[7] * v + Hinv[8] || 1e-9;
    s = (Hinv[0] * u + Hinv[1] * v + Hinv[2]) / den;
    t = (Hinv[3] * u + Hinv[4] * v + Hinv[5]) / den;
  }
  const realX = camBounds.xMin + s * (camBounds.xMax - camBounds.xMin);
  const realY = camBounds.yMax - t * (camBounds.yMax - camBounds.yMin);
  return {
    x: realX,
    y: realY,
    s,
    t,
    insideBounds: s >= -0.001 && s <= 1.001 && t >= -0.001 && t <= 1.001
  };
}

function updateSettingsPickedPointReadout() {
  const readoutEl = document.getElementById("settingsPickedPointReadout");
  const clearBtn = document.getElementById("btnClearPickedPoint");
  if (!readoutEl) return;

  if (!pickedPointNorm) {
    readoutEl.textContent = "Chưa chọn điểm (bấm \"Điểm chọn\" rồi click lên khung hình)";
    if (clearBtn) clearBtn.classList.add("hidden");
    return;
  }

  const real = cameraNormToRealCm(pickedPointNorm.u, pickedPointNorm.v);
  const scopeNote = real.insideBounds ? "" : " [Ngoài 4 góc]";
  readoutEl.textContent = `X = ${real.x.toFixed(1)} cm | Y = ${real.y.toFixed(1)} cm (Khung: ${Math.round(pickedPointNorm.u * 100)}%, ${Math.round(pickedPointNorm.v * 100)}%)${scopeNote}`;
  if (clearBtn) clearBtn.classList.remove("hidden");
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

// Vẽ nguồn video vào canvas tỷ lệ cố định theo chế độ cover (cắt đều viền thừa, tuyệt đối không bóp méo)
function drawSourceCoverToLockedCanvas(source, srcW, srcH) {
  const targetRatio = getLockedAspectRatio();
  const targetW = 960;
  const targetH = Math.max(120, Math.round(targetW / targetRatio));
  if (srcVideoCanvas.width !== targetW || srcVideoCanvas.height !== targetH) {
    srcVideoCanvas.width = targetW;
    srcVideoCanvas.height = targetH;
  }

  const rawRatio = srcW / srcH;
  let sx = 0, sy = 0, sw = srcW, sh = srcH;
  if (Math.abs(rawRatio - targetRatio) > 0.005) {
    if (rawRatio > targetRatio) {
      sw = srcH * targetRatio;
      sx = (srcW - sw) / 2;
    } else {
      sh = srcW / targetRatio;
      sy = (srcH - sh) / 2;
    }
  }

  srcVideoCtx.drawImage(source, sx, sy, sw, sh, 0, 0, targetW, targetH);
}

function pullSourceFrameToCanvas() {
  if (activeCamSource === "LOCAL") {
    const videoEl = document.getElementById("cameraVideo");
    if (!localCameraStream || !videoEl || videoEl.readyState < 2) return false;
    if (videoEl.videoWidth > 0 && videoEl.videoHeight > 0) {
      recordNativeCameraResolution(videoEl.videoWidth, videoEl.videoHeight);
      drawSourceCoverToLockedCanvas(videoEl, videoEl.videoWidth, videoEl.videoHeight);
      return true;
    }
    return false;
  }

  // Nguồn từ Laptop khác (WebRTC ưu tiên, tự chuyển WebSocket JPEG nếu mạng chặn P2P)
  const remoteVid = document.getElementById("remoteCameraVideo");
  if (remoteWebRtcActive && remoteVid && remoteVid.readyState >= 2) {
    if (remoteVid.videoWidth > 0 && remoteVid.videoHeight > 0) {
      recordNativeCameraResolution(remoteVid.videoWidth, remoteVid.videoHeight);
      drawSourceCoverToLockedCanvas(remoteVid, remoteVid.videoWidth, remoteVid.videoHeight);
      return true;
    }
    return false;
  }

  if (hasRemoteFallbackFrame && remoteFallbackImg.complete && remoteFallbackImg.naturalWidth > 0) {
    const w = remoteFallbackImg.naturalWidth;
    const h = remoteFallbackImg.naturalHeight;
    recordNativeCameraResolution(w, h);
    drawSourceCoverToLockedCanvas(remoteFallbackImg, w, h);
    return true;
  }

  return false;
}

function renderWarpedCameraFrame() {
  const hasFrame = pullSourceFrameToCanvas();
  if (!hasFrame) return false;

  const srcW = srcVideoCanvas.width;
  const srcH = srcVideoCanvas.height;

  // Luôn giữ dstWarpCanvas đúng tỷ lệ khung hình cố định (spanX : spanY)
  syncWarpCanvasAspect();
  const dstW = dstWarpCanvas.width;
  const dstH = dstWarpCanvas.height;

  if (isFullFrameDefault()) {
    dstWarpCtx.drawImage(srcVideoCanvas, 0, 0, srcW, srcH, 0, 0, dstW, dstH);
    return true;
  }

  const H = computeRectToQuadHomography(dstW, dstH, calibCorners);
  if(!H)return false;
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

// Vẽ khung bắt điểm 4 góc + Điểm chọn trong tab Cài đặt (kèm kính lúp 2.5x)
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
    ctx.fillText(`Khung tỷ lệ cố định ${getLockedAspectLabel()} — Bật Camera để xem hình thực tế`, w / 2, h / 2);
  }

  const pts = calibCorners.map(c => ({ x: c.u * w, y: c.v * h }));

  ctx.save();
  // Đa giác vùng hoạt động thực tế
  ctx.beginPath();
  ctx.moveTo(pts[0].x, pts[0].y);
  for (let i = 1; i < 4; i++) ctx.lineTo(pts[i].x, pts[i].y);
  ctx.closePath();
  ctx.fillStyle = "rgba(16, 185, 129, 0.13)";
  ctx.fill();
  ctx.lineWidth = 2.5;
  ctx.strokeStyle = "#10b981";
  ctx.stroke();

  // Đường chữ thập nối tâm 4 cạnh giúp căn thẳng hàng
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

    // Tâm chữ thập bên trong nút tròn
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

  // Vẽ Điểm chọn trên khung hình Cài đặt (nếu đã chọn)
  if (pickedPointNorm) {
    const px = pickedPointNorm.u * w;
    const py = pickedPointNorm.v * h;
    const real = cameraNormToRealCm(pickedPointNorm.u, pickedPointNorm.v);

    // Vòng sáng ngoài & tâm ngắm chữ thập
    ctx.beginPath();
    ctx.arc(px, py, 13, 0, Math.PI * 2);
    ctx.fillStyle = "rgba(245, 158, 11, 0.25)";
    ctx.fill();
    ctx.lineWidth = 2.2;
    ctx.strokeStyle = "#f59e0b";
    ctx.stroke();

    ctx.beginPath();
    ctx.moveTo(px - 17, py);
    ctx.lineTo(px + 17, py);
    ctx.moveTo(px, py - 17);
    ctx.lineTo(px, py + 17);
    ctx.strokeStyle = "#fbbf24";
    ctx.lineWidth = 2;
    ctx.stroke();

    ctx.beginPath();
    ctx.arc(px, py, 3.5, 0, Math.PI * 2);
    ctx.fillStyle = "#ffffff";
    ctx.fill();

    const pickText = `Điểm chọn: (${real.x.toFixed(1)}, ${real.y.toFixed(1)}) cm`;
    ctx.font = "bold 11.5px monospace";
    const tw = ctx.measureText(pickText).width;
    const lx = Math.min(Math.max(6, px - tw / 2), w - tw - 12);
    const ly = py < h - 32 ? py + 28 : py - 18;

    ctx.fillStyle = "rgba(120, 53, 15, 0.94)";
    ctx.fillRect(lx - 5, ly - 12, tw + 10, 17);
    ctx.strokeStyle = "#fbbf24";
    ctx.lineWidth = 1;
    ctx.strokeRect(lx - 5, ly - 12, tw + 10, 17);
    ctx.fillStyle = "#fef3c7";
    ctx.textAlign = "left";
    ctx.fillText(pickText, lx, ly);
  }

  // Vẽ kính lúp phóng đại 2.5x ở góc đối diện khi kéo góc, bắt 4 góc hoặc chọn/kéo Điểm chọn
  let focusNorm = null;
  if (activeDragCornerIdx !== -1) {
    focusNorm = calibCorners[activeDragCornerIdx];
  } else if (isDraggingPickedPoint && pickedPointNorm) {
    focusNorm = pickedPointNorm;
  } else if ((sequentialPickStep !== -1 || isPickingTestPoint) && hoverPointerPos) {
    focusNorm = hoverPointerPos;
  }

  if (focusNorm && feedAvailable) {
    const loupeSize = 118;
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

    // 1. Chế độ bắt lần lượt 4 góc (1 -> 2 -> 3 -> 4)
    if (sequentialPickStep >= 0 && sequentialPickStep < 4) {
      calibCorners[sequentialPickStep] = { u, v };
      updateCalibReadout();
      updateSettingsPickedPointReadout();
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

    // 2. Chế độ Điểm chọn (đo tọa độ thực tế cm ngay trong Cài đặt)
    if (isPickingTestPoint) {
      pickedPointNorm = { u, v };
      isDraggingPickedPoint = true;
      updateSettingsPickedPointReadout();
      saveCalibration();
      canvasEl.setPointerCapture(e.pointerId);
      return;
    }

    // 3. Kéo thả Điểm chọn đã có sẵn trên khung hình Cài đặt
    if (pickedPointNorm && Math.hypot(pickedPointNorm.u - u, pickedPointNorm.v - v) < 0.055) {
      isDraggingPickedPoint = true;
      canvasEl.setPointerCapture(e.pointerId);
      return;
    }

    // 4. Kéo thả trực tiếp 1 trong 4 điểm góc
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

    if (isDraggingPickedPoint) {
      pickedPointNorm = { u, v };
      updateSettingsPickedPointReadout();
      return;
    }

    if (activeDragCornerIdx !== -1) {
      calibCorners[activeDragCornerIdx] = { u, v };
      updateCalibReadout();
      updateSettingsPickedPointReadout();
      return;
    }

    if (sequentialPickStep !== -1 || isPickingTestPoint) {
      canvasEl.style.cursor = "crosshair";
      return;
    }

    const nearPicked = pickedPointNorm && Math.hypot(pickedPointNorm.u - u, pickedPointNorm.v - v) < 0.055;
    const nearAnyCorner = calibCorners.some(c => Math.hypot(c.u - u, c.v - v) < 0.06);
    canvasEl.style.cursor = (nearPicked || nearAnyCorner) ? "grab" : "default";
  });

  const stopDrag = () => {
    if (isDraggingPickedPoint) {
      isDraggingPickedPoint = false;
      saveCalibration();
      if (pickedPointNorm) {
        const real = cameraNormToRealCm(pickedPointNorm.u, pickedPointNorm.v);
        appendLog(`[CAM] Điểm chọn: X=${real.x.toFixed(1)} cm, Y=${real.y.toFixed(1)} cm`);
      }
    }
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
  finishPointPickMode();
  sequentialPickStep = 0;
  document.getElementById("settingsCalibBox").classList.add("picking-active");
  const btn = document.getElementById("btnSequentialPick");
  btn.textContent = "Hủy bắt 4 góc";
  btn.classList.replace("btn-start", "btn-stop");
  updateSequentialPickPrompt();
}

function finishSequentialPick() {
  sequentialPickStep = -1;
  document.getElementById("settingsCalibBox").classList.remove("picking-active");
  const btn = document.getElementById("btnSequentialPick");
  btn.textContent = "Bắt lần lượt 4 góc";
  btn.classList.replace("btn-stop", "btn-start");
  if (!isPickingTestPoint) {
    document.getElementById("calibGuideText").textContent = "Kéo 4 góc (1→4) hoặc bấm \"Điểm chọn\" để đo tọa độ (cm)";
  }
}

function startPointPickMode() {
  finishSequentialPick();
  isPickingTestPoint = true;
  document.getElementById("settingsCalibBox").classList.add("point-picking-active");
  const btn = document.getElementById("btnPickTestPoint");
  btn.textContent = "Xong Điểm chọn";
  btn.classList.add("active-pick");
  document.getElementById("calibGuideText").textContent = "Click hoặc kéo trên khung hình để lấy tọa độ thực tế (cm)";
}

function finishPointPickMode() {
  isPickingTestPoint = false;
  isDraggingPickedPoint = false;
  document.getElementById("settingsCalibBox").classList.remove("point-picking-active");
  const btn = document.getElementById("btnPickTestPoint");
  if (btn) {
    btn.textContent = "Điểm chọn (đo tọa độ)";
    btn.classList.remove("active-pick");
  }
  if (sequentialPickStep === -1) {
    document.getElementById("calibGuideText").textContent = "Kéo 4 góc (1→4) hoặc bấm \"Điểm chọn\" để đo tọa độ (cm)";
  }
}

function updateSequentialPickPrompt() {
  const names = [
    `Click chọn Góc 1: Trên-Trái (${camBounds.xMin}, ${camBounds.yMax})`,
    `Click chọn Góc 2: Trên-Phải (${camBounds.xMax}, ${camBounds.yMax})`,
    `Click chọn Góc 3: Dưới-Phải (${camBounds.xMax}, ${camBounds.yMin})`,
    `Click chọn Góc 4: Dưới-Trái (${camBounds.xMin}, ${camBounds.yMin})`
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
let lastVideoTime=-1,lastVideoSource=null,lastRender=0;
function cameraRenderLoop(now=performance.now()) {
  if(now-lastRender<66){requestAnimationFrame(cameraRenderLoop);return;}lastRender=now;
  const vid=document.getElementById(activeCamSource==="LOCAL"?"cameraVideo":"remoteCameraVideo");
  if(vid?.srcObject&&vid.readyState>=2&&(vid!==lastVideoSource||vid.currentTime!==lastVideoTime)){lastVideoSource=vid;lastVideoTime=vid.currentTime;lastCameraAt=now;}
  const preview=document.getElementById("cameraPreview");
  if(preview){const ctx=preview.getContext("2d");ctx.clearRect(0,0,preview.width,preview.height);if(now-lastCameraAt<1500){if(activeCamSource==="REMOTE"&&!remoteWebRtcActive&&hasRemoteFallbackFrame)ctx.drawImage(remoteFallbackImg,0,0,preview.width,preview.height);else if(vid?.readyState>=2){const scale=Math.min(preview.width/vid.videoWidth,preview.height/vid.videoHeight);const w=vid.videoWidth*scale,h=vid.videoHeight*scale;ctx.drawImage(vid,(preview.width-w)/2,(preview.height-h)/2,w,h);}}}
  if(now-lastCameraAt>=1500){const c=document.getElementById("cameraOverlayCanvas");c?.getContext("2d").clearRect(0,0,c.width,c.height);}
  const overlayCanvas = document.getElementById("cameraOverlayCanvas");
  const frameReady = now-lastCameraAt<1500 && renderWarpedCameraFrame();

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

  // Luôn cập nhật khung bắt điểm & Điểm chọn trong Cài đặt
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
// 5. QUẢN LÝ CAMERA MÁY NÀY, CAMERA LAPTOP KHÁC & ĐỒNG BỘ TỶ LỆ CỐ ĐỊNH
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

function recordNativeCameraResolution(w, h) {
  if (!w || !h) return;
  if (nativeCamWidth === w && nativeCamHeight === h) return;
  nativeCamWidth = w;
  nativeCamHeight = h;

  const badge = document.getElementById("camNativeResBadge");
  if (badge) {
    const ratio = (w / h).toFixed(2);
    badge.textContent = `Cam gốc: ${w}×${h} (${ratio}:1)`;
  }

  if (lockedAspectMode === "NATIVE") {
    syncLockedCameraAspect(lastEditedAxis, true);
  }
}

// Khóa cứng khung tỷ lệ Camera trên cả Trang chủ & Cài đặt để không bao giờ bị bóp méo
function syncLockedCameraAspect(keepAxis = "Y", shouldSave = true) {
  const ratio = getLockedAspectRatio();

  document.querySelectorAll(".ratio-btn").forEach(btn => {
    btn.classList.toggle("active", btn.dataset.ratio === lockedAspectMode);
  });

  const lockedBadge = document.getElementById("camLockedRatioBadge");
  if (lockedBadge) {
    lockedBadge.textContent = `Khung cố định: ${getLockedAspectLabel()}`;
  }

  // Khóa tỷ lệ khung hình xem trước trong Cài đặt
  const box = document.getElementById("settingsCalibBox");
  const canvas = document.getElementById("settingsCalibCanvas");
  if (box) {
    box.style.aspectRatio = lockedAspectMode === "NATIVE"
      ? `${nativeCamWidth} / ${nativeCamHeight}`
      : lockedAspectMode.replace(":", " / ");
  }
  if (canvas) {
    canvas.width = 800;
    canvas.height = Math.max(120, Math.round(800 / ratio));
  }

  // Đồng bộ trục X và Y theo đúng tỷ lệ đã khóa
  if (keepAxis === "X") {
    const spanX = Math.max(10, camBounds.xMax - camBounds.xMin);
    const centerY = (camBounds.yMin + camBounds.yMax) / 2;
    const spanY = spanX / ratio;
    camBounds.yMin = Number((centerY - spanY / 2).toFixed(1));
    camBounds.yMax = Number((centerY + spanY / 2).toFixed(1));
  } else {
    const spanY = Math.max(10, camBounds.yMax - camBounds.yMin);
    const centerX = (camBounds.xMin + camBounds.xMax) / 2;
    const spanX = spanY * ratio;
    camBounds.xMin = Number((centerX - spanX / 2).toFixed(1));
    camBounds.xMax = Number((centerX + spanX / 2).toFixed(1));
  }

  const xMinEl = document.getElementById("camXMin");
  const xMaxEl = document.getElementById("camXMax");
  const yMinEl = document.getElementById("camYMin");
  const yMaxEl = document.getElementById("camYMax");
  if (xMinEl) xMinEl.value = camBounds.xMin;
  if (xMaxEl) xMaxEl.value = camBounds.xMax;
  if (yMinEl) yMinEl.value = camBounds.yMin;
  if (yMaxEl) yMaxEl.value = camBounds.yMax;

  syncWarpCanvasAspect();
  chartTrajectory.options.scales.x.min = camBounds.xMin;
  chartTrajectory.options.scales.x.max = camBounds.xMax;
  chartTrajectory.options.scales.y.min = camBounds.yMin;
  chartTrajectory.options.scales.y.max = camBounds.yMax;
  chartTrajectory.update("none");

  updateSettingsPickedPointReadout();
  if (shouldSave) saveCalibration();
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
      recordNativeCameraResolution(videoEl.videoWidth, videoEl.videoHeight);
    }

    await refreshCameraDevices();
    activeCamSource = "LOCAL";
    setCameraSourceTab("LOCAL");
    isCameraDisplayOn = true;
    syncCameraUIState();

    appendLog(`[CAM] Đã bật camera máy này (${videoEl.videoWidth}×${videoEl.videoHeight}) — Khung khóa cố định ${getLockedAspectLabel()}.`);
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
  syncLockedCameraAspect(lastEditedAxis, true);
  appendLog(`[CAM] Đã áp dụng tọa độ khóa tỷ lệ ${getLockedAspectLabel()}: X=[${camBounds.xMin}, ${camBounds.xMax}] cm, Y=[${camBounds.yMin}, ${camBounds.yMax}] cm.`);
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
  remoteWebRtcActive = false; lastCameraAt=-Infinity;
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
        remoteWebRtcActive=false; lastCameraAt=-Infinity;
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
    const wsUrl = `${proto}//${window.location.host}/ws?session=${encodeURIComponent(currentCamSession)}&role=pc&owner=${ownerToken}&kind=camera`;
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

        if(msg.type==="cam_stopped"){closeRemotePeerConnection();hasRemoteFallbackFrame=false;lastCameraAt=-Infinity;remoteCameraConnected=false;syncCameraUIState();}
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
            hasRemoteFallbackFrame = true; lastCameraAt=performance.now();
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
        closeRemotePeerConnection();hasRemoteFallbackFrame=false;remoteCameraConnected=false;lastCameraAt=-Infinity;syncCameraUIState();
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
  const box=document.getElementById("serialConsole");
  box.textContent=(box.textContent+"\n"+String(msg).slice(0,500)).split("\n").slice(-500).join("\n");box.scrollTop=box.scrollHeight;
}
function stopRobot(state="STOP_REQUESTED") {
  safety.lock(state); controlLease=null; stopVideoRecording();
  const sent=serialPort?sendSerialCommand({cmd:"STOP"},true):Promise.resolve(false);
  if(!serialPort&&!safety.estop)safety.disconnect();
  publishControl();return sent;
}
function publishControl(){if(relaySocket?.readyState===WebSocket.OPEN)relaySocket.send(JSON.stringify({type:"control",enabled:safety.state==="RUNNING_MANUAL",mode:currentMode,lease:controlLease}));}
async function connectSerial(){
  if(serialBusy||serialPort||simTimer)return;
  if(!navigator.serial){document.getElementById("serialWarning").classList.remove("hidden");return;}
  serialBusy=true;let port;
  try{port=await navigator.serial.requestPort();const baudRate=Number(document.getElementById("baudRateSelect").value);await port.open({baudRate});serialPort=port;serialQueue.attach(port.writable.getWriter());safety.connect();lastTelemetryAt=-Infinity;resetAllCharts();updateConnectionUI(true,baudRate);keepReading=true;readTask=readSerialLoop(port);await sendSerialCommand({cmd:"STOP"},true);appendLog("[INFO] COM mở; chờ status từ firmware.");}
  catch(err){appendLog("[ERR] "+err.message);if(port){await serialQueue.close();try{await port.close();}catch{}}serialPort=null;safety.disconnect();updateConnectionUI(false);}finally{serialBusy=false;}
}
async function disconnectSerial(){if(serialBusy||!serialPort)return;serialBusy=true;const port=serialPort;await Promise.race([stopRobot(),new Promise(r=>setTimeout(r,300))]);keepReading=false;try{await serialReader?.cancel();await readTask;await serialQueue.close();await port.close();}catch(err){appendLog("[ERR] "+err.message);}finally{serialPort=null;safety.disconnect();updateConnectionUI(false);serialBusy=false;publishControl();}}
async function readSerialLoop(port){const reader=port.readable.getReader();serialReader=reader;const decoder=new TextDecoder();let buffer="";try{while(keepReading){const {value,done}=await reader.read();if(done)break;buffer+=decoder.decode(value,{stream:true});const lines=buffer.split("\n");buffer=lines.pop();if(buffer.length>8192)buffer="";for(const line of lines)parseTelemetryLine(line.trim());}}catch(err){appendLog("[ERR] RX "+err.message);}finally{reader.releaseLock();serialReader=null;if(keepReading){stopRobot("FAULT");setTimeout(disconnectSerial,0);}}}
function parseTelemetryLine(line){const m=parseLine(line);if(!m)return;if(m.type==="status"){const before=safety.state;if(safety.status(m)){safety.stopped(m);if(before!==safety.state&&(safety.state==="FAULT"||safety.state==="E_STOP"))stopRobot(safety.state);if(before!==safety.state)publishControl();}return;}if(m.type==="ack"){if(m.session!==robotSession)return;if(safety.ack(m)){if(safety.running){controlLease=randomHex();startVideoRecording();}}else if(safety.state==="FAULT"||safety.state==="E_STOP")stopRobot(safety.state);publishControl();return;}if(Object.hasOwn(m,"t")&&Number.isFinite(m.t)&&!simTimer&&!m.type){const fields=["t","xref","yref","x","y","ex","ey","eth","vc","wc","v","w"];if(fields.every(k=>Number.isFinite(m[k]))){lastTelemetryAt=performance.now();pushTelemetryPoint(m);}}else if(m.type==="diagnostics"){updateDiagnostics(m);}}
async function sendSerialCommand(payload,priority=false){if(!serialPort){appendLog("[REJECT] COM offline");return false;}const ok=await serialQueue.send(payload,priority);if(ok&&!Object.hasOwn(payload,"w"))appendLog("[TX] "+JSON.stringify(payload));return ok;}
function requestCommand(cmd){if(!serialPort||simTimer||serialBusy)return;if(cmd==="START"&&currentMode==="MANUAL"&&(!phoneConnected||relaySocket?.readyState!==WebSocket.OPEN)){appendLog("[REJECT] Chưa kết nối joystick");return;}const payload=safety.request(cmd);if(!payload){appendLog("[REJECT] "+cmd+" – chưa đủ điều kiện");return;}void sendSerialCommand({...payload,session:robotSession}).then(ok=>{if(!ok&&safety.pending?.seq===payload.seq)stopRobot("FAULT");});publishControl();}
function updateDiagnostics(m){for(const k of ["battery","lift_mm","rotation_deg","load_kg","can","brake","limit","fault"]){const el=document.getElementById("diag-"+k);if(el)el.textContent=typeof m[k]==="number"&&Number.isFinite(m[k])||typeof m[k]==="string"?String(m[k]).slice(0,80):"—";}lastDiagnosticsAt=performance.now();}
let lastDiagnosticsAt=-Infinity;
setInterval(()=>{if(safety.running&&safety.fresh&&!safety.timeout()&&serialPort&&!serialBusy)void serialQueue.send({cmd:"HEARTBEAT",session:robotSession});},100);
setInterval(()=>{if(safety.timeout())stopRobot("FAULT");const el=document.getElementById("safetyState");if(!el)return;el.textContent=safety.state;document.getElementById("globalSafety").textContent=safety.state;document.getElementById("dataSource").textContent=simTimer?"SIMULATION":serialPort?"REAL":"OFFLINE";document.getElementById("telemetryAge").textContent=simTimer?"SIM":performance.now()-lastTelemetryAt<1000?"LIVE":"STALE / OFFLINE";document.getElementById("cameraAge").textContent=performance.now()-lastCameraAt<1500?"FRAME LIVE":"STALE / OFFLINE";document.getElementById("btnStart").disabled=!serialPort||!safety.fresh||!['READY','STOPPED'].includes(safety.state);document.getElementById("btnReset").disabled=!serialPort||!safety.fresh||!['READY','STOPPED','FAULT','E_STOP'].includes(safety.state);document.querySelectorAll('.mode-btn,#btnSendTrajectory').forEach(e=>e.disabled=!!safety.pending||safety.running||safety.estop);if(performance.now()-lastDiagnosticsAt>1000)document.querySelectorAll('[id^="diag-"]').forEach(e=>e.textContent="—");},100);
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

  if(serialPort||serialBusy){appendLog("[REJECT] Ngắt COM trước khi mô phỏng");return;}
  resetAllCharts();
  btn.textContent = "Dừng mô phỏng";
  appendLog("[SIM] Bắt đầu mô phỏng bám quỹ đạo tròn R=80cm...");

  let t=0; const R=80,wc=0.06,vc=0.048; let x=R,y=0,theta=Math.PI/2;
  simTimer=setInterval(()=>{const dt=0.1;t+=dt;const v=vc,w=wc;x+=100*v*Math.cos(theta)*dt;y+=100*v*Math.sin(theta)*dt;theta+=w*dt;const xref=R*Math.cos(wc*t),yref=R*Math.sin(wc*t);pushTelemetryPoint({t,xref,yref,x,y,ex:xref-x,ey:yref-y,eth:0,vc,wc,v,w});},100);
}

// ==========================================
// 10. KẾT NỐI WEBSOCKET NHẬN LỆNH TỪ ĐIỆN THOẠI JOYSTICK
// ==========================================
function initPhoneWebSocket() {
  try {
    const proto = window.location.protocol === "https:" ? "wss:" : "ws:";
    const wsUrl = `${proto}//${window.location.host}/ws?session=${encodeURIComponent(sessionId)}&role=pc&owner=${ownerToken}&kind=phone`;
    relaySocket = new WebSocket(wsUrl);

    const statusText = document.getElementById("qrStatusText");
    const joyBadge = document.getElementById("joystickDataBadge");

    relaySocket.onmessage = (event) => {
      try {
        const msg = JSON.parse(event.data);

        if (msg.type === "status") {
          phoneConnected=msg.phoneConnected===true;
          if (msg.phoneConnected) {
            publishControl();
            statusText.textContent = "Điện thoại đã kết nối sẵn sàng!";
            statusText.style.color = "#059669";
          } else {
            statusText.textContent = "Đang chờ điện thoại quét mã...";
            statusText.style.color = "";
            joyBadge.textContent = "Chưa có dữ liệu Joystick";
            if(safety.state==="RUNNING_MANUAL"||safety.state==="START_PENDING")stopRobot("FAULT");
          }
        }

        if(msg.type==="joy" && Number.isFinite(msg.v)&&Number.isFinite(msg.w)){joyBadge.textContent=`v: ${msg.v.toFixed(2)} m/s | w: ${msg.w.toFixed(2)} rad/s`;const payload=controlLease&&msg.lease===controlLease?safety.joy(msg):null;if(payload)void sendSerialCommand({...payload,session:robotSession});}
        if(msg.type==="estop")stopRobot("E_STOP");
      } catch (_) {}
    };

    relaySocket.onclose = () => {
      phoneConnected=false;
      if(safety.mode==="MANUAL"&&(safety.running||safety.pending))stopRobot("FAULT");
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

  // Khởi tạo khung tỷ lệ cố định & Điểm chọn trong Cài đặt
  syncLockedCameraAspect(lastEditedAxis, false);
  updateCalibReadout();
  updateSettingsPickedPointReadout();
  initSettingsCalibrationHandlers();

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
  document.getElementById("btnStart").addEventListener("click",()=>requestCommand("START"));
  document.getElementById("btnStop").addEventListener("click",()=>stopRobot());
  document.getElementById("btnReset").addEventListener("click",()=>requestCommand("RESET"));
  document.getElementById("btnEstopPC").addEventListener("click",()=>stopRobot("E_STOP"));
  window.addEventListener("blur",()=>{if(safety.state==="RUNNING_MANUAL"||safety.pending)stopRobot("FAULT");});
  document.addEventListener("visibilitychange",()=>{if(document.hidden&&(safety.running||safety.pending))stopRobot("FAULT");});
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

  // Cố định tỷ lệ khung hình Camera (16:9, 4:3, 1:1, Gốc Cam)
  document.querySelectorAll(".ratio-btn").forEach(btn => {
    btn.addEventListener("click", () => {
      lockedAspectMode = btn.dataset.ratio;
      syncLockedCameraAspect(lastEditedAxis, true);
      appendLog(`[CAM] Đã cố định khung tỷ lệ Camera: ${getLockedAspectLabel()}.`);
    });
  });

  // Ghi nhận trục vừa chỉnh sửa để tự đồng bộ trục còn lại đúng tỷ lệ cố định
  ["camXMin", "camXMax"].forEach(id => {
    document.getElementById(id).addEventListener("input", () => { lastEditedAxis = "X"; });
  });
  ["camYMin", "camYMax"].forEach(id => {
    document.getElementById(id).addEventListener("input", () => { lastEditedAxis = "Y"; });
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
    camSessionId = "cosmo-cam" + randomHex();
    renderRemoteCameraLinkAndQR();
    document.getElementById("remoteCamStatusText").textContent = "Đang chờ laptop khác mở link camera mới...";
    document.getElementById("remoteCamStatusText").style.color = "";
    syncCameraUIState();
    initRemoteCameraWebSocket();
    appendLog(`[CAM-REMOTE] Đã tạo link kết nối camera mới: ${camSessionId}`);
  });

  // Độ mờ lớp camera & thiết lập bắt 4 góc / Điểm chọn trong Cài đặt
  document.getElementById("camOpacitySlider").addEventListener("input", (e) => {
    const val = parseInt(e.target.value, 10);
    camOpacity = val / 100;
    document.getElementById("camOpacityVal").textContent = `${val}%`;
  });

  document.getElementById("btnApplyCamBounds").addEventListener("click", applyCameraBoundsFromInputs);

  document.getElementById("btnSequentialPick").addEventListener("click", () => {
    if (sequentialPickStep !== -1) {
      finishSequentialPick();
    } else {
      startSequentialPick();
    }
  });

  // Nút bật/tắt chế độ Điểm chọn ngay trong tab Cài đặt
  document.getElementById("btnPickTestPoint").addEventListener("click", () => {
    if (isPickingTestPoint) {
      finishPointPickMode();
    } else {
      startPointPickMode();
    }
  });

  document.getElementById("btnClearPickedPoint").addEventListener("click", () => {
    pickedPointNorm = null;
    updateSettingsPickedPointReadout();
    saveCalibration();
    appendLog("[CAM] Đã xóa Điểm chọn trên khung hình Cài đặt.");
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
    updateSettingsPickedPointReadout();
    saveCalibration();
    appendLog("[CAM] Đã đặt lại 4 điểm góc phủ toàn bộ khung hình cố định tỷ lệ.");
  });

  // Chuyển chế độ Thủ công / Tự động và đồng bộ sang điện thoại
  document.querySelectorAll(".mode-btn").forEach(btn => {
    btn.addEventListener("click", () => {
      if(safety.running||safety.pending||safety.estop)return;
      document.querySelectorAll(".mode-btn, .mode-panel").forEach(el => el.classList.remove("active"));
      btn.classList.add("active");
      currentMode = btn.dataset.mode;
      safety.mode=currentMode; publishControl();
      document.getElementById(currentMode === "MANUAL" ? "panel-manual" : "panel-auto").classList.add("active");
      // Mode is carried in the confirmed START request; no motion here.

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
    if(!serialPort||safety.running||safety.pending||safety.estop||!safety.fresh||! ["READY","STOPPED"].includes(safety.state))return;
    const radius = Number(document.getElementById("inputRadius").value);
    const vRef = Number(document.getElementById("inputRefVel").value);
    if(!Number.isFinite(radius)||radius<20||radius>500||!Number.isFinite(vRef)||vRef<0.01||vRef>0.5){appendLog("[REJECT] Tham số ngoài phạm vi thử nghiệm");return;}
    sendSerialCommand({
      cmd: "CONFIG_TRAJECTORY",
      mode: "AUTO",
      traj: currentTrajectory,
      R: radius,
      v: vRef
    });
  });

  if ("serial" in navigator) {
    navigator.serial.addEventListener("disconnect", (event) => {
      if(event.target===serialPort||event.port===serialPort)disconnectSerial();
    });
  }

  refreshCameraDevices();
  initPhoneWebSocket();
  initRemoteCameraWebSocket();
  requestAnimationFrame(cameraRenderLoop);
});
