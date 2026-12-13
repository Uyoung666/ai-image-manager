<div align="center">

# <img src="assets/icons/icon-256.png" alt="" width="40" height="40" align="middle"> AI Image Manager

**让每一张照片，都更容易被找到。**<br>
面向 Windows 的本地 AI 图库。用一句话找照片，浏览视频和 GIF，从一组连拍中挑出最喜欢的一张。

**简体中文** · [English](README.en.md)

[![正式版](https://img.shields.io/github/v/release/Uyoung666/ai-image-manager?style=flat-square&label=Release)](https://github.com/Uyoung666/ai-image-manager/releases/latest)
[![Windows 10 / 11 x64](https://img.shields.io/badge/Windows-10%20%2F%2011%20x64-0078D4?style=flat-square)](#系统要求)
[![MIT 许可证](https://img.shields.io/badge/License-MIT-7357D9?style=flat-square)](LICENSE)

[**下载 Windows 正式版**](https://github.com/Uyoung666/ai-image-manager/releases/latest)　·　[使用指南](GUIDE.md)　·　[功能演示](#主要功能)　·　[更新日志](https://github.com/Uyoung666/ai-image-manager/releases)　·　[反馈问题](https://github.com/Uyoung666/ai-image-manager/issues)

[![中文主界面，搜索框下展开搜索预设、快捷时间、图库探索和最近搜索，背景为照片网格](assets/readme/v2.3.0/explore-zh.webp)](assets/readme/v2.3.0/explore-zh.webp)

<sub>点开搜索框，从常用预设、某个月份或最近的一次搜索继续浏览。点击图片可放大。</sub>

</div>

## 为什么选择 AI Image Manager

- **不用搬动原片。** 添加已有文件夹就能开始浏览。缩略图、图库数据库和 AI 索引单独保存，原来的目录结构保持不变。
- **用自己的电脑找图。** 中文和英文搜索、相似图片检索、人物分组都在本机运行。正式版附带模型，CPU 即可使用，也可启用 DirectML 加速。
- **可以只选片。** 接上存储卡或移动硬盘，直接从目录开始甄选。需要长期整理时，再把选中的照片加入图库。

> **[v2.3.0 新功能](https://github.com/Uyoung666/ai-image-manager/releases/tag/v2.3.0)**　视频入库、GIF 悬停播放、PK 自由对比。升级后，右键已有文件夹，选择 **重新扫描此文件夹** 即可补录视频。[升级与备份](GUIDE.md#从旧版本升级)

## 主要功能

### 记得画面，忘了文件名

试着搜索 **海边的日落** 或 **雪地里的狐狸**。手边有一张构图接近的样片？把它拖到搜索栏，就能用它找相似照片。

想从一整次旅行中找到某一张？先用文字描述画面，再按日期、相机或镜头缩小范围。搜索结果里的 **标签命中** 和 **语义匹配** 可以分别查看，让你知道一张照片为什么会出现。

[搜索与筛选](GUIDE.md#搜索) · [按命中来源查看](GUIDE.md#按命中来源查看) · [搜索预设与图库探索](GUIDE.md#搜索预设与图库探索)

### 照片、视频与 GIF，同一个图库

在网格中看视频时长，选中一段视频查看分辨率、帧率和编码。鼠标停在 GIF 上就能预览动画，打开大图后可以暂停或拖动进度条。

[![混合图库，选中一段 4K 视频后，右侧显示视频详情，旁边的 GIF 卡片标有动画时长](assets/readme/v2.3.0/library.webp)](assets/readme/v2.3.0/library.webp)

**GIF 也能按内容查找。** 本地 AI 会分析动图的多个画面。视频支持入库和播放，暂不参与图片语义分析。

<p align="center">
  <a href="assets/readme/v2.3.0/gif-hover.mp4"><img src="assets/readme/v2.3.0/gif-hover.webp" width="480" alt="打开演示，鼠标停在网格中央的风暴动图上，移开后恢复封面"></a>
  <br>
  <a href="assets/readme/v2.3.0/gif-hover.mp4">▶ 查看 GIF 悬停播放演示 · 9 秒 · MP4</a>
</p>

[补录和播放视频](GUIDE.md#视频入库与播放) · [GIF 播放与导出](GUIDE.md#gif-动图) · [各类媒体支持哪些操作](GUIDE.md#媒体能力对照)

### 从连拍中挑出最满意的一张

先逐张甄选，再让候选照片两两 PK。排名出来后，如果还在几张照片之间犹豫，选中至少两张，打开 **自由对比**。

[![雪地狐狸自由对比，左侧固定参考照片，右侧切换候选，选定新参考后继续比较](assets/readme/v2.3.0/free-comparison.gif)](assets/readme/v2.3.0/free-comparison.mp4)

[▶ 查看完整演示 · 自由对比与切换参考图 · 13 秒 · MP4](assets/readme/v2.3.0/free-comparison.mp4)

固定左图，用方向键切换右侧候选。看见更喜欢的姿态，点 **设为参考**，就能拿它和其余照片继续比较。只有点击 **保留这张** 才会写入保留决定。

两张人像构图相近，哪张对焦更准？在 PK 中打开 **左右联动**，放大到眼睛附近。拖动一侧，另一侧会跟着移动，方便对照眼神和表情。

[![人像 PK 中开启左右联动，两张构图相近的照片同步放大，拖动一侧时两张照片一起平移](assets/readme/v2.3.0/linked-zoom.webp)](assets/readme/v2.3.0/linked-zoom.mp4)

[▶ 查看完整演示 · 人像 PK 左右联动缩放与平移 · 22 秒 · MP4](assets/readme/v2.3.0/linked-zoom.mp4)

选片完成后，可以复制保留原片及配套的 XMP、ACR 编辑记录交给修图师，也可以导出带水印的 JPEG 副本。

[免导入选片](GUIDE.md#免导入选片) · [自由对比](GUIDE.md#自由对比) · [复制原片与编辑记录](GUIDE.md#原片复制重试与加入图库) · [导出与分享](GUIDE.md#导出分享与水印)

### 从图库看自己的拍摄习惯

哪支镜头用得最多？哪几个月拍得最频繁？在仪表盘中选择时间范围，查看器材、曝光、地点与色彩分布。点击支持筛选的图表项，可以回到对应的照片。

[![数据仪表盘中的年度拍摄趋势、图库健康度和器材使用统计](assets/readme/v2.3.0/dashboard.webp)](assets/readme/v2.3.0/dashboard.webp)

[读懂统计和元数据覆盖率](GUIDE.md#数据仪表盘)

### 更多功能

| 想做的事 | 使用指南 |
| --- | --- |
| 整理照片 | [标签](GUIDE.md#标签管理) · [人物](GUIDE.md#人物管理) · [智能相册](GUIDE.md#相册与智能相册) · [重复检测](GUIDE.md#重复照片检测) |
| 浏览与回顾 | [灯箱](GUIDE.md#灯箱) · [连拍与延时序列](GUIDE.md#序列管理) · [漫游](GUIDE.md#漫游) |
| 管理文件 | [批量改名与转换](GUIDE.md#批量操作) · [重新关联](GUIDE.md#图库来源状态与重新关联) · [回收站](GUIDE.md#回收站) |
| 自定义与分享 | [主题与语言包](GUIDE.md#插件) · [水印](GUIDE.md#水印) · [WebDAV 与 S3](GUIDE.md#云存储) · [快捷键](GUIDE.md#键盘快捷键) |

## 快速开始

在 [GitHub Releases](https://github.com/Uyoung666/ai-image-manager/releases/latest) 的 **Assets** 中选择一个 Windows x64 安装包。

| 下载文件 | 适用场景 | 升级方式 |
| --- | --- | --- |
| **`*Setup.exe`** | 推荐，按当前用户一键安装 | 应用内更新 |
| `.msi` | 自选安装目录，需要管理员权限 | 默认应用内更新，关闭更新组件后手动升级 |
| `.zip` | 解压后直接运行 | 手动解压到新目录 |

1. 安装或解压后启动应用。选择存放图库数据的目录，确认 GPU 和语言设置。
2. 点 **添加文件夹**，先试一个小目录。缩略图出现后就可以浏览。
3. 在侧栏查看 **AI 智能索引** 进度。相关照片处理完成后，在主页输入一段画面描述。

请勿同时安装 Setup 和 MSI。内置中文和英文，日语请下载同版本的官方 `.aim-plugin` 语言包。

[首次使用](GUIDE.md#快速入门) · [升级与备份](GUIDE.md#从旧版本升级) · [常见问题](GUIDE.md#常见问题)

## 系统要求

- **Windows 10 / 11 x64**，建议 8 GB 内存，大型图库建议 16 GB 及以上。建议用 SSD 存放图库数据。
- **GPU 可选**。支持 DirectML 的 NVIDIA、AMD 或 Intel 显卡可加速部分 AI 任务。
- **媒体格式**包括 JPEG、PNG、HEIC、GIF 等 27 种图片扩展名（含相机 RAW），以及 MP4、MOV、M4V、WebM、MKV 和 AVI。RAW 预览依赖内嵌 JPEG，视频播放取决于编码。[完整格式与限制](GUIDE.md#文件格式)

## 隐私、网络与诊断

应用不会自动上传你的照片。更新检查和模型恢复可能需要联网。使用 WebDAV 或 S3 时，主动上传或发布分享页才会向所选服务发送内容。原片可能包含 GPS，公开分享前请核对导出方式和附带字段。

[数据处理与诊断包](GUIDE.md#隐私网络与诊断) · [第三方模型声明](THIRD_PARTY_MODEL_NOTICES.md) · [依赖声明](THIRD_PARTY_NOTICES.md)

## 本地开发

<details>
<summary>开发环境、技术架构与常用命令</summary>

使用 Windows x64、Node.js 22、npm 和 Windows C++ 构建工具。`npm ci` 会为 Electron 重建原生模块。

```bash
git clone https://github.com/Uyoung666/ai-image-manager.git
cd ai-image-manager
npm ci
npm run dev
```

开发环境默认使用项目旁的 `<项目文件夹名>-dev-data`，可通过 `AI_IMAGE_MANAGER_USER_DATA_DIR` 指向独立的测试目录。本地模型需单独准备，参见[模型清单与许可](THIRD_PARTY_MODEL_NOTICES.md)。

| 模块 | 技术 |
| --- | --- |
| 桌面与界面 | Electron、React、TypeScript、TanStack、Tailwind CSS |
| 索引与媒体 | SQLite、Drizzle、LanceDB、Sharp、ExifTool |
| 本地推理 | ONNX Runtime、DirectML、SigLIP、OPUS-MT、YuNet、SFace |

`npm test` 运行 Vitest，`npm run check` 检查格式与 lint，`npm run test:e2e` 运行 Playwright，`npm run make` 构建 Windows 分发包。

[产品文档更新清单](assets/readme/MAINTENANCE.md)

</details>

欢迎[报告问题或提出建议](https://github.com/Uyoung666/ai-image-manager/issues)。提交 PR 时请说明改动目的和验证方法，界面改动请附脱敏截图。也可以从[制作主题插件](docs/plugin-development.md)开始。

[官方网站](https://ai-image-manager.uyoungvision.cn) · [MIT 许可证](LICENSE) · [第三方许可](licenses)
