# Đơn hàng trên GitHub Pages

Worker chạy trên tài khoản Cloudflare của bạn và gọi Seller API qua HTTPS. GitHub Pages dùng Worker để đọc danh sách và chi tiết đơn bán. Sau khi triển khai, bạn có thể mở trang từ bất kỳ thiết bị nào mà không cần bật máy chủ cục bộ.

## Triển khai một lần

Từ thư mục `orders-worker`, chạy các lệnh sau với Node.js và tài khoản Cloudflare đã bật tên miền `workers.dev`. Khi mỗi lệnh `secret put` hỏi giá trị, nhập trực tiếp vào lời nhắc để tránh ghi bí mật vào mã nguồn hoặc lịch sử lệnh.

```sh
npx wrangler login
npx wrangler deploy
npx wrangler secret put ELDORADO_CLIENT_ID
npx wrangler secret put ELDORADO_CLIENT_SECRET
npx wrangler secret put DASHBOARD_ACCESS_KEY
```

Dùng một chuỗi ngẫu nhiên dài (ít nhất 32 ký tự) do trình quản lý mật khẩu tạo cho `DASHBOARD_ACCESS_KEY`. Client ID và Client Secret lấy tại **Seller API** trong Eldorado. Các giá trị này nằm trong Cloudflare Worker Secrets. Trang GitHub Pages chỉ nhận mã truy cập Worker, giữ mã trong bộ nhớ phiên trang và yêu cầu nhập lại sau khi tải lại trang.

Mở [giao diện GitHub Pages](https://thuan222.github.io/eldorado-bulk-offers/), vào **Đơn hàng → Kết nối đơn hàng**, rồi nhập URL `https://eldorado-orders.<ten-mien-cua-ban>.workers.dev` từ kết quả triển khai và mã `DASHBOARD_ACCESS_KEY`. Sau khi kết nối, chọn trạng thái, nhóm thời gian hoặc bấm **Xem đơn** trong bảng.

Nếu phục vụ giao diện ở một tên miền khác, đặt `DASHBOARD_ORIGIN` trong `wrangler.jsonc` theo origin của trang đó rồi triển khai lại.
