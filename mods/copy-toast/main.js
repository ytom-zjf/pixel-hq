import { View, div } from "gpui-kit";
import { h_flex } from "gpui-base";
import { terminals, settings, openOverlay, closeOverlay, props, checking, nextCommand } from "herdr";

const MONO = "JetBrains Mono, Menlo, Consolas, monospace";
const TOAST_MS = 1600;
const TOAST_H = 34;
const BOTTOM_MARGIN = 48;

const notch = (c, [l, r, t, b]) => [
  div().absolute().left(l + 2).right(r + 2).top(t).bottom(b).bg(c),
  div().absolute().left(l).right(r).top(t + 2).bottom(b + 2).bg(c),
];
const box = (frame, fill, shadow) => [
  ...notch(shadow, [2, 0, 2, 0]),
  ...notch(frame, [0, 2, 0, 2]),
  ...notch(fill, [2, 4, 2, 4]),
];

function readClip(cx) {
  try {
    return cx.read_from_clipboard() ?? "";
  } catch {
    return "";
  }
}

function selectionSig(terms) {
  for (const t of terms) {
    if (t?.selection?.start && t?.selection?.end) {
      const s = t.selection.start;
      const e = t.selection.end;
      return `${t.address ?? t.id ?? ""}:${s.row},${s.col}-${e.row},${e.col}`;
    }
  }
  return null;
}

function visualCols(str) {
  let cols = 0;
  for (const ch of String(str)) {
    cols += ch.codePointAt(0) > 0x2e7f ? 1.85 : 1;
  }
  return cols;
}

function truncateVisual(str, maxCols) {
  let cols = 0;
  let out = "";
  for (const ch of String(str)) {
    const w = ch.codePointAt(0) > 0x2e7f ? 1.85 : 1;
    if (cols + w > maxCols) return `${out}…`;
    cols += w;
    out += ch;
  }
  return out;
}

function summarize(text) {
  const normalized = String(text).replace(/\r\n/g, "\n");
  const trimmedEnd = normalized.endsWith("\n") ? normalized.slice(0, -1) : normalized;
  const lines = trimmedEnd.length === 0 ? 1 : trimmedEnd.split("\n").length;
  const chars = normalized.length;
  const firstLine = normalized
    .split("\n")
    .map((l) => l.trim())
    .find((l) => l.length > 0) ?? "";
  const preview = truncateVisual(firstLine, 34);
  const meta = lines > 1 ? `${lines} lines · ${chars} chars` : `${chars} chars`;
  return { meta, preview };
}

function estimateToastWidth(meta, preview, maxWidth) {
  const base = 114;
  const metaPx = Math.ceil(visualCols(meta) * 6.4);
  const previewPx = preview ? 16 + Math.ceil(visualCols(preview) * 6.4) : 0;
  const wanted = base + metaPx + previewPx;
  const cap = Math.max(200, Math.min(460, maxWidth - 32));
  return Math.max(196, Math.min(cap, wanted));
}

export default class CopyToast extends View {
  init(_props, cx) {
    const p = props() ?? {};
    this.isPopup = Boolean(p.toast);
    if (this.isPopup) {
      if (!checking()) {
        const overlayId = p.overlay;
        const duration = p.duration ?? TOAST_MS;
        cx.spawn(async (cx) => {
          await cx.sleep(duration);
          if (overlayId) {
            try {
              closeOverlay(overlayId);
            } catch {}
          }
        });
      }
      return;
    }

    this.lastToastId = null;
    this.toastGen = 0;
    this.currentSelKey = null;
    this.lastNonNullSelKey = null;
    this.lastNonNullSelAt = 0;
    this.lastCopiedSelKey = null;
    this.lastClip = checking() ? "" : readClip(cx);
    this.watching = false;
    this.vp = { width: 1280, height: 820 };

    if (!checking()) {
      cx.spawn(async (cx) => {
        for (;;) {
          const cmd = await nextCommand();
          if (cmd === "test") {
            this.showToast("Sample copied text · 复制成功测试", cx, 4500);
          }
        }
      });
    }
  }

  captureViewport() {
    try {
      const vp = globalThis.window?.viewport_size?.();
      if (vp?.width > 0 && vp?.height > 0) {
        this.vp = { width: vp.width, height: vp.height };
      }
    } catch {}
  }

  closeCurrentToast() {
    if (!this.lastToastId) return;
    try {
      closeOverlay(this.lastToastId);
    } catch {}
    this.lastToastId = null;
  }

