# COSMO AGV Web V2.2.8 — Live Point Tracking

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
- `/healthz` kiểm tra các tài nguyên local, trả HTTP 200 với `version: 2.2.8`, `assets: ok`, `missing: []` hoặc 503 nếu thiếu file. Không kiểm tra webcam, robot, CDN hoặc kết nối WebSocket thật.

**Triển khai bằng terminal:** `npm install`, `npm test`, `npm run dev`. Mở `http://localhost:8787/healthz` và `/`. Sau đó `npx wrangler login`, `npx wrangler whoami`, `npm run deploy`. Lấy đúng URL trong output Wrangler, không giả định tài khoản đã đăng nhập đúng. `npm run deploy` tự chạy test trước khi deploy.

**Nếu dùng Cloudflare Workers Builds + GitHub:** Root directory để gốc repository nếu các file trên nằm trực tiếp tại gốc; Build command để trống (không cần build frontend); Deploy command `npx wrangler deploy`. Kiểm tra production branch, deployment mới nhất và log upload assets. Cloudflare → Worker → Settings → Domains & Routes: xác nhận workers.dev được bật và đúng subdomain. Nếu Worker chưa được kích hoạt tại URL cũ, `/healthz` cũng có thể 404; kiểm tra đúng tài khoản/Worker/URL trước. Nếu `/healthz` trả 503, kiểm tra danh sách missing và upload lại public/. Không đổi migration Durable Object để sửa 404.

Kết quả V2.2.1: 26 kiểm thử Node.js (19 cũ + 7 định tuyến/cấu hình, dùng ASSETS giả lập đọc file local); kiểm tra cú pháp JS đạt. Không cài được Wrangler do lỗi DNS npm EAI_AGAIN trong môi trường kiểm tra. Không xác nhận deployment hoặc HTTP thực tế trên tài khoản Cloudflare. Frontend, tracker, safety, firmware contract không thay đổi.

## Cài đặt webcam & lưới
1. Cài đặt → chọn webcam trên máy chạy web → Bật Camera. Camera từ laptop khác qua WebRTC/QR đã bị loại bỏ cả trang và endpoint Worker. Khung 16:9 cắt đều viền nếu ảnh nguồn không phải 16:9.
2. Nhập **Kích thước ô gạch (cm)**, mặc định 50 (cạnh ô vuông, 5–200 cm). Webcam tự thử nhận lưới khi có ảnh và thử lại mỗi khoảng 2 giây nếu chưa đủ dữ liệu; nút **Tự nhận dạng lưới** cho phép nhận lại ngay. Từ chu kỳ ron theo hai trục, chương trình ngoại suy lưới qua các đoạn bị che và ra mép toàn ảnh; số ô ngang/dọc tự ước tính theo phạm vi chiếu của ảnh gốc, kể cả ô mép. Đây là phạm vi lưới theo hai chiều, không phải đếm chính xác từng ô nhìn thấy. Không thể biết chắc những ô bị che hoàn toàn nếu không đủ ron để suy ra chu kỳ. Nếu nhận nhầm nửa/đôi cạnh, không xác nhận; đổi góc chiếu/ánh sáng, mở rộng sàn nhìn thấy, thử lại. Không còn nhập số ô hoặc chọn 4 góc.
3. Kiểm tra lưới xanh trùng ron tại nhiều vị trí, kiểm tra cạnh bằng thước. Gốc dự kiến là giao điểm gần tâm camera nhất, được đưa về giữa khung 16:9; trục X sang phải, Y lên. **Điểm chọn** → click marker tương phản → **Xác nhận điểm chọn** khi khung vàng bám đúng và lưới đã kiểm tra. Nút này xác nhận đồng thời lưới và marker, chuyển khung sang xanh, không lấy lại mẫu cũ. Không bấm xác nhận nếu lưới sai. Thay cạnh ô, nhận dạng lại, đổi camera hoặc độ phân giải đều hủy hiệu chuẩn/điểm cũ; phải xác nhận lại.
4. Đưa marker cách gốc (0,0) không quá 5 cm trước START. Không dùng nền gạch hoặc vùng trơn làm mẫu. Khi mất dấu, app tìm lại mẫu gốc nhưng không tự START; nếu đang chạy vẫn yêu cầu STOP và khóa lỗi. Camera phải cố định, nhìn từ trên; lưới suy ra là mô hình gần affine, không tự hiệu chuẩn méo ống kính hay phối cảnh mạnh.

