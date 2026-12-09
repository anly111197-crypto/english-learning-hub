# E2E scripts (headless Chrome)

`run.mjs` lái Chrome headless qua Chrome DevTools Protocol với phím và chuột thật, để thử giao diện thật của app. Không phải một phần của app: không đưa vào `APP_SHELL`. Không dùng thư viện ngoài, chỉ cần Node (có `fetch` và `WebSocket`, Node 22+) và Chrome.

## Cách chạy

1. Mở một cửa sổ terminal, chạy server tĩnh ở thư mục gốc repo (cổng phải là 8765):
   ```
   python -m http.server 8765
   ```
2. Ở terminal khác, cũng tại thư mục gốc repo (nếu server phục vụ một thư mục cha thì đặt `E2E_BASE`, ví dụ `E2E_BASE=http://127.0.0.1:8765/03.%20Documents-hub/repo-starter/`):
   ```
   node tests/e2e/run.mjs <kịch-bản> [thư-mục-xuất]
   ```
   - `thư-mục-xuất` (tuỳ chọn, mặc định là thư mục tạm của hệ điều hành) chứa ảnh chụp màn hình, `bad.json` và thư mục `downloads/`.
   - Chrome mặc định ở `C:/Program Files/Google/Chrome/Application/chrome.exe`; nơi khác thì đặt `CHROME_PATH`.
   - Mỗi lần chạy dùng hồ sơ Chrome tạm mới, nên IndexedDB luôn bắt đầu rỗng.
3. Đọc kết quả: dòng `PASS`/`FAIL`, dòng cuối `console problems: none`. **Script luôn thoát với mã 0**, nên phải nhìn chữ `FAIL` hoặc `console problems` khác `none`, không dựa vào mã thoát.

Test đơn vị chạy riêng: `node --test tests/*.test.js`.

## Kịch bản

