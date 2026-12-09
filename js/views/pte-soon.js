// #/pte for now (step P1a): the PTE Practice screen comes in step P2 (spec 11.5).
import { h } from "../components/dom.js";

export function pteSoonView(container) {
  container.replaceChildren(h("div", { class: "pte-soon" },
    h("h1", { class: "page-title" }, "PTE Practice (sắp có)"),
    h("p", { class: "muted" }, "Lưới 22 dạng câu, ghi buổi luyện và thi thử sẽ có ở bước tiếp theo."),
    h("p", {}, "Trong lúc chờ, Ghi nhanh (phím N) đã dùng được cho PTE: chọn dạng câu thay cho Cam/Test, mỗi từ, lỗi hay câu hay được gắn vào phần PTE.")));
}
