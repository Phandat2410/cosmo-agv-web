import {timeDomain,valueDomain,formatTick,appendPathPoint} from "./core/plot.js";
import {plannedPath,simulationPose} from "./core/tracker.js";
import {detectGrid,project,centeredGrid,previewToRaw,rawToPreview,gridExtent} from "./core/grid.js";
import {TrackingClient,liveTrackingPoint} from "./core/tracking-client.js";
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
const DISPLAY_DPR = Math.min(window.devicePixelRatio || 1, 2.5);
Chart.defaults.devicePixelRatio = DISPLAY_DPR;
let serialPort = null;
let serialReader = null;
let keepReading = false;
let currentMode = "MANUAL";
let currentTrajectory = "CIRCLE";
let simTimer = null;
let simResults=false;
let needsChartRender = false;
let relaySocket = null;
let isSyncingChartScale = false;

// Lưu dữ liệu telemetry gần nhất để vẽ HUD khi ghi video
let latestTelemetry = {
  t: 0, xref: 0, yref: 0, x: 0, y: 0,
  ex: 0, ey: 0, eth: 0, vc: 0, wc: 0, v: 0, w: 0
};

// ==========================================
// 2. CẤU HÌNH CAMERA CỐ ĐỊNH TỶ LỆ & ĐIỂM CHỌN TRONG CÀI ĐẶT
// ==========================================


let localCameraStream = null;

// Webcam local only
const activeCamSource = "LOCAL";
// Trạng thái bật hiển thị Camera lên Trang chủ
let isCameraDisplayOn = false;

const camOpacity = 1.0;
let nativeCamWidth = 1280;
let nativeCamHeight = 720;

// Chế độ khóa tỷ lệ khung hình cố định: "16:9" | "4:3" | "1:1" | "NATIVE"
let lockedAspectMode = "16:9";
let lastEditedAxis = "Y";

// Trạng thái bắt điểm 4 góc & Điểm chọn (chỉ nằm trong tab Cài đặt)
let sequentialPickStep = -1; // -1: tắt, 0..3: đang chờ click 4 giao điểm của 1 ô gạch
let activeDragCornerIdx = -1;
let manualGridCorners = [];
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
function createTrackingWorker(){try{return new Worker(new URL("./core/tracking-worker.js",import.meta.url),{type:"module"});}catch{return null;}}
const tracker=new TrackingClient(createTrackingWorker(),handleTrackingResult);
let runOrigin=null, telemetryBase=null, trackedAt=-Infinity, lastTrackFrame=null,lastTraceFrame=null;
let pointConfirmed=false, settingsFrame=null, autoGridPending=true;
let gridH=null,gridInverse=null,gridConfirmed=false,gridStart=null,traceGap=false;
let tileSize=50,gridCoverage=null,gridSummary="",nextGridAttempt=0;
const MAX_START_ERROR_CM=5;
function startAligned(){const p=trackingReady()?currentPoint():null;return gridConfirmed&&gridStart&&p&&Math.hypot(p.x-gridStart.x,p.y-gridStart.y)<=MAX_START_ERROR_CM;}
function resetGrid(){autoGridPending=true;nextGridAttempt=0;settingsFrame=null;gridH=null;gridInverse=null;gridConfirmed=false;gridStart=null;gridCoverage=null;gridSummary="";sequentialPickStep=-1;manualGridCorners=[];camBounds={xMin:-160,xMax:160,yMin:-90,yMax:90};calibCorners=[{u:0,v:0},{u:1,v:0},{u:1,v:1},{u:0,v:1}];document.getElementById("gridStatus").textContent="Chưa nhận dạng lưới";resetAllCharts();updateGridStart();syncPlotBounds();}
function syncPlotBounds(){if(!chartTrajectory)return;Object.assign(chartTrajectory.options.scales.x,{min:camBounds.xMin,max:camBounds.xMax});Object.assign(chartTrajectory.options.scales.y,{min:camBounds.yMin,max:camBounds.yMax});syncWarpCanvasAspect();chartTrajectory.update("none");}
function applyGrid(corners,source,meta={}){
  const H=computeRectToQuadHomography(tileSize,tileSize,corners), inv=H&&invert3x3(H);
  const g=inv&&centeredGrid(H,inv,tileSize);if(!g||!computeRectToQuadHomography(1,1,g.corners))return false;
  clearTrack();gridH=g.H;gridInverse=g.inverse;gridConfirmed=false;gridStart={x:0,y:0};gridCoverage=g.coverage;camBounds=g.bounds;calibCorners=g.corners;settingsFrame=null;
  const extent=gridExtent(gridCoverage,tileSize);
  const angleText=Number.isFinite(meta?.angle)?`; xoay ${Math.round(meta.angle*180/Math.PI)}°`:'';
  gridSummary=`${source} – ô ${tileSize} cm${angleText}; phạm vi lưới ${extent.cols} × ${extent.rows} ô (ước tính, gồm ô khuất/mép).${meta.fit?` Khớp ${meta.fit.lines[0]} × ${meta.fit.lines[1]} đường ron, RMS nội bộ ${meta.fit.rms.toFixed(2)} px.`:""}`;
  document.getElementById("gridStatus").textContent=gridSummary+" Đã cắt khung 16:9 trong vùng ảnh hợp lệ. Kiểm tra ron thật trước khi xác nhận điểm chọn.";
  const gg=document.getElementById("gridGuide"); if(gg)gg.innerHTML="Lưới đã sẵn sàng. Nếu thấy chưa khớp với ron gạch, bấm <strong>Hiệu chỉnh tay 1 ô gạch</strong> để sửa chính xác.";
  resetAllCharts();updateGridStart();syncPlotBounds();return true;
}
function autoGrid(){
  if(safety.running||safety.pending||simTimer||!hasActiveVideoFeed()||performance.now()-lastCameraAt>500)return;
  sequentialPickStep=-1;manualGridCorners=[];autoGridPending=false;nextGridAttempt=performance.now()+2000;
  const c=document.createElement("canvas");c.width=480;c.height=270;const ctx=c.getContext("2d",{willReadFrequently:true});ctx.drawImage(srcVideoCanvas,0,0,480,270);const rgba=ctx.getImageData(0,0,480,270).data;const gray=Uint8Array.from({length:480*270},(_,i)=>(rgba[i*4]*77+rgba[i*4+1]*150+rgba[i*4+2]*29)>>8);const g=detectGrid(gray,480,270);
  if(!g||!g.refined||!applyGrid(g.corners,"Tự nhận lưới",g)){if(gridH) {clearTrack();resetGrid();}autoGridPending=true;nextGridAttempt=performance.now()+2000;document.getElementById("gridStatus").textContent="Chưa đủ đường ron khớp phối cảnh – đang thử lại. Giữ webcam cố định, mở rộng vùng sàn nhìn thấy."; const gg=document.getElementById("gridGuide"); if(gg)gg.innerHTML="Tự nhận dạng chưa đủ tin cậy. Hãy dùng <strong>Hiệu chỉnh tay 1 ô gạch</strong> để chốt 4 giao điểm ron chính xác.";}
}
function startManualGridCalibration(){
  if(safety.running||safety.pending||simTimer)return;
  if(!hasActiveVideoFeed()||performance.now()-lastCameraAt>500){document.getElementById("gridStatus").textContent="Cần bật webcam trước khi hiệu chỉnh tay.";return;}
  autoGridPending=false;gridConfirmed=false;settingsFrame=null;sequentialPickStep=0;manualGridCorners=[];clearTrack();
  const gg=document.getElementById("gridGuide"); if(gg)gg.innerHTML='Chế độ hiệu chỉnh tay: click 4 giao điểm của <strong>đúng 1 ô gạch</strong> theo thứ tự <strong>trái trên → phải trên → phải dưới → trái dưới</strong>.';
  document.getElementById("calibGuideText").textContent="Hiệu chỉnh tay lưới: chọn góc 1/4 của một ô gạch.";
}
function completeManualGridCalibration(){
  if(manualGridCorners.length!==4)return false;
  const ok=applyGrid(manualGridCorners,"Hiệu chỉnh tay 1 ô gạch",{manual:true});
  sequentialPickStep=-1;
  if(ok){
    const gg=document.getElementById("gridGuide"); if(gg)gg.innerHTML="Đã áp dụng hiệu chỉnh tay. Nếu còn lệch, bấm lại <strong>Hiệu chỉnh tay 1 ô gạch</strong> và chọn chuẩn hơn đúng giao điểm ron.";
    document.getElementById("calibGuideText").textContent="Đã hiệu chỉnh tay lưới. Tiếp theo hãy chọn điểm bám và xác nhận.";
    return true;
  }
  manualGridCorners=[];
  document.getElementById("gridStatus").textContent="Hiệu chỉnh tay thất bại – 4 điểm chưa tạo thành một ô gạch hợp lệ.";
  document.getElementById("calibGuideText").textContent="Hiệu chỉnh tay thất bại – chọn lại 4 giao điểm theo đúng thứ tự.";
  return false;
}
function setCenterStart(){if(!gridConfirmed||safety.running||safety.pending||simTimer)return;gridStart={x:0,y:0};updateGridStart();}
function updateGridStart(){document.getElementById("gridStartReadout").textContent=gridStart?`Gốc (${gridStart.x}, ${gridStart.y}) cm${gridConfirmed?"":" – dự kiến"}`:"Chưa chọn gốc";if(typeof chartTrajectory!=="undefined"){chartTrajectory.data.datasets[3].data=gridStart?[gridStart]:[];updatePlan();}}
function updatePlan(){const R=Number(document.getElementById("inputRadius").value);const p=gridStart&&(currentMode==="AUTO"||simTimer)&&R>=20&&R<=500?plannedPath(gridStart,currentTrajectory,R):[];chartTrajectory.data.datasets[4].data=p;const outside=gridH&&p.some(q=>q.x<camBounds.xMin||q.x>camBounds.xMax||q.y<camBounds.yMin||q.y>camBounds.yMax);document.getElementById("planWarning").textContent=outside?"Quỹ đạo vượt khung đo webcam – giảm bán kính hoặc đổi vị trí camera.":"";needsChartRender=true;}

