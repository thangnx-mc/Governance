# Thông tin phần cứng máy Owner & Đề xuất model Ollama

Tài liệu này ghi nhận thông số phần cứng thực tế từ 4 ảnh chụp Task Manager của máy Owner (ngày 2027-01-01) và đề xuất các model Ollama phù hợp để chạy cục bộ. **Không tự động cài đặt Ollama hay tải model nào khi chưa có yêu cầu.**

## 1. Cấu hình phần cứng đã xác minh

| Thành phần | Thông số thực tế (Task Manager) |
|---|---|
| **CPU** | `12th Gen Intel(R) Core(TM) i5-12500H` (12 nhân, 16 luồng, xung cơ bản `2.50 GHz`, Virtualization: Enabled) |
| **RAM** | `16.0 GB DDR5` (`15.7 GB` khả dụng, `4800 MT/s`, `2/2` khe SODIMM; mức sử dụng nền khi mở app/trình duyệt khoảng `13.8–14.1 GB`) |
| **GPU 0 (Tích hợp)** | `Intel(R) Iris(R) Xe Graphics` (bộ nhớ chia sẻ `7.9 GB`, driver `31.0.101.4502`) |
| **GPU 1 (Rời)** | `NVIDIA GeForce RTX 3050 Ti Laptop GPU` — **VRAM chuyên dụng: `4.0 GB`**, bộ nhớ chia sẻ `7.9 GB` (`11.9 GB` tổng), driver `32.0.16.1047` (DirectX 12 FL 12.2) |
| **Ổ cứng** | `SSD (NVMe)` (`C:`) |

## 2. Nhận xét tài nguyên cho AI cục bộ

- **Giới hạn VRAM 4.0 GB là nút thắt chính:** Để suy luận nhanh trên GPU rời RTX 3050 Ti, toàn bộ trọng số model (sau lượng tử hoá Q4) + KV cache nên nằm gọn trong **~3.2–3.5 GB** để chừa phần cho Windows DWM và context.
- **Giới hạn RAM trống (~1.6–2.0 GB khi làm việc nặng):** Nếu model vượt 4 GB VRAM và tràn sang RAM hệ thống (CPU offload), máy sẽ chậm rõ rệt hoặc swap sang SSD khi đang mở IDE/Electron/trình duyệt.

## 3. Đề xuất model Ollama phù hợp

| Mục đích | Model đề xuất | Dung lượng ước tính (Q4_K_M) | Phù hợp phần cứng | Ghi chú |
|---|---|---|---|---|
| **Lập trình / Executor (Khuyên dùng chính)** | `qwen2.5-coder:3b` | ~1.9 GB | Nằm gọn 100% trong **4.0 GB VRAM** | Tốc độ cao, còn dư VRAM cho context `8K–16K`, không ép tràn RAM 16 GB. |
| **Chat / Lập kế hoạch tổng quát** | `llama3.2:3b` hoặc `phi4-mini` (3.8B) | ~2.0–2.5 GB | Nằm gọn trong **4.0 GB VRAM** | Cân bằng tốt giữa tốc độ và chất lượng trả lời tiếng Việt / kỹ thuật. |
| **Dự phòng siêu nhẹ (khi RAM > 85%)** | `qwen2.5-coder:1.5b` hoặc `deepseek-r1:1.5b` | ~1.0–1.1 GB | Dư dả trên **4.0 GB VRAM** | Dùng khi đang mở nhiều ứng dụng nặng cùng lúc. |
| **Cần cân nhắc kỹ (chậm trên 4 GB VRAM)** | `qwen2.5-coder:7b` | ~4.7 GB | **Vượt 4.0 GB VRAM**, phải offload sang RAM/CPU | Chỉ nên thử khi đã đóng bớt trình duyệt/IDE để trống RAM; tốc độ sinh token sẽ giảm đáng kể. |

## 4. Lưu ý tích hợp trong Governance

- Khi cấu hình Ollama trong màn **Cài đặt**, dùng Base URL mặc định `http://127.0.0.1:11434` (loopback, không yêu cầu API key).
- Với các model Ollama tự chọn không nằm trong bảng giới hạn context đã biết, ứng dụng hiển thị **`chưa rõ giới hạn`** thay vì tự bịa con số.
