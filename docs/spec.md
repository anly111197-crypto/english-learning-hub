# English Learning Hub — Spec kỹ thuật v1.0

Ngày: 11/11/2026 · Trạng thái: giao diện đã duyệt (6 vòng Stitch), chờ duyệt spec trước khi code.
Nguồn gốc: bản thiết kế "Thiết kế English Learning Hub" (Claude Doc) + review Stitch. Khi tài liệu này khác bản thiết kế, **tài liệu này thắng**.

---

## 1. Mục tiêu và phạm vi

Website cá nhân giúp một người học (An Ly) đạt IELTS Academic 6.5–7.0 bằng cách luyện **Cambridge IELTS 10–19**. Website **không chứa đề**, chỉ phục vụ vòng lặp quanh việc làm đề:

```
Khởi động 15' (ôn từ + lỗi đến hạn)
  → Làm Cam X · Test Y (trên sách / PDF / audio riêng của người học)
  → Ghi nhanh từ mới và lỗi trong lúc làm
  → Nhập điểm L/R, chấm W/S với Claude
  → Tiến độ, Vocabulary Bank, Grammar Notebook tự cập nhật
```

**Trong phạm vi:** 5 module (Dashboard, Cambridge Practice, Writing & Speaking AI, Vocabulary Bank, Grammar Notebook), màn Khởi động 15', Ghi nhanh, đồng bộ Google Drive, PWA, sao lưu JSON.

**Ngoài phạm vi (không làm):** tài khoản/backend riêng, lưu hoặc upload đề/audio/đáp án Cambridge, chấm tự động từng câu L/R, gamification (XP, huy hiệu, chuỗi ngày, "focus score"), lịch học tuần, đếm giờ học, chatbot tự do, tự động hoá NotebookLM, SM-2/FSRS, push notification, đa ngôn ngữ.

## 2. Công nghệ

| Hạng mục | Chọn | Ghi chú |
|---|---|---|
| Ngôn ngữ | HTML + CSS + JavaScript thuần, ES Modules | Không framework, không TypeScript, không bước build |
| CSS | CSS thuần với biến (design tokens ở mục 9) | Không dùng Tailwind CDN khi chạy thật; Stitch HTML chỉ là ảnh tham chiếu |
| Lưu trữ | IndexedDB qua thư viện `idb` (vendored trong `js/vendor/`) | LocalStorage chỉ cho cài đặt nhỏ |
| Đồng bộ | Google Drive `drive.appdata`, Google Identity Services | Một file `elh-data.json` |
| Offline | `manifest.json` + `sw.js` (cache app shell) | Add to Home Screen trên iPhone/iPad |
| Host | GitHub Pages (hoặc Cloudflare Pages) | Repo có thể public, vì không chứa dữ liệu hay khoá |
| AI | Claude: Phase 2a copy/paste, Phase 2b API qua Cloudflare Worker | Không bao giờ có API key trong frontend |
| Font | Plus Jakarta Sans (Google Fonts) + fallback hệ thống | |

## 3. Cấu trúc thư mục

```
index.html                  # app shell: sidebar / bottom tabs, <main id="view">, FAB Ghi nhanh
manifest.json  sw.js
assets/icons/               # icon PWA
css/
  tokens.css                # biến màu, chữ, bo góc, khoảng cách (mục 9)
  base.css  layout.css  components.css
js/
  app.js                    # khởi động, đăng ký route, khởi tạo sync
  router.js                 # hash router
  state.js                  # trạng thái phiên (buổi luyện đang mở, test đang xem)
  views/
    dashboard.js  practice.js  practice-notebooks.js
    warmup.js  writing.js  speaking.js  vocab.js  errors.js
  components/
    quick-capture.js  sheet.js (drawer/bottom sheet)  modal.js
    band-cell.js  toast.js  highlight.js
  services/
    db.js                   # mở IndexedDB, migration theo schemaVersion
    repo.js                 # CRUD chung: id, createdAt, updatedAt, deleted
    dedupe.js               # lemma+pos, signature
    leitner.js              # hộp, lịch ôn, chọn thẻ cho khởi động
    bands.js                # bảng quy đổi L/R, làm tròn overall
    next-test.js            # chọn "buổi luyện tiếp theo"
    backup.js               # export/import JSON
    sync-drive.js           # GIS + Drive appdata
  ai/
    schema.js               # JSON Schema các tác vụ
    prompts.js              # ghép prompt
    adapter-manual.js       # copy/paste
    adapter-api.js          # gọi proxy (Phase 2b)
    index.js                # ai.run(task, input) chọn adapter theo cài đặt
  vendor/idb.js
worker/                     # Cloudflare Worker proxy (Phase 2b), deploy riêng
docs/  spec.md  decisions.md
design/stitch/              # export Stitch: ảnh + HTML tham chiếu, KHÔNG import vào app
```

## 4. Điều hướng

| Route | Màn | Desktop ≥1024 | iPad 768–1023 | iPhone <768 |
|---|---|---|---|---|
| `#/` | Dashboard | sidebar 260px có nhãn | sidebar 72px chỉ icon | thanh tab đáy 5 mục |
| `#/practice` | Cambridge Practice · Tiến độ | | | |
| `#/practice/notebooks` | Cambridge Practice · Notebook & tài liệu | | | |
| `#/practice/:book/:test` | mở panel chi tiết test | drawer phải dạng overlay | drawer | bottom sheet |
| `#/practice/:book/:test/:skill` | Luyện đề trong app, `skill` = L \| R \| W (toàn màn, ẩn sidebar và FAB; mục 5.9) | 2 cột | tab Đề \| Phiếu | tab Đề \| Phiếu |
| `#/warmup` | Khởi động 15' (toàn màn, ẩn sidebar) | | | |
| `#/ai/writing`, `#/ai/speaking` | Writing & Speaking AI | 2 cột | 1–2 cột | 1 cột |
| `#/vocab` | Vocabulary Bank | bảng + panel | bảng + panel overlay | thẻ + bottom sheet |
| `#/vocab/sentences` | Vocabulary Bank · Câu hay (tab thứ hai cạnh Từ vựng; `?id=` mở panel của một câu, `?fav=1`, `?pending=1`) | danh sách thẻ + panel | panel overlay | thẻ + bottom sheet |
| `#/errors` | Grammar Notebook | danh sách + cột bài tập | | |

Tab đáy iPhone: Dashboard · Cambridge · AI · Từ vựng · Lỗi. Vùng bấm tối thiểu 44px.

## 5. Màn hình (chốt từ Stitch, kèm các sửa bắt buộc)

Ảnh tham chiếu ở `design/stitch/<tên-màn>/screen.png`. Code theo ảnh nhưng **áp các sửa trong cột "Bắt buộc sửa"**.