const TRACK_W=480, TRACK_H=270;
const trackCanvas=document.createElement("canvas");trackCanvas.width=TRACK_W;trackCanvas.height=TRACK_H;const trackCtx=trackCanvas.getContext("2d",{willReadFrequently:true});
let grayCache=null,grayAt=-Infinity;
function grayFrame(){if(grayCache&&grayAt===lastCameraAt)return grayCache;trackCtx.drawImage(srcVideoCanvas,0,0,TRACK_W,TRACK_H);const rgba=trackCtx.getImageData(0,0,TRACK_W,TRACK_H).data;const gray=new Uint8Array(TRACK_W*TRACK_H);for(let i=0;i<gray.length;i++)gray[i]=(rgba[i*4]*77+rgba[i*4+1]*150+rgba[i*4+2]*29)>>8;grayAt=lastCameraAt;return grayCache=gray;}
function measuredPoint(){return gridH?liveTrackingPoint({point:pickedPointNorm,state:tracker.state,at:trackedAt,cameraAt:lastCameraAt,now:performance.now(),project:cameraNormToRealCm}):null;}
function trackingReady(){return !!(pointConfirmed&&gridConfirmed&&measuredPoint());}
function clearTrack(){pointConfirmed=false;isPickingTestPoint=false;tracker.clear();pickedPointNorm=null;trackedAt=-Infinity;lastTrackFrame=null;traceGap=true;updateSettingsPickedPointReadout();}
function currentPoint(){return gridConfirmed?measuredPoint():null;}
function handleTrackingResult(m){
  if(m.point){pickedPointNorm=m.point;trackedAt=m.at;lastTrackFrame=m.at;if(m.type==="lock")document.getElementById("calibGuideText").textContent="Đang bám thử. Khi khung vàng bám đúng AGV, nhấn xác nhận điểm chọn.";}
  else {trackedAt=-Infinity;traceGap=true;if(m.type==="lock"&&!m.template||m.state==="ERROR"){pickedPointNorm=null;pointConfirmed=false;isPickingTestPoint=true;document.getElementById("calibGuideText").textContent=m.error||"Không đủ đặc trưng hoặc quá sát mép – click lại vùng tương phản.";}}
  updateSettingsPickedPointReadout();needsChartRender=true;
  // An explicit failure or stale measurement still requires a safe stop.
  if((safety.running||safety.pending?.cmd==="START")&&!trackingReady())stopRobot("FAULT");
}

// Canvas nguồn khóa đúng tỷ lệ khung hình đã chọn (không bao giờ bị bóp méo)
const srcVideoCanvas = document.createElement("canvas");
srcVideoCanvas.width = 1440;
srcVideoCanvas.height = 810;
const srcVideoCtx = srcVideoCanvas.getContext("2d", { willReadFrequently: true });

// Canvas đích giữ đúng tỷ lệ hình học thực tế (spanX : spanY)
const dstWarpCanvas = document.createElement("canvas");
dstWarpCanvas.width = 1280;
dstWarpCanvas.height = 720;
const dstWarpCtx = dstWarpCanvas.getContext("2d");

