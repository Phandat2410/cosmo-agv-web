# Kiểm thử V2.2.8

## Tự động
`npm test`: kiểm thử module, gồm safety, serial, validation, NCC chuyển động nhanh, mất dấu/tìm lại, xoay marker, từ chối mẫu trùng, nhận diện lưới tùy kích thước, lưới bị che, phạm vi ô mép, quỹ đạo từ tâm ra biên và trục thời gian/giá trị.

## Nghiệm thu trên máy thật (chưa thực hiện)
1. Chạy web localhost, kiểm tra header DISCONNECTED; bốn nút điều khiển không được phép gửi lệnh.
2. Mở webcam và kiểm tra chỉ có nguồn local. Tự nhận lưới, so ron thật tại nhiều vị trí, kiểm tra 2-3 cạnh bằng thước. Thử đổi cạnh từ 50 sang 40 cm; kiểm tra lưới và quy đổi. Thử che một phần ron; kiểm tra lưới ngoại suy đúng. Không xác nhận nếu sai.
3. Gốc (0,0) dự kiến phải ở tâm khung. Click marker, di chuyển trước khi xác nhận, kiểm tra khung vàng tiếp tục bám và chuyển xanh khi xác nhận đồng thời lưới và marker; gốc không đổi. Đo sai số vị trí bằng các điểm chuẩn đã biết, không dùng số đo nếu chưa đạt yêu cầu.
4. Kiểm tra tốc độ cao, xoay, che marker rồi cho xuất hiện; marker mất dấu không tự khởi động robot. Thử vật trùng marker để đánh giá nhầm.
5. AUTO chọn Circle/Figure8, kiểm tra Circle từ tâm ra bán kính, dừng/quay và bám vòng tròn tâm O; Figure8 qua O. Kiểm tra mô phỏng offline, thời gian chạy vượt 60 giây, trục Y có nhiều vạch và không có nhãn 0.06000000000000002. Firmware thật phải phát quỹ đạo đúng quy ước đã thống nhất.
6. Kết nối COM với firmware thử nghiệm không tải. Kiểm tra CONNECT, status, ACK, START, STOP, RESET, E-STOP; START bị chặn nếu marker xa gốc >5 cm. Không nối công suất động cơ trước khi kiểm tra an toàn.
7. Test QR mới khi dừng, điện thoại cũ không còn quyền gửi lệnh; quét QR mới và kiểm tra trung tính trước START. Thử mất mạng, mất COM, mất camera, watchdog firmware và E-stop phần cứng.
8. Kiểm tra file ghi 4 biểu đồ tại START/STOP, camera và vùng plot trùng 16:9, số trục ở ngoài vùng ảnh. Kiểm tra thực tế 1366×768 và 1920×1080.

Không sử dụng kết quả test module làm chứng nhận an toàn hoặc chứng minh độ chính xác đo lường.

## V2.2.7
- Kiểm tra ron mờ, nhiễu sáng, vật cản, góc xoay; kiểm tra crop nội tiếp; từ chối cạnh cô lập.
- Kiểm tra thực tế: giữ webcam cố định, kiểm tra ít nhất 3 ô liên tiếp theo hai trục; đo lại với thước. Nếu lệch, không xác nhận điểm và không chạy robot.

## V2.2.8

- `npm test`: kiểm thử bổ sung trên ảnh tổng hợp 480×270, dịch chuyển 204 px, đảo chiều, đổi sáng, xoay kết hợp đổi tỷ lệ, che khuất và tự khôi phục. Kiểm thử module worker bằng Node worker_threads, loại kết quả đến muộn và sai phiên, quy đổi X/Y theo từng mẫu.
- Thử nghiệm thật (chưa thực hiện): ngắt COM, bật webcam, nhận lưới, chọn marker và xác nhận. Di chuyển AGV bằng tay trong vùng đo, kiểm tra X/Y ở Cài đặt và Trang chủ. Che marker rồi bỏ che, kiểm tra tự bắt lại. Chạy/dừng mô phỏng rồi kiểm tra tọa độ thật tiếp tục cập nhật.
- Đo FPS và độ trễ trên máy vận hành; thử mất dấu khi robot thật bằng quy trình an toàn độc lập. Không coi kiểm thử module là nghiệm thu robot.
