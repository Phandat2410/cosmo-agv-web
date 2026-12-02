// ==========================================
// 1. CẤU HÌNH HỆ THỐNG & RING BUFFER
// ==========================================
const MAX_POINTS = 1000; // Giới hạn số điểm giữ trên đồ thị để tránh tràn RAM
let serialPort = null;
let serialReader = null;
let keepReading = false;
let currentMode = "MANUAL";
let currentTrajectory = "CIRCLE";
let simTimer = null;
let needsChartRender = false;
let relaySocket = null;

// Tạo mã phiên độc lập ngẫu nhiên (vd: cosmo-7hpfez)
const sessionId = "cosmo-" + Math.random().toString(36).substring(2, 8);

// ==========================================
// 2. KHỞI TẠO 4 ĐỒ THỊ CHART.JS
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

// Đồ thị 1: Quỹ đạo bám (Scatter X-Y)
const chartTrajectory = new Chart(document.getElementById("chartTrajectory"), {
  type: "scatter",
  data: {
    datasets: [
      {
        label: "Reference",
        data: [],
        borderColor: "#2563eb",
        backgroundColor: "#2563eb",
        showLine: true,
        borderWidth: 2,
        pointRadius: 0
      },
      {
        label: "Tracking",
        data: [],
        borderColor: "#ef4444",
        backgroundColor: "#ef4444",
        showLine: true,
        borderWidth: 2,
        pointRadius: 0
      }
    ]
  },
  options: {
    responsive: true,
    maintainAspectRatio: false,
    animation: false,
    scales: {
      x: { title: { display: true, text: "X (cm)", font: { size: 11 } }, suggestedMin: -150, suggestedMax: 150 },
      y: { title: { display: true, text: "Y (cm)", font: { size: 11 } }, suggestedMin: -120, suggestedMax: 120 }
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
  // 1. Quỹ đạo
  const refArr = chartTrajectory.data.datasets[0].data;
  const trkArr = chartTrajectory.data.datasets[1].data;
  refArr.push({ x: d.xref, y: d.yref });
  trkArr.push({ x: d.x, y: d.y });
  if (refArr.length > MAX_POINTS) { refArr.shift(); trkArr.shift(); }

  // 2. Sai số
  chartErrors.data.labels.push(d.t.toFixed(1));
  chartErrors.data.datasets[0].data.push(d.ex);
  chartErrors.data.datasets[1].data.push(d.ey);
  chartErrors.data.datasets[2].data.push(d.eth);
  if (chartErrors.data.labels.length > MAX_POINTS) {
    chartErrors.data.labels.shift();
    chartErrors.data.datasets.forEach(ds => ds.data.shift());
  }

  // 3. Vận tốc đặt
  chartDesiredVel.data.labels.push(d.t.toFixed(1));
  chartDesiredVel.data.datasets[0].data.push(d.vc);
  chartDesiredVel.data.datasets[1].data.push(d.wc);
  if (chartDesiredVel.data.labels.length > MAX_POINTS) {
    chartDesiredVel.data.labels.shift();
    chartDesiredVel.data.datasets.forEach(ds => ds.data.shift());
  }

  // 4. Vận tốc thực tế
  chartRealVel.data.labels.push(d.t.toFixed(1));
  chartRealVel.data.datasets[0].data.push(d.v);
  chartRealVel.data.datasets[1].data.push(d.w);
  if (chartRealVel.data.labels.length > MAX_POINTS) {
    chartRealVel.data.labels.shift();
    chartRealVel.data.datasets.forEach(ds => ds.data.shift());
  }

  // Cập nhật thông số tức thời trên tiêu đề thẻ
  document.getElementById("coordReadout").textContent = `X: ${d.x.toFixed(1)} cm | Y: ${d.y.toFixed(1)} cm`;
  document.getElementById("errReadout").textContent = `ex: ${d.ex.toFixed(1)} | ey: ${d.ey.toFixed(1)} | eth: ${d.eth.toFixed(1)}°`;
  document.getElementById("desiredVelReadout").textContent = `Vc: ${d.vc.toFixed(2)} m/s | Wc: ${d.wc.toFixed(2)} rad/s`;
  document.getElementById("realVelReadout").textContent = `v: ${d.v.toFixed(2)} m/s | w: ${d.w.toFixed(2)} rad/s`;

  needsChartRender = true;
}

// Vòng lặp vẽ lại đồ thị giới hạn tối đa ~25 FPS để giữ mượt UI
setInterval(() => {
  if (!needsChartRender) return;
  chartTrajectory.update("none");
  chartErrors.update("none");
  chartDesiredVel.update("none");
  chartRealVel.update("none");
  needsChartRender = false;
}, 40);

function resetAllCharts() {
  chartTrajectory.data.datasets.forEach(ds => ds.data = []);
  [chartErrors, chartDesiredVel, chartRealVel].forEach(c => {
    c.data.labels = [];
    c.data.datasets.forEach(ds => ds.data = []);
  });
  needsChartRender = true;
}

// ==========================================
// 3. QUẢN LÝ WEB SERIAL API (CỔNG COM)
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
        lineBuffer = lines.pop(); // Giữ lại phần chưa kết thúc dòng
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

// Phân tích chuỗi CSV từ MCU: t,xref,yref,x,y,ex,ey,eth,vc,wc,v,w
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
// 4. BỘ MÔ PHỎNG QUỸ ĐẠO (KIỂM THỬ OFFLINE)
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
  const R = 100; // cm
  const wRef = 0.06; // rad/s
  let x = 0, y = 0;

  simTimer = setInterval(() => {
    t += 0.1;
    const angle = Math.PI / 2 - wRef * t;
    const xref = R * Math.cos(angle);
    const yref = R * Math.sin(angle);

    // Giả lập hội tụ từ tâm (0,0) ra quỹ đạo tròn trong ~20s đầu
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
// 5. KẾT NỐI WEBSOCKET NHẬN LỆNH TỪ ĐIỆN THOẠI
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

          // Chỉ gửi lệnh lái xuống vi điều khiển khi đang ở tab Thủ công (MANUAL)
          if (currentMode === "MANUAL") {
            sendSerialCommand({
              mode: "MANUAL",
              v: msg.v,
              w: msg.w
            });
          }
        }

        if (msg.type === "estop") {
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
// 6. GẮN SỰ KIỆN GIAO DIỆN & TẠO QR
// ==========================================
document.addEventListener("DOMContentLoaded", () => {
  if (!("serial" in navigator)) {
    document.getElementById("serialWarning").classList.remove("hidden");
  }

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
    });
  });

  // Nút START / STOP / RESET trên thanh điều hướng
  document.getElementById("btnStart").addEventListener("click", () => sendSerialCommand({ cmd: "START" }));
  document.getElementById("btnStop").addEventListener("click", () => sendSerialCommand({ cmd: "STOP" }));
  document.getElementById("btnReset").addEventListener("click", () => {
    resetAllCharts();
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

  // Tự động cập nhật trạng thái nếu rút cáp USB đột ngột
  if ("serial" in navigator) {
    navigator.serial.addEventListener("disconnect", () => {
      disconnectSerial();
    });
  }

  // Khởi chạy WebSocket kết nối với Cloudflare Worker
  initPhoneWebSocket();
});