| Kịch bản | Kiểm tra gì |
|---|---|
| `selfcheck` | Chạy bộ tự kiểm tra của `#/dev` (`?dev=1&autorun=1`): lưu trữ, gộp, sao lưu. In `TẤT CẢ ĐẠT` khi xong. |
| `ui` | Luồng sao lưu thật: nạp dữ liệu mẫu, bấm Sao lưu JSON, xoá DB, khôi phục từ file qua hộp thoại "Thay thế"; file JSON sai bị từ chối. |
| `practice` | Cambridge Practice: ô test, nhập/sửa điểm, band, bộ lọc, test tiếp theo. |
| `practice-t`, `practice-m` | Chụp ảnh Practice ở 900px (iPad) và 390px (điện thoại). Không có PASS/FAIL, xem ảnh. |
| `capture` | Ghi nhanh (phím N, Alt+1/2, Enter/Tab): từ, lỗi, trùng, nguồn mặc định, Vocabulary Bank. |
| `recent` | Nguồn mặc định của ghi nhanh: lần lưu cuối còn hạn (≤3 giờ) hay hết hạn. |
| `capture-m` | Ghi nhanh trên điện thoại 390px (sheet, nút nổi). |
| `sentences`, `sentences-m` | Câu hay (1280px và 390px): ghi 3 câu bằng bàn phím thật (Alt+3, Shift+Enter xuống dòng, Dùng cho tự theo nguồn), câu trùng chỉ báo, trang `#/vocab/sentences` (lọc, tìm, ★, sửa, xoá mềm), hoàn thiện bằng JSON mẫu tự dựng (JSON sai không lưu gì, chức năng chỉ điền ô trống), thêm cụm từ vào Vocabulary Bank, sao lưu → xoá → khôi phục còn nguyên, khởi động có và không có bước 3, thẻ Dashboard. |
| `exam`, `exam-m` | Phần IELTS / PTE (Bước P1a), 1280px và 390px: tab mới bị đưa tới `#/start?next=...`, hai thẻ lớn, phím 2, tải lại không hỏi lại còn tab mới (xoá sessionStorage) thì hỏi lại; nav mục 2 và nút đổi phần; `#/practice` ↔ `#/pte` tự đổi phần kèm toast, các route dùng chung và `#/dev` thì không; (390px) thanh đổi phần có ở trang thường, không có ở start, khởi động, luyện đề, bài tập từ lỗi; Ghi nhanh ở PTE bằng bàn phím (22 dạng câu, ô mã đề ≤ 40, nguồn nhớ 3 giờ, usage PTE theo nguồn); cùng từ, lỗi, câu ghi ở IELTS thì chỉ một bản ghi với `exams` cả hai phần; sao lưu → khôi phục còn nguyên nhãn và nguồn PTE. Mọi kịch bản khác chạy như thể đã chọn phần (đặt sẵn `sessionStorage elh.examChosen`). Bước P1b trong cùng kịch bản (dữ liệu mẫu tự dựng bằng `put` của app, đọc lại từ màn hình): Vocabulary Bank, Grammar Notebook, Câu hay ở PTE chỉ có mục PTE (từ dùng chung hiện ở cả hai), số đếm chỉ của phần này, lọc "Dạng câu" thay lọc Cam, xuất CSV và lô Hoàn thiện với Claude theo phần, "Hiện cả mục của phần kia" + "Thêm vào phần này" (hợp `exams`), công tắc không nhớ khi đổi trang, đổi phần khi trang đang mở thì nạp lại ngay, bài tập từ lỗi theo phần, Dashboard PTE tạm và Dashboard IELTS đủ như cũ, khởi động chỉ hỏi mục của phần và phiên ghi `exam`. |
| `pte`, `pte-m` | PTE Practice (Bước P2), 1280px và 390px, ngày đóng băng ở T3 17/11/2026: nâng database version 4 thật lên 5 (mọi bản ghi cũ còn nguyên, 2 store mới rỗng); lưới 22 dạng, lọc Chưa luyện / Điểm thấp (dưới 60%); ghi 3 buổi luyện (2 dạng) và 2 mock bằng bàn phím thật, lỗi nhập (thiếu dạng, điểm thô không có tối đa, ngày tương lai, Overall 9) bị chặn và không lưu gì; sửa, xoá mềm; "+ Ghi nhanh cho dạng này" mở Ghi nhanh với nguồn PTE; Dashboard PTE (hero, 4 thẻ, hoạt động); cài lịch PTE (kiểm tra lỗi, bỏ kiểu buổi/thứ tự, ô Mục tiêu): hôm nay đứng yên, dải 7 ngày, dòng "còn 8 buổi"; đổi sang IELTS thì Dashboard và lịch IELTS giống hệt trước đó; sao lưu → xoá → khôi phục còn nguyên; file schema 3 khôi phục (gộp và thay thế), file schema 5 bị từ chối. Bước P2b trong cùng kịch bản: chip kỹ năng L/R/S/W của 22 dạng khớp bảng; thẻ Mock gần nhất tô kỹ năng dưới mục tiêu; nhập mock có Listening thấp nhất thì hero thành "Repeat Sentence" kèm "Listening thấp nhất trong lần thi thử 17/11"; Ghi nhanh PTE (ô mã đề "APEUni #", Tab vào ô thì con trỏ ở cuối, gõ số tiếp theo, ghi liền 3 lỗi WFD bằng Ctrl+Enter, rồi Enter đóng; mở lại thì còn dạng câu và "APEUni #"); 13 nhóm lỗi ở PTE (3 nhóm riêng có tên tiếng Việt, có chip lọc), Hoàn thiện với Claude nhận nhóm PTE; ở IELTS chỉ 10 nhóm, không có "Lưu và ghi tiếp", lỗi PTE hiện nhãn khi bật "phần kia"; "Template & câu hay" ở PTE, "Câu hay" ở IELTS. |
| `pte-sync` | 2 store PTE và `schedule-pte` qua Drive giả: lên file Drive schema 4 (13 store), bản mới hơn của máy kia thay cả bản ghi, bản ghi xoá thành tombstone, máy trống kéo đủ dữ liệu, file schema 3 (không có store PTE) được nhận rồi nâng lên 4, file schema 9 bị từ chối với hướng dẫn và không bị ghi đè. |
| `grammar` | Grammar Notebook và tab Notebook: danh sách, thẻ lỗi, sửa/khắc phục, dán văn bản, ghi chú liên kết. |
| `grammar-m` | Grammar Notebook trên 390px (ảnh chụp, chip cuộn ngang). |
| `warmup` | Khởi động 15 phút: 4 kiểu bài, chấm Leitner, hộp 5, lỗi, tóm tắt cuối buổi. |
| `warmup-exit` | Thoát giữa buổi, dữ liệu đã chấm vẫn giữ. |
| `warmup-clock` | Hết giờ từng bước (dùng `?dev=1&clock=GIÂY`). |
| `warmup-empty` | Khởi động khi DB rỗng hoặc không có gì đến hạn. |
| `warmup-m` | Khởi động trên 390px. |
| `dashboard` | Dashboard: số khớp các màn khác, thẻ mở đúng bộ lọc, hero đổi sau khi khởi động, hoạt động gần đây, nhắc sao lưu, trạng thái rỗng. |
| `dashboard-m` | Dashboard 390px: lưới 2×2, nút hero một dòng, không tràn ngang. |
| `run-listening` | Màn Luyện đề (Bước 6b), Listening trên laptop: 3 nút Luyện ở panel, ẩn nav/FAB, 2 cột, 4×10 ô, khung xem Drive + link tab mới, chọn PDF và 4 audio (tạo giả lúc chạy), thứ tự Part, phím Space/←/→, Enter sang ô kế, tải lại không mất đáp án, tự lưu 5 giây, tạm dừng, nộp, chấm bằng phím 1/2, số ô chưa chấm, Ghi lỗi/từ đúng nguồn, phím N, hỏi ghi đè, lưu attempt, xoá nháp; đồng hồ chỉ chạy khi bấm Bắt đầu / Phát audio lần đầu, tải lại thì tạm dừng, ô ma trận và panel. |
| `run-listening-m` | Luyện đề ở 390px: tab Đề/Phiếu, thanh audio còn khi sang tab Phiếu, không tràn ngang, vùng bấm ≥44px, nộp khi còn ô trống thì hỏi. Có ảnh `run-m-*.png`. |
| `run-clock` | Luyện đề Reading: 3 Passage 13/13/14, đồng hồ 60', hết giờ khoá phiếu, tăng giới hạn thì mở khoá, hỏi khi nộp thiếu, Thoát giữ nháp. |
| `run-writing` | Luyện đề Writing: Task 1/2 và đồng hồ 20'/40', đếm từ và cảnh báo, tự lưu vào `submissions`, tải lại không mất chữ, không tạo bản ghi trùng, Xong → modal band, attempt gắn `submissionId`, bài mới bắt đầu trống. |
| `sync` | Đồng bộ Google Drive (Bước 7) với đăng nhập Google GIẢ và Drive GIẢ chèn vào trang (không gọi Google thật; tệp Drive giả nằm trong localStorage): chưa kết nối thì không popup, Kết nối bằng chuột thật (có user activation), backup tải xuống lần đầu, tạo tệp, token không nằm trong storage/IndexedDB/tệp, kéo, giới hạn 30 giây khi focus, đẩy sau 5 giây, mở lại tự xin token im lặng, bị từ chối thì Cần đăng nhập lại và nút Đăng nhập lại, Offline rồi online, 401, Ngắt kết nối (giữ dữ liệu), kết nối lại không tải backup thứ hai; bắt đầu bằng nâng cấp IndexedDB thật: tạo DB phiên bản 2 với dữ liệu cũ (kể cả tombstone) rồi mở bằng app (phiên bản 3): đủ 11 store, mọi bản ghi và index cũ còn nguyên, rồi toàn bộ luồng đồng bộ chạy trên DB đó; vòng kéo (rút còn 2 giây bằng `?dev=1&poll=2`): không đổi thì chỉ có yêu cầu `modifiedTime`, có thay đổi từ máy khác thì tự tải, tab ẩn và offline thì không có yêu cầu nào, hiện lại / online thì kịp thay đổi. |
| `sync-m` | Như `sync` nhưng ở 390px: dùng thẻ ở Dashboard, hộp thoại vừa màn hình, có ảnh `sync-m-dialog.png`. |
| `run-capture`, `run-capture-m` | Nút "Ghi nhanh" ở thanh đầu màn Luyện đề (1280px và 390px): vùng bấm ≥44px, nowrap, không tràn ngang; chưa focus ô nào thì part trống; đang làm bài mở bằng chuột thật, lưu 1 từ, nguồn đúng Cam/Test/Part theo ô focus sau cùng, đồng hồ vẫn chạy, đáp án còn, focus quay lại ô cũ; tải lại thì part lại trống (không kế thừa lần lưu trước); lúc chấm vẫn có nút và đúng Part; Khởi động 15' không có nút. |
| `schedule`, `schedule-m` | Lịch học trên Dashboard (1280px và 390px, ngày hôm nay đóng băng ở T3 17/11/2026): lời mời khi chưa cài; hộp thoại từ chối 15 phút và ngày thi quá khứ (không lưu gì); lưu hợp lệ vào store `settings` (không vào localStorage); thẻ Hôm nay (khởi động + bài đúng xoay vòng), nút Bắt đầu mở đúng màn, ghi chú "có thể chia 2 lần", dải 7 ngày (✓, hôm nay, nghỉ), dòng tiến độ, cảnh báo thiếu buổi; làm xong bài hôm nay thì ✓ mà kế hoạch không nhảy; chỉ học T4 thì "Hôm nay nghỉ" + buổi kế tiếp; không cuộn ngang, nút ≥44px. |
| `schedule-sync` | Cài đặt lịch qua Drive giả: lên file Drive (schema 3), bản mới hơn từ máy khác thay cả bản ghi, file Drive schema 2 vẫn đọc được và được nâng lên 3, file schema 9 bị từ chối với hướng dẫn cập nhật và không bị ghi đè (có cảnh báo console `sync: remote-invalid`, đúng dự kiến). |
| `run-split` | Thanh chia đề/phiếu (1280px): kéo chuột thật tới 40%, giới hạn 25%/75%, lớp chặn pointer khi kéo, nhớ sau khi tải lại, phím mũi tên 5%, bấm đúp về mặc định, không vào IndexedDB; 390px không có thanh ở cả hai thẻ. |
| `run-ipad` | iPad Pro 11" mô phỏng bằng CDP (UA Mac + chạm): PDF mẫu 3 trang tự sinh dùng PDF.js (canvas, không iframe, có nét vẽ), cuộn tới trang 2, nút +/−, rời màn thì gỡ viewer; PDF mẫu có ảnh JBIG2 tự tạo vẽ đúng khối đen, file decoder ở `js/vendor/pdfjs/wasm/` được cache lúc dùng và không nằm trong APP_SHELL. |
| `enrich`, `enrich-m` | "Hoàn thiện với Claude" (Bước 8a), 1280px và 390px, JSON mẫu tự dựng (không gọi Claude): ghi 3 từ (2 có câu ngữ cảnh, 1 chỉ có chữ viết sai) + 1 lỗi bằng bàn phím thật; toast có nút; thẻ Dashboard; sao chép (trong click) và ô văn bản khi bị từ chối; nút Dán và gợi ý khi bị từ chối; JSON sai hoặc id lạ thì báo và không lưu gì; duyệt, sửa lemma (kế hoạch gộp đổi theo), tick, chặn lưu khi thiếu nghĩa; lưu: thẻ đủ IPA/nghĩa/collocation, example ở trường riêng, ghi chú chính tả, gộp vào thẻ cũ giữ box 4, occurrences chuyển sang; khởi động dùng được chọn nghĩa/cloze/gõ collocation; Grammar Notebook gộp theo signature. |
| `ai-writing`, `ai-writing-m` | Writing & Speaking AI (Bước 8b), 1280px và 390px, JSON mẫu tự dựng với bài viết tự bịa (không dùng nội dung Cambridge): màn thay placeholder; nhắc đính kèm ảnh ở Task 1; mở bài đã viết ở Luyện đề từ ô "Bài đã lưu"; prompt sao chép trong click (đề, bài giữa dấu mốc, signature có sẵn, sửa tối thiểu, overall trung bình, tối đa 2 lần); JSON sai (không phải JSON, sai Task, sai bộ tiêu chí, band 6.3 hoặc 9.5, thiếu band7Text) thì báo và không lưu gì; band tổng tính lại và hiện cả hai số; 3 tab và highlight (start/end lệch, mọi chỗ được tô); khay "Mới" / "Đã có · lần N", tick theo severity; lưu: lỗi cũ cộng lần gặp, lỗi mới, từ cũ giữ box, từ mới đủ thẻ, example không vào contexts; hỏi trước khi ghi đè band 5.5 (từ chối rồi chấp nhận), lưu lần hai không cộng đôi; Grammar Notebook, Vocabulary Bank, ma trận và link "Xem bài sửa (Claude)"; mở lại bài đã phân tích; Task 1 không ảnh (nhãn chưa kiểm tra số liệu); Speaking (P chỉ ước lượng). |
| `speak-rec`, `speak-rec-m` | Thu âm Speaking (1280px và 390px), Chrome chạy micro giả (`--use-fake-device-for-media-stream`) và `SpeechRecognition` giả do script chèn, Part 2 rút còn 2 giây chuẩn bị + 3 giây nói bằng `?dev=1&prep=2&speak=3`: mở màn không xin micro; micro bị từ chối thì báo cách bật lại; Part 1 đếm lên, dictation điền sau chữ đã gõ, ô chỉ đọc khi thu, Chrome ngắt nhận dạng thì khởi động lại; dừng thì lưu ArrayBuffer có kiểu audio, gắn bài Speaking tự tạo; Nghe lại; tab ẩn thì lưu phần đã thu; Part 2 chuẩn bị (chưa thu), tự thu, "Quá giờ +0:0x" không cắt, Bỏ qua chuẩn bị, dừng trong lúc chuẩn bị không lưu gì; tối đa 20 bản trên máy (bản thứ 21 đẩy bản cũ nhất); xoá một bản; tải lại vẫn còn; backup JSON, payload Drive và `exportRaw` không có `recordings` hay âm thanh; công tắc tự chuyển chữ tắt mặc định trên iPhone, lựa chọn đã lưu thắng; không có SpeechRecognition thì ẩn phần đó mà vẫn ghi âm. |
| `exercise`, `exercise-m` | Bài tập từ lỗi (Bước 8c), 1280px và 390px, JSON mẫu tự dựng: không chọn gì thì đề xuất 5 lỗi ưu tiên (chỉ lỗi đã hoàn thiện); lỗi chưa hoàn thiện bị từ chối kèm thông báo; prompt đủ 2 lỗi, đúng 3 câu mỗi lỗi, không có Cam/Test; JSON sai (không phải JSON, errorId lạ, thiếu answer, choose answer ngoài options, thiếu câu) thì báo và không lưu bài nào; JSON đúng có thừa 1 câu thì giữ 3 câu và báo nhẹ; bài được lưu ngay; làm 6 câu bằng bàn phím (đúng, gõ riêng phần đã sửa với dấu nháy cong, chọn bằng phím 2, rewrite tự chấm "Đúng ý", fill sai rồi Gợi ý và "Tôi đúng ý", choose sai); thoát giữa chừng rồi "Làm tiếp"; kết quả 5/6, 3/3 gợi ý khắc phục và 2/3 ưu tiên khởi động; bấm "Đánh dấu đã khắc phục"; Grammar Notebook hiện "Đã luyện N lần · lần cuối X/3"; mở lại bài đã xong không đổi gì; hàng đợi khởi động ưu tiên lỗi vừa làm sai và `reviewError` đưa ưu tiên về 0. |
| `layout` | Chụp ảnh trang chủ ở 1280, 900 và 390px (`layout-d/t/m.png`). |
| `nodev` | Vào `#/dev` khi không có `?dev=1` thì bị đưa về trang thường. |

Dữ liệu mẫu cho các kịch bản nằm trong `js/dev/sample-data.js`.

## Lưu ý

- Thư mục xuất giữ file tải về giữa các lần chạy: nếu capture báo FAIL  CSV downloaded thì xoá file elh-vocab-*.csv cũ trong thư mục đó rồi chạy lại (Chrome ghi đè file cùng tên nên kịch bản không thấy file mới).

- Các kịch bản `run-*` tự tạo PDF và file audio WAV giả (im lặng) trong một thư mục tạm của hệ điều hành lúc chạy. Không có file đề hay audio nào nằm trong repo.

- Ngôn ngữ giao diện là tiếng Việt, kịch bản tìm theo chữ trên màn hình và selector CSS; đổi chữ hoặc class thì kịch bản có thể phải sửa theo.
- Mỗi kịch bản là một nhánh `if (scenario === ...)` trong `run.mjs`. Thêm kịch bản mới bằng cách thêm nhánh mới.
- Chưa thử trên Safari, thiết bị thật hay thao tác chạm: đây chỉ là Chrome trên máy tính.
