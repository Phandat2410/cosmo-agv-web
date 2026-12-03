import {PointTracker,translatePose} from "./core/tracker.js";
import {Safety} from "./core/safety.js";
import {SerialQueue} from "./core/serial.js";
import {parseLine} from "./core/protocol.js";
const safety = new Safety();
const serialQueue = new SerialQueue(err => { safety.lock("FAULT"); controlLease=null; stopVideoRecording(true); publishControl(); appendLog("[ERR] " + err.message); });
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

function getLockedAspectRatio(){return 16/9;}
function getLockedAspectLabel(){return "16:9";}

// Fixed 16:9; do not restore stale calibration or tracked point.
const tracker=new PointTracker();
let runOrigin=null, telemetryBase=null, trackedAt=-Infinity, trackSource=null, lastTrackFrame=null,lastTraceFrame=null;
const trackCanvas=document.createElement("canvas");trackCanvas.width=240;trackCanvas.height=135;const trackCtx=trackCanvas.getContext("2d",{willReadFrequently:true});
function grayFrame(){trackCtx.drawImage(srcVideoCanvas,0,0,240,135);const rgba=trackCtx.getImageData(0,0,240,135).data;const gray=new Uint8Array(240*135);for(let i=0;i<gray.length;i++)gray[i]=(rgba[i*4]*77+rgba[i*4+1]*150+rgba[i*4+2]*29)>>8;return gray;}
function trackingReady(){return tracker.state==="LOCKED"&&performance.now()-trackedAt<500&&performance.now()-lastCameraAt<500;}
function clearTrack(){isPickingTestPoint=false;tracker.clear();pickedPointNorm=null;trackedAt=-Infinity;updateSettingsPickedPointReadout();}
function currentPoint(){return pickedPointNorm?cameraNormToRealCm(pickedPointNorm.u,pickedPointNorm.v):null;}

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
    const h=Math.max(64,Math.round(maxDim*spanY/spanX));if(dstWarpCanvas.width!==maxDim)dstWarpCanvas.width=maxDim;if(dstWarpCanvas.height!==h)dstWarpCanvas.height=h;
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
 id:"cameraAlignPlugin", afterDraw(chart){const a=chart.chartArea;if(!a)return;const c=document.getElementById("cameraOverlayCanvas");Object.assign(c.style,{left:a.left+"px",top:a.top+"px",width:(a.right-a.left)+"px",height:(a.bottom-a.top)+"px"});const ctx=chart.ctx;ctx.save();ctx.font="11px sans-serif";ctx.fillStyle="#475569";ctx.strokeStyle="rgba(148,163,184,.38)";ctx.lineWidth=1;for(let x=-160;x<=160;x+=40){const px=chart.scales.x.getPixelForValue(x);ctx.beginPath();ctx.moveTo(px,a.top);ctx.lineTo(px,a.bottom);ctx.stroke();ctx.fillText(String(x),Math.min(a.right-24,px+3),a.bottom-5);}for(let y=-90;y<=90;y+=30){const py=chart.scales.y.getPixelForValue(y);ctx.beginPath();ctx.moveTo(a.left,py);ctx.lineTo(a.right,py);ctx.stroke();ctx.fillText(String(y),a.left+3,Math.max(a.top+12,py-3));}const p=trackingReady()?currentPoint():null;if(p){ctx.beginPath();ctx.arc(chart.scales.x.getPixelForValue(p.x),chart.scales.y.getPixelForValue(p.y),6,0,Math.PI*2);ctx.strokeStyle="#f59e0b";ctx.lineWidth=3;ctx.stroke();}ctx.restore();}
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
    layout:{padding:0,autoPadding:false},
    scales: {
      x: {
        display:false,
        title: { display: true, text: "X (cm)", font: { size: 11 } },
        min: camBounds.xMin,
        max: camBounds.xMax,
        grid: { color: "rgba(148, 163, 184, 0.25)" }
      },
      y: {
        display:false,
        title: { display: true, text: "Y (cm)", font: { size: 11 } },
        min: camBounds.yMin,
        max: camBounds.yMax,
        grid: { color: "rgba(148, 163, 184, 0.25)" }
      }
    },
    plugins: {
      legend: { display:false, position: "top", labels: { boxWidth: 14, font: { size: 11 } } }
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
  if(!simTimer){if(!safety.running||!runOrigin)return;if(!telemetryBase)telemetryBase={...d};d=translatePose(d,runOrigin,telemetryBase);}

  const refArr = chartTrajectory.data.datasets[0].data;
  const trkArr = chartTrajectory.data.datasets[1].data;
  refArr.push({ x: d.xref, y: d.yref });
  if(simTimer){trkArr.push({x:d.x,y:d.y});chartTrajectory.data.datasets[2].data=[{x:d.x,y:d.y}];}
  if(refArr.length>MAX_POINTS)refArr.shift();if(trkArr.length>MAX_POINTS)trkArr.shift();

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

  if(simTimer)document.getElementById("coordReadout").textContent = `X: ${d.x.toFixed(1)} cm | Y: ${d.y.toFixed(1)} cm`;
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
  readoutEl.textContent = `${tracker.state === "LOCKED" ? "Đã khóa" : tracker.state === "LOST" ? "Mất dấu" : "Chưa xác nhận"} | X = ${real.x.toFixed(1)} cm | Y = ${real.y.toFixed(1)} cm (ước tính)${scopeNote}`;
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
function drawSettingsCalibrationCanvas(){const c=document.getElementById("settingsCalibCanvas"),ctx=c.getContext("2d"),w=c.width,h=c.height;ctx.fillStyle="#0f172a";ctx.fillRect(0,0,w,h);if(performance.now()-lastCameraAt<1500&&hasActiveVideoFeed())ctx.drawImage(srcVideoCanvas,0,0,w,h);if(pickedPointNorm){const x=pickedPointNorm.u*w,y=pickedPointNorm.v*h;ctx.strokeStyle=trackingReady()?"#22c55e":"#f59e0b";ctx.lineWidth=3;ctx.strokeRect(x-18,y-18,36,36);ctx.beginPath();ctx.moveTo(x-10,y);ctx.lineTo(x+10,y);ctx.moveTo(x,y-10);ctx.lineTo(x,y+10);ctx.stroke();}}
function initSettingsCalibrationHandlers(){const c=document.getElementById("settingsCalibCanvas");c.addEventListener("pointerdown",e=>{if(!isPickingTestPoint||safety.running||safety.pending||performance.now()-lastCameraAt>500)return;const r=c.getBoundingClientRect();pickedPointNorm={u:Math.max(0,Math.min(1,(e.clientX-r.left)/r.width)),v:Math.max(0,Math.min(1,(e.clientY-r.top)/r.height))};tracker.clear();updateSettingsPickedPointReadout();});}
function updateCalibReadout(){}
function startPointPickMode(){if(safety.running||safety.pending)return;clearTrack();isPickingTestPoint=true;document.getElementById("calibGuideText").textContent="Click vào vùng có hoa văn rõ trên robot, rồi xác nhận.";}
function lockSelectedPoint(){if(safety.running||safety.pending||!pickedPointNorm||!hasActiveVideoFeed()||performance.now()-lastCameraAt>500)return;isPickingTestPoint=false;const ok=tracker.lock(grayFrame(),240,135,pickedPointNorm.u,pickedPointNorm.v);trackedAt=ok?performance.now():-Infinity;trackSource=activeCamSource;lastTrackFrame=lastCameraAt;document.getElementById("calibGuideText").textContent=ok?"Đã khóa điểm – đang bám vật":"Không khóa được: chọn vùng có hoa văn rõ, xa mép ảnh.";updateSettingsPickedPointReadout();}

// Vòng lặp kết xuất Camera + Ghi hình 30 FPS
let lastVideoTime=-1,lastVideoSource=null,lastRender=0;
function cameraRenderLoop(now=performance.now()) {
  if(now-lastRender<66){requestAnimationFrame(cameraRenderLoop);return;}lastRender=now;
  const vid=document.getElementById(activeCamSource==="LOCAL"?"cameraVideo":"remoteCameraVideo");
  if(vid?.srcObject&&vid.readyState>=2&&(vid!==lastVideoSource||vid.currentTime!==lastVideoTime)){lastVideoSource=vid;lastVideoTime=vid.currentTime;lastCameraAt=now;}
  if(now-lastCameraAt>=1500){const c=document.getElementById("cameraOverlayCanvas");c?.getContext("2d").clearRect(0,0,c.width,c.height);}
  const overlayCanvas = document.getElementById("cameraOverlayCanvas");
  const frameReady = now-lastCameraAt<1500 && renderWarpedCameraFrame();

  if(tracker.state==="LOCKED"&&(!frameReady||trackSource!==activeCamSource)){tracker.state="LOST";trackedAt=-Infinity;}
  if(frameReady&&tracker.state==="LOCKED"&&lastTrackFrame!==lastCameraAt){lastTrackFrame=lastCameraAt;const p=tracker.update(grayFrame(),240,135);if(p){pickedPointNorm=p;trackedAt=now;}else trackedAt=-Infinity;updateSettingsPickedPointReadout();needsChartRender=true;}
  if(!simTimer){const p=trackingReady()?currentPoint():null;if(p){const ds=chartTrajectory.data.datasets;ds[2].data=[{x:p.x,y:p.y}];if(safety.running&&runOrigin&&lastTrackFrame===lastCameraAt&&lastTrackFrame!==lastTraceFrame){lastTraceFrame=lastTrackFrame;ds[1].data.push({x:p.x,y:p.y});if(ds[1].data.length>MAX_POINTS)ds[1].data.shift();}document.getElementById("coordReadout").textContent=`X: ${p.x.toFixed(1)} cm | Y: ${p.y.toFixed(1)} cm (ước tính)`;needsChartRender=true;}else{chartTrajectory.data.datasets[2].data=[];document.getElementById("coordReadout").textContent="X: — | Y: —";needsChartRender=true;}}
  if((safety.running||safety.pending?.cmd==="START")&&!trackingReady()){appendLog("[WARN] Mất điểm theo dõi – yêu cầu STOP");stopRobot("FAULT");}
  document.getElementById("trackHome").textContent=trackingReady()?"Đã khóa điểm":tracker.state==="LOST"?"Mất dấu":"Chưa khóa điểm";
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


  }

  if(mediaRecorder?.state==="recording")renderRecordingFrame();
  // Luôn cập nhật khung bắt điểm & Điểm chọn trong Cài đặt
  drawSettingsCalibrationCanvas();

  requestAnimationFrame(cameraRenderLoop);
}

