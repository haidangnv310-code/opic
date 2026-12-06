# OPIc Lab — Ứng dụng Thi thử Nói tiếng Anh OPIc 15 câu

OPIc Lab là ứng dụng web full-stack một trang (React + TypeScript + Express + IndexedDB) mô phỏng bài thi nói tiếng Anh OPIc gồm **15 câu hỏi**: **Khảo sát & Chọn độ khó 1–6 → Thi nói 15 câu → Tự động gửi âm thanh chấm điểm Gemini thang 1–6 → Báo cáo chi tiết**.

---

## Kiến trúc & Luồng hoạt động chính

1. **Khảo sát & Chọn độ khó (1–6) trên một màn hình**:
   - Người thi chọn công việc/học tập, nơi ở, sở thích hàng ngày, độ khó **1–6** và giới hạn thời gian trả lời **60s / 90s**.
   - Ngân hàng câu hỏi chuẩn (`Full_Question_list.xlsx` gốc trong `server/defaultBank.ts`) kết hợp nhóm câu hỏi bổ sung gắn nhãn `internal_opic_lab_supplement` (không tự nhận là đề thi OPIc chính thức) giúp phân hóa nhiệm vụ theo độ khó 1–2 (cơ bản/hiện tại), 3–4 (trải nghiệm/so sánh/Role Play), và 5–6 (phân tích/giải quyết vấn đề/quan điểm) mà không gọi AI sinh đề.
   - Đề thi luôn gồm đúng 15 `questionId` duy nhất, kết hợp chủ đề từ khảo sát và tối thiểu 1 chủ đề Combo ngoài khảo sát.
2. **Phòng thi 15 câu & Lưu cục bộ trên thiết bị**:
   - Đọc câu hỏi tiếng Anh tối đa 2 lần qua giọng đọc trình duyệt, tự động thu âm với đồng hồ mốc thời gian thực (`Date.now()`), nút **Trả lời xong** để sang câu kế sớm hoặc tự lưu 1 lần khi hết giờ.
   - Bản ghi âm lưu trong **IndexedDB trên thiết bị** (hỗ trợ nâng cấp schema từ v1 sang v3 mà không mất phiên thi hay tệp âm thanh).
3. **Tự động chấm âm thanh Gemini & Bảo mật máy chủ**:
   - Sau câu 15, ứng dụng tự động gửi 15 bản ghi âm lên backend để model âm thanh không trả phí (`gemini-4-hydrogen`, không tự chuyển model trả phí) nghe trực tiếp, chép lời nguyên văn và chấm nguyên **1–6** (hoặc `null` nếu im lặng/thiếu dữ liệu).
   - Endpoint chấm điểm được bảo vệ bằng **HttpOnly per-exam capability cookie** (`SameSite=None; Secure; Partitioned` trên HTTPS embedded preview) + kiểm tra Origin/CSRF tại máy chủ, xác thực base64 + magic-byte định dạng âm thanh + SHA-256 trên máy chủ, chống trùng lặp `qNumber`/`questionId`, giới hạn **3 bài/ngày · 45 lượt audio/ngày · tối đa 1 bài đang chấm**, giới hạn thời gian request (`50s` máy chủ / `65s` trình duyệt) kèm lưu tạm kết quả từng câu và retry idempotent phần còn thiếu.
   - `GEMINI_API_KEY` chỉ nằm phía máy chủ (`process.env.GEMINI_API_KEY`), không xuất hiện trong mã frontend hoặc bundle.

---

## Hai chế độ môi trường & Lưu trữ hạn mức

1. **Chế độ thử cá nhân trong AI Studio Dev Preview (`personal_ai_studio_dev_preview`)**:
   - Chỉ kích hoạt khi biến môi trường máy chủ khớp đúng `NODE_ENV !== 'production'`, `OPIC_PUBLIC_DEPLOYMENT !== 'true'`, `K_SERVICE` dạng `ais-dev-*` và `APP_URL` HTTPS trỏ đúng về cùng `K_SERVICE` (không tin `Host`/`Origin` hay cờ từ trình duyệt).
   - Dùng bộ đếm tệp atomic trên đĩa cục bộ của instance hiện tại (`data/quota_state.json`, `data/ai_eval_cache/`). **Lưu ý trung thực:** đây là bộ đếm của **một instance thử nghiệm** (có thể reset nếu Cloud Run khởi tạo lại/thay thế instance), **không phải** quota bền vững toàn hệ thống dùng chung cho phát hành công khai.
2. **Chế độ phát hành công khai / Production (`public_production`)**:
   - Áp dụng cho bản chia sẻ (`ais-pre-*`), `NODE_ENV=production`, `OPIC_PUBLIC_DEPLOYMENT=true`, hoặc bất kỳ dịch vụ Cloud Run nào ngoài AI Studio dev preview cá nhân.
   - Bắt buộc cấu hình `GEMINI_API_KEY` và gắn volume lưu trữ bền vững thật qua `OPIC_DURABLE_STORAGE_DIR` (máy chủ không tự gán `/tmp` hay `/app/data`). Nếu thiếu, chấm điểm AI mặc định khóa fail-closed (`HTTP 503`) và 15 bản ghi âm vẫn được giữ an toàn trong IndexedDB trên thiết bị.

## Biến môi trường

- `GEMINI_API_KEY`: Khóa API Gemini phía máy chủ (bắt buộc để chấm âm thanh trực tiếp).
- `OPIC_DURABLE_STORAGE_DIR`: Đường dẫn volume lưu trữ bền vững thực sự khi phát hành công khai (`public_production`).
- `OPIC_AUDIO_MODEL` *(tùy chọn, mặc định `gemini-4-hydrogen`)*: Model âm thanh không trả phí; hệ thống chặn các model trả phí.
- `OPIC_PUBLIC_DEPLOYMENT` *(tùy chọn, `true` để ép chế độ public fail-closed)*: Dùng khi muốn khóa chặt ngay cả trên dev preview.
- `OPIC_ACCESS_TOKEN` *(tùy chọn)*: Chỉ dùng nếu muốn cấp quyền Bearer token bổ sung cho kịch bản kiểm thử máy chủ.

---

## Kiểm tra & Build nội bộ

```bash
npm install
npm run lint
npm run build
npx tsx server/runTests.ts
```
