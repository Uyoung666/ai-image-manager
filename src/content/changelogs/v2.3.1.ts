import type { ChangelogEntry } from "./types";

const changelog: ChangelogEntry = {
  version: "2.3.1",
  date: "2026-12-15",
  title: { zh: "探索灵感空间", en: "Explore the inspiration space" },
  summary: {
    zh: "从「关于」页的灵感切片出发，浏览摄影、设计和艺术网站。",
    en: "Discover photography, design and art websites from the gallery on the About page.",
  },
  highlights: [
    {
      icon: "image",
      title: { zh: "翻看封面", en: "Browse the covers" },
      description: {
        zh: "首次进入时会显示手势提示。拖动封面或使用方向键切换，选中感兴趣的网站后可在浏览器中打开。",
        en: "A gesture guide appears on your first visit. Drag or use the arrow keys to browse covers, then open a site in your browser.",
      },
    },
    {
      icon: "layers",
      title: { zh: "按主题探索", en: "Explore by theme" },
      description: {
        zh: "选择专题或按类别筛选网站，点击左上角可返回「关于」。启用字符海洋主题后仍可与背景互动。",
        en: "Choose a collection or filter sites by category. Return to About from the top left. The ASCII Ocean background stays interactive.",
      },
    },
  ],
};

export default changelog;
