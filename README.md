# Universal Mouse

Extension Chrome: đẩy chuột qua cạnh trang web để điều khiển Chrome trên máy khác. Không cần app cài thêm, không cần server.

## Cài đặt (làm trên cả 2 máy)
1. Chép nguyên thư mục này sang máy kia. Giữ dòng `key` trong `manifest.json`: 2 máy phải có cùng ID extension.
2. Mở `chrome://extensions`, bật **Developer mode**, bấm **Load unpacked**, chọn thư mục.
3. Đăng nhập Chrome cùng tài khoản và bật Sync (có mục Extensions).
4. Mở popup ở máy A, kéo máy B vào cạnh mong muốn. Ở máy B mở popup, bấm **Cho phép**.
5. Trên một trang web, đẩy chuột qua cạnh đó. Đẩy ngược lại hoặc nhấn `Esc` để về.

Nếu 2 máy không tự thấy nhau, mở mục "Không tự thấy máy kia?" trong popup để ghép bằng mã.

## Cấu trúc
- `content.js`: phát hiện cạnh, giữ chuột (Pointer Lock), chuyển sự kiện, vẽ con trỏ ảo
- `offscreen.js`: kết nối WebRTC
- `background.js`: tìm máy qua `storage.sync`, phân quyền, phát lại sự kiện bằng `chrome.debugger`
- `popup.*`: sắp xếp màn hình

## Giới hạn
- Chỉ trong nội dung trang web; không dùng được ở `chrome://`, Chrome Web Store, thanh tab.
- Phím tắt của Chrome/hệ điều hành (như Cmd+T, Cmd+W) vẫn tác động lên máy chính.
- Clipboard chưa dùng chung.
- Mạng wifi chặn các máy thấy nhau (wifi khách, một số công ty) sẽ không kết nối được.
