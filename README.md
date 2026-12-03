# COSMO AGV Web V2.0 — bản phát triển thử nghiệm

Nâng cấp trực tiếp từ ZIP gốc. Không phải hệ thống an toàn đã chứng nhận. Không nối với động cơ có tải trước khi hoàn tất firmware, mạch an toàn độc lập và kiểm thử.

## Chạy local / Cloudflare

Yêu cầu Node.js 22 (hoặc bản tương thích Wrangler), Chrome/Edge trên máy tính. Internet để cài dependency và tải Chart.js/QRCode từ CDN. Trong thư mục chứa package.json:

```bash
npm install
npm test
npm run dev
```
Mở URL localhost Wrangler in ra (thường http://localhost:8787). Chạy mô phỏng trong Cài đặt khi COM chưa kết nối. Điện thoại không thể dùng localhost của PC; kiểm tra qua deployment HTTPS riêng được bảo vệ. Để triển khai, chạy `npx wrangler login`, `npm run deploy`. Giữ tên Worker và migration Durable Object gốc nếu cập nhật deployment hiện hữu; thử môi trường riêng trước. Không chạy hai bản chung một robot. Không có tài khoản Cloudflare trong môi trường kiểm tra này.

## Thay đổi chính
- Dashboard mới: bản đồ/quỹ đạo và camera gốc cùng cột trái; biểu đồ sai số/vận tốc phải, trạng thái dữ liệu và tab chẩn đoán. Không thay thế SLAM map.
- Safety Core: START/RESET phải có ACK; STOP ưu tiên, hủy hàng đợi; E-STOP SW khóa, RESET cần xác nhận nhả E-stop; joystick cần trở về trung tính sau START; watchdog browser 250 ms, trạng thái 1 s, ACK 1.5 s; heartbeat robot 100 ms. Đây là ngưỡng thử nghiệm, không phải thông số được thẩm định.
- Serial: single writer, hàng đợi giới hạn, gộp lệnh vận tốc/heartbeat, CSV kiểm tra số hữu hạn; mô phỏng không chạy đồng thời COM. Lệnh đang ghi không thể thu hồi.
- Cloudflare: mã phòng 128 bit, bí mật owner riêng, phân vai và loại phòng, không thay thế socket đang hoạt động, giới hạn tần số/kích thước và kiểm tra Origin. Link QR là bearer capability: bất kỳ ai có link có thể giành slot guest khi trống. Chưa có tài khoản người dùng, Access/JWT, thu hồi token hoặc audit log; không public cho robot thật. Owner token qua query có thể xuất hiện trong log; dùng Access và token ngắn hạn trước production. Không chia sẻ QR.
- Camera: giữ WebRTC/STUN, fallback JPEG giảm xuống 8 FPS, kiểm tra backlog, trạng thái frame gần nhất, dừng hiển thị overlay cũ; vẫn chưa có TURN và đo độ trễ đầu-cuối. Giữ hiệu chuẩn 4 góc, từ chối ma trận suy biến.
- Nâng hạ/xoay chỉ giám sát; nút điều khiển khóa vì chưa có giao thức driver và giới hạn thực.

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

## Kiểm thử và giới hạn

`npm test` kiểm tra module thuần, không phải kiểm thử phần cứng. Kiểm tra cú pháp JS và script nội tuyến. Chưa thử Cloudflare Durable Objects thực, browser với CDN thật, camera, Web Serial hoặc robot. CDN không truy cập được trong môi trường kiểm tra; không khẳng định giao diện đã render đúng. Cần thử trên localhost và HTTPS bằng thiết bị thực. Xem TESTING.md.

### Dashboard layout update
The home page now has a full-height trajectory panel and three right-hand charts. The separate raw camera preview was removed; camera overlay and calibration remain available.

## V2.1 – Khung 16:9, khóa và bám điểm camera, ghi bốn biểu đồ
- Trang chủ bỏ bốn thẻ trạng thái lớn, vẫn giữ trạng thái an toàn ở thanh điều hướng. Biểu đồ và camera dùng cùng vùng vẽ 16:9, ảnh nguồn khác tỷ lệ được cắt giữa chứ không kéo méo. Các nút chuyển động chỉ được bật khi có COM; START/RESET còn phải đủ điều kiện an toàn.
- Web Serial không trả về tên COM của Windows. Nhập số cổng từ hộp chọn thiết bị vào trường Tên cổng (ví dụ COM4) trước khi kết nối. Nếu không nhập, ứng dụng báo chưa rõ số, không đoán. Tên nhập không được xác minh tự động.
- Bật camera, chọn Điểm chọn, click vùng có hoa văn trên vật và nhấn Xác nhận / khóa điểm. Tracker dùng tương quan mẫu ảnh grayscale 240×135, không phải nhận diện vật thể tổng quát; cần camera cố định, vật rõ nét, chuyển động vừa phải, ít đổi góc/độ sáng, không che khuất. Nếu mất dấu phải chọn lại. Trạng thái mất dấu trong START/vận hành phát yêu cầu STOP phần mềm; không thay thế mạch an toàn.
- Trước START, dấu vị trí bám theo camera. START chụp gốc hiển thị tại điểm đã khóa, xóa lịch sử, bắt đầu ghi một video 1920×1080 (tối đa khoảng 15 fps) ghép bốn biểu đồ rồi gửi START. Sau ACK hợp lệ, đường xanh là tham chiếu firmware dịch về gốc hiển thị (mẫu tham chiếu đầu tiên làm mốc), đường đỏ là vết camera, chấm xanh là điểm hiện tại. Ba biểu đồ bên phải vẫn là telemetry firmware, không tính lại sai số từ camera. STOP/E-STOP/lỗi kết thúc ghi và tải file WebM/MP4 tùy trình duyệt. Không đổi tab trong lúc ghi.
- Vùng 320×180 cm là giả định kế thừa, không phải hiệu chuẩn đo đạc. Tọa độ camera chỉ là ước tính. Phải hiệu chuẩn kích thước và hệ trục thực tế trước khi dùng số liệu nghiên cứu. Chưa gửi gốc camera xuống firmware và không đóng vòng điều khiển bằng camera; cần giao thức firmware/ROS 2 và hiệu chuẩn để làm việc đó.
- Kiểm thử: npm test (12 test); kiểm tra cú pháp app.js; kiểm tra ID DOM tĩnh. Chưa kiểm thử trình duyệt tích hợp, camera/COM/firmware thật hoặc Cloudflare.