function syncWarpCanvasAspect() {
  const spanX = Math.max(1, camBounds.xMax - camBounds.xMin);
  const spanY = Math.max(1, camBounds.yMax - camBounds.yMin);
  const maxDim = 1440;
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
recordCtx.imageSmoothingEnabled = true;
recordCtx.imageSmoothingQuality = "high";

let mediaRecorder = null;
let recordedChunks = [];
let recStartTime = 0;
let recTimerInterval = null;

// Tạo mã phiên độc lập cho Joystick
let sessionId = "cosmo-" + randomHex();
let phoneRetry=null;

function hasActiveVideoFeed(){return Boolean(localCameraStream);}

// ==========================================
// 3. KHỞI TẠO 4 ĐỒ THỊ CHART.JS (TỶ LỆ ĐẲNG HƯỚNG 1:1)
// ==========================================
const baseLineOptions = (yLabel) => ({
  responsive: true,
  maintainAspectRatio: false,
  animation: false,
  elements: { point: { radius: 0 }, line: { borderWidth: 1.8 } },
  scales: {
    x: {type:"linear",min:0,max:5,
      title: { display: true, text: "Time (s)", font: { size: 11 } },
      ticks: { stepSize:1,maxTicksLimit:8,callback(v){return formatTick(v,this.options.ticks.stepSize);} }
    },
    y: {type:"linear",min:-1,max:1,
      title: { display: true, text: yLabel, font: { size: 11 } },
      ticks:{stepSize:.5,maxTicksLimit:9,callback(v){return formatTick(v,this.options.ticks.stepSize);}}
    }
  },
  plugins: {
    legend: { position: "top", labels: { boxWidth: 14, font: { size: 11 } } }
  }
});

// Plugin bảo toàn tỷ lệ đẳng hướng (1 cm X = 1 cm Y) và khóa lớp Camera vào đúng vùng [xMin..xMax, yMin..yMax]
const cameraAlignPlugin={id:"cameraAlign",beforeDatasetsDraw(chart){const a=chart.chartArea;if(!a)return;const c=document.getElementById("cameraOverlayCanvas");Object.assign(c.style,{left:a.left+"px",top:a.top+"px",width:(a.right-a.left)+"px",height:(a.bottom-a.top)+"px"});const ctx=chart.ctx;ctx.save();ctx.strokeStyle="rgba(14,165,233,.55)";ctx.lineWidth=1.15;if(gridH||simTimer||simResults){for(let x=Math.ceil(camBounds.xMin/tileSize)*tileSize;x<=camBounds.xMax;x+=tileSize){const px=chart.scales.x.getPixelForValue(x);ctx.beginPath();ctx.moveTo(px,a.top);ctx.lineTo(px,a.bottom);ctx.stroke();}for(let y=Math.ceil(camBounds.yMin/tileSize)*tileSize;y<=camBounds.yMax;y+=tileSize){const py=chart.scales.y.getPixelForValue(y);ctx.beginPath();ctx.moveTo(a.left,py);ctx.lineTo(a.right,py);ctx.stroke();}ctx.strokeStyle="rgba(245,158,11,.55)";ctx.lineWidth=1.6;ctx.beginPath();ctx.moveTo(chart.scales.x.getPixelForValue(0),a.top);ctx.lineTo(chart.scales.x.getPixelForValue(0),a.bottom);ctx.stroke();ctx.beginPath();ctx.moveTo(a.left,chart.scales.y.getPixelForValue(0));ctx.lineTo(a.right,chart.scales.y.getPixelForValue(0));ctx.stroke();}ctx.restore();},afterDraw(chart){const a=chart.chartArea;if(!a)return;const ctx=chart.ctx;ctx.save();ctx.fillStyle="#475569";ctx.font="12px sans-serif";ctx.textAlign="center";if(gridH||simTimer||simResults){for(let x=Math.ceil(camBounds.xMin/tileSize)*tileSize;x<=camBounds.xMax;x+=tileSize)ctx.fillText(String(x),chart.scales.x.getPixelForValue(x),a.bottom+15);ctx.textAlign="right";ctx.textBaseline="middle";for(let y=Math.ceil(camBounds.yMin/tileSize)*tileSize;y<=camBounds.yMax;y+=tileSize)ctx.fillText(String(y),a.left-6,chart.scales.y.getPixelForValue(y));}ctx.textAlign="center";ctx.textBaseline="alphabetic";ctx.fillText("X (cm)",(a.left+a.right)/2,a.bottom+32);ctx.translate(10,(a.top+a.bottom)/2);ctx.rotate(-Math.PI/2);ctx.fillText("Y (cm)",0,0);ctx.restore();}};

// Đồ thị 1: Quỹ đạo bám (Scatter X-Y đẳng hướng, gọn gàng trên Trang chủ)
const chartTrajectory = new Chart(document.getElementById("chartTrajectory"), {
  type: "scatter",
  plugins: [cameraAlignPlugin],
  data: {
    datasets: [
      {
        label: "Reference (firmware)",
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
      {label:"Gốc START",data:[],backgroundColor:"#f59e0b",pointStyle:"crossRot",pointRadius:9,borderColor:"#92400e",borderWidth:2},
      {label:"Đường dự kiến",data:[],showLine:true,pointRadius:0,borderColor:"#64748b",borderDash:[6,5],borderWidth:1.5}
    ]
  },
  options: {
    responsive: true,
    maintainAspectRatio: false,
    animation: false,
    layout:{padding:{left:50,right:12,top:10,bottom:36},autoPadding:false},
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
  if(!simTimer){if(!safety.running||!runOrigin)return;if(!telemetryBase)telemetryBase={...d};d={...d,xref:runOrigin.x+d.xref-telemetryBase.x,yref:runOrigin.y+d.yref-telemetryBase.y};}

  const refArr = chartTrajectory.data.datasets[0].data;
  const trkArr = chartTrajectory.data.datasets[1].data;
  appendPathPoint(refArr,{ x: d.xref, y: d.yref });
  if(simTimer){appendPathPoint(trkArr,{x:d.x,y:d.y});chartTrajectory.data.datasets[2].data=[{x:d.x,y:d.y}];}


  for(const [chart,fields] of [[chartErrors,["ex","ey","eth"]],[chartDesiredVel,["vc","wc"]],[chartRealVel,["v","w"]]]){
    chart.data.datasets.forEach((ds,i)=>{ds.data.push({x:d.t,y:d[fields[i]]});if(ds.data.length>MAX_POINTS)ds.data.shift();});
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
  for(const chart of [chartErrors,chartDesiredVel,chartRealVel]){
    const x=timeDomain(chart.data.datasets[0].data.at(-1)?.x??0);
    const values=chart.data.datasets.flatMap(ds=>ds.data.filter(p=>p.x>=x.min&&p.x<=x.max).map(p=>p.y));
    const y=valueDomain(values,chart===chartErrors?2:.04);
    for(const [axis,domain] of [["x",x],["y",y]]){const o=chart.options.scales[axis];o.min=domain.min;o.max=domain.max;o.ticks.stepSize=domain.stepSize;}
    chart.update("none");
  }
  needsChartRender = false;
}, 100);

function resetAllCharts() {
  simResults=false;document.getElementById("refLegendText").textContent="Reference (firmware)";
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
function cameraNormToRealCm(u,v){const p=gridInverse&&project(gridInverse,u,v);return p?{x:p.x,y:-p.y,insideBounds:u>=0&&u<=1&&v>=0&&v<=1}:{x:NaN,y:NaN,insideBounds:false};}

function updateSettingsPickedPointReadout() {
  const readoutEl = document.getElementById("settingsPickedPointReadout");
  
  if (!readoutEl) return;

  if (!pickedPointNorm) {
    readoutEl.textContent = "Chưa chọn điểm (bấm \"Điểm chọn\" rồi click lên khung hình)";
    return;
  }

  const real = measuredPoint()??{x:NaN,y:NaN};
  const scopeNote = gridConfirmed ? "" : " [Tọa độ dự kiến – chưa xác nhận lưới]";
  readoutEl.textContent = `${tracker.state === "LOCKED" && Number.isFinite(real.x) ? (pointConfirmed?"Đã khóa":"Đang bám thử – chờ xác nhận") : tracker.state==="ACQUIRING"?"Đang lấy mẫu":tracker.state==="ERROR"?"Lỗi tracker":tracker.template ? "Đang tìm lại" : "Chưa khóa được mẫu"} | X = ${Number.isFinite(real.x)?real.x.toFixed(1):"—"} cm | Y = ${Number.isFinite(real.y)?real.y.toFixed(1):"—"} cm${scopeNote}`;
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
  const targetW = 1440;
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

function pullSourceFrameToCanvas(){const videoEl=document.getElementById("cameraVideo");if(!localCameraStream||videoEl.readyState<2||!videoEl.videoWidth)return false;recordNativeCameraResolution(videoEl.videoWidth,videoEl.videoHeight);drawSourceCoverToLockedCanvas(videoEl,videoEl.videoWidth,videoEl.videoHeight);return true;}

function renderWarpedCameraFrame() {
  // The source frame was captured once before dispatching tracking.
  if (!hasActiveVideoFeed()) return false;

  const srcW = srcVideoCanvas.width;
  const srcH = srcVideoCanvas.height;

  // Luôn giữ dstWarpCanvas đúng tỷ lệ khung hình cố định (spanX : spanY)
  syncWarpCanvasAspect();
  const dstW = dstWarpCanvas.width;
  const dstH = dstWarpCanvas.height;

  if (isFullFrameDefault()) {
    dstWarpCtx.clearRect(0,0,dstW,dstH);
    dstWarpCtx.drawImage(srcVideoCanvas, 0, 0, srcW, srcH, 0, 0, dstW, dstH);
    return true;
  }

  const H = computeRectToQuadHomography(dstW, dstH, calibCorners);
  if(!H)return false;
  const srcImg = srcVideoCtx.getImageData(0, 0, srcW, srcH);
  const src = srcImg.data;
  const dstImg = dstWarpCtx.createImageData(dstW, dstH);
  const dst = dstImg.data;

  const h0 = H[0] * srcW, h1 = H[1] * srcW, h2 = H[2] * srcW;
  const h3 = H[3] * srcH, h4 = H[4] * srcH, h5 = H[5] * srcH;
  const h6 = H[6], h7 = H[7], h8 = H[8];

  for (let y = 0; y < dstH; y++) {
    let numU = h1 * y + h2;
    let numV = h4 * y + h5;
    let den = h7 * y + h8;
    let out = y * dstW * 4;

    for (let x = 0; x < dstW; x++, out += 4) {
      const invDen = 1.0 / den;
      const fx = numU * invDen;
      const fy = numV * invDen;

      if (fx >= 0 && fy >= 0 && fx < srcW - 1 && fy < srcH - 1) {
        const x0 = fx | 0, y0 = fy | 0;
        const dx = fx - x0, dy = fy - y0;
        const x1 = x0 + 1, y1 = y0 + 1;
        const p00 = (y0 * srcW + x0) * 4;
        const p10 = (y0 * srcW + x1) * 4;
        const p01 = (y1 * srcW + x0) * 4;
        const p11 = (y1 * srcW + x1) * 4;
        const w00 = (1 - dx) * (1 - dy), w10 = dx * (1 - dy), w01 = (1 - dx) * dy, w11 = dx * dy;
        dst[out]   = src[p00] * w00 + src[p10] * w10 + src[p01] * w01 + src[p11] * w11;
        dst[out+1] = src[p00+1] * w00 + src[p10+1] * w10 + src[p01+1] * w01 + src[p11+1] * w11;
        dst[out+2] = src[p00+2] * w00 + src[p10+2] * w10 + src[p01+2] * w01 + src[p11+2] * w11;
        dst[out+3] = 255;
      } else {
        dst[out] = 0; dst[out+1] = 0; dst[out+2] = 0; dst[out+3] = 0;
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
// Preview uses rectified coordinates after calibration; manual calibration always uses raw camera.
function drawSettingsCalibrationCanvas(sourceReady,frameReady){
  const c=document.getElementById("settingsCalibCanvas"),ctx=c.getContext("2d"),w=c.width,h=c.height;
  const fresh=sourceReady&&performance.now()-lastCameraAt<500&&hasActiveVideoFeed();
  const rectified=frameReady&&!!gridH&&lastWarpGrid===gridH&&lastWarpAt===lastCameraAt&&sequentialPickStep<0;
  ctx.fillStyle="#0f172a";ctx.fillRect(0,0,w,h);
  if(fresh){ctx.drawImage(rectified?dstWarpCanvas:srcVideoCanvas,0,0,w,h);if(!settingsFrame||settingsFrame.at!==lastCameraAt||settingsFrame.H!==(rectified?gridH:null))settingsFrame={at:lastCameraAt,gray:grayFrame(),H:rectified?gridH:null,bounds:{...camBounds}};}
  else settingsFrame=null;
  const toPreview=(u,v)=>rawToPreview(u,v,rectified?gridInverse:null,camBounds);
  if(sequentialPickStep>=0){
    ctx.save();
    ctx.strokeStyle="#22c55e"; ctx.fillStyle="#22c55e"; ctx.lineWidth=2; ctx.font="bold 14px sans-serif";
    manualGridCorners.forEach((pt,i)=>{const x=pt.u*w,y=pt.v*h; if(i===0)ctx.beginPath(); else {const prev=manualGridCorners[i-1]; ctx.beginPath(); ctx.moveTo(prev.u*w,prev.v*h); ctx.lineTo(x,y); ctx.stroke();} ctx.beginPath(); ctx.arc(x,y,7,0,Math.PI*2); ctx.fill(); ctx.fillStyle="#ffffff"; ctx.fillText(String(i+1),x+10,y-10); ctx.fillStyle="#22c55e";});
    ctx.restore();
  }
  if(rectified){
    ctx.save();
    ctx.strokeStyle="rgba(14,165,233,.65)";ctx.lineWidth=1;
    const line=(x1,y1,x2,y2)=>{ctx.beginPath();ctx.moveTo((x1-camBounds.xMin)/(camBounds.xMax-camBounds.xMin)*w,(camBounds.yMax-y1)/(camBounds.yMax-camBounds.yMin)*h);ctx.lineTo((x2-camBounds.xMin)/(camBounds.xMax-camBounds.xMin)*w,(camBounds.yMax-y2)/(camBounds.yMax-camBounds.yMin)*h);ctx.stroke();};
    for(let x=Math.ceil(camBounds.xMin/tileSize)*tileSize;x<=camBounds.xMax;x+=tileSize)line(x,camBounds.yMin,x,camBounds.yMax);
    for(let y=Math.ceil(camBounds.yMin/tileSize)*tileSize;y<=camBounds.yMax;y+=tileSize)line(camBounds.xMin,y,camBounds.xMax,y);

    ctx.strokeStyle="#f59e0b";ctx.lineWidth=2.2;line(-12,0,12,0);line(0,-12,0,12);ctx.fillStyle="#f59e0b";ctx.fillText("(0, 0)",w/2+14,h/2-10);
    ctx.restore();
  }
  if(pickedPointNorm&&measuredPoint()){const p=toPreview(pickedPointNorm.u,pickedPointNorm.v);if(p){const x=p.u*w,y=p.v*h;ctx.strokeStyle=pointConfirmed?"#22c55e":"#f59e0b";ctx.lineWidth=3;ctx.strokeRect(x-18,y-18,36,36);ctx.beginPath();ctx.moveTo(x-10,y);ctx.lineTo(x+10,y);ctx.moveTo(x,y-10);ctx.lineTo(x,y+10);ctx.stroke();}}
}
function initSettingsCalibrationHandlers(){
  const c=document.getElementById("settingsCalibCanvas");c.addEventListener("pointerdown",e=>{
    if(safety.running||safety.pending||!settingsFrame||performance.now()-settingsFrame.at>500)return;
    const r=c.getBoundingClientRect(),u=(e.clientX-r.left)/r.width,v=(e.clientY-r.top)/r.height;
    if(u<0||u>1||v<0||v>1)return;
    const p=previewToRaw(u,v,settingsFrame.H,settingsFrame.bounds);
    if(sequentialPickStep>=0){
      if(!p){document.getElementById("calibGuideText").textContent="Điểm chọn nằm ngoài ảnh webcam – chọn lại.";return;}
      const snapped=p; // honor precise manual click; no snapping to unrelated nearby texture
      manualGridCorners[sequentialPickStep]=snapped;
      sequentialPickStep++;
      if(sequentialPickStep<4){document.getElementById("calibGuideText").textContent=`Hiệu chỉnh tay lưới: chọn góc ${sequentialPickStep+1}/4 của cùng một ô gạch.`;}
      else {completeManualGridCalibration();}
      return;
    }
    if(!isPickingTestPoint)return;
    if(!p){document.getElementById("calibGuideText").textContent="Vùng ngoài ảnh webcam – chọn lại trong ảnh.";return;}
    pointConfirmed=false;pickedPointNorm=p;
    const ok=tracker.lock(settingsFrame.gray,TRACK_W,TRACK_H,p.u,p.v,settingsFrame.at);
    trackedAt=-Infinity;lastTrackFrame=null;isPickingTestPoint=!ok;
    document.getElementById("calibGuideText").textContent=ok?"Đang lấy mẫu từ khung đã click…":"Không thể khởi động tracker – tải lại trang.";
    updateSettingsPickedPointReadout();
  });
}
function updateCalibReadout(){}
function startPointPickMode(){if(safety.running||safety.pending||simTimer)return;if(sequentialPickStep>=0){document.getElementById("calibGuideText").textContent="Đang ở chế độ hiệu chỉnh tay lưới – hoàn tất 4 góc trước.";return;}if(!gridH){document.getElementById("calibGuideText").textContent="Cần tự nhận dạng hoặc hiệu chỉnh lưới trước khi chọn điểm.";return;}if(simResults){resetAllCharts();updateGridStart();}clearTrack();isPickingTestPoint=true;document.getElementById("calibGuideText").textContent="Click vào vùng có hoa văn rõ trên robot; ảnh đã được cắt theo lưới hợp lệ để thao tác chính xác hơn.";}
function lockSelectedPoint(){
  if(safety.running||safety.pending||simTimer)return;
  if(sequentialPickStep>=0){document.getElementById("calibGuideText").textContent="Hãy hoàn tất hiệu chỉnh tay lưới trước khi xác nhận điểm chọn.";return;}
  if(!gridH){document.getElementById("calibGuideText").textContent="Cần nhận dạng lưới trước khi xác nhận điểm.";return;}
  if(!tracker.template||!measuredPoint()){document.getElementById("calibGuideText").textContent="Chưa có điểm bám mới – chọn điểm hoặc chờ tìm lại trước khi xác nhận.";return;}
  if(simResults)resetAllCharts();gridConfirmed=true;setCenterStart();document.getElementById("gridStatus").textContent=gridSummary+" Đã xác nhận cùng điểm chọn.";pointConfirmed=true;isPickingTestPoint=false;document.getElementById("calibGuideText").textContent="Đã khóa điểm – giữ mẫu gốc, tự tìm lại khi mất dấu.";updateSettingsPickedPointReadout();
}

// Vòng lặp kết xuất Camera + Ghi hình 30 FPS
let lastRenderError=-Infinity,lastRecordedFrame=-Infinity,lastVideoTime=-1,lastVideoSource=null,lastRender=0,lastWarpAt=-Infinity,lastWarpGrid=null,lastSourceAt=-Infinity;
function cameraRenderLoop(now=performance.now()) {
  requestAnimationFrame(cameraRenderLoop);
  if(now-lastRender<30)return;lastRender=now;
  try{
  const vid=document.getElementById("cameraVideo");
  if(vid?.srcObject&&localCameraStream&&vid.readyState>=2&&(vid!==lastVideoSource||vid.currentTime!==lastVideoTime)){lastVideoSource=vid;lastVideoTime=vid.currentTime;lastCameraAt=now;}
  const overlayCanvas = document.getElementById("cameraOverlayCanvas");
  let sourceReady=now-lastCameraAt<500&&hasActiveVideoFeed();
  if(sourceReady&&lastSourceAt!==lastCameraAt){sourceReady=pullSourceFrameToCanvas();if(sourceReady)lastSourceAt=lastCameraAt;}
  // Capture and dispatch tracking BEFORE doing the expensive HD perspective warp.
  if(sourceReady&&sequentialPickStep<0&&autoGridPending&&now>=nextGridAttempt&&!simTimer&&!safety.running&&!safety.pending)autoGrid();
  if(tracker.template){
    if(!sourceReady){tracker.markLost();trackedAt=-Infinity;traceGap=true;updateSettingsPickedPointReadout();}
    else if(!tracker.pending&&lastCameraAt>tracker.lastSent)tracker.update(grayFrame(),TRACK_W,TRACK_H,lastCameraAt);
  }
  let frameReady=sourceReady&&(lastCameraAt===lastWarpAt&&gridH===lastWarpGrid||renderWarpedCameraFrame());
  if(frameReady){lastWarpAt=lastCameraAt;lastWarpGrid=gridH;}
  const p=measuredPoint();
  // Finished simulation must never freeze the live coordinate display.
  if(!simTimer&&simResults&&p&&pointConfirmed){resetAllCharts();updateGridStart();}
  if(!simTimer&&!simResults){
    const ds=chartTrajectory.data.datasets;
    if(p){
      ds[2].data=[{x:p.x,y:p.y}];
      if(safety.running&&runOrigin&&pointConfirmed&&lastTrackFrame!==lastTraceFrame){lastTraceFrame=lastTrackFrame;if(traceGap){appendPathPoint(ds[1].data,{x:null,y:null});traceGap=false;}appendPathPoint(ds[1].data,{x:p.x,y:p.y});}
      document.getElementById("coordReadout").textContent=`X: ${p.x.toFixed(1)} cm | Y: ${p.y.toFixed(1)} cm${pointConfirmed?"":" (dự kiến)"}${p.x<camBounds.xMin||p.x>camBounds.xMax||p.y<camBounds.yMin||p.y>camBounds.yMax?" · ngoài khung":""}`;
    }else{ds[2].data=[];document.getElementById("coordReadout").textContent="X: — | Y: —";}
    needsChartRender=true;
  }
  if((safety.running||safety.pending?.cmd==="START")&&!trackingReady()){appendLog("[WARN] Mất điểm theo dõi – yêu cầu STOP");stopRobot("FAULT");}
  document.getElementById("trackHome").textContent=trackingReady()?`Đã khóa điểm · ${Math.round((pickedPointNorm.score??0)*100)}% NCC`:p?"Bám thử – chờ xác nhận":tracker.state==="ACQUIRING"?"Đang lấy mẫu":tracker.state==="ERROR"?"Lỗi tracker":tracker.template?"Đang tìm lại điểm":"Chưa khóa điểm";
  if((simTimer||simResults)&&!gridH&&overlayCanvas)overlayCanvas.getContext("2d").clearRect(0,0,overlayCanvas.width,overlayCanvas.height);
  if(!frameReady&&overlayCanvas)overlayCanvas.getContext("2d").clearRect(0,0,overlayCanvas.width,overlayCanvas.height);
  if (frameReady && overlayCanvas && isCameraDisplayOn && ((!simTimer&&!simResults)||gridH)) {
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

  if(mediaRecorder?.state==="recording"&&now-lastRecordedFrame>=66){lastRecordedFrame=now;renderRecordingFrame();}
  // Luôn cập nhật khung bắt điểm & Điểm chọn trong Cài đặt
  if(document.getElementById("view-settings").classList.contains("active")){drawSettingsCalibrationCanvas(sourceReady,frameReady);updateSettingsPickedPointReadout();}

  }catch(err){tracker.markLost();trackedAt=-Infinity;traceGap=true;if(safety.running||safety.pending?.cmd==="START")stopRobot("FAULT");if(now-lastRenderError>2000){lastRenderError=now;appendLog("[CAM ERR] "+err.message);}}
}

// Tổng hợp video đầu ra giữ nguyên tỷ lệ thật của vùng hoạt động
function renderRecordingFrame(){const W=recordCanvas.width,H=recordCanvas.height;recordCtx.fillStyle="#fff";recordCtx.fillRect(0,0,W,H);recordCtx.fillStyle="#172b45";recordCtx.font="20px sans-serif";recordCtx.fillText(`COSMO AGV | ${safety.state} | ${new Date().toLocaleTimeString()} | ${trackingReady()?"TRACK LOCKED":"TRACK LOST / OFFLINE"}`,20,28);const panels=[[chartTrajectory,0,40,1180,H-40,"Quỹ đạo bám"],[chartErrors,1190,40,W-1190,(H-40)/3,"Sai số bám"],[chartDesiredVel,1190,40+(H-40)/3,W-1190,(H-40)/3,"Vận tốc đặt"],[chartRealVel,1190,40+2*(H-40)/3,W-1190,(H-40)/3,"Vận tốc thực tế"]];for(const [chart,x,y,w,h,label] of panels){recordCtx.fillStyle="#172b45";recordCtx.font="18px sans-serif";recordCtx.fillText(label,x+8,y+22);const c=chart.canvas;if(!c.width||!c.height)continue;const scale=Math.min((w-16)/c.width,(h-30)/c.height),dw=c.width*scale,dh=c.height*scale,dx=x+(w-dw)/2,dy=y+26+(h-30-dh)/2;if(chart===chartTrajectory&&isCameraDisplayOn&&performance.now()-lastCameraAt<1500){recordCtx.globalAlpha=camOpacity;const a=chart.chartArea;const sx=dw/chart.width,sy=dh/chart.height;recordCtx.drawImage(dstWarpCanvas,dx+a.left*sx,dy+a.top*sy,(a.right-a.left)*sx,(a.bottom-a.top)*sy);recordCtx.globalAlpha=1;}recordCtx.drawImage(c,dx,dy,dw,dh);}}

// ==========================================
// 5. QUẢN LÝ WEBCAM MÁY NÀY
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

  camBadge.textContent=localCameraStream?"Webcam đang bật":"Chưa bật webcam";camBadge.classList.toggle("connected",!!localCameraStream);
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
  if(gridH){if(safety.running||safety.pending)stopRobot("FAULT");clearTrack();resetGrid();appendLog("[WARN] Độ phân giải webcam thay đổi – cần hiệu chuẩn lại");}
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
function syncLockedCameraAspect(){const c=document.getElementById("settingsCalibCanvas");c.width=1440;c.height=810;syncWarpCanvasAspect();chartTrajectory.update("none");updateSettingsPickedPointReadout();}

async function startLocalCamera() {
  if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
    appendLog("[ERR] Trình duyệt không hỗ trợ truy cập Camera.");
    return;
  }

  try {
    const deviceId = document.getElementById("cameraDeviceSelect").value;
    const constraints = {
      video: deviceId
        ? { deviceId: { exact: deviceId }, width: { ideal: 1920 }, height: { ideal: 1080 }, frameRate:{ideal:30,max:60} }
        : { width: { ideal: 1920 }, height: { ideal: 1080 }, frameRate:{ideal:30,max:60} },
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

    isCameraDisplayOn = true;
    syncCameraUIState();

    appendLog(`[CAM] Đã bật camera máy này (${videoEl.videoWidth}×${videoEl.videoHeight}) — Khung khóa cố định ${getLockedAspectLabel()}.`);
  } catch (err) {
    if(localCameraStream){localCameraStream.getTracks().forEach(t=>t.stop());localCameraStream=null;document.getElementById("cameraVideo").srcObject=null;}syncCameraUIState();appendLog(`[ERR] Không thể mở camera: ${err.message}`);
  }
}

function stopLocalCamera() {
  clearTrack();resetGrid();lastCameraAt=-Infinity;
  stopVideoRecording(true);
  if (localCameraStream) {
    localCameraStream.getTracks().forEach(t => t.stop());
    localCameraStream = null;document.getElementById("cameraVideo").srcObject=null;
  }
  if (activeCamSource === "LOCAL") {
    isCameraDisplayOn = false;
  }
  syncCameraUIState();
  appendLog("[CAM] Đã tắt camera máy này.");
}

// Nút Bật / Tắt Camera gọn gàng trên Trang chủ
async function handleHomeToggleCamera(){if(safety.running||safety.pending)return;localCameraStream?stopLocalCamera():await startLocalCamera();}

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
function requestCommand(cmd){if(!serialPort||simTimer||serialBusy)return;if(cmd==="START"&&currentMode==="MANUAL"&&(!phoneConnected||relaySocket?.readyState!==WebSocket.OPEN)){appendLog("[REJECT] Chưa kết nối joystick");return;}if(cmd==="START"&&(!trackingReady()||!startAligned()||!isCameraDisplayOn||mediaRecorder)){appendLog("[REJECT] Cần xác nhận lưới và đưa điểm robot về tâm (0,0) trong phạm vi 5 cm; chờ ghi hình kết thúc");return;}const payload=safety.request(cmd);if(!payload){appendLog("[REJECT] "+cmd+" – chưa đủ điều kiện");return;}if(cmd==="START"){document.querySelector('[data-target="view-home"]').click();[chartTrajectory,chartErrors,chartDesiredVel,chartRealVel].forEach(c=>c.resize());runOrigin={...gridStart};telemetryBase=null;lastTraceFrame=null;traceGap=false;resetAllCharts();chartTrajectory.data.datasets[1].data=[currentPoint()];chartTrajectory.data.datasets[2].data=[currentPoint()];updateGridStart();chartTrajectory.update("none");if(!startVideoRecording()){stopRobot("FAULT");return;}}void sendSerialCommand({...payload,session:robotSession}).then(ok=>{if(!ok&&safety.pending?.seq===payload.seq)stopRobot("FAULT");});publishControl();}
function updateDiagnostics(m){for(const k of ["battery","lift_mm","rotation_deg","load_kg","can","brake","limit","fault"]){const el=document.getElementById("diag-"+k);if(el)el.textContent=typeof m[k]==="number"&&Number.isFinite(m[k])||typeof m[k]==="string"?String(m[k]).slice(0,80):"—";}lastDiagnosticsAt=performance.now();}
let lastDiagnosticsAt=-Infinity;
setInterval(()=>{if(safety.running&&safety.fresh&&trackingReady()&&!safety.timeout()&&serialPort&&!serialBusy)void serialQueue.send({cmd:"HEARTBEAT",session:robotSession});},100);
setInterval(()=>{if(safety.timeout()||((safety.running||safety.pending?.cmd==="START")&&!trackingReady()))stopRobot("FAULT");document.getElementById("homeSafety").textContent=`An toàn: ${safety.state}${simTimer?" | MÔ PHỎNG":simResults?" | MÔ PHỎNG ĐÃ DỪNG":gridConfirmed&&gridStart&&trackingReady()&&!startAligned()&&!safety.running?" | Đưa robot về tâm (0,0) (≤5 cm)":""}`;const connected=!!serialPort&&!serialBusy;document.getElementById("btnStart").disabled=!connected||!safety.fresh||!['READY','STOPPED'].includes(safety.state)||!trackingReady()||!startAligned()||!isCameraDisplayOn||!!mediaRecorder||(currentMode==="MANUAL"&&(!phoneConnected||relaySocket?.readyState!==WebSocket.OPEN));document.getElementById("btnReset").disabled=!connected||!safety.fresh||!['READY','STOPPED','FAULT','E_STOP'].includes(safety.state);for(const id of ['btnStop','btnEstopPC'])document.getElementById(id).disabled=!serialPort;document.querySelectorAll('.mode-btn,.traj-btn,#inputRadius,#inputRefVel,#btnSendTrajectory,#btnNewQR,#tileSize').forEach(e=>e.disabled=!!safety.pending||safety.running||safety.estop||!!simTimer);document.querySelectorAll('.cam-src-btn,#btnToggleCamera,#cameraDeviceSelect,#btnHomeToggleCamera,#btnPickTestPoint,#btnLockPoint,#btnAutoGrid,#btnManualGrid,#btnHomeGridStart').forEach(e=>e.disabled=safety.running||!!safety.pending||!!simTimer);if(performance.now()-lastDiagnosticsAt>1000)document.querySelectorAll('[id^="diag-"]').forEach(e=>e.textContent="—");},100);
function updateConnectionUI(connected, baudRate = 115200) {
  const dot = document.getElementById("connDot");
  const badge = document.getElementById("comStatusBadge");
  const btn = document.getElementById("btnConnectSerial");

  if (connected) {
    dot.classList.add("connected");
    badge.classList.add("connected");
    badge.textContent="CONNECT";
    btn.textContent = "Ngắt kết nối";
    btn.classList.replace("btn-primary", "btn-stop");
  } else {
    dot.classList.remove("connected");
    badge.classList.remove("connected");
    badge.textContent="DISCONNECTED";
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
    simResults=true; // Keep the completed offline charts until a new trial or calibration.
    btn.textContent = "Chạy mô phỏng quỹ đạo";
    appendLog("[SIM] Đã dừng mô phỏng.");
    return;
  }

  if(serialPort||serialBusy){appendLog("[REJECT] Ngắt COM trước khi mô phỏng");return;}
  resetAllCharts();
  btn.textContent = "Dừng mô phỏng";
  appendLog("[SIM] Bắt đầu mô phỏng hình học offline...");

  const origin={x:0,y:0},R=Number(document.getElementById("inputRadius").value),kind=currentTrajectory,speed=Number(document.getElementById("inputRefVel").value);
  if(!Number.isFinite(R)||R<20||R>500||!Number.isFinite(speed)||speed<.01||speed>.5){btn.textContent="Chạy mô phỏng quỹ đạo";appendLog("[REJECT] Tham số mô phỏng ngoài phạm vi");return;}
  if(!gridH){const half=Math.max(160,R*1.15*16/9);camBounds={xMin:-half,xMax:half,yMin:-half*9/16,yMax:half*9/16};syncPlotBounds();}
  const begin=performance.now();const tick=()=>{const t=(performance.now()-begin)/1000,p=simulationPose(t,origin,kind,R,speed);pushTelemetryPoint({t,xref:p.x,yref:p.y,x:p.x,y:p.y,ex:0,ey:0,eth:0,vc:p.v,wc:p.w,v:p.v,w:p.w});};simTimer=setInterval(tick,100);simResults=true;document.getElementById("refLegendText").textContent="Reference (mô phỏng)";chartTrajectory.data.datasets[3].data=[origin];chartTrajectory.data.datasets[4].data=plannedPath(origin,kind,R);const p0=simulationPose(0,origin,kind,R,speed);pushTelemetryPoint({t:0,xref:0,yref:0,x:0,y:0,ex:0,ey:0,eth:0,vc:p0.v,wc:p0.w,v:p0.v,w:p0.w});document.getElementById("gridStartReadout").textContent="Gốc mô phỏng (0,0)";if(gridH)updatePlan();appendLog("[SIM] Quỹ đạo hình học: tâm → biên → quay tại chỗ → vòng tròn; không phải mô phỏng bộ điều khiển.");
}

// ==========================================
// 10. KẾT NỐI WEBSOCKET NHẬN LỆNH TỪ ĐIỆN THOẠI JOYSTICK
// ==========================================
function renderPhoneQR(){document.getElementById("sessionCodeText").textContent=sessionId;const url=`${location.origin}/joystick.html?session=${sessionId}`;const box=document.getElementById("qrcodeBox");box.replaceChildren();if(typeof QRCode!=="undefined")new QRCode(box,{text:url,width:140,height:140});else box.textContent="Không tải được QRCode";}
function rotatePhoneQR(){if(safety.running||safety.pending||serialBusy)return;clearTimeout(phoneRetry);controlLease=null;phoneConnected=false;const old=relaySocket;relaySocket=null;sessionId="cosmo-"+randomHex();if(old){old.onclose=null;old.onmessage=null;old.close();}document.getElementById("qrStatusText").textContent="Đang chờ điện thoại quét mã mới...";document.getElementById("joystickDataBadge").textContent="Chưa có dữ liệu Joystick";renderPhoneQR();initPhoneWebSocket();}
function initPhoneWebSocket() {
  try {
    const proto = window.location.protocol === "https:" ? "wss:" : "ws:";
    const wsUrl = `${proto}//${window.location.host}/ws?session=${encodeURIComponent(sessionId)}&role=pc&owner=${ownerToken}&kind=phone`;
    const socket=new WebSocket(wsUrl);relaySocket=socket;const generation=sessionId;

    const statusText = document.getElementById("qrStatusText");
    const joyBadge = document.getElementById("joystickDataBadge");

    socket.onmessage = (event) => {
      if(socket!==relaySocket||generation!==sessionId)return;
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
            if(safety.mode==="MANUAL"&&(safety.state==="RUNNING_MANUAL"||safety.state==="START_PENDING"))stopRobot("FAULT");
          }
        }

        if(msg.type==="joy" && Number.isFinite(msg.v)&&Number.isFinite(msg.w)){joyBadge.textContent=`v: ${msg.v.toFixed(2)} m/s | w: ${msg.w.toFixed(2)} rad/s`;const payload=controlLease&&msg.lease===controlLease?safety.joy(msg):null;if(payload)void sendSerialCommand({...payload,session:robotSession});}
        if(msg.type==="estop")stopRobot("E_STOP");
      } catch (_) {}
    };

    socket.onclose = () => {
      if(socket!==relaySocket||generation!==sessionId)return;
      phoneConnected=false;
      if(safety.mode==="MANUAL"&&(safety.running||safety.pending))stopRobot("FAULT");
      clearTimeout(phoneRetry);phoneRetry=setTimeout(()=>{if(generation===sessionId&&socket===relaySocket)initPhoneWebSocket();},2000);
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

  renderPhoneQR();document.getElementById("btnNewQR").addEventListener("click",rotatePhoneQR);
  document.getElementById("btnAutoGrid").addEventListener("click",autoGrid);
  document.getElementById("btnManualGrid").addEventListener("click",startManualGridCalibration);
  document.getElementById("btnHomeGridStart").addEventListener("click",setCenterStart);
  document.getElementById("tileSize").addEventListener("change",e=>{
    if(safety.running||safety.pending||simTimer){e.target.value=tileSize;return;}
    const n=Number(e.target.value);if(!Number.isFinite(n)||n<5||n>200){e.target.value=tileSize;appendLog("[REJECT] Cạnh ô gạch phải từ 5 đến 200 cm");return;}
    if(n===tileSize)return;tileSize=n;clearTrack();resetGrid();if(localCameraStream)autoGrid();
  });
  document.getElementById("inputRadius").addEventListener("input",updatePlan);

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

  // Độ mờ lớp camera & thiết lập bắt 4 góc / Điểm chọn trong Cài đặt
  document.getElementById("btnPickTestPoint").addEventListener("click",startPointPickMode);
  document.getElementById("btnLockPoint").addEventListener("click",lockSelectedPoint);
  // Chuyển chế độ Thủ công / Tự động và đồng bộ sang điện thoại
  document.querySelectorAll(".mode-btn").forEach(btn => {
    btn.addEventListener("click", () => {
      if(safety.running||safety.pending||safety.estop)return;
      document.querySelectorAll(".mode-btn, .mode-panel").forEach(el => el.classList.remove("active"));
      btn.classList.add("active");
      currentMode = btn.dataset.mode;
      safety.mode=currentMode; publishControl();updatePlan();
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
      currentTrajectory = btn.dataset.traj;updatePlan();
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

  requestAnimationFrame(cameraRenderLoop);
});
