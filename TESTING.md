# Checklist kiểm thử trước vận hành

## Tại bàn thử (không cấp công suất động cơ)
1. Chạy npm test, npm run dev. Dashboard mở không lỗi console, chuyển tab, camera và biểu đồ hiện đúng. Thử 1366x768 và 1920x1080.
2. Mô phỏng offline: quỹ đạo tròn R=80 cm, v=0.048 m/s, w=0.06 rad/s. Đây là mô hình động học Euler lý tưởng, không phải đánh giá bộ điều khiển bám. Không được mở COM khi mô phỏng.
3. Dùng firmware giả lập/thiết bị test Serial: CSV lỗi bị loại, trạng thái không tự RUNNING; ACK sai seq/session bị bỏ qua; ACK đến sau STOP bị bỏ qua; trạng thái cũ khóa START.
4. Kết nối điện thoại: xác minh giữ joystick rồi STOP không thể gửi lệnh mới; START mới cần nhả joystick trước; mất mạng khóa sau timeout. Kiểm tra đóng tab/treo PC bằng watchdog độc lập trên robot.
5. Camera: quét QR, bắt WebRTC, thử fallback, dừng camera, ngắt mạng; ảnh cũ phải bị xóa và báo stale. Kiểm tra hiệu chuẩn tứ giác suy biến.
6. Relay: kiểm tra Origin khác, role camera gửi joystick, vận tốc vượt giới hạn, kết nối trùng role, owner token sai; không được chiếm quyền. Kiểm tra lại QR bị lộ (hiện vẫn là bearer, cần Access trước production).

## Khi có phần cứng
Thử E-stop vật lý, watchdog driver/robot, CAN mất kết nối, giới hạn cơ khí, quá tải và phanh giữ tải. Không đứng trong vùng chuyển động. Thử không tải và tốc độ thấp sau khi có đánh giá nguy cơ. Đo thời gian dừng thực, quãng đường phanh và độ trễ, đặt ngưỡng từ kết quả đo. Không cho phép hoạt động nếu bất kỳ phép thử an toàn nào không đạt.

## V2.1 – Kiểm thử bổ sung tại chỗ (chưa thực hiện với phần cứng)
1. Mở Chrome/Edge, xác nhận bốn nút tắt khi chưa COM. Nhập COM4, kết nối đúng cổng, xác nhận baud và tên hiển thị. Kiểm tra START/RESET vẫn khóa nếu firmware chưa báo trạng thái hợp lệ.
2. Bật camera, chọn vật có marker tương phản; xác nhận khóa, di chuyển vật chậm, kiểm tra dấu đi theo trong cài đặt và trang chủ. Che marker và kiểm tra mất dấu, không tự khóa lại.
3. Thay đổi độ phân giải màn hình; kiểm tra vùng camera và grid cùng biên, tỷ lệ 16:9.
4. Với firmware mô phỏng/tải đã cô lập, khóa điểm và START: xác nhận gốc hình tại điểm chọn, video ghi ngay khi yêu cầu START, đường tham chiếu xuất hiện sau ACK; STOP tải video đủ bốn khung. Thử mất camera, ACK lỗi, mất COM. Không thử robot có tải trước khi cơ chế an toàn độc lập được kiểm chứng.