  showToast(text, cx, duration = TOAST_MS) {
    if (!text) return;
    this.closeCurrentToast();
    this.captureViewport();

    const { meta, preview } = summarize(text);
    const vp = this.vp;
    const width = estimateToastWidth(meta, preview, vp.width);
    const height = TOAST_H;
    const x = Math.max(12, Math.round((vp.width - width) / 2));
    const y = Math.max(12, Math.round(vp.height - height - BOTTOM_MARGIN));

    const gen = ++this.toastGen;
    const id = openOverlay({
      mod: "copy-toast",
      kind: "window",
      frame: "none",
      width,
      height,
      at: { x, y },
      props: { toast: { meta, preview }, duration },
    });
    this.lastToastId = id;

    cx.spawn(async (cx) => {
      await cx.sleep(duration);
      if (this.toastGen === gen && this.lastToastId === id) {
        this.closeCurrentToast();
      }
    });
  }

  ensureWatch(cx) {
    if (this.watching || checking()) return;
    this.watching = true;
    cx.spawn(async (cx) => {
      try {
        while (this.currentSelKey !== null) {
          await cx.sleep(180);
          if (this.currentSelKey === null) break;
          const clip = readClip(cx);
          if (clip && clip !== this.lastClip) {
            this.lastClip = clip;
            this.lastCopiedSelKey = this.currentSelKey;
            this.showToast(clip, cx);
          }
        }
      } finally {
        this.watching = false;
      }
    });
  }

  onMouseUp(cx) {
    this.captureViewport(cx);
    const now = Date.now();
    const hadFreshSel = this.currentSelKey !== null || (now - this.lastNonNullSelAt < 300);
    const selSig = this.currentSelKey ?? (hadFreshSel ? this.lastNonNullSelKey : null);

    if (!hadFreshSel || settings().copy_on_select === false) {
      this.lastClip = readClip(cx);
      return;
    }

    const prevClip = this.lastClip;
    cx.spawn(async (cx) => {
      await cx.sleep(45);
      const clip = readClip(cx);
      if (!clip) return;
      const changed = clip !== prevClip;
      const newSelection = selSig !== null && selSig !== this.lastCopiedSelKey;
      if (changed || newSelection) {
        this.lastClip = clip;
        this.lastCopiedSelKey = selSig;
        this.showToast(clip, cx);
      }
    });
  }

  renderPopup() {
    const p = props() ?? {};
    const toast = p.toast ?? { meta: "", preview: "" };
    const accent = "#a6e3a1";

    return h_flex()
      .id("copy-toast-popup")
      .size_full()
      .relative()
      .children(box("#45475a", "#181825", "#11111b"))
      .cursor_pointer()
      .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
      .on_click(() => {
        if (p.overlay) closeOverlay(p.overlay);
      })
      .child(
        h_flex()
          .relative()
          .size_full()
          .px(10)
          .gap(7)
          .items_center()
          .child(
            h_flex()
              .gap(5)
              .items_center()
              .flex_none()
              .child(div().size(6).bg(accent))
              .child(
                div()
                  .px(4)
                  .py(1)
                  .bg("#a6e3a122")
                  .border_1()
                  .border_color("#a6e3a166")
                  .font_family(MONO)
                  .font_bold()
                  .text_size(8.5)
                  .text_color(accent)
                  .child("COPIED"),
              ),
          )
          .child(
            div()
              .flex_none()
              .font_family(MONO)
              .text_size(10)
              .text_color("#a6adc8")
              .child(toast.meta),
          )
          .when(Boolean(toast.preview), (el) =>
            el
              .child(div().flex_none().w(1).h(12).bg("#313244"))
              .child(
                div()
                  .flex_1()
                  .min_w(0)
                  .truncate()
                  .font_family(MONO)
                  .text_size(10)
                  .text_color("#cdd6f4")
                  .child(toast.preview),
              ),
          ),
      );
  }

  render(cx) {
    if (this.isPopup) {
      return this.renderPopup();
    }

    if (!checking()) {
      this.captureViewport(cx);
      const terms = terminals();
      const selKey = selectionSig(terms);
      if (selKey !== null) {
        this.currentSelKey = selKey;
        this.lastNonNullSelKey = selKey;
        this.lastNonNullSelAt = Date.now();
        this.ensureWatch(cx);
      } else if (this.currentSelKey !== null) {
        this.currentSelKey = null;
        this.lastCopiedSelKey = null;
      }
    }

    return div()
      .id("copy-toast-watcher")
      .w(0)
      .h(0)
      .on_window_mouse_up("left", (_e, cx) => this.onMouseUp(cx));
  }
}