## Điều khiển, quỹ đạo và QR
- Header chỉ có CONNECT/DISCONNECTED cho kết nối COM; không yêu cầu nhập tên Windows. Trạng thái an toàn vẫn hiển thị gọn trong khối quỹ đạo. START/RESET vẫn phải có điều kiện an toàn, COM và ACK từ firmware.
- Chọn AUTO, vòng tròn hoặc số 8, bán kính, vận tốc; gửi cấu hình xuống firmware. Đường dự kiến nét đứt bắt đầu đúng gốc đã chọn, vòng tròn đi từ tâm theo +X đến (R,0), sau đó chạy vòng tròn tâm O (mô phỏng dừng và quay 90° tại biên trước khi bám vòng) và số 8 dạng x=R sin(a), y=R sin(2a)/2. Đây là quy ước hình học của web, không khẳng định firmware có cùng hướng/biên dạng. Có thể bị cắt khỏi vùng quan sát nếu R quá lớn. Không tự bịa lệnh thiết lập gốc firmware.
- START chốt gốc tâm lưới, bắt đầu ghi 4 biểu đồ, gửi lệnh START theo giao thức V2. Đường đỏ là vết marker thực tế, xanh lá là vị trí hiện tại, cam là gốc START; đường xanh dương là xref/yref thật do firmware gửi, tịnh tiến từ gốc tâm theo pose odometry đầu tiên sau ACK, không trừ mẫu xref/yref đầu tiên để ép đường tham chiếu khớp tâm. Nếu firmware tự chạy từ tâm ra biên, đường xanh vẫn phản ánh dữ liệu thực; phải sửa bộ sinh quỹ đạo firmware nếu chưa thực hiện đúng đoạn bán kính rồi bám vòng tròn. Không ghép đoạn từ gốc giả tới mẫu tham chiếu đầu tiên. Giả định trục và đơn vị firmware trùng trục camera; chưa hiệu chuẩn phép quay giữa hai hệ tọa độ. Các biểu đồ sai số/vận tốc vẫn từ firmware.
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


## V2.2.5 – biểu đồ và quỹ đạo
- Ba biểu đồ thời gian dùng trục X dạng số, dữ liệu timestamp thực, cập nhật 10 Hz và cửa sổ tối đa 60 giây (tối đa 1000 mẫu). Trục Y tự tính khoảng đẹp từ dữ liệu trong cửa sổ, độ rộng tối thiểu 0,04 cho vận tốc và 2 cho sai số; không sửa dữ liệu đo. Nhãn số không hiển thị nhiễu làm tròn máy. Trục X/Y của quỹ đạo vẫn cố định theo lưới camera, không tự zoom khi robot chạy. Khi không có hiệu chuẩn, mô phỏng tự mở vùng vẽ đủ bán kính và ẩn overlay camera chưa hiệu chuẩn. Khi đã hiệu chuẩn, đường ngoài vùng nhìn có thể bị cắt; giảm bán kính hoặc mở rộng vùng nhìn. Vết quỹ đạo giữ điểm đầu bằng cách giảm mật độ mẫu cũ.
- Circle: tâm (0,0) → (R,0) → dừng/quay 90° → chạy đường tròn tâm O bán kính R. Figure8 vẫn bắt đầu tại giao điểm O. Đây là đường dự kiến và mô phỏng offline; không đổi giao thức firmware. Việc quay tại chỗ với tốc độ góc 0,5 rad/s chỉ là minh họa mô phỏng, không phải giá trị điều khiển phần cứng.
- Giữ nguyên watchdog, tracking, ghi 4 biểu đồ, Worker và cấu hình Wrangler. Đường tham chiếu firmware và tọa độ camera không bị thay bằng dữ liệu mô phỏng. Cần firmware tương thích trước vận hành thật.

## Kết quả và giới hạn
Xem TESTING.md và TEST_RESULTS.txt. Kiểm thử module bằng Node.js với lưới tổng hợp, dữ liệu mô phỏng và kiểm tra ID HTML. Chưa chạy camera, COM, firmware hoặc Cloudflare thật. Chromium khởi động được nhưng truy cập localhost bị chặn (ERR_BLOCKED_BY_ADMINISTRATOR); CDN không tải được do DNS. Chưa có xác nhận render tích hợp hoặc FPS thật.


## V2.2.5 – đồ họa và nhận dạng lưới

