# COSMO AGV Web V2.2.2 — Center Start & Camera Alignment

Bản thử nghiệm nâng cấp từ V2.1. Không phải hệ thống an toàn đã chứng nhận. Chưa nối với robot có tải trước khi thử firmware và mạch an toàn độc lập.

## Chạy local và triển khai
Node.js 22, Chrome/Edge, webcam local (USB hoặc tích hợp), Internet để tải dependency và Chart.js/QRCode từ CDN. Tại thư mục có package.json:

```bash
npm install
npm test
npm run dev
```

Sau khi kiểm tra tại localhost, triển khai môi trường HTTPS thử nghiệm bằng `npx wrangler login` và `npm run deploy`. Giữ nguyên cấu hình Worker và migration Durable Object khi cập nhật deployment cũ. Không public điều khiển robot thật; QR là bearer capability, không thay thế xác thực và phân quyền người dùng. Không có Cloudflare Access/JWT trong bản này.

## Khắc phục HTTP 404 (V2.2.1)

ZIP V2.2.1 có `package.json`, `wrangler.jsonc`, `public/`, `src/` ngay tại thư mục gốc ZIP. Giải nén vào một thư mục mới. Nếu đưa lên GitHub, đặt các file này ở gốc repository hoặc cấu hình Root directory trỏ đúng thư mục chứa chúng. Không đưa chỉ `src/worker.js` lên Cloudflare bằng trình sửa code vì thiếu bộ static assets.

- Giữ tên Worker `cosmo-agv-web` và migration `v1` như cũ. Bật rõ `workers_dev: true`.
- `assets.directory = ./public`, `binding = ASSETS`, `html_handling = none`, `run_worker_first = true`. Worker ánh xạ `/` thành `/index.html`; `/joystick` và `/joystick/` thành `/joystick.html`; `/ws` giữ kiểm tra WebSocket và Durable Object. Đường dẫn không tồn tại vẫn trả 404, không fallback mọi yêu cầu thành HTML.
- `/healthz` kiểm tra các tài nguyên local, trả HTTP 200 với `version: 2.2.2`, `assets: ok`, `missing: []` hoặc 503 nếu thiếu file. Không kiểm tra webcam, robot, CDN hoặc kết nối WebSocket thật.

**Triển khai bằng terminal:** `npm install`, `npm test`, `npm run dev`. Mở `http://localhost:8787/healthz` và `/`. Sau đó `npx wrangler login`, `npx wrangler whoami`, `npm run deploy`. Lấy đúng URL trong output Wrangler, không giả định tài khoản đã đăng nhập đúng. `npm run deploy` tự chạy test trước khi deploy.

**Nếu dùng Cloudflare Workers Builds + GitHub:** Root directory để gốc repository nếu các file trên nằm trực tiếp tại gốc; Build command để trống (không cần build frontend); Deploy command `npx wrangler deploy`. Kiểm tra production branch, deployment mới nhất và log upload assets. Cloudflare → Worker → Settings → Domains & Routes: xác nhận workers.dev được bật và đúng subdomain. Nếu Worker chưa được kích hoạt tại URL cũ, `/healthz` cũng có thể 404; kiểm tra đúng tài khoản/Worker/URL trước. Nếu `/healthz` trả 503, kiểm tra danh sách missing và upload lại public/. Không đổi migration Durable Object để sửa 404.

Kết quả V2.2.1: 26 kiểm thử Node.js (19 cũ + 7 định tuyến/cấu hình, dùng ASSETS giả lập đọc file local); kiểm tra cú pháp JS đạt. Không cài được Wrangler do lỗi DNS npm EAI_AGAIN trong môi trường kiểm tra. Không xác nhận deployment hoặc HTTP thực tế trên tài khoản Cloudflare. Frontend, tracker, safety, firmware contract không thay đổi.