### 5.1 Dashboard
- Hero: "Buổi luyện tiếp theo: Cam 15 · Test 3", nhãn "Đến hạn ôn: 18 từ · 5 lỗi", nút chính **Bắt đầu buổi luyện (khởi động 15 phút)** → `#/warmup`.
- 4 thẻ số: Tiến độ Cam 10–19 (x/40 test), Band trung bình (overall + L/R/W/S, mục tiêu 7.0), Từ vựng đã lưu (+ số đến hạn), Lỗi cần khắc phục (+ nhóm nhiều nhất).
- Hoạt động gần đây: 5 mục cuối (attempt, submission).
- **Lịch học (Bước 8d):** nút "Cài đặt lịch" mở hộp thoại: ngày thi (trống = xếp đều, không có hạn chót; ngày trong quá khứ bị từ chối), ngày học T2…CN, số phút mỗi buổi (tối thiểu 30, mặc định 60, đã gồm 15' khởi động), kiểu buổi (mỗi buổi 1 kỹ năng, hoặc cả test 4 kỹ năng), thứ tự (Cam mới trước 19→10, hoặc cũ trước). Cài đặt nằm ở store `settings` (key `schedule`), theo backup và Drive. **Không lưu lịch từng ngày:** `buildSchedule` (hàm thuần, `js/services/schedule.js`) tính lại từ cài đặt và `attempts` mỗi lần mở Dashboard. Bài = (cuốn, test, kỹ năng), tổng 160; Writing xong khi Task 1 hoặc Task 2 có điểm. Mỗi buổi bắt đầu bằng Khởi động 15'. Kiểu 1 kỹ năng: xoay L→R→W→S bắt đầu sau kỹ năng của attempt gần nhất trước hôm nay; L, R, W mỗi buổi 1 bài, Speaking tối đa 3 bài (15'/bài); bài dài hơn thời gian còn lại thì ghi "có thể chia 2 lần". Kiểu cả test: một buổi gồm các kỹ năng còn thiếu của một test, ghi "chia nhiều lần". Buổi bỏ lỡ không dồn: phần chưa làm tự dời sang buổi kế tiếp. Phần của hôm nay tính từ những gì còn thiếu lúc đầu ngày nên đứng yên cả ngày. Thiếu buổi trước ngày thi thì hiện cảnh báo (thiếu bao nhiêu buổi), gợi ý thêm ngày học hoặc chuyển "Cam mới trước".
- **Dashboard · Lịch học:** thẻ "Hôm nay" (khởi động + bài, nút **Bắt đầu** mở `#/practice/:book/:test/:skill`; Speaking mở panel test và có link "Luyện nói với thu âm"); ngày nghỉ hiện "Hôm nay nghỉ" kèm buổi kế tiếp; dải 7 ngày T2–CN (✓ khi có attempt có `date` đúng ngày đó, ngày đã qua không làm thì nhạt "Bỏ lỡ"); dòng "Đã xong x/160 bài (tính từng kỹ năng) · còn y buổi đến ngày thi". Chưa cài đặt thì hiện lời mời; các phần Dashboard khác giữ nguyên.- **Bắt buộc sửa:** bỏ nút "Thêm nhanh" trên header (đã có FAB); nhãn AI chỉ ghi "Claude"; số liệu `whitespace: nowrap`; ví dụ mẫu Reading 32/40 = **7.0**. Mobile: hero ghi buổi tiếp theo, không có thẻ "Chuỗi ngày".

### 5.2 Cambridge Practice · Tiến độ
- 4 thẻ tóm tắt (giống Dashboard nhưng theo test).
- Ma trận Cam 19 → Cam 10 × Test 1–4, mỗi ô test có 4 ô con L/R/W/S tô theo band: chưa làm (xám), <6.0 (cam), 6.0–6.5 (navy), ≥7.0 (teal). Ô "Đang xem" viền liền, ô "Tiếp theo" viền đứt. Cột cuối: x/4 test.
- Lọc: Tất cả / Chưa làm / Cần cải thiện (<6.5); kỹ năng L/R/W/S.
- Bấm ô → panel chi tiết **overlay** (không đẩy ma trận): 4 kỹ năng với điểm, ngày, phút, nút Sửa; Writing có "Xem bài sửa (Claude)"; danh sách từ và lỗi của test; nút "+ Ghi nhanh cho test này"; **nút Mở đề PDF / Mở audio** (mục 6.10); ba nút **Luyện Listening / Reading / Writing** mở màn Luyện đề (mục 5.9).
- Modal Nhập kết quả: tab Listening/Reading, số câu đúng /40 → tự hiện band; ngày; phút; ghi chú.
- **Bắt buộc sửa:** bỏ tag "Academic Edition", bỏ banner "Đang xem" ở đáy, nhãn "Claude".

### 5.3 Cambridge Practice · Notebook & tài liệu
- Lưới 2 cột thẻ notebook (6 nhóm: Writing, Speaking, Vocabulary, Grammar, Cambridge Practice, Professional English): tên, mô tả, số nguồn (người dùng tự nhập), nút **Mở trong NotebookLM** (link ngoài).
- Nút **Dán kết quả từ NotebookLM** → modal dán, tách KIẾN THỨC / VÍ DỤ / NGUỒN thành note, gắn vào test/từ/lỗi.
- **Bắt buộc sửa:** không có "Đồng bộ nguồn", không có nhãn "NotebookLM Sync". Ghi "NotebookLM / Gemini Notebook".

### 5.4 Ghi nhanh (FAB, phím tắt `N`)
- Ba tab **Từ mới / Lỗi sai / Câu hay** (Alt+1/2/3). Từ mới: từ/collocation (bắt buộc) + câu ngữ cảnh. Lỗi sai: câu sai (bắt buộc) + câu đúng nếu biết.
- **Câu hay** (câu mẫu hay gặp khi làm Writing/Speaking/Reading): câu (bắt buộc, nhiều dòng; Enter lưu, Shift+Enter xuống dòng) · Dùng cho (Task 1 / Task 2 / Speaking / Chung; tự gợi ý theo nguồn: Speaking → Speaking, Writing Task 1/2 → Task 1/2, còn lại nhớ lần trước) · Chức năng (không bắt buộc: Mở bài, Nêu quan điểm, Đưa ví dụ, Nhượng bộ/Đối lập, Nguyên nhân–Kết quả, Kết luận, Mô tả xu hướng, So sánh số liệu, Khác) · Chủ đề gõ tự do, gợi ý từ chủ đề đã dùng (câu và từ) · Ghi chú của tôi. Nguồn dùng chung khối Cam/Test/Kỹ năng/Phần. Câu trùng (bỏ hoa/thường và khoảng trắng) không tạo mới, chỉ báo "đã có" kèm nút Xem câu.
- Nguồn tự điền {book, test, skill, part} theo test đang mở; sửa được bằng 4 select.
- Lưu bằng Enter, đóng ngay, toast "Đã lưu · N mục chờ Claude hoàn thiện" + nút "Hoàn thiện với Claude".
- **Bắt buộc sửa:** ô ngữ cảnh tự giãn chiều cao; FAB **ẩn khi bất kỳ sheet/modal nào đang mở**.

### 5.5 Khởi động 15'
Header cố định: Thoát · stepper **1. Từ vựng (10') / 2. Ngữ pháp (5')** (+ **3. Câu hay (3')** khi có câu đến lượt ôn) (tô đúng bước hiện tại) · đồng hồ đếm ngược · tiến độ (`7/18` ở bước 1, `2/5` ở bước 2, `1/2` ở bước 3) · Bỏ qua.

Bước 1 — 4 dạng bài theo hộp Leitner (mục 6.3):
| Hộp | Dạng | Tương tác |
|---|---|---|
| 1–2 | Flashcard | lật (Space), Quên / Nhớ mơ hồ / Nhớ rõ (phím 1/2/3) |
| 3 | Chọn nghĩa đúng trong ngữ cảnh | 4 đáp án nghĩa tiếng Việt, 3 nhiễu lấy từ nghĩa của từ khác trong kho |
| 4 | Điền từ vào câu ngữ cảnh | ô gõ, gợi ý chữ cái đầu + số ký tự, nút "Gợi ý thêm chữ cái", "Tôi chưa nhớ từ này" |
| 5 | Gõ collocation từ nghĩa tiếng Việt | ô gõ, so khớp không phân biệt hoa thường, bỏ khoảng trắng thừa |

Bước 2 — 5 lỗi: hiện câu sai (gạch đỏ phần sai) + nhãn loại lỗi ×số lần; ô "Viết lại câu đúng"; nút Xem đáp án → câu đúng + giải thích tiếng Việt; tự chấm **Sai / Đúng**.

Bước 3 — Câu hay (tối đa 2 câu, 3 phút; chỉ có khi có câu đến lượt, nếu không thì bỏ bước này và buổi khởi động vẫn 15'): hiện **khung câu** (ví dụ "While X, it is undeniable that Y.") + nghĩa tiếng Việt + gợi ý "Viết lại một câu theo khung, chủ đề: …" (chủ đề khác chủ đề của câu); người học tự viết (không lưu), Enter → hiện câu gốc của mình kèm nguồn Cam/Test và ví dụ của Claude; tự chấm **Chưa / Dùng được** (phím 1/2). Chọn câu: chỉ câu đã hoàn thiện (có khung), chưa ôn hôm nay; thứ tự ★ yêu thích → câu vừa chấm "Chưa" → lâu chưa ôn nhất (chưa từng ôn là cũ nhất) → cũ nhất. Bước 3 có nút Bỏ qua (bỏ câu hiện tại).

Tổng kết: số từ nhớ (x/y), số lỗi sửa đúng (x/5), danh sách từ trả lời sai, lỗi cần lưu ý; nút **Vào luyện Cam X · Test Y** + Về Dashboard. Khi có bước 3: thêm "x/y câu dùng được" và danh sách "Câu hay cần luyện thêm" (khung + câu gốc); không có bước 3 thì không hiện gì về câu hay. Thẻ Dashboard "Đến hạn ôn" thêm "· K câu hay" khi K > 0 (K ≤ 2). Lịch học vẫn ghi "Khởi động 15'".

**Bắt buộc sửa:** khi trả lời sai hiện "Sai · từ này quay lại hộp 1", không hiện "Chính xác!"; bỏ XP, "Focus score", "Cadence activated", "Cambridge Corpus", "Audio & Context Verified", số liệu không có trong dữ liệu; câu ví dụ luôn là **câu người học đã ghi** + nguồn Cam/Test; màn tổng kết chỉ một header.

### 5.6 Writing & Speaking AI
- Thanh chọn nguồn: Cam X · Test Y · Task 1/2 (hoặc Part 1/2/3), dạng bài.
- Trái: đề bài (người học tự gõ/dán đề từ sách của mình — chỉ lưu cục bộ), bài viết, đếm từ, đồng hồ 20/40', nút **Phân tích với Claude**; khối "Chấm thủ công (copy/paste)": Sao chép prompt · ô dán JSON · Đọc JSON.
- Phải: band tổng + 4 tiêu chí kèm nhận xét ngắn; 3 chế độ xem **Bài gốc có highlight / So sánh gốc–sửa / Bản Band 7.0+**; popover lỗi có "Lưu lỗi vào sổ tay".
- Dưới: 2 khay **Lỗi phát hiện** và **Từ vựng nên học** có checkbox, nhãn "Mới" / "Đã có · lần N"; thanh đáy "Lưu đã chọn (N mục)".
- Lưu xong: band Writing/Speaking ghi vào ô tương ứng của ma trận.
- **Bắt buộc sửa:** nhãn "Claude"; bỏ "Chuẩn Cambridge IELTS 2024"; tab So sánh chỉ hiện **sửa tối thiểu** (mục 7.3), cách diễn đạt nâng cấp chỉ ở tab Band 7.0+.
- **Bước 8b (chế độ copy/paste):** route `#/ai/writing` và `#/ai/speaking` (cùng một màn, hai tab), `?id=<submissionId>` mở lại một bài. Ô "Bài đã lưu" liệt kê bài Writing đã xong ở Luyện đề (`doneAt`), bài đã phân tích và bài gõ ở màn này (`origin: "studio"`); văn bản gõ tự lưu vào `submissions`. Không có đồng hồ ở màn này (viết có giờ ở màn Luyện đề). Dạng bài chọn từ danh sách cố định, gửi cho Claude đúng như đã chọn.
- **Phần PTE (Bước P3):** cùng màn, nhưng `#/ai/pte` là tab riêng của phần PTE (ở phần PTE hai tab IELTS Writing/Speaking tự chuyển tới đây; ở phần IELTS vẫn như trên và danh sách "Bài đã lưu" không lẫn bài PTE). Xem 11.10.
- Task 1: màn và bước sao chép đều nhắc "Nhớ đính kèm ảnh biểu đồ khi dán prompt vào Claude"; app không lưu ảnh. Prompt dặn: có ảnh thì kiểm tra số liệu và overview; không có ảnh thì ghi "không kiểm tra được độ chính xác số liệu" trong nhận xét TA, không đoán số liệu, và `dataAccuracyChecked: false` (màn hiện nhãn "Chưa kiểm tra số liệu (không có ảnh biểu đồ)").
- Speaking: người học dán transcript tự ghi; prompt nói rõ không chấm được phát âm thật từ văn bản; P chỉ ước lượng và màn luôn ghi chú điều đó.
- Band tổng: prompt dặn overall = trung bình 4 tiêu chí làm tròn tới 0.5; app tự tính lại (quy tắc 6.1). Nếu Claude trả khác thì hiện cả hai ("Claude: X · Tính theo 4 tiêu chí: Y") và dùng Y để lưu và ghi vào ma trận. Không từ chối JSON vì lý do này.
- Highlight: mọi chỗ tìm thấy `original` (nguyên từ, không tô giữa một từ khác) đều được tô, kể cả khi lỗi lặp lại nhiều chỗ; `start`/`end` chỉ là gợi ý và được bỏ qua khi lệch. Lỗi không tìm thấy vị trí vẫn nằm trong khay.
- **Thu âm (Speaking):** nút Ghi âm / Dừng / Nghe lại bằng `MediaRecorder`; micro chỉ được xin khi bấm Ghi âm, bị từ chối thì báo cách bật lại (ổ khoá cạnh địa chỉ → Micro → Cho phép; iPhone/iPad: Cài đặt → Safari → Micro). Đồng hồ theo Part: Part 1 và 3 đếm lên; Part 2 có 1 phút chuẩn bị (đếm ngược, chưa thu, có nút "Bỏ qua chuẩn bị"), rồi tự thu và đếm ngược 2 phút; quá 2 phút thì hiện "Quá giờ +m:ss" và thu tiếp, không tự cắt. Tab bị ẩn khi đang thu thì dừng và lưu phần đã thu. Bản ghi gắn với bài Speaking (bài nháp được tạo nếu chưa có), hiện trong danh sách kèm trình phát và nút "Xoá ghi âm"; **giữ tối đa 20 bản gần nhất trên cả máy**, bản cũ nhất tự bị xoá.
- **Chuyển giọng nói thành chữ:** `SpeechRecognition` / `webkitSpeechRecognition` (en-GB hoặc en-US) điền dần vào ô transcript, nối sau chữ đã gõ; ô chỉ đọc trong lúc thu. Công tắc "Tự chuyển thành chữ": mặc định BẬT trên máy tính, TẮT trên iPhone/iPad (tránh tranh micro với bản ghi), lựa chọn được nhớ ở localStorage. Trình duyệt không hỗ trợ thì ẩn phần này, vẫn ghi âm được. Ghi chú: "Chuyển giọng nói thành chữ do trình duyệt xử lý (Chrome có thể gửi âm thanh tới máy chủ của Google, Safari tới Apple; app không gửi đi đâu)".
- Khay lỗi: prompt dặn mỗi signature lặp lại chỉ liệt kê tối đa 2 lần; mặc định tick sẵn lỗi `high` và `medium`, `low` bỏ tick. Nhãn "Mới" hoặc "Đã có · lần N" (N = số lần đã ghi nhận). Lưu: lỗi theo signature (rồi theo đúng câu sai), từ theo lemma+pos (rồi thẻ ghi nhanh chỉ có chữ cùng lemma), giữ box thẻ cũ; `example` của Claude vào `exampleEn`, không vào `contexts`. Submission chuyển `analyzed`, lưu JSON kết quả, `bands` (overall tính lại, c1..c4, `claudeOverall`) và danh sách mục đã lưu (không cộng đôi khi lưu lại). Band ghi vào attempt W (theo Task) hoặc S của Cam/Test đã chọn, hỏi trước nếu ô đã có band khác.

### 5.7 Vocabulary Bank
- Thanh: tìm kiếm, tổng từ · đến hạn · chờ Claude điền; nút + Thêm từ, **Ôn ngay (N đến hạn)**.
- Lọc: nguồn (Cam 19…10, Writing, Speaking), chủ đề, hộp Leitner H1–H5.
- Bảng: checkbox, từ (+ nút nghe bằng Web Speech `speechSynthesis`), nghĩa, nguồn, hộp, lần ôn tới. Không có cột phiên âm.
- Panel chi tiết: từ, IPA, loại từ, chủ đề, nghĩa VI + định nghĩa EN, collocations (đánh dấu số lần gặp), từ đồng nghĩa, **ngữ cảnh đã ghi** (kèm nguồn), "Xuất hiện trong" (test, bài viết, khởi động), hộp Leitner + lần ôn gần nhất.
- Thanh hàng loạt: Hoàn thiện N từ với Claude · Xuất Anki/CSV · Đánh dấu đã thuộc (→ hộp 5).
- **Tab Câu hay** (`#/vocab/sentences`, thanh `Từ vựng | Câu hay` ở đầu cả hai trang): thanh tìm kiếm (bỏ dấu), lọc Dùng cho / Chức năng / Chủ đề, chip ★ Yêu thích và Chờ hoàn thiện, nút + Thêm câu và Hoàn thiện với Claude (N). Danh sách thẻ dọc (câu tối đa 3 dòng, ★, chip Dùng cho / Chức năng / Chủ đề / nguồn); bấm câu mở panel: sửa mọi trường trừ nguồn, xoá mềm có xác nhận; phần Claude: nghĩa, khung (ô X, Y, Z tô nổi), 1–2 cụm từ có nút **Thêm vào Vocabulary Bank** (tạo thẻ chờ hoàn thiện với câu làm ngữ cảnh), câu ví dụ mới và chủ đề của nó.
- **Bắt buộc sửa:** nhãn "Claude"; bỏ "C1–C2 Academic Lexicon"; không có câu ví dụ gắn nguồn bịa ("Model Essay"); placeholder tiếng Việt.

### 5.8 Grammar Notebook
- 4 thẻ: tổng lỗi, nhóm nhiều nhất, đã khắc phục (tỷ lệ), lặp lại báo động (≥3 lần trong 14 ngày).
- Chip 10 nhóm kèm số; lọc trạng thái Mới / Đang luyện / Đã khắc phục / Lặp lại; sắp xếp theo số lần lặp hoặc gần nhất.
- Thẻ lỗi: ×N, nhóm, trạng thái, nguồn + ngày; câu sai → câu đúng; mở rộng: quy tắc tiếng Việt, ví dụ đúng, lịch sử các lần gặp (link về test/bài viết/khởi động).
- Cột phải: bài tập Claude tạo từ lỗi đã chọn (điền/sửa/viết lại), chấm, đề xuất "Đánh dấu đã khắc phục".
- **Bước 8c (chế độ copy/paste):** chọn 1 đến 5 lỗi đã hoàn thiện (có signature thật và câu sửa) rồi "Tạo bài tập"; không chọn gì thì nút đề xuất 5 lỗi ưu tiên theo 6.4 trong số lỗi đủ điều kiện. Sao chép prompt → Mở Claude → dán → Đọc JSON; bài tập được lưu ngay khi JSON hợp lệ (store `exercises`, chưa có `doneAt`) rồi mở màn `#/errors/exercise/<id>`, nên thoát giữa chừng thì làm tiếp được ("Đang làm dở" ở cột phải).
- Mỗi lỗi đúng 3 câu, trộn các dạng: `fill` (điền chỗ trống ___), `correct` (sửa câu có lỗi), `choose` (3–4 lựa chọn), `rewrite` (viết lại theo gợi ý). Thiếu (<3) thì từ chối; thừa (>3) thì giữ 3 câu đầu (ưu tiên đủ dạng khác nhau) và báo nhẹ. Câu do Claude soạn; việc không dùng lại câu sai của người học chỉ được dặn trong prompt, không từ chối JSON vì lý do đó.
- Làm từng câu một (Enter để nộp, Enter để sang câu, phím 1–4 cho `choose`). Chấm tại máy sau khi chuẩn hoá (hoa/thường, khoảng trắng, dấu nháy đơn thẳng và cong, dấu câu cuối) so với `answer` và `acceptedAnswers`. `correct`: so cả câu; gõ riêng phần đã sửa cũng được nếu khớp đoạn khác biệt giữa câu sai và đáp án. Không khớp: `fill` và `correct` tính Sai nhưng có nút "Tôi đúng ý" để tự đổi thành Đúng (`selfGraded`), vì `acceptedAnswers` có thể thiếu biến thể đúng; `rewrite` hiện đáp án mẫu để chọn "Đúng ý" / "Sai"; `choose` không có tự chấm. Sau khi trả lời có nút "Gợi ý" (hoặc "Xem giải thích" khi đúng) mở `explanationVi`.
- Kết quả: điểm từng lỗi (X/3). Lỗi đúng cả 3 câu và chưa khắc phục thì gợi ý "Đánh dấu đã khắc phục" (người học bấm, app không tự đổi). Lỗi có câu sai được ưu tiên trong khởi động 15 phút (6.4). Thẻ lỗi hiện "Đã luyện N lần · lần cuối X/3". `exercise_grade` (nhờ Claude chấm câu viết lại) là tuỳ chọn, chưa làm.
- **Bắt buộc sửa:** bỏ "GRA Milestone Achieved", "Ví dụ chuẩn Band 8.0+", "Trí tuệ nhân tạo Claude".

### 5.9 Luyện đề trong app
Mở từ panel test (mục 5.2) bằng ba nút **Luyện Listening / Reading / Writing**, route `#/practice/:book/:test/:skill`. Toàn màn: ẩn sidebar và FAB, phím `N` vẫn mở Ghi nhanh. Nút **← Thoát** về panel test.
- **Bố cục:** ≥1024px hai cột (trái: đề, phải: phiếu trả lời hoặc ô viết); <1024px hai tab **Đề | Phiếu**. Thanh audio (Listening) nằm trên cả hai tab.
- **Nguồn đề, hai cách** (tab chọn nguồn ở cột Đề):
  - *File trên máy:* `<input type=file>` nhận một PDF và nhiều file audio (iPad chọn được từ Tệp / Google Drive). File chỉ được đọc trong phiên bằng `URL.createObjectURL`, **không** lưu vào IndexedDB hay localStorage, không đồng bộ, không gửi đi đâu; chỉ nhớ **tên file** để gợi ý lần sau. PDF xem bằng trình xem PDF của trình duyệt (không thêm thư viện).
  - *Link Drive đã lưu* (mục 6.10): nhúng khung xem `https://drive.google.com/file/d/ID/preview`. Không phát hiện được khung bị chặn (Safari), nên luôn có dòng hướng dẫn chuyển sang file trên máy.
  - Nút **Mở PDF trong tab mới** luôn có (file trên máy hoặc link Drive).
- **Audio** (chỉ file trên máy): trình phát HTML5; 2–4 file xếp theo tên (số tự nhiên) thành Part 1–4, chọn bằng một ô select; nút −5s / Phát / +5s; phím Space phát/dừng, ←/→ tua 5s, chỉ khi không đang gõ trong ô, select hoặc khi chưa có sheet/modal mở.
- **Đồng hồ:** Listening 30', Reading 60', Writing Task 1 20' / Task 2 40'; ô "Giới hạn" chỉnh được. Đồng hồ **chỉ chạy khi bấm Bắt đầu** (hoặc khi bấm Phát audio lần đầu); có Tạm dừng / Tiếp tục. Tải lại trang thì đồng hồ ở trạng thái tạm dừng, bấm Tiếp tục mới chạy. Hết giờ: khoá phiếu / ô viết và hiện "Hết giờ" (tăng giới hạn thì mở khoá lại); vẫn nộp bài và chấm được.
- **Phiếu L/R:** 40 ô nhóm theo Part (Listening 1–10, 11–20, 21–30, 31–40) hoặc Passage (Reading 1–13, 14–26, 27–40); Enter / Tab sang ô kế. Nháp (đáp án, thời gian đã dùng, giới hạn) tự lưu mỗi 5 giây và khi rời trang, lưu ở localStorage theo khoá `book-test-skill`; tải lại không mất; xoá sau khi lưu attempt thành công.
- **Ghi nhanh trên thanh đầu** (cạnh đồng hồ, có cả lúc làm bài lẫn lúc chấm; vùng bấm ≥ 44px, nowrap): dành cho iPad và điện thoại không có phím N. Nguồn tự điền {book, test, skill} của bài đang làm và part suy ra từ ô đáp án (hoặc dòng chấm) được focus sau cùng; chưa focus ô nào thì part để trống (không lấy từ lần lưu trước). Mở Ghi nhanh không dừng đồng hồ, không đụng tới đáp án; đóng sheet thì focus quay lại ô cũ. Khởi động 15' không có nút này.
- **Nộp bài → chế độ chấm:** mỗi ô có Đúng / Sai (phím 1 / 2 khi đang chọn một dòng; bấm xong nhảy sang dòng kế). Người học tự dò đáp án trong đề của họ; app không có đáp án. Cạnh nút **Lưu điểm** luôn hiện "Đúng x/40 · Còn n ô chưa chấm" (ô chưa chấm tính là sai). Lưu điểm = quy đổi band bằng `bands.js`, ghi attempt (rawScore, band, durationMin, date) cùng quy tắc với modal Nhập kết quả (mục 5.2: một attempt cho mỗi test và kỹ năng, đã có điểm thì hỏi xác nhận ghi đè), rồi mở lại panel test. Câu sai có nút **Ghi lỗi/từ** mở Ghi nhanh với nguồn {book, test, skill, part} của đúng câu đó.
- **Writing:** chọn Task 1 / Task 2; ô đề bài (người học tự gõ hoặc dán, chỉ lưu trên máy); ô viết có đếm từ, cảnh báo dưới 150 (Task 1) / 250 (Task 2). Tự lưu nháp vào `submissions` (`status: draft`, `source: {book, test, task}`), kèm một bản sao văn bản cạnh đồng hồ ở localStorage để tải lại không mất. **Xong** lưu bài (`doneAt`, status vẫn `draft` cho tới khi Claude chấm ở Bước 8b) rồi mở modal Nhập kết quả để nhập band tay; attempt Writing gắn `submissionId`.
- **Bản quyền:** không có nội dung đề, đáp án, PDF hay audio trong dữ liệu hay repo. Dữ liệu duy nhất là đáp án người học gõ.

## 6. Quy tắc nghiệp vụ

### 6.1 Quy đổi band Listening / Reading (Academic)
| Band | Listening (/40) | Reading Academic (/40) |
|---|---|---|
| 9.0 | 39–40 | 39–40 |
| 8.5 | 37–38 | 37–38 |
| 8.0 | 35–36 | 35–36 |
| 7.5 | 32–34 | 33–34 |
| 7.0 | 30–31 | 30–32 |
| 6.5 | 26–29 | 27–29 |
| 6.0 | 23–25 | 23–26 |
| 5.5 | 18–22 | 19–22 |
| 5.0 | 16–17 | 15–18 |
| 4.5 | 13–15 | 13–14 |
| 4.0 | 10–12 | 10–12 |
| 3.5 | 8–9 | 8–9 |
| 3.0 | 6–7 | 6–7 |
| 2.5 | 4–5 | 4–5 |

Bảng là ước lượng phổ biến; Cambridge điều chỉnh nhẹ theo từng đề. Đặt trong `services/bands.js`, có unit test cho mọi mốc.

**Overall** = trung bình 4 kỹ năng, làm tròn: phần lẻ < .25 → xuống .0; .25–<.75 → .5; ≥ .75 → lên số nguyên. Chỉ tính khi đủ 4 kỹ năng; thiếu thì hiện "Ước tính (3/4 kỹ năng)".

### 6.2 Buổi luyện tiếp theo (`next-test.js`)
1. Nếu người học đã ghim một test → dùng test đó.
2. Ngược lại: lấy cuốn của attempt gần nhất; test nhỏ nhất trong cuốn đó còn thiếu L hoặc R.
3. Cuốn đã đủ → cuốn kế tiếp theo thứ tự người học đã chọn (mặc định Cam 10 → 19).
Ô "Tiếp theo" trên ma trận và nút ở tổng kết khởi động dùng cùng hàm này.

### 6.3 Leitner 5 hộp
- Khoảng ôn: hộp 1 = 1 ngày, 2 = 3, 3 = 7, 4 = 14, 5 = 30.
- Nhớ rõ / trả lời đúng → lên 1 hộp (tối đa 5). Nhớ mơ hồ → giữ hộp, ôn lại sau 1 ngày. Quên / sai → **về hộp 1**.
- Từ mới lưu vào hộp 1, `nextReview` = ngày mai.
- Chọn thẻ cho khởi động: `nextReview ≤ hôm nay`, ưu tiên (1) từ ghi trong 3 buổi gần nhất, (2) số lần quên nhiều, (3) quá hạn lâu nhất. Tối đa 20 thẻ, dừng khi hết 10 phút.
- Dạng bài cần dữ liệu: hộp 3 cần ≥3 từ khác có nghĩa; hộp 4 cần câu ngữ cảnh; hộp 5 cần collocation. Thiếu dữ liệu thì lùi về dạng thấp hơn.

### 6.4 Chọn 5 lỗi cho khởi động
Trạng thái ≠ Đã khắc phục, sắp xếp `warmupPriority` giảm dần (lỗi vừa làm sai trong bài tập, Bước 8c: bằng số câu sai, về 0 khi lỗi đã được hỏi trong khởi động hoặc đã đánh dấu khắc phục), rồi `occurrences` giảm dần, rồi `lastSeen` mới nhất. Tự chấm Đúng 3 lần liên tiếp (qua các buổi) → đề xuất "Đánh dấu đã khắc phục". Lỗi đã khắc phục xuất hiện lại trong bài viết mới → **Lặp lại**.

### 6.5 Chống trùng
- Từ: khoá `lemma + pos` (chữ thường, bỏ khoảng trắng thừa). Trùng → thêm ngữ cảnh mới vào `contexts[]`, không tạo thẻ mới; Ghi nhanh chưa có pos thì khớp theo lemma, hỏi gộp khi có nhiều pos.
- Lỗi: khoá `signature` = `nhóm:quy-tắc` do Claude gán từ danh mục cố định (ví dụ `articles:zero-article-uncountable`, `collocation:make-research→do-research`). Trùng → `occurrences + 1`, `lastSeen`, thêm bản ghi `occurrences`. Lỗi ghi tay chưa có signature → `pending:<id>` cho đến khi Claude hoàn thiện.

### 6.6 Ghi nhanh và "Hoàn thiện với Claude"
Mục ghi nhanh có `enriched: false`. Nút hoàn thiện gom tối đa 20 mục vào một tác vụ `vocab_enrich` / `error_enrich`, kết quả hiện để duyệt, người học tick rồi lưu. Sau khi có signature, chạy lại chống trùng.

**Bước 8a (chế độ copy/paste):** nút "Hoàn thiện với Claude (N)" ở Vocabulary Bank (cả trong thanh chọn nhiều ô), Grammar Notebook, thẻ trên Dashboard (chỉ khi có mục chờ) và trong toast sau khi ghi nhanh. Mỗi lần tối đa 20 mục, cũ nhất trước; từ và lỗi là hai tác vụ riêng. Luồng: Sao chép prompt (gọi clipboard ngay trong click; không chép được thì hiện ô văn bản đã chọn sẵn) → Mở Claude (`claude.ai/new`) → dán JSON (có nút Dán) → bảng duyệt từng mục (sửa được, có checkbox) → "Lưu đã chọn (N)".
- Chỉ gửi cho Claude những gì người học gõ: từ, câu ngữ cảnh họ ghi (câu mới nhất), câu sai, danh sách signature hiện có. Không gửi Cam/Test hay tiến độ Leitner.
- JSON sai (không đọc được, sai `task`, id không khớp hoặc lặp, thiếu trường, `type` ngoài 10 nhóm, signature không bắt đầu bằng `type:`) thì báo bằng tiếng Việt và **không lưu gì**. Mục Claude bỏ sót vẫn chờ hoàn thiện.
- `noteVi` (tuỳ chọn): Claude ghi chú khi từ có vẻ gõ sai chính tả và đề xuất từ đúng ở `lemma`; bảng duyệt hiện ghi chú nổi bật, lemma sửa được, và thẻ lấy từ đúng làm `word`.
- `example` và `wordFamily` của Claude lưu ở trường riêng của thẻ từ (`exampleEn`, `wordFamily[]`), chỉ để đọc; không bao giờ vào `contexts[]` nên không xuất hiện trong bài cloze của khởi động (câu ví dụ phải là câu người học đã ghi).
- Collocations và họ từ của Claude được thêm vào những gì thẻ đang có, không thay thế.
- Chống trùng sau khi hoàn thiện: nếu `lemma + pos` mới trùng một thẻ khác, thẻ vừa hoàn thiện gộp vào thẻ có sẵn (gộp `contexts`, `collocations`; chuyển `occurrences` và liên kết notebook), thẻ có sẵn giữ nguyên box, `nextReview` và `lapses`. Nếu `signature` trùng một lỗi có sẵn thì gộp vào lỗi đó và cộng `occurrences`. Khoá trùng một thẻ đã xoá thì dùng lại danh tính của thẻ đã xoá.

### 6.7 Nhóm lỗi (mười nhóm chung, ba nhóm riêng của PTE)
Tenses · Articles · Prepositions · Subject-Verb Agreement · Passive Voice · Word Forms · Sentence Structure · Collocations · Plurals & Countability · Punctuation & Spelling.

Phần PTE có thêm ba nhóm (Bước P2b, mục 11.10): `listening-mishear` "Nghe nhầm từ", `pronunciation-fluency` "Phát âm / Trôi chảy", `blank-collocation` "Collocation điền chỗ trống". `ERROR_TYPES` có 13 mục (ba mục sau mang `exam: "pte"`); `errorTypesFor(exam)` cho danh sách để chọn, lọc và gửi Claude (IELTS 10, PTE 13); tên và kiểm tra JSON dùng cả 13, nên lỗi đã có nhóm PTE vẫn hiện đúng tên ở phần IELTS (chỉ không có trong chọn nhóm và bộ lọc).

### 6.8 Số liệu
Mọi con số trên Dashboard và thẻ tóm tắt tính lại từ bảng khi mở màn, không lưu riêng. Không hiển thị số liệu không tính được từ dữ liệu.

### 6.9 Bản quyền
App không lưu toàn văn đề, audio, đáp án hay bài đọc. Chỉ lưu: metadata {book, test, skill, part}, câu ngữ cảnh ngắn người học tự ghi, đề Writing/Speaking người học tự gõ (chỉ trên máy và Drive riêng), link do người học dán.

### 6.10 File PDF / audio Cam 10–19 của người học
- **Giai đoạn 1 (mặc định):** bảng `tests` lưu link do người học dán: `pdfUrl`, `audioUrls[]` (thường là link file trong Google Drive riêng, chế độ riêng tư). Panel chi tiết test có nút **Mở đề PDF** và **Mở audio Part 1–4** (mở tab mới / app Drive). Có màn "Cài link nhanh" để dán link cho nhiều test.
- **Giai đoạn 2 (Bước 6b, đã duyệt):** màn Luyện đề trong app (mục 5.9): chọn file PDF/audio từ máy bằng `<input type=file>` hoặc dùng khung xem Drive từ link đã lưu, xem PDF bằng trình xem của trình duyệt, phát audio có tua ±5s, đồng hồ, phiếu 40 ô, tự chấm Đúng/Sai. File chỉ đọc trong phiên, không lưu vào IndexedDB, không đồng bộ. Service worker không cache `blob:` và `drive.google.com`.
- Tuyệt đối không commit PDF/MP3 vào repo hay đưa lên host.

## 7. Dữ liệu

### 7.1 IndexedDB `elh`, `schemaVersion: 4`
Mọi bản ghi: `id` (UUID), `createdAt`, `updatedAt`, `deleted` (tombstone cho sync).

| Store | Trường chính | Index / khoá duy nhất |
|---|---|---|
| `vocab` | word, lemma, pos, ipa, meaningVi, definitionEn, topic, collocations[], synonyms[], contexts[] {sentence, source, date}, box (1–5), nextReview, lapses, lastReviewedAt, enriched | **unique** lemma+pos; idx nextReview, box, topic |
| `errors` | signature, type (10 nhóm), original, corrected, explanationVi, correctExample, occurrences, firstSeen, lastSeen, status (new/practicing/fixed/recurring), warmupStreak, enriched | **unique** signature; idx type, status, occurrences |
| `occurrences` | itemType (vocab/error), itemId, source {book,test,skill,part}, submissionId?, sessionId?, sentence, date | idx itemId, submissionId |
| `attempts` | book (10–19), test (1–4), skill (L/R/W/S), date, rawScore?, band, durationMin, note, submissionId? | idx [book,test], skill |
| `tests` | key "15-3", book, test, pdfUrl, audioUrls[], pinned, note | key |
| `submissions` | kind (writing/speaking), source {book,test,task/part}, taskType, prompt, text, wordCount, durationSec, status (draft/analyzed), result (JSON Claude), bands {overall,c1..c4}, aiMode | idx kind, createdAt |
| `sessions` | date, warmup {vocabTotal, vocabCorrect, errorsTotal, errorsCorrect, wrongVocabIds[]}, attemptIds[] | idx date |
| `exercises` | errorIds[], items[] {id, errorId, kind (fill/correct/choose/rewrite), question, options? (choose), answer, acceptedAnswers[], explanationVi, userAnswer, correct (true/false/null), selfGraded}, score (số câu đúng), doneAt (null cho tới khi làm xong), aiMode | idx errorIds (multiEntry) |
| `notebooks` | group (6 nhóm), name, notebookUrl, sourceCount, purpose | **unique** group |
| `notes` | text, example, citation, origin (notebooklm/manual), links[] {type, id} | idx links (multiEntry) |<br>**Câu hay** (cùng store, `kind: "sentence"`, `links: []`): text (câu), usage (task1/task2/speaking/general), func (9 chức năng hoặc ""), topic, myNote, source {book,test,skill,part}\|null, favorite, enriched, meaningVi, frame, phrases[] {phrase, meaningVi, added?, vocabId?}, exampleEn, exampleTopic, lastReviewedAt, lastResult (usable/again), reviewCount. Không index thêm: lọc trong bộ nhớ.
| `settings` | key (tên cài đặt, ví dụ `"schedule"`), rồi các trường của cài đặt đó. Lịch học: examDate ("YYYY-MM-DD" hoặc ""), days[] (thứ ISO 1=T2…7=CN), minutes (30–600), mode (`skill`/`test`), order (`new`/`old`). Lịch PTE (key `schedule-pte`, Bước P2): target (10–90, mặc định 65), examDate, days[], minutes (30–600, mặc định 60) | key |
| `pte_logs` | task (mã 11.3), date, items (số câu đã làm), scoreRaw?, scoreMax?, scorePct?, durationMin?, ref, note, submissionId? (Bước P2; mục 11.5) | idx task, date |
| `pte_mocks` | date, overall, L, R, S, W (số nguyên 10–90), ref, note (Bước P2; mục 11.5) | idx date |

So với bản thiết kế: bỏ `materials` (Learning Materials đã gộp vào Cambridge Practice, nguồn đã có trong `source`); thêm `attempts`, `tests`, `sessions`; `vocab.examples` đổi thành `contexts[]` có nguồn.

`errors` bổ sung (Bước 8c): `warmupPriority` (số nguyên, tuỳ chọn). Khi gộp lỗi, `errorIds` và `items[].errorId` của `exercises` được trỏ lại thẻ giữ lại.

`submissions` bổ sung: `doneAt` (bài Writing đã bấm Xong; `status` vẫn `draft` cho tới khi Claude chấm), `source.task` (1 hoặc 2). `attempts.submissionId` trỏ tới bài Writing đã viết trong màn Luyện đề.

**Chỉ trên máy (ngoài bảng trên):** store `recordings` của IndexedDB (ghi âm Speaking: `id`, `submissionId`, `part`, `createdAt`, `durationSec`, `mimeType`, `size`, `audio` dạng ArrayBuffer; index `submissionId`, `createdAt`). Định nghĩa ở `js/services/local-schema.js`, KHÔNG thuộc `STORE_DEFS` nên không bao giờ vào backup JSON, `elh-data.json`, `exportRaw` hay `replaceAllRaw`. Phiên bản IndexedDB là 5 (`DB_VERSION`; 4 thêm store `settings`, 5 thêm `pte_logs` và `pte_mocks`: máy ở version 2, 3 hoặc 4 chỉ được tạo thêm các store còn thiếu, không đụng store có dữ liệu); `schemaVersion` của backup là 3. File backup / Drive schema 1 và 2 vẫn đọc được (store thiếu coi như rỗng); app cũ gặp file schema 3 báo "mới hơn app này" kèm cách cập nhật (tải lại trang 2–3 lần; nếu đã cài ra màn hình chính thì đóng hẳn app rồi mở lại).

LocalStorage: nháp Luyện đề `elh.run.<book>-<test>-<skill>` (Writing thêm `-<task>`) và tên file đã chọn `elh.runFiles.<book>-<test>` (chỉ tên, không có file), theme, `elh.autoTranscribe` ("1"/"0"), `elh.speechLang` (en-GB/en-US), aiMode (manual/api), proxyUrl, accessCode (Phase 2b), lastBackupAt, bookOrder.

### 7.2 Backup / Drive
File `elh-data.json` (Drive appDataFolder) và `elh-backup-YYYY-MM-DD.json` cùng định dạng:
```json
{ "app": "english-learning-hub", "schemaVersion": 4, "exportedAt": "...",
  "data": { "vocab": [], "errors": [], "occurrences": [], "attempts": [], "tests": [],
            "submissions": [], "sessions": [], "exercises": [], "notebooks": [], "notes": [], "settings": [],
            "pte_logs": [], "pte_mocks": [] } }
```
- Gộp: theo `id`, bản `updatedAt` mới hơn thắng; trùng khoá duy nhất (lemma+pos, signature) → gộp, cộng `occurrences`, nối `contexts`.
- Xoá = `deleted: true`; dọn tombstone cũ hơn 90 ngày.
- Đồng bộ (Bước 7, `js/services/sync-drive.js`): mỗi vòng là kéo bản Drive → `validateBackup` → `mergeData` → ghi vào IndexedDB (một transaction, và chỉ khi dữ liệu máy không đổi từ lúc đọc, nếu đổi thì làm lại) → đẩy lên Drive nếu bản gộp khác bản Drive. Không bao giờ ghi đè mù; tệp Drive hỏng hoặc có schemaVersion mới hơn thì dừng, không ghi gì. Lỗi mạng hoặc 401 không đụng dữ liệu trên máy.
- Lịch: kéo khi mở app và khi tab được focus lại (tối đa 1 lần mỗi 30 giây); đẩy sau 5 giây không có thay đổi (`elh:data-changed`, ngoài ra kiểm tra bản ghi mới hơn lần đồng bộ cuối khi đổi trang hoặc rời tab). Hai tab: `navigator.locks` để một vòng chạy một lúc. **Vòng kéo 60 giây:** chỉ khi đã kết nối, tab đang hiển thị (`visibilityState === "visible"`), online và không ở trạng thái "Cần đăng nhập lại"; dừng hẳn khi một điều kiện hết đúng. Mỗi vòng chỉ lấy `modifiedTime` của `elh-data.json`; chỉ tải và gộp khi nó khác lần trước (hoặc khi lần thử trước lỗi, để nhận ra Drive đã trở lại). Dùng chung khoá `navigator.locks` với vòng đồng bộ. `modifiedTime` mới nhất lấy từ chính phản hồi của lần đẩy, nên bản đẩy của mình không bị coi là thay đổi từ máy khác.
- Lần đầu trên mỗi máy: tải xuống một backup JSON của dữ liệu hiện có, rồi GỘP (không thay thế) với Drive.
- Đăng nhập: Google Identity Services, token model, chỉ scope `drive.appdata`, Client ID ở `js/config.js` (công khai, không có client secret). Access token chỉ nằm trong bộ nhớ. LocalStorage chỉ giữ cờ `elh.sync.connected`, `elh.sync.firstBackup`, `elh.sync.lastSyncAt`. Mở app có cờ thì nạp sẵn script GIS và xin token im lặng; không được thì "Cần đăng nhập lại" kèm nút (Safari iOS chỉ cho popup khi người dùng bấm, nên `requestAccessToken` được gọi thẳng trong sự kiện click). Chưa từng kết nối thì không nạp script, không bật popup.
- Trạng thái ở chân sidebar (điện thoại: thẻ ở Dashboard): Đã đồng bộ · x phút trước / Đang đồng bộ / Offline / Cần đăng nhập lại (chưa kết nối: Chưa kết nối Drive). Bấm vào dòng đó mở hộp thoại Kết nối Google Drive / Đồng bộ ngay / Ngắt kết nối (ngắt chỉ xoá cờ và thu hồi token, không xoá dữ liệu trên máy lẫn trên Drive).
- Service worker không cache `accounts.google.com`, `*.googleapis.com`, `*.gstatic.com`.
- Import tự tạo backup hiện tại trước; có 2 chế độ Thay thế / Gộp.
- File không bao giờ chứa API key hay access code, và không bao giờ chứa ghi âm (store `recordings` nằm ngoài dữ liệu đồng bộ, mục 7.1).

### 7.3 Hợp đồng JSON với Claude
Tác vụ: `writing_task1`, `writing_task2`, `speaking`, `pte_writing`, `pte_speaking` (11.7), `vocab_enrich`, `error_enrich`, `sentence_enrich`, `exercise_generate`, `exercise_grade`. Schema đặt trong `js/ai/schema.js` và dùng chung cho chế độ copy/paste lẫn API.

Ví dụ `writing_task2`:
```json
{
  "schemaVersion": 1, "task": "writing_task2",
  "bands": { "overall": 6.0, "TR": 6.0, "CC": 6.5, "LR": 6.0, "GRA": 5.5 },
  "criteriaFeedbackVi": { "TR": "...", "CC": "...", "LR": "...", "GRA": "..." },
  "errors": [
    { "original": "the technology has changed", "corrected": "technology has changed",
      "start": 112, "end": 138, "type": "articles",
      "signature": "articles:zero-article-uncountable",
      "explanationVi": "...", "correctExample": "...", "severity": "high" }
  ],
  "minimalCorrectedText": "...",
  "band7Text": "...",
  "vocabularySuggestions": [
    { "word": "mitigate", "lemma": "mitigate", "pos": "verb", "ipa": "/ˈmɪtɪɡeɪt/",
      "meaningVi": "...", "collocations": ["mitigate the impact"], "example": "..." }
  ]
}
```
Tác vụ phân tích (Bước 8b): `bands` có `overall` và đúng 4 tiêu chí của tác vụ — `writing_task1`: TA, CC, LR, GRA; `writing_task2`: TR, CC, LR, GRA; `speaking`: FC, LR, GRA, P — mỗi band là số từ 0 đến 9, bước 0.5; `criteriaFeedbackVi` có đủ 4 khoá. `errors[]` như ví dụ trên (`start`/`end` tuỳ chọn và không được tin; `severity` high, medium hoặc low, mặc định medium; `signature` bắt đầu bằng `type:`). `minimalCorrectedText`, `band7Text` bắt buộc; `vocabularySuggestions[]` có thể rỗng. `writing_task1` thêm `dataAccuracyChecked` (boolean, bắt buộc). Kiểm tra ở `parseAnalysisResult` (`js/ai/schema.js`); JSON sai thì báo tiếng Việt và không lưu gì.

Tác vụ `exercise_generate` (Bước 8c), cùng khung `{ "schemaVersion": 1, "task": "exercise_generate", "items": [...] }`: mỗi câu `{ id, errorId, kind, question, options[] (chỉ choose, 3–4 lựa chọn khác nhau), answer, acceptedAnswers[], explanationVi }`; `errorId` phải là một lỗi đã gửi; đúng 3 câu cho mỗi lỗi (thừa thì giữ 3 câu đầu, ưu tiên đủ dạng); `fill` có chỗ trống `___` trong `question`; `choose` có `answer` nằm trong `options`; `correct` có `question` là một câu chứa lỗi và `answer` là cả câu đã sửa tối thiểu. Kiểm tra ở `parseExerciseResult` (`js/ai/schema.js`); JSON sai thì báo tiếng Việt và không lưu gì. Tác vụ `exercise_grade` là tuỳ chọn, chưa làm.

Tác vụ enrich (Bước 8a), cùng khung `{ "schemaVersion": 1, "task": ..., "items": [...] }`, mỗi mục giữ nguyên `id` đã gửi:
```json
// vocab_enrich
{ "id": "...", "lemma": "mitigate", "pos": "verb", "ipa": "/ˈmɪtɪɡeɪt/", "meaningVi": "giảm nhẹ",
  "collocations": ["mitigate the impact"], "example": "...", "wordFamily": ["mitigation (n)"], "noteVi": "(tuỳ chọn) ..." }
// error_enrich
{ "id": "...", "type": "articles", "signature": "articles:zero-article-uncountable", "corrected": "...",
  "explanationVi": "...", "correctExample": "..." }
```
`pos` thuộc noun, verb, adjective, adverb, phrase, other. `type` thuộc 10 nhóm (mục 6.7, dạng slug); `signature` bắt đầu bằng `type:`. Kiểm tra ở `js/ai/schema.js`, prompt ở `js/ai/prompts.js`, cửa duy nhất cho view là `js/ai/index.js`.

Tác vụ `sentence_enrich` (Câu hay), cùng khung `items`: gửi `{ id, sentence, usage, function?, topic? }` (không gửi nguồn hay tiến độ ôn); trả về
```json
{ "id": "...", "meaningVi": "...", "frame": "While X, it is undeniable that Y.",
  "phrases": [{ "phrase": "it is undeniable that", "meaningVi": "..." }], "example": "...", "exampleTopic": "work",
  "function": "concession" }
```
`meaningVi`, `frame`, `example` bắt buộc; `phrases` 0–2 mục (thừa thì giữ 2 đầu); `function` chỉ là gợi ý cho câu chưa có chức năng (giá trị lạ thì bỏ, không báo lỗi), người học duyệt trước khi lưu. Câu ví dụ do Claude tự viết, chủ đề khác câu gốc, hiện kèm nhãn "của Claude" (không dùng làm câu ngữ cảnh của từ).

Quy tắc cho prompt:
- `corrected` và `minimalCorrectedText` là **sửa tối thiểu**: chỉ sửa lỗi, giữ nguyên ý và từ của người học. Nâng cấp diễn đạt chỉ đặt trong `band7Text`.
- `signature` chọn từ danh sách signature đã có (website gửi kèm), chỉ tạo mới khi không khớp.
- Không bịa nguồn, không trích dẫn "bài mẫu Band 8.0" nếu không có thật.
- Giải thích bằng tiếng Việt, thuật ngữ tiếng Anh giữ nguyên.
- Highlight: website tìm lại vị trí theo `original` nếu `start/end` lệch.

## 8. Claude API (Phase 2b)
- Cloudflare Worker trong `worker/`, secret `ANTHROPIC_API_KEY`. CORS chỉ cho domain của site; header `X-Access-Code` khớp secret; giới hạn request/ngày; chỉ nhận các `task` trong danh sách; system prompt nằm ở Worker.
- Messages API, model `claude-opus-5-5`, structured outputs với schema 7.3, prompt caching cho phần hướng dẫn cố định, effort medium cho chấm bài và low cho enrich.
- Lỗi mạng / hết hạn mức → giữ bản nháp, đề nghị chuyển sang copy/paste cho bài đó.

## 9. Design tokens (nguồn chuẩn)
```css
:root {
  --navy-900: #0D233D;  --navy-700: #17365D;   /* sidebar, nút chính tối */
  --teal-500: #18A6A6;  --teal-400: #20C5C5;   /* hành động chính, band ≥ 7.0 */
  --bg: #F5F7FA;  --surface: #FFFFFF;  --border: #E2E8F0;
  --text: #051C36;  --text-muted: #43474E;
  --band-low: #F59E0B;   /* < 6.0 */
  --band-mid: #0D233D;   /* 6.0–6.5 */
  --band-high: #18A6A6;  /* ≥ 7.0 */
  --band-empty: #EEF1F5;
  --err-grammar: #BA1A1A;  --err-vocab: #F59E0B;  --err-structure: #7C3AED;  --fixed: #10B981;
  --radius-sm: 4px; --radius: 8px; --radius-md: 12px; --radius-lg: 16px;
  --font: "Plus Jakarta Sans", system-ui, -apple-system, "Segoe UI", sans-serif;
}
```
Cỡ chữ theo `design/stitch/academic_mastery/DESIGN.md` (headline-xl 36/28 mobile … label-sm 11). Dark mode: phase sau, nhưng mọi màu phải lấy từ biến.

Quy tắc chung: số, nút, tag dùng `white-space: nowrap`; tiêu đề thẻ cắt bằng `text-overflow: ellipsis` kèm `title`; không animation ngoài chuyển trạng thái ≤200ms; tương phản AA.

## 10. Lộ trình và tiêu chí xong

| Bước | Nội dung | Xong khi |
|---|---|---|
| 1 | App shell, router, tokens, layout 3 kích thước, PWA | Mở link trên Windows, iPad, iPhone đều đúng bố cục |
| 2 | `db.js`, `repo.js`, backup JSON | Export → xoá → import khôi phục đủ |
| 3 | Cambridge Practice: ma trận, panel, nhập điểm, `bands.js`, `next-test.js`, link PDF/audio | Nhập 31/40 Reading ra 7.0; ô Tiếp theo đúng |
| 4 | Ghi nhanh + Vocabulary Bank + Grammar Notebook (chưa AI) | Ghi 10 từ/lỗi trong một buổi, lọc theo Cam/Test |
| 5 | Khởi động 15' + `leitner.js` | Một buổi khởi động đủ 4 dạng bài, hộp cập nhật đúng |
| 6 | Dashboard | Số liệu khớp với dữ liệu thật |
| 6b | Luyện đề trong app (mục 5.9) | Laptop: chọn PDF + 4 audio, làm Listening, nộp, chấm → ô L trên ma trận đúng band; tải lại giữa chừng không mất đáp án; 390px dùng được bằng tab Đề/Phiếu |
| 7 | Đồng bộ Google Drive | Sửa trên iPhone, mở Windows thấy trong ≤ 1 phút |
| 8a | AI copy/paste (2a): "Hoàn thiện với Claude" cho từ và lỗi ghi nhanh (mục 6.6, tác vụ `vocab_enrich`, `error_enrich`) | Ghi 3 từ chỉ có chữ + 1 lỗi → sao chép prompt → dán JSON mẫu → duyệt, sửa, tick → lưu: thẻ có IPA, nghĩa, collocation, lỗi có nhóm + signature; trùng thì gộp, giữ box Leitner của thẻ cũ; JSON sai thì báo và không lưu gì |
| 8b | AI copy/paste (2a): Writing & Speaking (mục 5.6): `writing_task1`, `writing_task2`, `speaking`; band tổng app tự tính lại từ 4 tiêu chí; khay lỗi / từ lưu và chống trùng như 8a | Viết một bài Task 2, sao chép prompt sang claude.ai, dán JSON về, xem 3 tab, lưu lỗi và từ → thấy trong Grammar Notebook, Vocabulary Bank và ô W trên ma trận; JSON sai thì báo và không lưu gì |
| 8c | AI copy/paste (2a): tạo bài tập từ lỗi (`exercise_generate`; `exercise_grade` tuỳ chọn, chưa làm) | Chọn 2 lỗi thật → sao chép prompt sang claude.ai → dán JSON → làm hết bài (có đúng, sai, tự chấm) → thấy kết quả và trạng thái lỗi cập nhật (số lần luyện, đề xuất khắc phục, ưu tiên khởi động) |
| 8d | Lịch học trên Dashboard (mục 5.1; store `settings`, DB 4, schema 3) | Đặt ngày thi + T2–T6 → thấy việc hôm nay, dải 7 ngày, cảnh báo nếu thiếu buổi; làm xong một bài thì hôm nay có ✓; đổi lịch trên máy này thì máy kia nhận qua Drive |
| 8g | Câu hay (mục 5.4, 5.5, 5.7, 7.3): tab ghi nhanh thứ 3, tab `#/vocab/sentences` trong Vocabulary Bank, `sentence_enrich`, bước 3 của khởi động; dùng store `notes` (`kind: "sentence"`), không đổi schema 3 / DB 4 | Ghi 3 câu bằng bàn phím (1 trùng thì chỉ báo), hoàn thiện bằng JSON mẫu, lọc và ★, thêm cụm từ vào kho; khởi động có bước 3 khi có câu hoàn thiện, không có thì vẫn 15'; sao lưu → khôi phục còn nguyên; 1280px và 390px |
| 9 | AI qua proxy (2b) | Không có key trong mã nguồn; chấm Task 2 < 60s |
| P1a | Màn chọn phần IELTS/PTE khi vào app + nút đổi phần (11.2, `exam.js`, route `#/start`), `pte-taxonomy.js` (11.3), nhãn `exams` + `examsOf` + hợp nhãn khi gộp (11.4), nguồn PTE trong Ghi nhanh và `sourceLabel`/`sourceExam`, usage PTE của Câu hay. Mục nav PTE mở trang tạm "PTE Practice (sắp có)". Không đổi DB/schema | Mở app → thấy 2 nút IELTS/PTE, chọn PTE vào Dashboard; tải lại trang không hỏi lại, tab mới thì hỏi; ở phần PTE ghi 2 từ, 1 lỗi, 1 câu hay bằng bàn phím → bản ghi có `exams: ["pte"]` và nguồn "PTE · DI"; ghi lại một từ đã có ở IELTS → một thẻ, `exams` có cả hai; sao lưu → khôi phục còn nguyên; test node cho `examsOf`, hợp nhãn, `sourceLabel`, `sourceExam` |
| P1b | Tách hiển thị theo phần (11.2, 11.4): Vocab, Lỗi, Câu hay (kèm "Hiện cả mục của phần kia", "Thêm vào phần này"), Khởi động 15', bài tập từ lỗi, Hoàn thiện với Claude, số liệu Dashboard; `sessions.exam` | Ở PTE chỉ thấy 4 mục vừa ghi (cộng từ dùng chung); khởi động ở PTE chỉ hỏi mục PTE; đổi về IELTS mọi thứ như trước; Dashboard IELTS số liệu không đổi so với trước P1; 1280px và 390px; test node cho `filterByExam` và chọn mục khởi động |
| P2 | PTE Practice (11.5), Dashboard PTE (11.6) gồm lịch học PTE (`schedule-pte`, `pte-schedule.js`), store `pte_logs` + `pte_mocks`, DB 5, schema 4, `pte-stats.js` | Ghi 3 buổi luyện (2 dạng) + 1 mock → thẻ và Dashboard đúng số; cài lịch PTE (ngày thi + T2–T6) → thấy việc hôm nay, dải 7 ngày; lịch IELTS vẫn nguyên khi đổi công tắc; máy kia nhận qua Drive trong ≤ 1 phút; file backup cũ (schema 3) khôi phục được |
| P2b | Học cùng APEUni, phần ghi và ôn (11.10): Ghi nhanh "APEUni #" + ghi liền, 3 nhóm lỗi PTE, kỹ năng và ưu tiên của từng dạng, mục tiêu từng kỹ năng, "Luyện tiếp" theo kỹ năng yếu, "Template & câu hay". Không đổi DB/schema | Ở phần PTE ghi liền 3 lỗi WFD bằng Ctrl+Enter, nguồn "PTE · WFD · APEUni #…"; lỗi chọn được nhóm "Nghe nhầm từ", ở phần IELTS không thấy nhóm này; nhập mock có Listening thấp nhất → hero gợi ý một dạng góp cho Listening; chip L/R/S/W đúng bảng; 1280px và 390px |
| P3 | Bài viết PTE với Claude (11.10): tab PTE ở Writing & Speaking AI, `pte_writing`, `pte_speaking`, kho bài viết (xong). "Nghe – chép" chuyển sang P3b | Dán 1 bài WE thật từ APEUni → sao chép prompt sang claude.ai → dán JSON → xem 3 tab, lưu lỗi, từ, template → thấy trong sổ phần PTE; viết lại cùng đề thì xem cạnh nhau; JSON sai thì báo và không lưu gì |

Mỗi bước: chạy thử trên Chrome desktop + Safari iOS, rồi mới sang bước sau.

## 11. PTE Academic trong cùng app

Ngày: 08/12/2026 (sửa: hai phần riêng biệt + màn chọn phần) · Trạng thái: **đã duyệt**. Khi mục này khác các mục cũ, mục này thắng cho phần PTE; phần IELTS giữ nguyên.

### 11.1 Mục tiêu và nguyên tắc

App có **hai phần riêng biệt, IELTS và PTE**, trong cùng một link, một IndexedDB, một file Drive (An chọn 08/12).

- **Mỗi phần chỉ thấy dữ liệu của mình:** khi đang ở phần PTE, Vocabulary Bank, Grammar Notebook, Câu hay, Khởi động 15', Bài tập từ lỗi, Hoàn thiện với Claude, Dashboard và lịch học chỉ hiện mục của PTE; phần IELTS cũng vậy. Mọi chức năng (Ghi nhanh, Vocabulary Bank, Cài đặt lịch…) giữ nguyên cách dùng ở cả hai phần.
- **Một kho, gắn nhãn phần:** dữ liệu vẫn nằm chung các store hiện có; mỗi từ, lỗi, câu hay có nhãn `exams` (11.4). Nhờ vậy vẫn sao lưu và đồng bộ một file, và một từ gặp ở cả hai kỳ thi chỉ có **một thẻ** (một hộp Leitner), hiện ở cả hai phần.
- **Tách hẳn:** màn luyện đề (Cambridge Practice cho IELTS, **PTE Practice** cho PTE), Dashboard, lịch học, prompt chấm Writing/Speaking.
- **Không chứa đề PTE.** Giống IELTS: app không lưu đề, audio, hình, đáp án của Pearson hay của trang luyện đề nào. Người học tự gõ/dán đề bài ngắn (chỉ lưu trên máy như 5.6) và tự nhập điểm mà nền tảng luyện đề trả về.
- **Không chấm thay Pearson.** Điểm Claude đưa ra cho PTE luôn ghi "ước lượng"; phát âm và độ trôi chảy (Pronunciation, Oral Fluency) không chấm được từ văn bản, chỉ nhận xét khi có transcript và luôn ghi chú điều đó.
- Giữ nguyên mọi luật trong `.agent/rules/elh-project.md` (không gamification, không số liệu bịa, sửa tối thiểu, nhãn "Claude", token màu…).

### 11.2 Nút chọn phần

- **Màn chọn phần khi vào app** (An yêu cầu 08/12): mỗi lần mở app (tab mới, mở từ màn hình chính, tải lại trang khi chưa chọn trong phiên này) hiện màn toàn trang "Hôm nay bạn luyện gì?" với **2 nút lớn: IELTS và PTE** (thẻ to, vùng bấm lớn, có dòng phụ ngắn: "Cambridge 10–19" / "PTE Academic"; phần chọn lần trước có viền nhấn, phím 1/2 chọn nhanh). Ẩn sidebar, tab đáy và FAB trên màn này. Chọn xong vào Dashboard của phần đó; nếu link mở app trỏ tới một route cụ thể (ví dụ `#/vocab?due=1`) thì vào route đó.
- Đã chọn trong phiên thì không hỏi lại: cờ `elh.examChosen` ở **sessionStorage**. Route `#/start` mở lại màn này.
- Đổi phần giữa chừng: nút **"Phần: IELTS ⇄"** (hoặc "Phần: PTE ⇄") ở đầu sidebar (desktop, iPad: dưới logo) và ở header trên iPhone, bấm là mở `#/start`. Chữ "PTE" hoặc "IELTS" cạnh tiêu đề mỗi màn để luôn biết đang ở phần nào.
- Lưu **trên từng máy** ở localStorage `elh.exam` (`"ielts"` mặc định, hoặc `"pte"`). Không đồng bộ, không vào backup.
- Chọn hoặc đổi phần phát sự kiện `elh:exam-changed` trên `document`; mọi view đang mở nghe sự kiện này và nạp lại (như `elh:data-changed`). Hàm `getExam()` / `setExam()` ở `js/services/exam.js`.
- Ảnh hưởng của công tắc:
  | Chỗ (sau khi chọn) | Phần IELTS | Phần PTE |
  |---|---|---|
  | Mục nav thứ 2 | Cambridge Practice `#/practice` | PTE Practice `#/pte` |
  | Writing & Speaking AI | như hiện nay | tab PTE (P3) |
  | Dashboard, lịch học | như hiện nay | Dashboard PTE, lịch PTE (11.6) |
  | Ghi nhanh | nguồn Cam/Test/Kỹ năng/Phần, gắn `exams: ["ielts"]` | nguồn dạng câu PTE, gắn `exams: ["pte"]` |
  | Vocabulary Bank, Grammar Notebook, Câu hay | chỉ mục có `"ielts"` | chỉ mục có `"pte"` |
  | Khởi động 15', bài tập từ lỗi, Hoàn thiện với Claude | chỉ lấy mục của phần IELTS | chỉ lấy mục của phần PTE |
- **Xem tất cả:** Vocabulary Bank, Grammar Notebook và Câu hay có công tắc nhỏ "Hiện cả mục của phần kia" (mặc định tắt, không nhớ khi đổi trang), để tra một từ đã lưu ở phần kia. Mục của phần kia có nhãn "IELTS"/"PTE" và nút **Thêm vào phần này** (thêm phần hiện tại vào `exams`).
- Mở một route của phần kia bằng link (ví dụ `#/practice` khi đang ở PTE) thì tự chuyển sang phần đó và báo toast "Đã chuyển sang phần IELTS".
- Tên hiển thị app: **giữ "IELTS 7.0"** cho tới khi An quyết định khác (câu hỏi mở 11.9). Không đổi định danh kỹ thuật (`elh`, `elh-data.json`).

### 11.3 Danh mục 22 dạng câu PTE (`js/services/pte-taxonomy.js`, dữ liệu thuần)

Mã ngắn là giá trị lưu trong dữ liệu. Thời gian theo bản đề 2025–2026 (nguồn tham khảo cuối mục; An đối chiếu lại với PTE Academic Test Taker Handbook của Pearson trước khi code P3). Mỗi mục trong file còn có `skills` (kỹ năng L/R/S/W mà dạng đó góp) và `priority` (`high`/`normal`), xem 11.10.

| Phần | Mã | Tên | Chuẩn bị | Trả lời | Chấm (tóm tắt) | Luyện trong app (P3) |
|---|---|---|---|---|---|---|
| Speaking & Writing | RA | Read Aloud | 30–40s | theo độ dài đoạn | Content, Pronunciation, Oral Fluency | ✓ thu âm |
| | RS | Repeat Sentence | 0 | 15s | như trên | ✓ thu âm (tự nghe câu ở nền tảng khác) |
| | DI | Describe Image | 25s | 40s | như trên | ✓ thu âm |
| | RL | Retell Lecture | 10s | 40s | như trên | ✓ thu âm |
| | ASQ | Answer Short Question | 0 | 10s | đúng/sai | chỉ ghi điểm |
| | SGD | Summarize Group Discussion | 10s | 2 phút | Content, Pronunciation, Oral Fluency | ✓ thu âm |
| | RTS | Respond to a Situation | 10s | 40s | như trên | ✓ thu âm |
| | SWT | Summarize Written Text | — | 10 phút, 1 câu 5–75 từ | Content, Form, Grammar, Vocabulary | ✓ viết |
| | WE | Write Essay | — | 20 phút, 200–300 từ | Content, Form, Development/Structure/Coherence, Grammar, General Linguistic Range, Vocabulary Range, Spelling | ✓ viết |
| Reading | RFIB | Reading & Writing Fill in the Blanks (dropdown) | | | mỗi chỗ trống 1 điểm | chỉ ghi điểm |
| | RMCM | Multiple Choice, Multiple Answers | | | +1 đúng, −1 sai, tối thiểu 0 | chỉ ghi điểm |
| | ROP | Reorder Paragraphs | | | mỗi cặp liền kề đúng 1 điểm | chỉ ghi điểm |
| | RFIBD | Reading Fill in the Blanks (kéo thả) | | | mỗi chỗ trống 1 điểm | chỉ ghi điểm |
| | RMCS | Multiple Choice, Single Answer | | | 1/0 | chỉ ghi điểm |
| Listening | SST | Summarize Spoken Text | — | 10 phút, 50–70 từ | Content, Form, Grammar, Vocabulary, Spelling | ✓ viết |
| | LMCM | Multiple Choice, Multiple Answers | | | +1/−1 | chỉ ghi điểm |
| | LFIB | Fill in the Blanks | | | mỗi từ 1 điểm | chỉ ghi điểm |
| | HCS | Highlight Correct Summary | | | 1/0 | chỉ ghi điểm |
| | LMCS | Multiple Choice, Single Answer | | | 1/0 | chỉ ghi điểm |
| | SMW | Select Missing Word | | | 1/0 | chỉ ghi điểm |
| | HIW | Highlight Incorrect Words | | | +1/−1 | chỉ ghi điểm |
| | WFD | Write from Dictation | | 3–5s/câu nghe | mỗi từ 1 điểm | chỉ ghi điểm |

Mỗi mục trong file: `{ code, part: "SW"|"R"|"L", name, nameVi?, prepSec, respondSec, wordMin?, wordMax?, drill: "speak"|"write"|null }`. Hàm `pteTaskLabel(code)`.

### 11.4 Nhãn phần và nguồn PTE

**Nhãn phần `exams`** trên `vocab`, `errors` và câu hay (`notes` có `kind: "sentence"`): mảng con của `["ielts", "pte"]`, không rỗng. Bản ghi cũ **không có `exams` được hiểu là `["ielts"]`** (hàm `examsOf(record)`), nên không cần chuyển đổi dữ liệu và **không tăng schema ở P1**.
- Tạo mới (Ghi nhanh, khay lưu của Writing & Speaking AI, Câu hay): `exams = [phần đang chọn]`.
- Trùng khoá (lemma+pos, signature, câu trùng) khi lưu hoặc khi gộp backup/Drive (`merge.js`, `vocab-merge.js`, `dedupe.js`): **hợp** hai mảng `exams`; box Leitner, số lần, contexts gộp như hiện nay.
- "Thêm vào phần này": thêm phần hiện tại vào `exams`. Không có thao tác xoá khỏi một phần ở P1 (muốn bỏ thì xoá mục như cũ).
- Lọc (Vocab, Lỗi, Câu hay, chọn mục cho Khởi động, bài tập, Hoàn thiện với Claude, số liệu Dashboard): `examsOf(r).includes(phần đang chọn)`, lọc trong bộ nhớ. Hàm thuần `filterByExam(records, exam)` có test.
- `attempts`, `tests`, `submissions` IELTS không cần nhãn (đã là IELTS); `sessions` (khởi động) thêm `exam` để Dashboard mỗi phần đếm đúng buổi của mình (bản ghi cũ = ielts).

**Nguồn PTE:** nguồn hiện nay `{ book, test, skill, part }`; nguồn PTE **`{ exam: "pte", task: "DI", ref: "" }`** (`ref` tuỳ chọn, chữ tự do ≤ 40 ký tự, ví dụ "APEUni #1234" hoặc "Mock 3"). Dùng trong `contexts[].source`, `occurrences.source`, `notes.source`.
- `sourceLabel` (taxonomy.js) thêm nhánh PTE: dài "PTE · Describe Image · APEUni #1234", ngắn "PTE · DI". `sourceExam(source)` trả `"pte"` hoặc `"ielts"` (có `book` → ielts; không nguồn → null).
- **Ghi nhanh** ở phần PTE: khối nguồn là select "Dạng câu" (22 dạng, nhóm theo 3 phần) + ô "Mã đề/ghi chú nguồn". Quy tắc tự điền 3 giờ của `pickDefaultSource` giữ nguyên, chỉ xét lần lưu cùng phần.
- **Câu hay** ở phần PTE: `usage` dùng 4 giá trị PTE thay cho Task 1/Task 2/Speaking: `pte-di` (Describe Image), `pte-rl` (Retell Lecture / SGD / RTS), `pte-we` (Write Essay), `pte-sum` (SWT / SST), cộng "Chung". `usageFromSource` gợi ý theo dạng câu. Chức năng (9 loại) giữ nguyên.
- Bộ lọc Cam/Test ở Vocab / Lỗi / Câu hay chỉ hiện ở phần IELTS; phần PTE thay bằng lọc "Dạng câu".

### 11.5 Màn PTE Practice (`#/pte`, P2)

Không có ma trận sách/test. Ba khối:

1. **Lưới dạng câu** nhóm theo 3 phần. Mỗi thẻ: tên + mã, số lần luyện (đếm `pte_logs`), lần gần nhất (ngày, điểm), nút **Ghi buổi luyện** và (với dạng `drill` ≠ null, sau P3) nút **Luyện trong app**. Lọc: Tất cả / Chưa luyện / **Điểm thấp (dưới 60%)** (hằng số `LOW_PCT = 60`: dạng có % trung bình của 5 lần gần nhất có điểm dưới 60, cần ít nhất 2 lần có điểm).
2. **Ghi buổi luyện** (modal, giống Nhập kết quả IELTS): dạng câu, ngày (không ở tương lai), số câu đã làm (số nguyên ≥ 1), điểm (tuỳ chọn, nhập theo nền tảng: điểm thô và tối đa — app tính `scorePct` = thô / tối đa × 100 làm tròn số nguyên — **hoặc** chỉ phần trăm; có cả hai cách thì thô / tối đa thắng), phút, nguồn/ghi chú (`ref` ≤ 40 ký tự), ghi chú. Ghi, sửa, xoá (mềm) đều phát `elh:data-changed`. Dưới lưới có danh sách "Buổi luyện gần đây" (10 dòng, có Sửa/Xoá) để sửa buổi ghi nhầm.
3. **Thi thử (mock)**: modal nhập Overall + Listening, Reading, Speaking, Writing (5 số nguyên 10–90; Overall nhập tay theo điểm nền tảng, không phải trung bình bốn kỹ năng), ngày (không ở tương lai), tên đề/nền tảng, ghi chú. Bảng các lần thi thử, mới nhất trước, có Sửa/Xoá mềm.

Nút "+ Ghi nhanh cho dạng này" trên mỗi thẻ mở Ghi nhanh với nguồn PTE đã điền. `#/pte?task=CODE` làm nổi thẻ dạng đó (nút Bắt đầu của lịch dùng đường này). Chưa có nút "Luyện trong app" cho tới P3.

#### Dữ liệu (P2: IndexedDB 5, `schemaVersion` backup 4)
| Store | Trường chính | Index |
|---|---|---|
| `pte_logs` | task (mã 11.3), date, items (số câu), scoreRaw?, scoreMax?, scorePct?, durationMin?, ref, note, submissionId? | idx task, date |
| `pte_mocks` | date, overall, L, R, S, W (10–90), ref, note | idx date |

- Thêm 2 store vào `STORE_DEFS` (vào backup và Drive). Nâng `DB_VERSION` 4 → 5 theo cách của Bước 8d (chỉ tạo store còn thiếu, không đụng store có dữ liệu); `SCHEMA_VERSION` 3 → 4; file schema 1–3 vẫn đọc được (store thiếu coi như rỗng); app cũ gặp schema 4 báo "mới hơn app này" như hiện nay.
- **Cài đặt PTE gộp vào lịch** (không có key `pte` riêng): `settings` key `schedule-pte` = `{ target, examDate, days[], minutes }` (xem 11.6). Mục tiêu `target` là số nguyên 10–90, mặc định 65, chỉnh ở ô "Mục tiêu" trong hộp "Cài đặt lịch PTE"; đồng bộ qua Drive như mọi `settings`.
- Hàm thuần `js/services/pte-stats.js`: quy đổi và kiểm tra điểm (`validateLog`, `validateMock`), số lần luyện mỗi dạng, điểm gần nhất, **dạng yếu nhất** (% trung bình thấp nhất trong 5 lần gần nhất *có điểm*, cần ít nhất 2 lần có điểm; hòa thì dạng đứng trước trong bảng 11.3), số dạng đã luyện, số buổi tuần này (số ngày từ thứ Hai tới hôm nay có `pte_logs`), mock gần nhất so với mục tiêu và xu hướng. Có test `node --test`.
- Bản ghi xoá là tombstone (`deleted: true`) như mọi store, nên xoá một buổi luyện hay một mock trên máy này cũng đến máy kia qua Drive.

### 11.6 Dashboard của phần PTE (P2)

- Hero: "Luyện tiếp: <dạng>" (dạng đứng đầu hàng đợi của lịch: chưa luyện bao giờ → dạng yếu nhất → luyện lâu nhất chưa quay lại) kèm lý do, nhãn "Đến hạn ôn: N từ · M lỗi" (chỉ mục của phần PTE), nút **Bắt đầu buổi luyện (khởi động 15 phút)** như IELTS.
- 4 thẻ số: **Mock gần nhất** (overall + L/R/S/W, thanh so với mục tiêu và "Mục tiêu N · còn thiếu M" hoặc "Đã đạt mục tiêu"), **Đã luyện** (số dạng đã luyện /22, số buổi tuần này), **Từ vựng đã lưu** và **Lỗi cần khắc phục** (chỉ mục của phần PTE, 11.4).
- Hoạt động gần đây: gộp `pte_logs`, `pte_mocks` và phiên khởi động PTE (`sessions.exam = "pte"`); bài PTE trong `submissions` thêm ở P3. Không có bài Cambridge (`attempts`) trong danh sách này.
- **Lịch học và nút Cài đặt lịch giữ nguyên ở cả hai chế độ** (An yêu cầu 08/12). Ở phần PTE:
  - Nút "Cài đặt lịch" mở cùng hộp thoại, lưu ở `settings` key **`schedule-pte`** (lịch IELTS key `schedule` không bị đụng): **mục tiêu điểm** (10–90, mặc định 65), ngày thi PTE, ngày học T2…CN, số phút mỗi buổi (tối thiểu 30, mặc định 60, đã gồm 15' khởi động). Không có "kiểu buổi" và "thứ tự Cam".
  - `buildPteSchedule` (hàm thuần, `js/services/pte-schedule.js`, có test): mỗi buổi = Khởi động 15' + các dạng câu chọn theo thứ tự: chưa luyện bao giờ → dạng yếu nhất (11.5) → luyện lâu nhất chưa quay lại; mỗi dạng 15', 20' cho WE; xếp liên tiếp cho tới khi hết `số phút − 15` (mỗi buổi có ít nhất một dạng; dạng dài hơn chỗ trống thì ghi "dài hơn buổi"); các ngày sau đi tiếp hàng đợi và quay vòng khi hết. Không lưu lịch từng ngày, tính lại từ cài đặt và `pte_logs` mỗi lần mở Dashboard. **Phần của hôm nay tính từ `pte_logs` trước hôm nay** nên đứng yên cả ngày (một dạng đã ghi hôm nay chỉ được đánh dấu ✓). Buổi bỏ lỡ không dồn. Ngày thi không phải ngày học; chỉ xếp tới ngày trước ngày thi.
  - Thẻ "Hôm nay" (nút **Bắt đầu** mở thẻ dạng câu trên `#/pte`, sau P3 mở thẳng màn luyện), dải 7 ngày (✓ khi có `pte_logs` hoặc mock đúng ngày đó), dòng "Đã luyện x/22 dạng · còn y buổi đến ngày thi (dd/mm/yyyy)" (không có ngày thi thì bỏ vế sau; y = số ngày học từ hôm nay tới ngày trước ngày thi, trừ hôm nay nếu đã xong). Mục "xong" của hôm nay = có `pte_logs` hôm nay đúng dạng đó.
- **Ghi nhanh và Vocabulary Bank giữ nguyên như hiện nay** ở cả hai chế độ; chỉ thêm nguồn PTE (11.4) và bộ lọc Kỳ thi.

### 11.7 Luyện Speaking/Writing PTE và chấm với Claude (P3)

Đã thay bằng 11.10 (P3 thu gọn): bỏ màn luyện `#/pte/drill`, đồng hồ, thu âm trong app. Giữ phần hợp đồng JSON `pte_writing` / `pte_speaking` vì P3 vẫn dùng.

#### Màn luyện (`#/pte/drill/:task`, toàn màn như 5.9)
- Ô đề bài: người học gõ/dán (RA: đoạn văn; DI: mô tả ngắn hình hoặc đính kèm ảnh khi dán prompt vào Claude; RL/SGD: ghi chú ý chính đã nghe; RTS: tình huống; SWT: đoạn văn; WE: đề). Chỉ lưu trên máy trong `submissions`.
- **Speaking (RA, RS, DI, RL, SGD, RTS):** đồng hồ theo 11.3: đếm ngược chuẩn bị (không thu, có "Bỏ qua chuẩn bị") → **tự bắt đầu thu** và đếm ngược thời gian trả lời → **tự dừng khi hết giờ** (khác IELTS Part 2: PTE cắt micro khi hết giờ). Dùng lại `recorder-ui.js`, `recorder.js`, store `recordings` (giới hạn 20 bản giữ nguyên) và chuyển giọng nói thành chữ.
- **Writing (SWT, WE, SST):** đếm từ; cảnh báo theo giới hạn (SWT: phải là **một câu** 5–75 từ, cảnh báo khi có hơn một dấu kết câu; WE 200–300; SST 50–70); đồng hồ 10/20/10 phút, hết giờ thì khoá ô viết (tăng giới hạn thì mở lại), như 5.9.
- Xong → `submissions` với `kind: "writing"|"speaking"`, `exam: "pte"`, `source: { exam: "pte", task, ref }`, `taskType: <mã>`; tạo một `pte_logs` (items 1) trỏ `submissionId`.

#### Hợp đồng JSON (thêm vào 7.3)
Hai tác vụ: `pte_writing` (SWT, WE, SST) và `pte_speaking` (DI, RL, SGD, RTS; RA và RS chưa có). **Claude không chấm điểm số, không ước lượng điểm PTE**: điểm là của APEUni, do người học tự nhập. Khung giống tác vụ phân tích 8b, khác ở `traits`:
```json
{
  "schemaVersion": 1, "task": "pte_writing", "taskCode": "WE",
  "traits": [ { "key": "content", "feedbackVi": "..." },
              { "key": "form", "feedbackVi": "..." } ],
  "errors": [ ...giống 8b: original, corrected, type, signature, explanationVi, correctExample, severity ],
  "minimalCorrectedText": "...",
  "improvedText": "...",
  "vocabularySuggestions": [ ...giống 8b ],
  "templateTips": ["(tuỳ chọn, tối đa 3) câu khung hữu ích cho dạng này"]
}
```
- `traits[].key` thuộc tiêu chí của dạng câu (slug): SWT content, form, grammar, vocabulary · WE content, form, development, grammar, linguistic-range, vocabulary, spelling · SST content, form, grammar, vocabulary, spelling · DI, RL, SGD, RTS content, grammar, vocabulary (không có pronunciation, fluency). Mỗi tiêu chí chỉ có nhận xét tiếng Việt, **không có điểm**; `score`, `max`, `scores`, `estimate` nếu Claude vẫn gửi thì bỏ qua. Thiếu tiêu chí → chỉ hiện cảnh báo "Claude chưa nhận xét tiêu chí: …. Bạn vẫn lưu được kết quả." và vẫn lưu; khoá lạ hoặc lặp thì bỏ qua (lặp: lấy cái đầu).
- Bắt buộc: `schemaVersion` 1, `task` đúng tác vụ của dạng câu đã chọn, `taskCode` (nếu có) trùng dạng đã chọn, `errors` (danh sách, có thể rỗng; `type` thuộc 13 nhóm của 7.4 và `signature` bắt đầu bằng `type:`), `minimalCorrectedText`, `improvedText`. `vocabularySuggestions` và `templateTips` tuỳ chọn; `templateTips` giữ tối đa 3 câu đầu, bỏ câu trùng và mục không phải chữ. JSON sai thì báo tiếng Việt, nêu tối đa 3 lỗi đầu và "Không có gì được lưu".
- `pte_speaking`: dán phần chữ APEUni nhận dạng được; prompt dặn không nhận xét phát âm, giọng hay độ trôi chảy; Claude không thấy hình (DI). Màn ghi chú "Không chấm phát âm".
- Tab xem kết quả: **Bài gốc có highlight / So sánh gốc–sửa / Bản nâng cấp** (`improvedText`; không phải bài mẫu chính thức). Khay lỗi, từ và template, chống trùng, lưu vào Grammar Notebook / Vocabulary Bank / Template & câu hay, nguồn là nguồn PTE.
- Lưu kết quả: submission `analyzed` (kèm `result`, `saved`); không có `bands`. Không ghi gì vào ma trận Cambridge.

### 11.10 Học cùng APEUni

APEUni lo phần làm bài (ngân hàng câu, đồng hồ, thu âm, chấm AI, thi thử). App là sổ tay đi kèm: ghi điểm APEUni, lỗi hay gặp theo từng dạng câu, kho bài viết và template, ôn mỗi ngày bằng Khởi động 15'. Chỉ ghi câu ngắn người học làm sai hoặc tự viết, kèm số câu APEUni; không chép hàng loạt đề hay đáp án của APEUni.

**P2b (không đổi DB / schema):**
- **Ghi nhanh ở phần PTE:** ô "Mã đề/nguồn" mặc định điền sẵn "APEUni #" (con trỏ đặt cuối), nhớ dạng câu và tiền tố của lần lưu trước theo quy tắc 3 giờ. Nút "Lưu và ghi tiếp" (phím Ctrl+Enter) giữ nguyên nguồn và dạng câu để ghi liền nhiều lỗi.
- **Nhóm lỗi PTE** (thêm vào `ERROR_TYPES` với `exam: "pte"`; ở phần IELTS không hiện trong chọn nhóm và bộ lọc, nhưng lỗi đã có vẫn hiện đúng tên): `listening-mishear` "Nghe nhầm từ", `pronunciation-fluency` "Phát âm / Trôi chảy", `blank-collocation` "Collocation điền chỗ trống". Chính tả dùng nhóm có sẵn `punctuation-spelling` (hiện ở cả hai phần). Prompt `error_enrich` ở phần PTE gửi kèm 3 nhóm này; ở phần IELTS giữ 10 nhóm cũ. Kiểm tra JSON (`schema.js`) chấp nhận nhóm PTE.
- **Kỹ năng của từng dạng câu:** thêm `skills` vào `pte-taxonomy.js` theo bảng: RA S · RS L,S · DI S · RL L,S · ASQ L · SGD L,S · RTS S · SWT R,W · WE W · RFIB, RMCM, ROP, RFIBD, RMCS R · SST L,W · LMCM, LMCS, LFIB, SMW L · HCS L,R · HIW L,R · WFD L,W. Ghi chú trong file: nguồn tham khảo bên thứ ba, cần đối chiếu PTE Academic Score Guide 07/2025 của Pearson. Lưới `#/pte` hiện chip L/R/S/W trên mỗi thẻ.
- **Mục tiêu từng kỹ năng:** `target` trong `schedule-pte` áp cho tổng và cả 4 kỹ năng. Thẻ "Mock gần nhất" tô kỹ năng dưới mục tiêu.
- **Ưu tiên:** thêm `priority: "high" | "normal"` vào taxonomy; high = RS, WFD, RA, DI, RFIB, RL, SST, HIW, LFIB, SWT, WE, SGD, RTS. "Luyện tiếp" và hàng đợi lịch PTE: nếu có mock, dạng góp cho **kỹ năng thấp nhất** của mock gần nhất lên trước (high trước normal); sau đó quy tắc P2 (chưa luyện → yếu nhất → lâu chưa luyện), trong đó "chưa luyện" xếp high trước normal. Hero ghi lý do, ví dụ "Listening thấp nhất trong lần thi thử 12/12".
- **"Template & câu hay"** (tên hiển thị ở phần PTE; phần IELTS vẫn "Câu hay"): khi nguồn là PTE, hiện dạng câu trên thẻ; lọc theo Dạng câu đã có từ P1b. Khởi động ở phần PTE: bước câu hay ưu tiên câu ★ (template đang dùng).

**P3 thu gọn: Bài viết PTE với Claude** (không có màn luyện, đồng hồ, thu âm; **đã làm ở Bước P3**, không đổi DB / schema):
- Tab **PTE** ở Writing & Speaking AI (chỉ hiện ở phần PTE; ở phần PTE nav AI mở thẳng tab này): chọn dạng WE / SWT / SST, dán đề và bài đã làm trên APEUni, số câu APEUni (`ref`), điểm APEUni (tuỳ chọn, x/y hoặc %). Đếm từ và cảnh báo giới hạn như 11.7 (SWT một câu 5–75 từ, WE 200–300, SST 50–70). Ô viết `spellcheck=false`.
- Claude `pte_writing` theo hợp đồng 11.7; `templateTips` lưu được vào "Template & câu hay". Lỗi và từ lưu vào sổ phần PTE với nguồn `{exam:"pte", task, ref}`. **Mỗi bài có đúng một `pte_logs`** (items 1, ngày tạo, điểm APEUni nếu có) trỏ `submissionId`: tạo lần đầu khi bài có điểm APEUni hoặc được phân tích; sau đó sửa điểm hoặc mã đề thì cập nhật chính bản ghi đó (không đổi ngày, không thêm bản ghi). Log đã xoá thì không tạo lại. Bài lưu trong `submissions` với `exam: "pte"`, `kind`, `taskType`, `source: { exam: "pte", task, ref }`, `apeuni: { scoreRaw, scoreMax, scorePct }`, `origin: "studio"`; văn bản gõ tự lưu sau 1,2 giây. Điểm APEUni kiểm tra như ở Ghi buổi luyện (x/y hoặc %): sai thì báo ngay dưới ô điểm, bài vẫn lưu.
- **Kho bài viết:** danh sách bài PTE theo dạng và đề (đề trùng sau khi bỏ hoa/thường, khoảng trắng), mỗi lần có ngày, điểm APEUni, số lỗi; mở hai lần của cùng một đề thì xem cạnh nhau (tick hai lần, các từ thay đổi được tô). Nút "Viết lại đề này" mở bài mới với dạng câu, đề và mã đề điền sẵn; bài mới là một bản ghi mới, bài cũ không đổi.
- **Speaking (tuỳ chọn):** dán phần chữ APEUni nhận dạng được cho DI, RL, SGD, RTS; Claude `pte_speaking` chỉ xét nội dung, template, ngữ pháp, từ vựng; không chấm phát âm và màn ghi rõ điều đó.
- **Khởi động "Nghe – chép" (tuỳ chọn): để Bước P3b**, P3 không làm.
- Mô tả ban đầu của bước này:  ở phần PTE, nếu có lỗi nhóm "Nghe nhầm từ" hoặc "Punctuation & Spelling" nguồn WFD/RS, khởi động thêm một bước: máy đọc câu đúng bằng giọng đọc của trình duyệt (`components/speech.js`), người học gõ lại, so từng từ như WFD; không có giọng đọc thì bỏ bước này.

### 11.8 Lộ trình PTE (thêm vào mục 10)

| Bước | Nội dung | Xong khi |
|---|---|---|
| P1a | Màn chọn phần IELTS/PTE khi vào app + nút đổi phần (11.2, `exam.js`, route `#/start`), `pte-taxonomy.js` (11.3), nhãn `exams` + `examsOf` + hợp nhãn khi gộp (11.4), nguồn PTE trong Ghi nhanh và `sourceLabel`/`sourceExam`, usage PTE của Câu hay. Mục nav PTE mở trang tạm "PTE Practice (sắp có)". Không đổi DB/schema | Mở app → thấy 2 nút IELTS/PTE, chọn PTE vào Dashboard; tải lại trang không hỏi lại, tab mới thì hỏi; ở phần PTE ghi 2 từ, 1 lỗi, 1 câu hay bằng bàn phím → bản ghi có `exams: ["pte"]` và nguồn "PTE · DI"; ghi lại một từ đã có ở IELTS → một thẻ, `exams` có cả hai; sao lưu → khôi phục còn nguyên; test node cho `examsOf`, hợp nhãn, `sourceLabel`, `sourceExam` |
| P1b | Tách hiển thị theo phần (11.2, 11.4): Vocab, Lỗi, Câu hay (kèm "Hiện cả mục của phần kia", "Thêm vào phần này"), Khởi động 15', bài tập từ lỗi, Hoàn thiện với Claude, số liệu Dashboard; `sessions.exam` | Ở PTE chỉ thấy 4 mục vừa ghi (cộng từ dùng chung); khởi động ở PTE chỉ hỏi mục PTE; đổi về IELTS mọi thứ như trước; Dashboard IELTS số liệu không đổi so với trước P1; 1280px và 390px; test node cho `filterByExam` và chọn mục khởi động |
| P2 | PTE Practice (11.5), Dashboard PTE (11.6) gồm lịch học PTE (`schedule-pte`, `pte-schedule.js`), store `pte_logs` + `pte_mocks`, DB 5, schema 4, `pte-stats.js` | Ghi 3 buổi luyện (2 dạng) + 1 mock → thẻ và Dashboard đúng số; cài lịch PTE (ngày thi + T2–T6) → thấy việc hôm nay, dải 7 ngày; lịch IELTS vẫn nguyên khi đổi công tắc; máy kia nhận qua Drive trong ≤ 1 phút; file backup cũ (schema 3) khôi phục được |
| P2b | Học cùng APEUni, phần ghi và ôn (11.10): Ghi nhanh "APEUni #" + ghi liền, 3 nhóm lỗi PTE, kỹ năng và ưu tiên của từng dạng, mục tiêu từng kỹ năng, "Luyện tiếp" theo kỹ năng yếu, "Template & câu hay". Không đổi DB/schema | Ở phần PTE ghi liền 3 lỗi WFD bằng Ctrl+Enter, nguồn "PTE · WFD · APEUni #…"; lỗi chọn được nhóm "Nghe nhầm từ", ở phần IELTS không thấy nhóm này; nhập mock có Listening thấp nhất → hero gợi ý một dạng góp cho Listening; chip L/R/S/W đúng bảng; 1280px và 390px |
| P3 | Bài viết PTE với Claude (11.10): tab PTE ở Writing & Speaking AI, `pte_writing`, `pte_speaking`, kho bài viết (xong). "Nghe – chép" chuyển sang P3b | Dán 1 bài WE thật từ APEUni → sao chép prompt sang claude.ai → dán JSON → xem 3 tab, lưu lỗi, từ, template → thấy trong sổ phần PTE; viết lại cùng đề thì xem cạnh nhau; JSON sai thì báo và không lưu gì |

Mỗi bước một commit, chạy thử Chrome desktop + Safari iOS như các bước trước.

### 11.9 Câu hỏi mở (An trả lời trước P2/P3, không chặn P1)

1. ~~Mục tiêu PTE và ngày thi dự kiến?~~ Đã chốt ở P2: mục tiêu mặc định 65, cả hai chỉnh trong hộp "Cài đặt lịch PTE" (`schedule-pte`).
2. An luyện PTE ở đâu (APEUni, Pearson Practice Test chính thức, nền tảng khác)? Để ô "Mã đề/nguồn" và cách nhập điểm khớp với điểm nền tảng đó trả.
3. Có đổi tên hiển thị app (ví dụ "IELTS · PTE") không, hay giữ "IELTS 7.0"?

Nguồn tham khảo thời gian và cách chấm: [PTE Mocks: 22 dạng câu, thời gian](https://ptemocks.com/blog/pte-exam-pattern), [Pearson: các thay đổi của PTE](https://www.pearsonpte.com/articles/pte-academic-changes). Đây là nguồn tham khảo bên thứ ba; khi code P3 phải đối chiếu với tài liệu chính thức của Pearson.
