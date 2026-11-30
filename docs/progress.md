# Progress handoff

Äá»c cÃ¹ng `docs/spec.md` (roadmap má»¥c 10), `docs/decisions.md` (nháº­t kÃ½ quyáº¿t Ä‘á»‹nh) vÃ  `.agent/rules/elh-project.md` (luáº­t lÃ m viá»‡c: má»—i láº§n má»™t bÆ°á»›c, káº¿ hoáº¡ch trÆ°á»›c khi code, commit káº¿t thÃºc báº±ng dÃ²ng Co-Authored-By).

## 1. CÃ¡c bÆ°á»›c Ä‘Ã£ xong

| BÆ°á»›c | Ná»™i dung | Commit |
|---|---|---|
| 1 | App shell, router, layout, PWA | `e52281f` |
| 2 | IndexedDB + sao lÆ°u JSON | `615e93d` |
| 3 | Cambridge Practice (tracker) | `f26b2d8` |
| 4a | Ghi nhanh + Vocabulary Bank | `f85285a` (+ `b2bd5ed` nguá»“n máº·c Ä‘á»‹nh háº¿t háº¡n sau 3 giá») |
| 4b | Grammar Notebook + tab Notebook | `c5f54c4` (+ `8ced787` chip cuá»™n ngang) |
| 5 | Khá»Ÿi Ä‘á»™ng 15 phÃºt (Leitner Ä‘áº§y Ä‘á»§) | `dd70490` |
| 6 | Dashboard | `3217c47` |
| 6b | Luyá»‡n Ä‘á» trong app (spec 5.9) | commit "Step 6b: in-app practice" (`git log --grep="Step 6b"`) |
| 7 | Đồng bộ Google Drive (spec 7.2) | commit "Step 7: Google Drive sync" (`git log --grep="Step 7"`) |
| 7+ | Màn Luyện đề: nút Ghi nhanh ở thanh đầu | commit "Practice: quick capture button" |
| 8a | Hoàn thiện với Claude cho từ và lỗi (copy/paste, spec 6.6) | commit "Step 8a: enrich with Claude (copy/paste)" (`git log --grep="Step 8a"`) |
| 8b | Claude copy/paste cho Writing & Speaking (spec 5.6) | commit "Step 8b: Claude copy/paste for Writing & Speaking" (`git log --grep="Step 8b"`) |
| 8b+ | Thu âm cho màn Speaking | commit "Speaking: recorder" (`git log --grep="Speaking: recorder"`) |
| 8c | Bài tập từ lỗi (copy/paste, spec 5.8) | commit "Step 8c: exercises from errors (copy/paste)" (`git log --grep="Step 8c"`) |
| 8c+ | Màn kết quả bài tập: hiện câu hỏi, câu trả lời, đáp án, nút Giải thích | commit "Exercise result: show question, answer, explanation" |
| 8f | Lịch học trên Dashboard: cài đặt lịch, thẻ Hôm nay, dải 7 ngày, tiến độ x/160; store `settings`, DB 4, schema 3 | commit "Dashboard: study schedule" |
| 8e | Đổi tên hiển thị thành "IELTS 7.0" (manifest, title, thanh bên, tiêu đề tab, thông báo sao lưu) và vẽ lại 3 biểu tượng (nền #0D233D, chữ #18A6A6, Plus Jakarta Sans 800, nằm trong vùng an toàn). Không đổi định danh kỹ thuật (DB "elh", khoá "elh.*", "elh-data.json", cache "elh-v*, start_url, scope) | commit "Rename app to IELTS 7.0 and new icons" |
| 8d | Màn Luyện đề: thanh kéo chia đề/phiếu (laptop) và PDF cuộn được trên iPhone/iPad bằng PDF.js | commit "Practice run: divider and PDF.js viewer for iPad" |
| 8g | Câu hay: tab ghi nhanh thứ 3, tab `#/vocab/sentences`, `sentence_enrich`, bước 3 của khởi động (store `notes`, schema 3 giữ nguyên) | commit "Sentence bank (Câu hay)" (`git log --grep="Sentence bank"`) |

## 2. Quy Æ°á»›c chÆ°a cÃ³ trong spec

- **`elh:data-changed`** (sá»± kiá»‡n trÃªn `document`): phÃ¡t sau má»i thay Ä‘á»•i dá»¯ liá»‡u tá»« giao diá»‡n (ghi nhanh, form notebook, khÃ´i phá»¥c, nÃºt dev). Má»—i view danh sÃ¡ch vÃ  dÃ²ng nháº¯c sao lÆ°u tá»± náº¡p láº¡i khi nghe nÃ³. View má»›i ghi dá»¯ liá»‡u pháº£i phÃ¡t sá»± kiá»‡n nÃ y. `elh:backup-done` phÃ¡t sau khi sao lÆ°u.
- **`components/overlay.js`**: bá»™ Ä‘áº¿m lá»›p phá»§; Ä‘áº·t `body[data-overlay-open]` Ä‘á»ƒ áº©n nÃºt FAB. Sheet vÃ  modal (`<dialog>`) Ä‘á»u Ä‘i qua nÃ³; dialog má»›i pháº£i dÃ¹ng `overlay.js`.
- **Query cá»§a router**: `#/vocab?due=1`, `#/errors?type=articles&status=open`, `#/practice?status=improve&skill=R`. Router gá»i `view.mount(container, params, query)` vÃ  `update(params, query)`. View Ä‘áº·t láº¡i bá»™ lá»c má»—i láº§n má»Ÿ rá»“i Ã¡p query, nÃªn link tá»« Dashboard luÃ´n má»Ÿ Ä‘Ãºng bá»™ lá»c.
- **`?dev=1`** (query Ä‘á»©ng trÆ°á»›c dáº¥u `#`): báº­t route `#/dev` (dá»¯ liá»‡u máº«u, kiá»ƒm tra tá»± Ä‘á»™ng, nÃºt "Äáº·t má»i tá»« Ä‘áº¿n háº¡n hÃ´m nay"). `&autorun=1` tá»± cháº¡y kiá»ƒm tra. **`&clock=GIÃ‚Y`** rÃºt ngáº¯n Ä‘á»“ng há»“ tá»«ng bÆ°á»›c khá»Ÿi Ä‘á»™ng Ä‘á»ƒ thá»­ "háº¿t giá»" (chá»‰ cÃ³ hiá»‡u lá»±c khi cÃ³ `dev=1`).
- **Sá»‘ liá»‡u Dashboard** luÃ´n tÃ­nh láº¡i tá»« báº£ng khi má»Ÿ trang (`services/dashboard-stats.js`), khÃ´ng lÆ°u. HÃ m thuáº§n thÃ¬ cÃ³ test, view chá»‰ váº½.
- **Service worker** network-first. Má»—i bÆ°á»›c pháº£i tÄƒng `CACHE_VERSION` (nay `elh-v21`) vÃ  giá»¯ `APP_SHELL` Ä‘á»§ file. Service worker bá» qua `blob:` vÃ  `drive.google.com`: file cá»§a ngÆ°á»i há»c khÃ´ng bao giá» vÃ o cache.
- **Giao diá»‡n**: chá»‰ dÃ¹ng token trong `css/tokens.css` (khÃ´ng viáº¿t mÃ£ mÃ u cá»©ng); chá»¯ UI tiáº¿ng Viá»‡t, mÃ£ vÃ  comment tiáº¿ng Anh.
- **MÃ n Luyá»‡n Ä‘á»** (`views/practice-run.js`, nguá»“n Ä‘á» vÃ  audio á»Ÿ `practice-run-source.js`, luáº­t thuáº§n á»Ÿ `services/practice-run.js`): toÃ n mÃ n, `body[data-route="practice-run"]` áº©n nav vÃ  FAB. NhÃ¡p L/R á»Ÿ localStorage `elh.run.<book>-<test>-<skill>` (Writing: thÃªm `-<task>`, vÄƒn báº£n cÃ²n á»Ÿ `submissions`); tÃªn file Ä‘Ã£ chá»n á»Ÿ `elh.runFiles.<book>-<test>`. NhÃ¡p chá»‰ xoÃ¡ sau khi lÆ°u attempt thÃ nh cÃ´ng. LÆ°u Ä‘iá»ƒm dÃ¹ng `saveAttempt` nhÆ° modal Nháº­p káº¿t quáº£.
- **Đồng bộ Drive** (`services/sync-controller.js` lịch và trạng thái, `sync-drive.js` vòng kéo-gộp-đẩy thuần, `google-auth.js` GIS, `components/sync-ui.js` dòng trạng thái và hộp thoại, Client ID ở `js/config.js`). Token chỉ ở bộ nhớ; localStorage chỉ có cờ `elh.sync.*`. `elh:sync-state` báo trạng thái; kéo mà dữ liệu đổi thì phát `elh:data-changed` với `detail.fromSync` (không kích hoạt đẩy lại). Vòng kéo 60 giây (`pollOnce`, `shouldPoll`, `checkRemoteChanged`) chỉ chạy khi tab hiển thị, online, đã kết nối; `?dev=1&poll=GIÂY` rút ngắn vòng. Muốn thử giao diện không cần Google: kịch bản e2e `sync` chèn GIS và Drive giả.
- **AI** (`js/ai/schema.js` hợp đồng và kiểm tra JSON, `prompts.js`, `index.js` là cửa duy nhất, hiện chỉ chế độ manual; Bước 9 thêm api trong `index.js`). **Hoàn thiện với Claude**: `services/enrich.js` (thuần), `enrich-ops.js` (IndexedDB), `components/enrich-modal.js`. Thẻ vừa hoàn thiện luôn gộp vào thẻ có sẵn và thẻ có sẵn giữ box Leitner. `example`/`wordFamily` của Claude ở trường `exampleEn`/`wordFamily`, không vào `contexts`. `showToast(message, kind, { label, onClick })` có thể kèm nút.
- **Writing & Speaking AI** (`views/ai-studio.js`, route `#/ai/writing` và `#/ai/speaking`, `?id=`): `ai/schema.js` `parseAnalysisResult`, `ai/prompts.js` `buildAnalysisPrompt`, `services/analysis.js` (thuần: band tổng tính lại, định vị highlight, dựng khay) và `analysis-ops.js` (lưu, chống trùng, ghi band). `components/copy-paste.js` là khối sao chép/dán dùng chung với 8a. Thanh lưu dính đáy phải nằm trên nút FAB.
- **Thu âm Speaking** (`components/recorder-ui.js`, `services/recorder.js` thuần, `recording-ops.js`): store `recordings` nằm trong `services/local-schema.js`, ngoài `STORE_DEFS`, nên không vào backup/Drive. IndexedDB phiên bản 3 (`DB_VERSION`), `upgradeDb` trong `db-upgrade.js`. Ai thêm store chỉ có trên máy thì làm theo cách này.
- **Bài tập từ lỗi** (`views/exercise.js`, route `#/errors/exercise/<id>`; `components/exercise-start.js`; `services/exercise.js` thuần: chuẩn hoá, chấm, điểm, gợi ý khắc phục, thống kê; `exercise-ops.js`; `exercise-remap.js`). Bài được lưu ngay khi dán JSON và mỗi câu lưu ngay. `warmupPriority` trên thẻ lỗi làm `pickWarmupErrors` ưu tiên lỗi vừa làm sai. Ai gộp lỗi phải trỏ lại cả `items[].errorId`.
- **Câu hay** (`services/sentences.js` thuần: nhãn, trùng, lọc, chọn câu ôn, dòng enrich; `sentence-ops.js` IndexedDB; `views/sentences.js` + `components/vocab-tabs.js`; `css/sentences.css`): bản ghi `notes` có `kind: "sentence"` và `links: []`, nên `notesFor` không bao giờ liệt kê chúng; ai đọc `notes` để hiển thị note Notebook phải lọc theo `links` (hoặc bỏ `kind: "sentence"`). Khởi động thêm bước 3 chỉ khi `pickSentences` có câu (`state.sentences`); `afterQuestion` nhận `hasStep3`. `loadEnrichBatch`/`saveRows`/`countPendingByKind` có thêm kind `sentence`. Dữ liệu mẫu và test tự viết, không chép từ sách.
- **XoÃ¡ má»m**: báº£n ghi cÃ³ `deleted`; táº¡o láº¡i cÃ¹ng id thÃ¬ há»“i sinh. `vocab.lemmaPos`, `notes.linkKeys` lÃ  chá»‰ má»¥c dáº«n xuáº¥t.

**Kiá»ƒm thá»­**
- ÄÆ¡n vá»‹: `node --test tests/*.test.js` (375 test, pass).
- Headless (Chrome qua CDP, phÃ­m vÃ  chuá»™t tháº­t): `python -m http.server 8765` á»Ÿ thÆ° má»¥c repo, rá»“i `node tests/e2e/run.mjs <ká»‹ch báº£n> [thÆ°-má»¥c-xuáº¥t]`. Danh sÃ¡ch ká»‹ch báº£n vÃ  cÃ¡ch Ä‘á»c káº¿t quáº£: `tests/e2e/README.md`. Script luÃ´n thoÃ¡t mÃ£ 0, pháº£i tá»± Ä‘á»c `FAIL` vÃ  dÃ²ng `console problems`. KhÃ´ng náº±m trong `APP_SHELL`.

## 3. ChÆ°a thá»­ trÃªn thiáº¿t bá»‹ tháº­t

- Safari iOS vÃ  iPad tháº­t, thao tÃ¡c cháº¡m, Add to Home Screen.
- Service worker offline (chá»‰ kiá»ƒm tra má»i file trong `APP_SHELL` tá»“n táº¡i).
- Ã‚m thanh phÃ¡t Ã¢m tháº­t (Web Speech), má»Ÿ CSV trong Excel tháº­t, Ä‘áº§u ra NotebookLM tháº­t.
- MÃ n hÃ¬nh iPad 768â€“1023px: chá»‰ suy ra tá»« quy táº¯c CSS, chÆ°a chá»¥p riÃªng.
- Hoàn thiện với Claude: chưa gọi Claude thật. JSON mẫu do e2e tự dựng, nên chưa biết Claude thật có luôn đúng schema không (nhất là `signature` đúng dạng `nhóm:quy-tắc` và `pos`); thử một lô thật và báo lỗi để chỉnh prompt. Chưa thử sao chép/dán bằng clipboard thật trên Safari iOS.
- Writing & Speaking AI: cũng chưa gọi Claude thật; chưa biết Claude thật có tuân thủ `start`/`end`, band chia 0.5, `dataAccuracyChecked` và giới hạn 2 lần mỗi signature không. Ảnh biểu đồ Task 1 đính kèm trong claude.ai chưa thử thật. Tiêu chí xong của 8b (viết một bài Task 2 thật, dán JSON thật) cần người dùng tự thử.
- Thu âm: chưa thử micro thật, giọng thật, nhận dạng giọng nói thật (e2e dùng micro giả của Chrome và `SpeechRecognition` giả). Chưa thử Safari iOS: `MediaRecorder` (audio/mp4), xin quyền micro, và nhất là bật nhận dạng cùng lúc với ghi âm (có thể tranh micro; vì thế công tắc mặc định TẮT trên iPhone/iPad). Chưa thử phát lại ra loa thật.
- Bài tập từ lỗi: chưa gọi Claude thật; chưa biết Claude thật có luôn soạn đủ 3 câu, `acceptedAnswers` đủ rộng và chỗ trống `___` đúng chuẩn không (nút "Tôi đúng ý" là lưới an toàn cho câu `fill` và `correct`). Tiêu chí xong của 8c (2 lỗi thật, claude.ai thật, làm hết bài) cần người dùng tự thử.
- Đồng bộ Drive với Google THẬT (e2e chỉ dùng GIS và Drive giả): đăng nhập, xin token im lặng, token hết hạn sau 1 giờ, Safari iOS (popup, ITP), hai thiết bị thật, nạp script `accounts.google.com/gsi/client` thật. Tiêu chí xong của Bước 7 (thêm từ ở laptop, thấy trên iPhone ≤ 1 phút và ngược lại) cần người dùng tự thử.
- Luyá»‡n Ä‘á»: PDF nhÃºng trÃªn Safari iOS (thÆ°á»ng chá»‰ hiá»‡n trang Ä‘áº§u), khung xem Drive bá»‹ cháº·n tháº­t, chá»n file tá»« á»©ng dá»¥ng Tá»‡p/Drive trÃªn iPad, audio vÃ  PDF tháº­t cá»§a Cambridge (e2e chá»‰ dÃ¹ng file giáº£).

## 4. Bước tiếp theo

1. **9: AI qua proxy** (Cloudflare Worker, không có key trong mã nguồn): thêm chế độ api trong `js/ai/index.js`; view không đổi. `exercise_grade` (Claude chấm câu viết lại) là tuỳ chọn, có thể làm cùng bước này.