// Tổng hợp video đầu ra giữ nguyên tỷ lệ thật của vùng hoạt động
function renderRecordingFrame(){const W=recordCanvas.width,H=recordCanvas.height;recordCtx.fillStyle="#fff";recordCtx.fillRect(0,0,W,H);recordCtx.fillStyle="#172b45";recordCtx.font="20px sans-serif";recordCtx.fillText(`COSMO AGV | ${safety.state} | ${new Date().toLocaleTimeString()} | ${trackingReady()?"TRACK LOCKED":"TRACK LOST / OFFLINE"}`,20,28);const panels=[[chartTrajectory,0,40,1000,H-40,"Quỹ đạo bám"],[chartErrors,1010,40,W-1010,(H-40)/3,"Sai số bám"],[chartDesiredVel,1010,40+(H-40)/3,W-1010,(H-40)/3,"Vận tốc đặt"],[chartRealVel,1010,40+2*(H-40)/3,W-1010,(H-40)/3,"Vận tốc thực tế"]];for(const [chart,x,y,w,h,label] of panels){recordCtx.fillStyle="#172b45";recordCtx.font="18px sans-serif";recordCtx.fillText(label,x+8,y+22);const c=chart.canvas;if(!c.width||!c.height)continue;const scale=Math.min((w-16)/c.width,(h-30)/c.height),dw=c.width*scale,dh=c.height*scale,dx=x+(w-dw)/2,dy=y+26+(h-30-dh)/2;if(chart===chartTrajectory&&isCameraDisplayOn&&performance.now()-lastCameraAt<1500){recordCtx.globalAlpha=camOpacity;recordCtx.drawImage(dstWarpCanvas,dx,dy,dw,dh);recordCtx.globalAlpha=1;}recordCtx.drawImage(c,dx,dy,dw,dh);}}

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
function syncLockedCameraAspect(){const c=document.getElementById("settingsCalibCanvas");c.width=800;c.height=450;syncWarpCanvasAspect();chartTrajectory.update("none");updateSettingsPickedPointReadout();}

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
  clearTrack();lastCameraAt=-Infinity;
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
            hasRemoteFallbackFrame = true; if(activeCamSource==="REMOTE"&&!remoteWebRtcActive)lastCameraAt=performance.now();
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

  if (mediaRecorder) return false;

  try {
    recordCanvas.width=1920;recordCanvas.height=1080;
    recordedChunks = [];
    renderRecordingFrame();
    const stream = recordCanvas.captureStream(15);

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
      stream.getTracks().forEach(t=>t.stop());
      const recorder=mediaRecorder;mediaRecorder=null;
      if (recordedChunks.length === 0) return;
      const blobType = recorder.mimeType || "video/webm";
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

    mediaRecorder.onerror=()=>{appendLog("[ERR] Lỗi ghi hình");if(safety.running||safety.pending?.cmd==="START")stopRobot("FAULT");};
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

    appendLog("[REC] Bắt đầu ghi đồng thời 4 biểu đồ...");
    return true;
  } catch (err) {
    mediaRecorder=null;appendLog(`[ERR] Không thể ghi video: ${err.message}`);return false;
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
function parseTelemetryLine(line){const m=parseLine(line);if(!m)return;if(m.type==="status"){const before=safety.state;if(safety.status(m)){safety.stopped(m);if(before!==safety.state&&(safety.state==="FAULT"||safety.state==="E_STOP"))stopRobot(safety.state);if(before!==safety.state)publishControl();}return;}if(m.type==="ack"){if(m.session!==robotSession)return;if(safety.ack(m)){if(safety.running){controlLease=randomHex();}}else if(safety.state==="FAULT"||safety.state==="E_STOP")stopRobot(safety.state);publishControl();return;}if(Object.hasOwn(m,"t")&&Number.isFinite(m.t)&&!simTimer&&!m.type){const fields=["t","xref","yref","x","y","ex","ey","eth","vc","wc","v","w"];if(fields.every(k=>Number.isFinite(m[k]))){lastTelemetryAt=performance.now();pushTelemetryPoint(m);}}else if(m.type==="diagnostics"){updateDiagnostics(m);}}
async function sendSerialCommand(payload,priority=false){if(!serialPort){appendLog("[REJECT] COM offline");return false;}const ok=await serialQueue.send(payload,priority);if(ok&&!Object.hasOwn(payload,"w"))appendLog("[TX] "+JSON.stringify(payload));return ok;}
function requestCommand(cmd){if(!serialPort||simTimer||serialBusy)return;if(cmd==="START"&&currentMode==="MANUAL"&&(!phoneConnected||relaySocket?.readyState!==WebSocket.OPEN)){appendLog("[REJECT] Chưa kết nối joystick");return;}if(cmd==="START"&&(!trackingReady()||!isCameraDisplayOn||mediaRecorder)){appendLog("[REJECT] Cần khóa điểm camera và chờ phiên ghi trước kết thúc");return;}const payload=safety.request(cmd);if(!payload){appendLog("[REJECT] "+cmd+" – chưa đủ điều kiện");return;}if(cmd==="START"){document.querySelector('[data-target="view-home"]').click();[chartTrajectory,chartErrors,chartDesiredVel,chartRealVel].forEach(c=>c.resize());runOrigin=currentPoint();telemetryBase=null;lastTraceFrame=null;resetAllCharts();for(const ds of chartTrajectory.data.datasets)ds.data=[{x:runOrigin.x,y:runOrigin.y}];chartTrajectory.update("none");if(!startVideoRecording()){stopRobot("FAULT");return;}}void sendSerialCommand({...payload,session:robotSession}).then(ok=>{if(!ok&&safety.pending?.seq===payload.seq)stopRobot("FAULT");});publishControl();}
function updateDiagnostics(m){for(const k of ["battery","lift_mm","rotation_deg","load_kg","can","brake","limit","fault"]){const el=document.getElementById("diag-"+k);if(el)el.textContent=typeof m[k]==="number"&&Number.isFinite(m[k])||typeof m[k]==="string"?String(m[k]).slice(0,80):"—";}lastDiagnosticsAt=performance.now();}
let lastDiagnosticsAt=-Infinity;
setInterval(()=>{if(safety.running&&safety.fresh&&!safety.timeout()&&serialPort&&!serialBusy)void serialQueue.send({cmd:"HEARTBEAT",session:robotSession});},100);
setInterval(()=>{if(safety.timeout())stopRobot("FAULT");document.getElementById("globalSafety").textContent=safety.state;const connected=!!serialPort&&!serialBusy;document.getElementById("btnStart").disabled=!connected||!safety.fresh||!['READY','STOPPED'].includes(safety.state)||!trackingReady()||!isCameraDisplayOn||!!mediaRecorder;document.getElementById("btnReset").disabled=!connected||!safety.fresh||!['READY','STOPPED','FAULT','E_STOP'].includes(safety.state);for(const id of ['btnStop','btnEstopPC'])document.getElementById(id).disabled=!serialPort;document.querySelectorAll('.mode-btn,#btnSendTrajectory').forEach(e=>e.disabled=!!safety.pending||safety.running||safety.estop);document.querySelectorAll('.cam-src-btn,#btnToggleCamera,#cameraDeviceSelect,#btnRegenCamLink,#btnHomeToggleCamera,#btnPickTestPoint,#btnLockPoint,#btnClearPickedPoint').forEach(e=>e.disabled=safety.running||!!safety.pending);if(performance.now()-lastDiagnosticsAt>1000)document.querySelectorAll('[id^="diag-"]').forEach(e=>e.textContent="—");},100);
function updateConnectionUI(connected, baudRate = 115200) {
  const dot = document.getElementById("connDot");
  const badge = document.getElementById("comStatusBadge");
  const btn = document.getElementById("btnConnectSerial");

  if (connected) {
    dot.classList.add("connected");
    badge.classList.add("connected");
    const name=document.getElementById("comName").value.trim().match(/^COM\s*(\d+)$/i);badge.textContent = name?`COM ${name[1]} (${baudRate})`:`COM chưa rõ số (${baudRate})`;document.getElementById("comName").disabled=true;
    btn.textContent = "Ngắt kết nối";
    btn.classList.replace("btn-primary", "btn-stop");
  } else {
    dot.classList.remove("connected");
    badge.classList.remove("connected");
    badge.textContent = "Chưa kết nối COM";document.getElementById("comName").disabled=false;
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
      if(mediaRecorder?.state==="recording"&&btn.dataset.target!=="view-home")return;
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
      clearTrack();lastCameraAt=-Infinity;const src = btn.dataset.camsrc;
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
    clearTrack();lastCameraAt=-Infinity;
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
    clearTrack();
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

  document.getElementById("btnPickTestPoint").addEventListener("click",startPointPickMode);
  document.getElementById("btnLockPoint").addEventListener("click",lockSelectedPoint);
  document.getElementById("btnClearPickedPoint").addEventListener("click",clearTrack);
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
