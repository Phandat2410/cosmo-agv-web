# Ghép patch vào COSMO V2.1 (cần ZIP nguồn V2.1)

Chỉ copy các module core mới vào public/core; không thay toàn bộ dự án. Giữ nguyên Safety, SerialQueue, protocol, video recorder 4 biểu đồ, các biểu đồ, chế độ MANUAL/AUTO và Cloudflare. Chưa chạy được patch trên app gốc vì thiếu ZIP. Các đoạn dưới là hướng dẫn sửa, không phải bản app đã ghép.

## 1. Tracker (app.js)

Thay tracker.js. V2.1 chỉ gọi update khi tracker.state === 'LOCKED', nên dù thay module, LOST sẽ không tự bắt lại nếu không sửa vòng lặp. Chỉ gọi update khi có frame thực sự mới, không xử lý lại frame cũ. Không gọi tracker.clear() lúc mất dấu hoặc stop. Giữ mẫu cho LOST/REACQUIRING; gọi markLost() khi camera mất frame quá ngưỡng. Chỉ clear khi đổi webcam, đổi kích thước nguồn, thay hiệu chuẩn hoặc người dùng chọn lại marker.

```js
if (newFrame && tracker.template) {
  const p = tracker.update(gray, frameWidth, frameHeight);
  if (p) {
    trackedAt = performance.now();
    pickedPointNorm = {u: p.u, v: p.v};
    // cập nhật điểm vẽ; nếu p.reacquired thì chỉ giám sát, không mở quyền chạy
  } else {
    trackedAt = -Infinity;
    // giữ nguyên mẫu; không xóa tracker.
    // nếu đang RUNNING hoặc START_PENDING: yêu cầu STOP/FAULT theo safety.js.
  }
}
```

Không nối tiếp đường đỏ qua khoảng mất dấu như thể robot đã đi thẳng. Dùng điểm null tạo khoảng trống, hoặc tạo segment mới. Không tự xác nhận START khi tracker tìm lại điểm. Hiển thị LOCKED/LOST/REACQUIRING ở cạnh chú thích nhỏ.

## 2. Lưới 50 cm và camera 16:9

Lấy frame Webcam chưa kéo méo tỷ lệ. Đề xuất `detectGrid(gray, w, h)`. Cho người dùng xem overlay, xác nhận bằng `gridCalibration(corners, cols, rows, 50)`. Nếu lệch, lấy 4 giao điểm thủ công, số ô thật. Khóa hiệu chuẩn theo camera và độ phân giải. Chỉ dùng tọa độ cm trong vùng đã xác nhận. Không tự co giãn dữ liệu theo tỷ lệ canvas. Dùng ảnh rectified và canvas chart có cùng biên 16:9; giữ tỷ lệ X/Y đồng nhất (xSpan/ySpan=16/9), thêm vùng biên nếu cần. Xem demo.js (lookup map từ pixel rectified về ảnh nguồn).

Dùng CSS grid ngoài camera, hoặc canvas với margin trục như vision-demo.html. Không vẽ số trục đè ảnh. Đơn vị cm. Giữ Camera Overlay trong trajectory. Khi ghi video 4 khung, ghép cả vùng trục và chú thích với ảnh/quỹ đạo, không ghi trục chồng lên ảnh.

## 3. Gốc cố định và điểm theo dõi riêng

- `origin = calibration.snap(clickedImagePoint)` chỉ khi người dùng chọn giao điểm. Gốc không thay đổi trong phiên START.
- `markerWorld = calibration.toWorld({x:u*(w-1),y:v*(h-1)})` chỉ từ tracker đang LOCKED và frame mới.
- Trước START, kiểm tra vị trí marker so với origin bằng `startAligned`. Ngưỡng phải xác định qua hiệu chuẩn, không mặc định 5 cm cho robot thật.
- Tạo `referencePath('circle'|'eight', origin, {radius,a,b,heading,direction})` để xem trước. heading là hướng robot đã đặt. Không vẽ thêm đoạn từ tâm ra biên. Quỹ đạo phải nằm trong vùng đã hiệu chuẩn và đủ khoảng trống cơ khí. Đường đỏ lấy từ tracker, không thay gốc theo marker.
- Nếu tham chiếu từ firmware đang vẽ đường dẫn từ tâm ra vòng, sửa bộ tạo quỹ đạo bên firmware/ROS2. Không dùng một phép dịch tọa độ trên web để che lỗi robot thật. Không gửi JSON/CAN mới chưa được firmware xác nhận. Cần hợp đồng mới cho origin, heading, shape, kích thước và ACK. Giữ START bị khóa khi firmware chưa xác nhận các tham số này nếu muốn vận hành theo gốc mới. Ghi cả bốn biểu đồ theo recorder hiện có.

