import type { ChangelogEntry } from "./types";

const changelog: ChangelogEntry = {
  version: "2.3.2",
  date: "2026-12-16",
  title: {
    zh: "批量导入时 AI 分析更稳定",
    en: "More reliable AI analysis during bulk imports",
  },
  summary: {
    zh: "修复批量导入后 AI 分析进度可能停在第 40 张的问题（#44）。升级后可保留已完成的分析结果，无需重建图库。",
    en: "Fixed an issue where AI analysis could stall at photo 40 after a bulk import (#44). Your completed results are preserved. No library rebuild is needed.",
  },
  highlights: [
    {
      icon: "zap",
      title: { zh: "减少分析等待", en: "Shorter waits during analysis" },
      description: {
        zh: "批量保存照片颜色数据，减少后台写入任务积压，让 AI 分析结果能更及时地保存。",
        en: "Photo colors are saved in batches so AI results spend less time waiting to be saved.",
      },
    },
    {
      icon: "layers",
      title: { zh: "自动补全颜色数据", en: "Automatic color recovery" },
      description: {
        zh: "颜色数据保存失败时会自动重试。启动时只补全缺失的数据，避免重复写入。",
        en: "Failed color writes are retried automatically. Startup recovery skips colors that have already been saved.",
      },
    },
    {
      icon: "sparkles",
      title: { zh: "暂停后可继续分析", en: "Resume after an early pause" },
      description: {
        zh: "即使在第一批分析结果保存前暂停，也能看到「继续」和「取消」按钮。",
        en: "Resume and Cancel are available even if you pause before the first batch of results is saved.",
      },
    },
  ],
};

export default changelog;