## Cài đặt webcam & lưới
1. Cài đặt → chọn webcam trên máy chạy web → Bật Camera. Camera từ laptop khác qua WebRTC/QR đã bị loại bỏ cả trang và endpoint Worker. Khung 16:9 cắt đều viền nếu ảnh nguồn không phải 16:9.
2. Ứng dụng thử nhận lưới tự động một lần khi webcam có ảnh. Có thể bấm **Tự nhận lưới 50 cm** để thử lại. Thuật toán tìm đường ron tối, chu kỳ và độ nghiêng gần vuông góc. Mỗi ô 50 × 50 cm. Kiểm tra đường lưới xanh trên ảnh preview có trùng ron thật, kể cả phía xa. Bấm **Xác nhận lưới đúng** chỉ khi đã đối chiếu. Không tự xác nhận kết quả nhận dạng.
3. Nếu auto sai/thiếu ron: nhập số ô ngang và dọc của một hình chữ nhật gồm nhiều ô gạch (khuyến nghị >= 3 ô mỗi chiều nếu nhìn đủ), bấm **Hiệu chuẩn 4 giao điểm**, click theo thứ tự trên trái, trên phải, dưới phải, dưới trái. Số ô là số khoảng giữa các đường ron, không phải số đường. Kiểm tra preview rồi xác nhận. Đây là hiệu chuẩn homography; cả hai chế độ đặt gốc tại giao điểm gần tâm ảnh nhất và đưa gốc đó về tâm khung 16:9. Ảnh được căn theo lưới trên cả Trang chủ và Cài đặt. Khi chọn 4 giao điểm, Cài đặt tạm hiển thị ảnh gốc. Trục X sang phải, Y lên trên trong mặt phẳng đã hiệu chuẩn. Không đo lại được độ méo ống kính bằng một ảnh; dùng camera cố định nhìn từ trên, hiệu chuẩn nội tại nếu cần độ chính xác cao.
4. Sau khi xác nhận lưới, gốc START tự cố định tại tâm (0,0), là giao điểm gạch gần tâm webcam nhất. Không cần click chọn gốc nữa. Điểm cam đứng yên; không phải marker đang di chuyển.
5. **Điểm chọn** → click vào marker đặc trưng trên AGV (mẫu lấy từ đúng frame đang hiển thị; khung vàng bám thử ngay) → **Xác nhận / khóa điểm** khi bám đúng (khung xanh). Xác nhận không lấy lại mẫu tại tọa độ click cũ. Đặt marker trên vị trí quy chiếu của robot. Đưa marker cách giao điểm START không quá 5 cm (ngưỡng phần mềm thử nghiệm, không phải sai số đo đã kiểm chứng). Không dùng một dấu gạch, vùng trơn hoặc vật giống hệt nhiều vật khác. Khi mất dấu app tìm lại dựa trên mẫu gốc, không tự START lại. Nếu mất dấu khi đang vận hành, app vẫn gửi STOP và khóa lỗi; phải RESET/START hợp lệ sau khi đủ điều kiện. Tắt webcam hoặc đổi thiết bị/độ phân giải sẽ yêu cầu hiệu chuẩn lại.

## Điều khiển, quỹ đạo và QR
- Header chỉ có CONNECT/DISCONNECTED cho kết nối COM; không yêu cầu nhập tên Windows. Trạng thái an toàn vẫn hiển thị gọn trong khối quỹ đạo. START/RESET vẫn phải có điều kiện an toàn, COM và ACK từ firmware.
- Chọn AUTO, vòng tròn hoặc số 8, bán kính, vận tốc; gửi cấu hình xuống firmware. Đường dự kiến nét đứt bắt đầu đúng gốc đã chọn, vòng tròn tiếp tuyến theo +X và số 8 dạng x=R sin(a), y=R sin(2a)/2. Đây là quy ước hình học của web, không khẳng định firmware có cùng hướng/biên dạng. Có thể bị cắt khỏi vùng quan sát nếu R quá lớn. Không tự bịa lệnh thiết lập gốc firmware.
- START chốt gốc tâm lưới, bắt đầu ghi 4 biểu đồ, gửi lệnh START theo giao thức V2. Đường đỏ là vết marker thực tế, xanh lá là vị trí hiện tại, cam là gốc START; đường xanh dương là xref/yref thật do firmware gửi, tịnh tiến từ gốc tâm theo pose odometry đầu tiên sau ACK, không trừ mẫu xref/yref đầu tiên để ép đường tham chiếu khớp tâm. Nếu firmware tự chạy từ tâm ra biên, đường xanh vẫn phản ánh dữ liệu thực; phải sửa bộ sinh quỹ đạo firmware để robot thật xuất phát tiếp tuyến từ điểm bắt đầu. Không ghép đoạn từ gốc giả tới mẫu tham chiếu đầu tiên. Giả định trục và đơn vị firmware trùng trục camera; chưa hiệu chuẩn phép quay giữa hai hệ tọa độ. Các biểu đồ sai số/vận tốc vẫn từ firmware.
- Chế độ mô phỏng là quỹ đạo hình học offline, không kiểm chứng PID/SMC/MPC. Không chạy đồng thời COM.
- Nút **QR mới** tạo phòng mới, hủy lease và đóng WebSocket cũ; chỉ cho phép khi không chạy/không chờ lệnh. Điện thoại cần quét QR mới. Worker đóng guest khi PC đóng phiên. Không chia sẻ QR công khai.
- Giữ watchdog, ACK, STOP, E-STOP SW và ghi 4 biểu đồ. Mạch E-STOP vật lý, watchdog firmware, phanh giữ tải vẫn bắt buộc.