## 4. Webcam duy nhất

Giữ thiết bị camera qua `navigator.mediaDevices.getUserMedia({video:{deviceId: ...},audio:false})`. Bỏ các nút Camera laptop khác, QR camera, remote source switch và toàn bộ khởi tạo relay/WebRTC/fallback camera khỏi luồng app chính. Nếu giữ file camera.html phục vụ lưu trữ, không link từ UI và vô hiệu hóa role camera trong worker nếu không dùng nữa. Không nhầm việc này với relay điện thoại dùng để điều khiển thủ công: giữ relay phone. Khi đổi camera hoặc resolution, dừng chạy, xóa hiệu chuẩn/marker cũ, yêu cầu xác nhận lại.

## 5. COM header và Cài đặt

Xóa input `comName` khỏi index.html và tất cả truy cập `getElementById('comName')` trong app.js. Giữ nút chọn cổng, baudrate và log. Import `renderComBadge` từ core/connection-ui.js; gọi `renderComBadge(document.getElementById('comStatusBadge'), !!serialPort)` khi mở/đóng thành công hoặc lỗi ngắt kết nối. Badge chỉ CONNECT/DISCONNECTED; không hiển thị số COM. Không bỏ khóa an toàn START/RESET, STOP, E-STOP SW. Chỉ mở quyền khi cổng và các điều kiện tương ứng thỏa mãn. Trạng thái FAULT/E_STOP vẫn cần hiển thị riêng hoặc cảnh báo rõ.

## 6. Nút QR mới trong MANUAL

Thêm `<button type="button" id="btnNewJoystickQR">QR mới</button>` cạnh QR cũ. Chỉ cho phép khi đã dừng, không pending START và không có chuyển động. Không tự reset E-STOP. Dùng `newJoystickSession()` tạo session/owner khác. Hủy controlLease, ngừng nhận lệnh điện thoại; vô hiệu hóa onclose/reconnect của socket cũ bằng generation id và `retireRelay(oldSocket)`. Không cho reconnect session cũ. Tạo kết nối PC vào session mới, sau khi relay xác nhận thành công mới render QR với session mới, không đưa owner secret vào QR. Worker phải đóng guest khi owner ngắt và từ chối lệnh từ phòng đã thu hồi; nếu Worker chưa đảm bảo, bổ sung trạng thái revoked phía Durable Object và xác thực owner. QR mới không được mở khóa chuyển động; vẫn phải START/ACK, joystick trung tính theo Safety Core. Kiểm thử giữ joystick cũ trong lúc đổi QR, mất mạng/reconnect và QR cũ không còn điều khiển được. Không public trước khi hoàn thành xác thực và kiểm thử.

## 7. Kiểm thử nghiệm thu cần làm sau tích hợp

- Camera thật, chuyển động nhanh, quay, che marker rồi hiện lại; kiểm tra không nhận nhầm marker và không tự chạy lại.
- Xác minh 50 cm thực bằng thước tại nhiều ô và hai trục; xác minh sai số do chiều cao marker.
- Quỹ đạo tròn/số 8 bắt đầu đúng giao điểm, đúng heading; robot không chạy từ tâm ra biên; kiểm thử firmware trên bàn thử không tải.
- Khung camera/trục 16:9 trên 1366×768 và 1920×1080; video ghi đủ 4 biểu đồ.
- COM mất kết nối; nút START khóa; header đổi đúng. QR mới vô hiệu hóa quyền cũ.

## Backend bổ sung
PC kết nối /ws?role=pc&session=...&owner=...; phone chỉ role=phone&session=... . Khi đổi QR, khóa lệnh cục bộ, gửi {"type":"revoke"} trên socket PC cũ và chờ {"type":"revoked"} trước khi retireRelay; nếu không xác nhận được, giữ khóa và không công bố QR mới. Worker đóng guest khi PC ngắt, từ chối phòng đã revoke. Phone phải gửi active và lease như hợp đồng V2.1; không dùng với joystick gốc chưa sửa. Không tự START sau reconnect. Chưa có Access/JWT, cần bổ sung trước vận hành thật.
