import { View, div, svg } from "gpui-kit";
import { v_flex, h_flex } from "gpui-base";
import { run, props, closeOverlay, keys, appHome, readTextFile } from "herdr";

const MONO = "JetBrains Mono, Menlo, monospace";

const notch = (c, [l, r, t, b]) => [
  div().absolute().left(l + 2).right(r + 2).top(t).bottom(b).bg(c),
  div().absolute().left(l).right(r).top(t + 2).bottom(b + 2).bg(c),
];
const box = (frame, fill, shadow) => [
  ...notch(shadow, [2, 0, 2, 0]),
  ...notch(frame, [0, 2, 0, 2]),
  ...notch(fill, [2, 4, 2, 4]),
];

const HOTKEY_CATEGORIES = [
  {
    category: "工作区",
    items: [
      { action: "mod.open:company-switcher", name: "工作区切换器", desc: "打开工作区切换器（按住 Ctrl 连按 ` 键循环切换）" },
      { action: "space.next", name: "下一个工作区", desc: "切换到下一个工作区" },
      { action: "space.prev", name: "上一个工作区", desc: "切换到上一个工作区" },
      { action: "space.new", name: "新建工作区", desc: "创建一个新的工作区" },
      { action: "space.select:1", name: "跳转到工作区 1–9", desc: "直接跳转到第 1–9 个工作区", customKeys: ["alt-1 … alt-9"] },
      { action: "space.rename", name: "重命名工作区", desc: "重命名当前工作区" },
    ],
  },
  {
    category: "分屏与窗格",
    items: [
      { action: "pane.split:right", name: "向右分屏", desc: "将当前窗格向右拆分" },
      { action: "pane.split:down", name: "向下分屏", desc: "将当前窗格向下拆分" },
      { action: "pane.close", name: "关闭窗格", desc: "关闭当前工作区窗格" },
      { action: "pane.zoom", name: "最大化 / 还原窗格", desc: "切换当前窗格的最大化与还原状态" },
      { action: "layout.switch", name: "切换布局", desc: "切换当前显示布局" },
      { action: "pane.go:left", name: "切换窗格焦点", desc: "在相邻窗格之间移动焦点", customKeys: ["alt-h / j / k / l", "alt-left / right"] },
    ],
  },
  {
    category: "标签页与终端",
    items: [
      { action: "tab.new", name: "新建标签页", desc: "在当前窗格打开新的终端标签页" },
      { action: "tab.close", name: "关闭标签页", desc: "关闭当前终端标签页" },
      { action: "tab.next", name: "下一个标签页", desc: "切换到下一个标签页" },
      { action: "tab.prev", name: "上一个标签页", desc: "切换到上一个标签页" },
      { action: "tab.select:1", name: "跳转到标签页 1–9", desc: "直接跳转到第 1–9 个标签页", customKeys: ["ctrl-1 … ctrl-9"] },
      { action: "tab.rename", name: "重命名标签页", desc: "重命名当前终端标签页" },
      { action: "terminal.copy", name: "复制选中内容", desc: "复制终端中选中的文本" },
      { action: "terminal.paste", name: "粘贴", desc: "将剪贴板内容粘贴到终端" },
      { action: "terminal.search", name: "搜索终端", desc: "在终端历史输出中搜索" },
    ],
  },
  {
    category: "系统与命令面板",
    items: [
      { action: "app.palette", name: "命令面板", desc: "打开全局命令面板" },
      { action: "mod.open:company-music", name: "像素音乐盒", desc: "打开或关闭像素音乐盒", customKeys: ["ctrl-shift-m"] },
      { action: "app.settings", name: "设置", desc: "打开应用设置" },
      { action: "app.help", name: "帮助", desc: "打开帮助与文档" },
      { action: "layout.toggle:sidebar", name: "切换侧边栏", desc: "显示或隐藏左侧边栏" },
      { action: "app.zoom_in", name: "缩放界面", desc: "放大、缩小或重置界面缩放比例", customKeys: ["ctrl-+", "ctrl--", "ctrl-0"] },
    ],
  },
];

function formatChord(chord) {
  if (!chord) return "";
  return chord
    .split("-")
    .map((p) => {
      p = p.trim().toLowerCase();
      if (p === "ctrl") return "Ctrl";
      if (p === "alt") return "Alt";
      if (p === "shift") return "Shift";
      if (p === "pagedown") return "PgDn";
      if (p === "pageup") return "PgUp";
      if (p === "escape") return "Esc";
      if (p === "enter") return "Enter";
      return p.toUpperCase();
    })
    .join(" + ");
}

export default class CompanyHotkeys extends View {
  init(_props, cx) {
    this.rawKeys = null;
    this.handle = cx.focus_handle();
    this.handle.focus();

    cx.spawn(async (cx) => {
      try {
        const home = appHome();
        const raw = await readTextFile(`${home}/keys.json`).catch(() => null);
        if (raw) {
          this.rawKeys = JSON.parse(raw);
          cx.notify();
        }
      } catch {}
    });
  }

  closeModal() {
    const ov = props()?.overlay;
    if (ov) {
      closeOverlay(ov);
    } else {
      run("overlay.close");
    }
  }

