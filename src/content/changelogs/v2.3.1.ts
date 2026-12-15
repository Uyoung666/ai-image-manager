import type { ChangelogEntry } from "./types";

const changelog: ChangelogEntry = {
  version: "2.3.1",
  date: "2026-12-15",
  title: { zh: "探索灵感空间", en: "Explore the inspiration space" },
  summary: {
    zh: "从「关于」页探索 11 个精选网站。本次更新还修复了序列播放时的短暂黑屏。",
    en: "Explore 11 handpicked sites from the About page. This update also fixes brief black flashes during sequence playback.",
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
    {
      icon: "zap",
      title: { zh: "序列播放更连贯", en: "Smoother sequence playback" },
      description: {
        zh: "下一帧加载完成前，当前画面会保持可见。暂停时也能先看预览，等原图加载完成再查看细节。",
        en: "The current frame stays visible until the next one is ready. When you pause, the preview stays on screen while the original loads.",
      },
    },
    {
      icon: "sparkles",
      title: { zh: "查看开源依赖", en: "Browse open-source dependencies" },
      description: {
        zh: "「关于」页的开源依赖分两行滚动。鼠标悬停可暂停单行，点击暂停按钮可停止两行滚动。开启「减少动画」后显示静态列表。",
        en: "Hover over either row on the About page to pause it, or use the pause button to stop both rows. Turn on Reduce motion for a static list.",
      },
    },
  ],
};

export default changelog;
