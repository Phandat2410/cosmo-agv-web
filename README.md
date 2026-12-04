# COSMO AGV V2.2 — bộ nâng cấp thị giác và hướng dẫn tích hợp

**Đây là bộ patch độc lập, không phải toàn bộ Web App V2.1 đã tích hợp.** ZIP V2.1 không có trong phiên làm việc này. Không chép đè toàn bộ thư mục public của dự án cũ. Không dùng trang demo để điều khiển động cơ. Không có lệnh Serial hay CAN trong demo.

## Chạy thử Webcam

Giải nén, mở terminal tại thư mục có package.json. Không cần npm install.

```bash
npm test
python -m http.server 8765 --directory public
```

Mở Chrome/Edge tại `http://localhost:8765/vision-demo.html`. Nếu dùng Windows có thể thay `python` bằng `py`. Webcam chỉ hoạt động trong secure context (localhost hoặc HTTPS). Bấm Bật Webcam, cho phép camera. Tự tìm lưới, kiểm tra đường vàng so với ron gạch, xác nhận; nếu sai chọn 4 giao điểm TL,TR,BR,BL và điền đúng số ô. Chọn gốc trên lưới; đặt robot ở đó, chọn marker riêng; chọn quỹ đạo và hướng ban đầu. Ghi vết thử chỉ là ghi đường bám trên màn hình, không xuất video và không gửi lệnh động cơ. Sau khi mất dấu, tracker tiếp tục tìm lại marker, nhưng không tự ghi tiếp hay tự START.

## Kết quả trên ảnh người dùng gửi

Ảnh 1402×993; detector chạy trên ảnh xám 480×340, nhận ra vùng trung tâm 6×4 ô, bước x≈45 px, y≈46 px ở ảnh thu nhỏ. Theo giả thiết 50 cm/ô, vùng đề xuất 300×200 cm. Đây không phải toàn bộ mặt sàn, và không phải hiệu chuẩn chính xác đã kiểm chứng. Đường ron ở vùng ngoài có sai lệch phối cảnh và phản xạ ánh sáng. Có thể hiệu chuẩn lại bằng 4 giao điểm có số ô đã đếm chính xác. Fixture ảnh xám dùng cho kiểm thử tự động.

## Module

- `public/core/tracker.js`: API tương thích PointTracker V2.1; tìm cục bộ theo vận tốc, tìm toàn ảnh khi cần, giữ mẫu gốc, kiểm tra độ tương quan và phân biệt ứng viên, xác nhận 2 khung khi tái nhận diện. Không đảm bảo bắt được vật quay lớn, nhòe hoặc trùng mẫu. Camera cố định và marker tương phản được khuyến nghị.
- `public/core/grid.js`: nhận diện đề xuất lưới ron tối tương đối thẳng, homography 4 điểm, chuyển pixel/cm, snap giao điểm. Phải xác nhận; không tự đổi hiệu chuẩn trong phiên chạy.
- `public/core/trajectory.js`: quỹ đạo tròn/số 8 bắt đầu đúng gốc cố định, hướng tiếp tuyến ban đầu theo heading; không có đoạn chạy từ tâm ra vòng. Hàm kiểm tra căn chỉnh điểm xuất phát. Không phải firmware điều khiển.
- `public/core/connection-ui.js`: helper hiển thị CONNECT/DISCONNECTED, sinh phiên QR ngẫu nhiên và đóng relay cũ.
- `public/vision-demo.html`, `public/demo.js`: trang thử webcam riêng, hiển thị ảnh hiệu chỉnh 16:9 và trục ngoài ảnh, bám điểm và quỹ đạo. Không thay index.html hiện hữu.
- `INTEGRATION.md`: cách ghép vào V2.1, các phần chưa ghép.

## Giới hạn đo lường và an toàn

Hiệu chuẩn lưới dùng mặt phẳng sàn. Marker trên nóc AGV cao hơn sàn sẽ có sai số thị sai, đặc biệt ngoài tâm ảnh. Để đánh giá sai số bám chính xác cần hiệu chuẩn nội tại/méo ống kính, chiều cao marker và đối chiếu khoảng cách thực; nếu cần xác định góc hướng, dùng marker định danh và pose estimation. Không lấy giả định 5 cm trong demo làm giới hạn an toàn đã thẩm định. Không dùng browser tracking thay watchdog và mạch E-stop độc lập. Không tự START sau tái nhận diện. Chưa có firmware nên không đổi được gốc điều khiển robot thật. Kiểm thử browser bị chính sách môi trường chặn truy cập localhost và file; chưa chạy được thử webcam tích hợp. Các test Node là kiểm thử module.

## Cloudflare backend bổ sung
Đã bổ sung src/worker.js, src/validation.js và wrangler.jsonc từ cấu hình dự án gốc (giữ binding/migration), chỉ hỗ trợ role pc/phone và session 32 ký tự hex. Chạy npm install, npm run dev; mở /vision-demo.html. Đây vẫn là patch, không có app.js/index.html V2.1 hoàn chỉnh. Không deploy đè website hiện tại. Backend chưa kiểm thử tích hợp Cloudflare; chưa có Access/JWT. QR là bearer capability. Firmware watchdog vẫn bắt buộc.
