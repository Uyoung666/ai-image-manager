import type { ChangelogEntry } from "./types";

const changelog: ChangelogEntry = {
  version: "2.3.0",
  date: "2026-12-11",
  title: {
    zh: "视频入库、GIF 动图与自由对比选片",
    en: "Videos, animated GIFs and side-by-side culling",
  },
  summary: {
    zh: "在同一个图库里浏览照片、视频和动图。重新扫描已有文件夹即可补录视频，视频导入默认开启。",
    en: "Browse photos, videos and GIFs together. Video import is on by default. Rescan existing folders to add their videos.",
  },
  highlights: [
    {
      icon: "image",
      title: { zh: "播放视频与动图", en: "Play videos and GIFs" },
      description: {
        zh: "打开视频可查看时长、分辨率和编码，也可使用系统播放器。悬停预览 GIF，在大图中拖动进度条查看细节。",
        en: "Check video duration, resolution and codecs or open the system player. Hover to preview GIFs and scrub through them in the lightbox.",
      },
    },
    {
      icon: "search",
      title: { zh: "按命中来源查找照片", en: "Filter by match source" },
      description: {
        zh: "精确标签可独立找回照片，搜索结果可按标签或语义筛选。AI 会分析 GIF 的多个画面，去重时也能区分首帧相同的不同动图。",
        en: "Exact tags find photos independently of semantic matches. Filter results by source. AI analyzes multiple GIF frames, and duplicate checks distinguish animations with identical first frames.",
      },
    },
    {
      icon: "layers",
      title: { zh: "自由对比 PK 候选", en: "Compare ranked photos" },
      description: {
        zh: "在 PK 结果中选中至少两张照片，固定左侧参考图，逐张切换右侧候选。联动缩放和平移，仔细比较对焦和表情。",
        en: "Select two or more ranked photos. Pin a reference on the left, cycle through candidates on the right and link zoom and pan to compare focus and expressions.",
      },
    },
    {
      icon: "zap",
      title: {
        zh: "改进 AI 分析与图库恢复",
        en: "More reliable AI and library recovery",
      },
      description: {
        zh: "AI 组件加载失败后停止反复重试，正常退出时不再误报崩溃。文件夹移动后保留整理记录，重新关联前可预览匹配结果。",
        en: "AI stops retrying failed component loads. Normal shutdowns no longer trigger false crash reports. Moving folders preserves your organization, with a preview before relinking.",
      },
    },
    {
      icon: "layers",
      title: {
        zh: "随原片复制编辑记录",
        en: "Copy editing sidecars with originals",
      },
      description: {
        zh: "复制前可预览 XMP 和 ACR 文件，并决定是否带上由入选和未入选照片共用的伴随文件。",
        en: "Preview XMP and ACR files before copying and choose whether to include sidecars shared by selected and unselected photos.",
      },
    },
    {
      icon: "image",
      title: { zh: "选择交付内容", en: "Choose what to deliver" },
      description: {
        zh: "原片保留完整元数据。JPEG 副本可设置尺寸和水印，导出图册与分享页可选择附带文件名、拍摄资料和已确认的标签。",
        en: "Originals retain embedded metadata. Set the dimensions and watermark for JPEG copies, and choose which filenames, capture details, and reviewed tags appear in a gallery or share page.",
      },
    },
  ],
};

export default changelog;
