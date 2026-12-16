import type { ChangelogEntry } from "./types";

const changelog: ChangelogEntry = {
  version: "2.3.3",
  date: "2026-12-16",
  title: {
    zh: "大图库导入与 AI 索引性能优化",
    en: "Faster imports and AI indexing for large libraries",
  },
  summary: {
    zh: "减少批量导入时的保存等待和 Windows 文件监听占用（#44、#45）。升级后可继续使用兼容的 AI 索引。",
    en: "Less waiting during bulk imports and fewer file handles on Windows (#44, #45). You can keep using your compatible AI index.",
  },
  highlights: [
    {
      icon: "zap",
      title: { zh: "减少保存等待", en: "Less time waiting for saves" },
      description: {
        zh: "分批保存照片颜色和 AI 分析结果，限制积压。分析中断后会核对未完成的批次。",
        en: "Color data and AI results are saved in batches with a limited backlog. Interrupted batches are checked when indexing resumes.",
      },
    },
    {
      icon: "sparkles",
      title: { zh: "看清保存进度", en: "Track saved results" },
      description: {
        zh: "进度按已保存的结果计算。有结果等待保存时，可查看已推理和待保存的数量。首批保存前暂停也能继续。",
        en: "Progress counts saved results. When saves are pending, you can see how many photos have been analyzed and how many are waiting. You can resume even before the first save.",
      },
    },
    {
      icon: "layers",
      title: { zh: "降低后台占用", en: "Lighter background tasks" },
      description: {
        zh: "Windows 按根目录监听文件变化。分批补齐元数据和生成标签，空闲时整理索引。",
        en: "Windows watches folders at the library root. Metadata and tags are processed in batches, and index maintenance runs when idle.",
      },
    },
  ],
};

export default changelog;