- Khung camera sau hiệu chỉnh nay được **cắt theo vùng 16:9 hợp lệ bên trong** thay vì mở rộng ra ngoài vùng ảnh, giúp giảm mép nâu/đen thừa trên Trang chủ.
- Lớp phủ quỹ đạo được làm sạch: thêm vùng phủ hợp lệ, làm nổi bật trục gốc (0,0) và giữ nền hiển thị ổn định hơn khi chồng camera.
- Bộ tự nhận dạng lưới được viết lại theo hướng tìm chu kỳ ron gạch trên cả hai trục và quét một dải góc xoay nhỏ, nên ổn định hơn khi webcam hơi nghiêng, ánh sáng không đều hoặc một số ron bị che một phần.
- Vùng ngoài ảnh hợp lệ trong khung webcam được xuất alpha 0 khi warp, nên không còn đè màu nền thô lên đồ thị.


## V2.2.5 – hiệu chỉnh tay lưới

- Bổ sung nút **Hiệu chỉnh tay 1 ô gạch** trong phần Webcam và lưới tọa độ.
- Khi auto-grid chưa khớp ron gạch do phối cảnh mạnh hoặc sàn bị che, người dùng click 4 giao điểm ron của đúng 1 ô gạch theo thứ tự: trái trên → phải trên → phải dưới → trái dưới.
- Ứng dụng sẽ snap nhẹ về giao điểm ron gần nhất trong cửa sổ nhỏ để giảm sai số click tay, sau đó tính lại homography cho toàn bộ lưới.
- Đây là chế độ khuyến nghị cho hiện trường thật khi webcam không đặt vuông góc tuyệt đối.


## V2.2.7 – nhận diện ron gạch thực tế

- Ảnh nhận dạng 480 × 270, dùng đáp ứng đường tối theo từng hướng, giới hạn ảnh hưởng cạnh đồ vật, phản sáng và vùng mép; khớp hai họ ron gần vuông góc và có chu kỳ tương đương.
- Tinh chỉnh nhiều đoạn ron, khớp phối cảnh qua các giao điểm và loại nghiệm có sai số nội bộ lớn. Auto chỉ áp dụng khi bước tinh chỉnh nhiều đường đạt điều kiện. Nếu không đủ ron, không áp dụng lưới đo giả định; giữ khả năng hiệu chỉnh tay.
- Khung 16:9 nội tiếp miền camera, có thể mất một phần mép ảnh. Không đổi tỷ lệ cm giữa hình và biểu đồ. Bỏ polygon phủ sáng/viền chéo, camera hiển thị nguyên độ đậm.
- Chế độ hiệu chỉnh tay dừng tự dò và dùng chính xác vị trí click, không tự nhảy vào chi tiết gần đó.
- Đã chạy bộ nhận dạng trên ảnh tĩnh gốc của người dùng (cắt thanh công cụ Windows Camera). Chu kỳ trước tinh chỉnh khoảng 37.06 và 36.75 px ở 480 × 270; khớp 7 × 7 đường, RMS nội bộ 0.67 px. Đây không phải độ chính xác đo thực tế.
- Cần đối chiếu ron thật và kiểm tra khoảng cách nhiều ô bằng thước trước khi xác nhận điểm. Chưa kiểm thử webcam trực tiếp, méo ống kính, Cloudflare hoặc AGV thật. Không thay đổi điều khiển firmware.

## V2.2.8 – Bám điểm và cập nhật tọa độ

- Ảnh xám 480 × 270 cho tracking, độc lập ảnh HD 1440 × 810; xử lý trong Web Worker module cùng origin. Trình duyệt cần hỗ trợ module worker. Không gửi ảnh tracking lên Cloudflare.
- Mẫu NCC gốc, 24 hướng xoay và 3 mức tỷ lệ (0,88; 1; 1,14); không tự thay mẫu gốc. Dự báo chuyển động theo thời gian giữa khung, tìm cục bộ và toàn ảnh; nội suy vị trí dưới pixel.
- Chỉ một công việc tracking chờ kết quả; bỏ kết quả từ lần chọn cũ hoặc ảnh từ 500 ms trở lên. Sau mất dấu cần hai frame khớp trước khi khôi phục. Ngưỡng NCC không phải xác suất đúng.
- X/Y cập nhật khi bám thử và sau khóa, không cần kết nối COM. Kết quả mô phỏng được xóa khi trở về tracking thật để tránh trộn dữ liệu. Gốc (0,0) giữ cố định. Khi mất dấu hiển thị —, không tạo tọa độ giả.
- Mất tracking trong lúc START/đang chạy vẫn yêu cầu STOP/FAULT; tự tìm lại không tự START. Watchdog phía firmware và E-STOP độc lập vẫn bắt buộc.
- Dùng marker tương phản, duy nhất trên AGV; không chọn nền gạch hay chi tiết bị che. Cần kiểm tra tốc độ và độ chính xác trên webcam thật.
