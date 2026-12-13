<div align="center">

# <img src="assets/icons/icon-256.png" alt="" width="40" height="40" align="middle"> AI Image Manager

**Find the photos you remember.**<br>
A local-first AI photo manager for Windows. Describe a scene to find a photo, browse videos and GIFs in your existing folders, and pick your best shots.

[简体中文](README.md) · **English**

[![Stable release](https://img.shields.io/github/v/release/Uyoung666/ai-image-manager?style=flat-square&label=Release)](https://github.com/Uyoung666/ai-image-manager/releases/latest)
[![Windows 10 / 11 x64](https://img.shields.io/badge/Windows-10%20%2F%2011%20x64-0078D4?style=flat-square)](#system-requirements)
[![MIT License](https://img.shields.io/badge/License-MIT-7357D9?style=flat-square)](LICENSE)

[**Download for Windows**](https://github.com/Uyoung666/ai-image-manager/releases/latest) · [User guide](GUIDE.en.md) · [Demos](#main-capabilities) · [Release notes](https://github.com/Uyoung666/ai-image-manager/releases) · [Report an issue](https://github.com/Uyoung666/ai-image-manager/issues)

[![Home screen with search presets, quick dates, monthly suggestions and recent searches above the photo grid](assets/readme/v2.3.0/explore-en.webp)](assets/readme/v2.3.0/explore-en.webp)

<sub>Open the search box to revisit a saved search, a month in your library or a recent query. Click the screenshot to enlarge it.</sub>

</div>

## Why AI Image Manager?

- **Keep your folders.** Add a folder and browse the originals where they are. The library database, thumbnails and AI index live in a separate data directory.
- **Search on your own PC.** English and Chinese search, image similarity and face grouping run locally. Release builds include the models. Use your CPU or enable DirectML on a compatible GPU.
- **Start with a memory card.** Cull a shoot directly from a folder or external drive. Add just the photos you want to keep to your library later.

> **[New in v2.3.0](https://github.com/Uyoung666/ai-image-manager/releases/tag/v2.3.0)** · Import videos, preview GIFs on hover and compare ranked photos side by side. After upgrading, right-click an existing folder and choose **Rescan this folder** to pick up its videos. [Upgrade and backup guide](GUIDE.en.md#upgrading-from-an-older-version)

## Main capabilities

The demos below use the Chinese interface. The linked guide gives the English control names.

### Find a scene without knowing the filename

Try **sunset by the sea** or **a fox in the snow**. If you already have a photo with the composition you want, drag it into the search bar to find similar shots.

Looking for one frame from a whole trip? Start with a description, then narrow the results by date, camera or lens. Switch between **Tag matches** and **Semantic matches** to see how a photo matched your query.

[Search and filters](GUIDE.en.md#search) · [Filter by match source](GUIDE.en.md#filter-by-match-source) · [Presets and exploration](GUIDE.en.md#search-presets-and-gallery-exploration)

### Photos, videos and GIFs in one library

Check a video's duration in the grid, then select it to see its resolution, frame rate and codecs. Hover over a GIF to play it, or open it to pause and scrub through the animation.

[![A 4K clip selected next to GIFs with duration badges. The details panel shows the video and audio codecs.](assets/readme/v2.3.0/library.webp)](assets/readme/v2.3.0/library.webp)

**Find GIFs by what happens in them.** Local AI analyzes multiple frames of an animation. Videos support browsing and playback but are excluded from image analysis.

<p align="center">
  <a href="assets/readme/v2.3.0/gif-hover.mp4"><img src="assets/readme/v2.3.0/gif-hover.webp" width="480" alt="Open the demo of a storm GIF playing under the pointer and returning to its cover when the pointer leaves"></a>
  <br>
  <a href="assets/readme/v2.3.0/gif-hover.mp4">▶ Preview a GIF on hover · 9 sec · MP4</a>
</p>

[Import and play videos](GUIDE.en.md#import-and-play-videos) · [Play and export GIFs](GUIDE.en.md#animated-gifs) · [Media support](GUIDE.en.md#media-capabilities)

### Pick the best frame from a burst

Review photos one at a time, then rank the shortlist in head-to-head comparisons. Still torn between the top shots? Select two or more ranked photos and open **Free comparison**.

[![A fox in the snow stays on the left as the photographer cycles through candidates on the right, then chooses a new reference](assets/readme/v2.3.0/free-comparison.gif)](assets/readme/v2.3.0/free-comparison.mp4)

[▶ Watch the full demo · Switch candidates and change the reference · 13 sec · MP4](assets/readme/v2.3.0/free-comparison.mp4)

Pin a reference on the left and use the arrow keys to change the candidate on the right. When you find a pose you prefer, choose **Set as reference** to compare it with the rest. Only **Keep this photo** records a keep decision here.

Which of two similarly framed portraits has sharper eyes? Link the views in PK and zoom in. Drag one photo and the other follows, so you can compare focus and expression side by side.

[![Two portraits zoom in together in PK. Dragging one photo pans both views to compare the eyes.](assets/readme/v2.3.0/linked-zoom.webp)](assets/readme/v2.3.0/linked-zoom.mp4)

[▶ Watch the full demo · Compare portraits with linked zoom and pan · 22 sec · MP4](assets/readme/v2.3.0/linked-zoom.mp4)

Hand off your picks with their XMP and ACR sidecars, or export watermarked JPEG copies.

[Import-free culling](GUIDE.en.md#import-free-culling) · [Free comparison](GUIDE.en.md#free-comparison) · [Copy originals and edits](GUIDE.en.md#copy-originals-retry-and-add-to-the-library) · [Export and share](GUIDE.en.md#export-sharing-and-watermarks)

### See how you shoot

Which lens do you reach for most? When do you shoot the most? Pick a date range in the dashboard to explore gear, exposure, locations and colors. Click an interactive chart entry to open the photos behind it.

[![Dashboard showing shooting activity by year, metadata coverage and camera usage](assets/readme/v2.3.0/dashboard.webp)](assets/readme/v2.3.0/dashboard.webp)

[Read the charts and check metadata coverage](GUIDE.en.md#dashboard)

### More to explore

| Task | User guide |
| --- | --- |
| Organize your collection | [Tags](GUIDE.en.md#tag-management) · [People](GUIDE.en.md#people-management) · [Smart albums](GUIDE.en.md#albums-and-smart-albums) · [Duplicates](GUIDE.en.md#duplicate-detection) |
| Revisit your photos | [Lightbox](GUIDE.en.md#lightbox) · [Bursts and time-lapses](GUIDE.en.md#sequence-management) · [Wander](GUIDE.en.md#wander) |
| Manage files | [Batch rename and convert](GUIDE.en.md#batch-operations) · [Relink folders](GUIDE.en.md#library-sources-and-recovery) · [Trash](GUIDE.en.md#trash) |
| Customize and share | [Themes and languages](GUIDE.en.md#plugins) · [Watermarks](GUIDE.en.md#watermarks) · [WebDAV and S3](GUIDE.en.md#cloud-storage) · [Shortcuts](GUIDE.en.md#keyboard-shortcuts) |

## Quick start

Choose one Windows x64 package under **Assets** on [GitHub Releases](https://github.com/Uyoung666/ai-image-manager/releases/latest).

| File | Choose it for | Updates |
| --- | --- | --- |
| **`*Setup.exe`** | Recommended one-click install for the current user | In the app |
| `.msi` | Custom install location, requires administrator access | In the app unless the updater is disabled |
| `.zip` | Running without installation | Extract each update into a new folder |

1. Launch the app, choose a data directory and confirm GPU and language preferences.
2. Click **Add Folder** and try a small folder first. Start browsing as thumbnails appear.
3. Check **AI Smart Index** in the sidebar. Once your photos are indexed, describe a scene in the search bar.

Avoid installing Setup and MSI together. English and Chinese are built in. For Japanese, download the matching official `.aim-plugin` language pack.

[First run](GUIDE.en.md#quick-start) · [Upgrades and backups](GUIDE.en.md#upgrading-from-an-older-version) · [Troubleshooting](GUIDE.en.md#faq)

## System requirements

- **Windows 10 / 11 x64**. We recommend 8 GB of RAM, 16 GB or more for large collections, and an SSD for the library data.
- **Optional GPU**. DirectML can accelerate some AI tasks on compatible NVIDIA, AMD and Intel hardware.
- **Media**. The app recognizes 27 image extensions including JPEG, PNG, HEIC, GIF and camera RAW, plus MP4, MOV, M4V, WebM, MKV and AVI. RAW previews depend on embedded JPEGs. Video playback depends on the codec. [Full list and limitations](GUIDE.en.md#file-formats)

## Privacy, network, and diagnostics

The app never uploads your photos automatically. Update checks and model recovery may use the network. With WebDAV or S3, you choose when to upload files or publish a gallery. Originals may contain GPS coordinates. Review the export options and selected fields before sharing.

[Data handling and diagnostics](GUIDE.en.md#privacy-network-and-diagnostics) · [Model notices](THIRD_PARTY_MODEL_NOTICES.md) · [Dependency notices](THIRD_PARTY_NOTICES.md)

## Local development

<details>
<summary>Build environment, architecture and commands</summary>

Use Windows x64, Node.js 22, npm and the Windows C++ build tools. `npm ci` rebuilds native modules for Electron.

```bash
git clone https://github.com/Uyoung666/ai-image-manager.git
cd ai-image-manager
npm ci
npm run dev
```

Development builds use `<project-folder-name>-dev-data` next to the project. Set `AI_IMAGE_MANAGER_USER_DATA_DIR` to use a separate test directory. Prepare local models separately. See the [model inventory and licenses](THIRD_PARTY_MODEL_NOTICES.md).

| Component | Technology |
| --- | --- |
| Desktop and UI | Electron, React, TypeScript, TanStack, Tailwind CSS |
| Indexing and media | SQLite, Drizzle, LanceDB, Sharp, ExifTool |
| Local inference | ONNX Runtime, DirectML, SigLIP, OPUS-MT, YuNet, SFace |

Run `npm test` for Vitest, `npm run check` for formatting and lint, `npm run test:e2e` for Playwright or `npm run make` to build Windows packages.

[Documentation maintenance checklist (Chinese)](assets/readme/MAINTENANCE.md)

</details>

[Report an issue or suggest a feature](https://github.com/Uyoung666/ai-image-manager/issues). For pull requests, explain the change and how you tested it. Include a redacted screenshot for interface changes. You can also [build a theme plugin](docs/plugin-development.en.md).

[Website](https://ai-image-manager.uyoungvision.cn) · [MIT License](LICENSE) · [Third-party licenses](licenses)