## Tracker mới
NCC mẫu cố định grayscale 240×135, dự báo vị trí từ vận tốc ảnh, tìm cục bộ mở rộng, tìm toàn ảnh khi không chắc chắn, mẫu xoay theo bước 15°, tìm lại cần 2 frame phù hợp. Tần số mục tiêu ~30 Hz, thực tế phụ thuộc webcam, CPU, độ nhòe và quá trình tìm kiếm. Có thể nhầm khi chỉ còn một vật giống mẫu trong khung; không phải hệ thống nhận dạng danh tính/định vị an toàn. Nên dùng marker tương phản duy nhất. Không nội suy vết đã mất. Gốc lưới không bị cập nhật khi marker di chuyển.

## Hợp đồng firmware V2 — bắt buộc bổ sung trước khi START

Các dòng UTF-8 JSON kết thúc LF. CSV telemetry gốc giữ 12 trường `t,xref,yref,x,y,ex,ey,eth,vc,wc,v,w` (cm, độ, m/s, rad/s theo giao diện gốc). Không suy ra trạng thái an toàn từ CSV. Firmware cần gửi trạng thái định kỳ (đề xuất 10 Hz) từ trạng thái thật:

```json
{"type":"status","state":"READY"}
```

Các state: READY, STOPPED, RUNNING_MANUAL, RUNNING_AUTO, FAULT, E_STOP. Khi Web mở COM sẽ yêu cầu STOP; chỉ cho phép START khi trạng thái READY/STOPPED mới được nhận. START ví dụ:

```json
{"cmd":"START","seq":1,"mode":"MANUAL","session":"<robot-session>"}
{"type":"ack","cmd":"START","seq":1,"session":"<robot-session>","success":true,"state":"RUNNING_MANUAL"}
```

Firmware phải kiểm tra interlock trước khi ACK, không tự chạy khi nối lại, không chấp nhận lệnh sai phiên hoặc state. RESET tương tự, ACK state READY; nếu đã E_STOP phải có `estopReleased:true` chỉ sau khi mạch an toàn cho phép. STOP là `{"cmd":"STOP"}`; trả status STOPPED chỉ khi đã thực sự dừng an toàn. E-STOP SW dùng STOP và khóa phía web, không thay thế E-stop cứng. Firmware phải tự duy trì latch an toàn nếu E-stop vật lý hoặc lỗi xảy ra.

Manual: `{"mode":"MANUAL","v":0.1,"w":0.0,"session":"<robot-session>"}`. Heartbeat: `{"cmd":"HEARTBEAT","session":"<robot-session>"}`. Firmware phải tự dừng an toàn khi mất heartbeat hoặc mất lệnh vận tốc manual, ngay cả khi browser/PC treo. Không sử dụng heartbeat để duy trì lệnh manual đã cũ. Giới hạn vận tốc 0.5 m/s, 1.5 rad/s chỉ là giới hạn giao diện cũ, không phải giới hạn an toàn cơ khí. Robot phải giới hạn theo thiết kế thực. CONFIG_TRAJECTORY gồm cmd, mode AUTO, traj, R (cm), v (m/s); chỉ cấu hình, không được khởi động chuyển động. Chưa có ACK riêng cho CONFIG_TRAJECTORY; firmware phải xác minh cấu hình trước START AUTO. Không tự bịa CAN frame.

Diagnostics tùy chọn: `{"type":"diagnostics","battery":75,"lift_mm":120,"rotation_deg":30,"load_kg":12,"can":"OK","brake":"ENGAGED","limit":"OK","fault":"NONE"}`. Đây là ví dụ schema, không phải dữ liệu robot thật. Sau 1 s không có bản tin, các trường hiển thị —.


## V2.2.2 – lưu ý
- Tự nhận lưới gần vuông góc, phạm vi dò độ nghiêng xấp xỉ ±26°; ảnh góc nghiêng lớn, phản chiếu mạnh hoặc phối cảnh phức tạp cần 4 giao điểm thủ công. Việc căn xoay là biến đổi ảnh, không điều khiển camera vật lý. Vùng ngoài ảnh có thể có viền tối. Không tự xác nhận hiệu chuẩn.
- Tracker vẫn xử lý ảnh gốc, click ảnh đã căn được chuyển về tọa độ gốc. Gốc START không thay đổi theo marker. Vết đo không được ép về tâm; đặt AGV về tâm trong ngưỡng 5 cm trước START.
- Không đổi giao thức firmware, cấu hình Wrangler hay migration. Không đảm bảo firmware thật có cùng quỹ đạo; cần kiểm tra bộ sinh quỹ đạo.

## Kết quả và giới hạn
Xem TESTING.md và TEST_RESULTS.txt. Kiểm thử module bằng Node.js và ảnh mẫu tĩnh; chưa chạy camera, COM, firmware hoặc Cloudflare thật. Thử mở Chromium bị chính sách môi trường chặn; CDN cũng không tải được. Chưa có xác nhận render tích hợp hoặc FPS thật.
