# COSMO AGV Web V2.2 — Grid 50 cm & Reacquisition

Bản thử nghiệm nâng cấp từ V2.1. Không phải hệ thống an toàn đã chứng nhận. Chưa nối với robot có tải trước khi thử firmware và mạch an toàn độc lập.

## Chạy local và triển khai
Node.js 22, Chrome/Edge, webcam local (USB hoặc tích hợp), Internet để tải dependency và Chart.js/QRCode từ CDN. Tại thư mục có package.json:

```bash
npm install
npm test
npm run dev
```

Sau khi kiểm tra tại localhost, triển khai môi trường HTTPS thử nghiệm bằng `npx wrangler login` và `npm run deploy`. Giữ nguyên cấu hình Worker và migration Durable Object khi cập nhật deployment cũ. Không public điều khiển robot thật; QR là bearer capability, không thay thế xác thực và phân quyền người dùng. Không có Cloudflare Access/JWT trong bản này.

## Cài đặt webcam & lưới
1. Cài đặt → chọn webcam trên máy chạy web → Bật Camera. Camera từ laptop khác qua WebRTC/QR đã bị loại bỏ cả trang và endpoint Worker. Khung 16:9 cắt đều viền nếu ảnh nguồn không phải 16:9.
2. Bấm **Tự nhận lưới 50 cm**. Thuật toán tìm đường ron tối, chu kỳ và độ nghiêng gần vuông góc. Mỗi ô 50 × 50 cm. Kiểm tra đường lưới xanh trên ảnh preview có trùng ron thật, kể cả phía xa. Bấm **Xác nhận lưới đúng** chỉ khi đã đối chiếu. Không tự xác nhận kết quả nhận dạng.
3. Nếu auto sai/thiếu ron: nhập số ô ngang và dọc của một hình chữ nhật gồm nhiều ô gạch (khuyến nghị >= 3 ô mỗi chiều nếu nhìn đủ), bấm **Hiệu chuẩn 4 giao điểm**, click theo thứ tự trên trái, trên phải, dưới phải, dưới trái. Số ô là số khoảng giữa các đường ron, không phải số đường. Kiểm tra preview rồi xác nhận. Đây là hiệu chuẩn homography; gốc tọa độ lưới ở giao điểm trên trái được chọn. Auto dùng một giao điểm gần tâm ảnh. Trục X sang phải, Y lên trên trong mặt phẳng đã hiệu chuẩn. Không đo lại được độ méo ống kính bằng một ảnh; dùng camera cố định nhìn từ trên, hiệu chuẩn nội tại nếu cần độ chính xác cao.
4. **Chọn gốc START trên lưới** (Cài đặt hoặc Trang chủ), click gần giao điểm gạch. Điểm cam tự snap về bội số 50 cm và đứng yên. Đây KHÔNG phải marker đang di chuyển.
5. **Điểm chọn** → click vào marker đặc trưng trên AGV → **Xác nhận / khóa điểm**. Đặt marker trên vị trí quy chiếu của robot. Đưa marker cách giao điểm START không quá 5 cm (ngưỡng phần mềm thử nghiệm, không phải sai số đo đã kiểm chứng). Không dùng một dấu gạch, vùng trơn hoặc vật giống hệt nhiều vật khác. Khi mất dấu app tìm lại dựa trên mẫu gốc, không tự START lại. Nếu mất dấu khi đang vận hành, app vẫn gửi STOP và khóa lỗi; phải RESET/START hợp lệ sau khi đủ điều kiện. Tắt webcam hoặc đổi thiết bị/độ phân giải sẽ yêu cầu hiệu chuẩn lại.

## Điều khiển, quỹ đạo và QR
- Header chỉ có CONNECT/DISCONNECTED cho kết nối COM; không yêu cầu nhập tên Windows. Trạng thái an toàn vẫn hiển thị gọn trong khối quỹ đạo. START/RESET vẫn phải có điều kiện an toàn, COM và ACK từ firmware.
- Chọn AUTO, vòng tròn hoặc số 8, bán kính, vận tốc; gửi cấu hình xuống firmware. Đường dự kiến nét đứt bắt đầu đúng gốc đã chọn, vòng tròn tiếp tuyến theo +X và số 8 dạng x=R sin(a), y=R sin(2a)/2. Đây là quy ước hình học của web, không khẳng định firmware có cùng hướng/biên dạng. Có thể bị cắt khỏi vùng quan sát nếu R quá lớn. Không tự bịa lệnh thiết lập gốc firmware.
- START chốt gốc lưới và vị trí camera đo được, bắt đầu ghi 4 biểu đồ, gửi lệnh START theo giao thức V2. Đường đỏ là vết marker thực tế, xanh lá là vị trí hiện tại, cam là gốc START; đường xanh dương là xref/yref thật do firmware gửi, dùng một phép tịnh tiến chung theo mẫu pose đầu tiên sau ACK. Nếu firmware tự chạy từ tâm ra biên, đường xanh vẫn phản ánh dữ liệu thực; phải sửa bộ sinh quỹ đạo firmware để robot thật xuất phát tiếp tuyến từ điểm bắt đầu. Không ghép đoạn từ gốc giả tới mẫu tham chiếu đầu tiên. Giả định trục và đơn vị firmware trùng trục camera; chưa hiệu chuẩn phép quay giữa hai hệ tọa độ. Các biểu đồ sai số/vận tốc vẫn từ firmware.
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


## Kết quả và giới hạn
Xem TESTING.md và TEST_RESULTS.txt. Kiểm thử module bằng Node.js và ảnh mẫu tĩnh; chưa chạy camera, COM, firmware hoặc Cloudflare thật. Thử mở Chromium bị chính sách môi trường chặn; CDN cũng không tải được. Chưa có xác nhận render tích hợp hoặc FPS thật.