  getBindingsMap() {
    const map = new Map();

    if (this.rawKeys?.global) {
      for (const [chord, act] of Object.entries(this.rawKeys.global)) {
        if (!map.has(act)) map.set(act, []);
        map.get(act).push(chord);
      }
    }

    const allKeys = keys() ?? [];
    for (const k of allKeys) {
      if (k.section === "global") {
        if (!map.has(k.action)) map.set(k.action, []);
        if (!map.get(k.action).includes(k.keys)) {
          map.get(k.action).push(k.keys);
        }
      }
    }

    return map;
  }

  render(cx) {
    const bindingsMap = this.getBindingsMap();

    return v_flex()
      .id("company-hotkeys")
      .track_focus(this.handle)
      .on_key_down((e, cx) => {
        if (e.key === "escape") {
          this.closeModal();
          cx.stop_propagation();
        }
      })
      .size_full()
      .min_h(0)
      .relative()
      .children(box("#45475a", "#181825", "#11111b"))
      .child(
        v_flex()
          .relative()
          .size_full()
          .p(12)
          .gap(8)
          .font_family(MONO)
          .text_size(12)
          .child(
            h_flex()
              .h(30)
              .px(4)
              .pb(6)
              .items_center()
              .justify_between()
              .border_b(1)
              .border_color("#313244")
              .child(
                h_flex()
                  .gap(8)
                  .items_center()
                  .child(svg("mods/company-brand/keyboard.svg").size(15).text_color("#89b4fa"))
                  .child(
                    div()
                      .text_size(12)
                      .font_bold()
                      .text_color("#cdd6f4")
                      .child("快捷键速查"),
                  )
                  .child(
                    div()
                      .px(5)
                      .py(1)
                      .bg("#89b4fa18")
                      .border_1()
                      .border_color("#89b4fa44")
                      .text_size(9)
                      .font_bold()
                      .text_color("#89b4fa")
                      .child("只读"),
                  ),
              )
              .child(
                h_flex()
                  .id("btn-esc-hotkeys")
                  .relative()
                  .h(22)
                  .px(8)
                  .items_center()
                  .justify_center()
                  .cursor_pointer()
                  .children(box("#45475a", "#313244", "#11111b"))
                  .hover((s) => s.text_color("#ffffff"))
                  .on_click((_e, _cx) => this.closeModal())
                  .child(
                    div()
                      .font_family(MONO)
                      .text_size(9.5)
                      .font_bold()
                      .text_color("#a6adc8")
                      .child("ESC"),
                  ),
              ),
          )
      .child(
        v_flex()
          .id("hotkeys-scroll-area")
          .flex_1()
          .min_h(0)
          .gap(8)
          .overflow_y_scrollbar()
          .children(
            HOTKEY_CATEGORIES.map((cat, catIdx) =>
              v_flex()
                .id(`hotkey-cat-${catIdx}`)
                .p(6)
                .gap(5)
                .bg("#14141e")
                .border_1()
                .border_color("#262637")
                .child(
                  h_flex()
                    .px(8)
                    .py(3)
                    .bg("#1e1e2e")
                    .border_1()
                    .border_color("#313244")
                    .items_center()
                    .child(
                      div()
                        .font_bold()
                        .font_family(MONO)
                        .text_size(10)
                        .text_color("#89b4fa")
                        .child(`■ ${cat.category} ■`),
                    ),
                )
                .child(
                  v_flex()
                    .gap(3)
                    .children(
                      cat.items.map((item, itemIdx) => {
                        const boundChords = item.customKeys ?? bindingsMap.get(item.action) ?? [];

                        return h_flex()
                          .id(`hotkey-row-${catIdx}-${itemIdx}`)
                          .px(8)
                          .py(4)
                          .bg("#181825")
                          .border_1()
                          .border_color("#262637")
                          .items_center()
                          .justify_between()
                          .hover((s) => s.bg("#222334").border_color("#3b3e5b"))
                          .child(
                            v_flex()
                              .flex_1()
                              .min_w(0)
                              .gap(1)
                              .child(
                                div()
                                  .font_family(MONO)
                                  .text_size(11)
                                  .font_bold()
                                  .text_color("#cdd6f4")
                                  .child(item.name),
                              )
                              .child(
                                div()
                                  .font_family(MONO)
                                  .text_size(9)
                                  .text_color("#6c7086")
                                  .child(item.desc),
                              ),
                          )
                          .child(
                            h_flex()
                              .gap(4)
                              .items_center()
                              .flex_wrap()
                              .children(
                                boundChords.length > 0
                                  ? boundChords.map((chord) =>
                                      div()
                                        .px(6)
                                        .py(1.5)
                                        .bg("#11111b")
                                        .border_1()
                                        .border_color("#45475a")
                                        .text_size(9)
                                        .font_bold()
                                        .font_family(MONO)
                                        .text_color("#89b4fa")
                                        .child(formatChord(chord)),
                                    )
                                  : [
                                      div()
                                        .font_family(MONO)
                                        .text_size(11)
                                        .text_color("#585b70")
                                        .child("—"),
                                    ],
                              ),
                          );
                      }),
                    ),
                ),
            ),
          ),
      )
          .child(
            h_flex()
              .h(24)
              .px(6)
              .items_center()
              .justify_between()
              .border_t(1)
              .border_color("#313244")
              .font_family(MONO)
              .text_size(9)
              .text_color("#6c7086")
              .child("按住 Ctrl+` 循环切换工作区 · Alt+[ / Alt+] 切换工作区")
              .child("Esc 关闭"),
          ),
      );
  }
}
