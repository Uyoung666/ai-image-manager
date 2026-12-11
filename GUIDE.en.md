# AI Image Manager v2.3.0 User Guide

> A local-first photo manager for Windows. Build an index over your existing folders, then search, organize, curate, analyze, export, and share your library.

This guide covers v2.3.0. After upgrading, rescan existing folders to add their videos to the library.

---

## Contents

- [Before you start](#before-you-start)
- [Quick start](#quick-start)
- [Library sources and recovery](#library-sources-and-recovery)
- [Photo browsing](#photo-browsing)
- [Search](#search)
- [Folder navigation](#folder-navigation)
- [AI Smart Index](#ai-smart-index)
- [Custom AI models](#custom-ai-models)
- [Tag management](#tag-management)
- [People management](#people-management)
- [Albums and Smart Albums](#albums-and-smart-albums)
- [Sequence management](#sequence-management)
- [Wander](#wander)
- [Dashboard](#dashboard)
- [Photo culling](#photo-culling)
- [Import-free culling](#import-free-culling)
- [Duplicate detection](#duplicate-detection)
- [Batch operations](#batch-operations)
- [Export, sharing, and watermarks](#export-sharing-and-watermarks)
- [Cloud storage](#cloud-storage)
- [Trash](#trash)
- [Settings](#settings)
- [Privacy, network, and diagnostics](#privacy-network-and-diagnostics)
- [Keyboard shortcuts](#keyboard-shortcuts)
- [FAQ](#faq)

---

## Before you start

AI Image Manager reads the photo folders you choose. It creates a database, thumbnails, vector indexes, local model data, and logs in the application data directory. Importing does not automatically move or copy your original photos.

### Supported systems

- Windows 10 or 11, 64-bit
- x64 processor
- 8 GB RAM recommended; 16 GB or more for large libraries
- SSD recommended, with space for derived data
- DirectML GPU optional; unsupported systems use CPU

Actual timing depends on image format, dimensions, storage, system load, and hardware. The recorded observations are below, rounded to whole seconds:

| Workload | Import | AI embedding | Total |
| ---: | ---: | ---: | ---: |
| 1,000 photos | 30 seconds | 32 seconds | **62 seconds** |
| 10,000 JPG photos in one day | about 340 seconds (5m 40s) | about 746 seconds (12m 26s) | **about 1,086 seconds (18m 06s)** |

The one-day 10,000-photo run included import, thumbnail/EXIF/hash preparation, and SigLIP embedding; derived test data was removed afterward. These measurements come from an earlier version. Timing varies with hardware, library contents, and image format.

### File formats

The app accepts JPG, JPEG, PNG, WebP, AVIF, TIFF, TIF, HEIC, HEIF, GIF, BMP, ICO, plus camera RAW formats including CR2, CR3, NEF, NRW, ARW, SRF, SR2, DNG, ORF, RW2, RAF, PEF, RWL, 3FR, and RAW: 27 extensions in total.

Video import is on by default for MP4, MOV, M4V, WebM, MKV and AVI. You can turn it off in Settings. If the app cannot play a particular codec, open the video in the system player.

Hover over a GIF in the gallery or search discovery cards to preview it. Pause or scrub in the lightbox. AI indexing analyzes multiple frames. Static exports use a representative frame. Export the original to keep the animation. For mixed selections, check how many items the action will process or skip.

HEIC / HEIF use built-in offline decoding without additional system codecs for imports, thumbnails, full previews, AI analysis and face processing. Primary-image selection, orientation and color are handled, and 10-bit HEIF is converted for display and analysis; not every HEIF encoding variant is supported. Imports reuse model input caches to reduce repeated decoding. AI progress updates per photo and distinguishes decoding, model and inference failures.

RAW thumbnails, previews, and AI analysis primarily use embedded JPEG previews read with ExifTool. RAW files without a usable embedded preview may have limited support.

---

## Quick start

### Upgrading from an older version

Quit the app and back up its data directory before upgrading. Keep the existing data directory and original photo folders. For a manual upgrade, download the matching installer from [GitHub Releases](https://github.com/Uyoung666/ai-image-manager/releases/latest) and install over your existing copy. For ZIP builds, extract the new version into a new directory and keep using the existing data directory.

- **v2.2.4 and v2.2.5** report “Redirect was cancelled” when the updater follows a GitHub download redirect. Upgrade manually once. Use the same steps if you run into the download error.
- **Setup and MSI installations with the updater enabled** can check for updates under **Settings → Software Update**. The app selects an available package for your installation. Upgrade ZIP builds and MSI installations with the updater disabled manually.
- The app migrates an existing library database as needed when it opens. For libraries that still need the source schema introduced in v2.2.9, the app saves a `pre-library-reliability-*.db` database snapshot under `data/backups/` in the app data directory before migrating. Background checks then verify sources and fill in file fingerprints in batches.
- Source status updates as checks progress. You can normally keep using the existing AI index. When photo content changes, the app refreshes that photo as needed. If the app reports an incompatible index, follow [Index upgrades and rebuilding](#index-upgrades-and-rebuilding).
- To return to an earlier app version, quit the app and restore a pre-upgrade backup compatible with that version. The automatic snapshot contains only the database. Use a pre-upgrade backup of the app data directory for a complete restore.

### 0. Choose an installation method

- Download `Setup.exe` for a one-click per-user installation with in-app updates. This is the recommended option for most users.
- Download the `.msi` when the program itself must be installed on another drive. Its auto-update component is installed by default. MSI installs system-wide and requires administrator access.
- Do not install both packages. Existing `Setup.exe` users should keep using in-app updates and do not need to migrate to MSI.

The program installation directory contains the app itself. The data directory selected during first-run onboarding contains the database, thumbnails, vector indexes, logs, and models. Changing one does not automatically change the other.

A ZIP build runs after extraction. Setup and MSI installations with the updater enabled can check for newer stable releases under **Settings → Software Update**. To restore in-app updates on an older MSI installation with the updater disabled, install the newer MSI over it and enable the Auto Update component in the installer.

### 1. First-run onboarding

The first-run flow covers:

1. **Data directory**: choose where the database, thumbnails, vector indexes, logs, and models are stored.
2. **GPU acceleration**: detect DirectML and decide whether to enable it.
3. **Finish**: choose Chinese or English and enter the home page.

The release package includes the AI models required by the current version, so a normal first launch does not need an additional download. If a model is missing or fails verification, the app may request a recovery download, which requires network access.

Do not close the app while the data directory is being migrated. The interface and index state refresh after migration completes.

### 2. Add a photo folder

1. Click **Add Folder** on the home page.
2. Choose a folder containing photos, or drop a folder into the window.
3. Let the import queue process the files.

The queue scans supported extensions, reads basic information and EXIF, creates thumbnails, and prepares AI tasks. Import runs in the background, so processed photos can be viewed while the queue continues.

The app records the selected folder and watches for later changes. New or changed files enter incremental processing. If a file cannot be found, its record, manual tags, favorites, albums and culling history remain in the library.

### Library sources and recovery

Open **Settings → Library sources**. The source notice on the home page also opens this page. **Resolve in settings** in photo details or previews takes you directly to the affected photo. Issues are grouped by source folder. Choose **View affected photos** to see the list and search by filename or path.

| Status | What to do |
| --- | --- |
| Offline | Reconnect the drive, then click **Check connection**. Cached previews remain available. |
| Missing | The source is reachable, but the photo is absent from its recorded path. Choose a new location, or remove the record after confirming that the file is missing. |
| Inaccessible | Restore device access or file permissions, then check again. |
| Refresh failed | Restore access to the original and click **Retry update**. Paused AI work waits until you resume indexing. |

You can also use **Check all sources** or check a single original from its photo card. A single-photo check verifies the recorded path. The app shows a placeholder when no preview is cached, and needs the original file to export it, move it, rename it, or upload it. Use **Regenerate preview** when the card offers it after a preview failure.

1. If a path or drive letter changes, click **Choose new location** on the source folder or photo card and select the corresponding folder or file.
2. Review the old path, new path, and match status. A matching full content hash verifies the file. If the library lacks a reliable earlier fingerprint, check the file yourself and explicitly confirm the match. Resolve any content mismatch, path conflict, or original still present before applying the change.
3. Click **Update library locations** to save. This changes the paths recorded in the library. The preview expires after 10 minutes. Check again if files or records change, the preview expires, or the app restarts.

Checks and relink jobs continue if you leave Settings. Return during the same app session to see undismissed results or a preview awaiting confirmation. You can cancel checks and verification before saving starts. Once saving begins, wait for the result. Source statuses already updated may remain after you cancel a check.

The app automatically keeps the original photo record after a move only when the old file is confirmed missing and its full hash identifies a unique match. Review any ambiguous candidates. Separate copies with identical content keep separate records. When a photo is overwritten at the same path, the app keeps manual organization and refreshes EXIF, previews, and AI analysis. Older vectors are excluded from similarity searches during refresh. Review affected face confirmations and culling decisions against the new content.

For a confirmed missing photo, choose **Remove missing record** on the photo card. Review the affected tag, album, face, and culling links before confirming. This action removes a library record. See [Trash](#trash) for photos you deleted in the app.

### 3. Read import progress

The home page and sidebar show scanning and AI status. Import, thumbnail creation, and AI embedding are separate phases: photos can be browsed before AI is ready, while semantic and image search require the relevant index.

### 4. Recommended first workflow

1. Add a small folder and confirm that paths and previews look correct.
2. Check EXIF and RAW previews on several photos.
3. Start AI indexing and wait for the progress to settle.
4. Verify semantic search and image search.
5. Add more year, project, or client folders.
6. Run people recognition, duplicate detection, sequence detection, or culling as needed.

---

## Photo browsing

Selecting a photo reveals its position when needed; closing details preserves your current browsing position. Sequence selection and arrow-key navigation reveal the target frame within its group, and paused playback keeps the current frame.

### Main interface

- **Sidebar**: all photos, folders, tags, albums, people, duplicates, culling, dashboard, trash, and settings.
- **Search bar**: semantic search, filename search, image search, and precise filters.
- **Photo grid**: a virtualized masonry gallery grouped by date and loaded as needed.
- **Bottom action bar**: favorites, albums, export, rename, convert, share, and delete actions for selected photos.

The toolbar supports sorting by capture date, filename, and file size. Adjusted gallery column width is remembered.

### Selecting photos

| Action | Method |
| --- | --- |
| Single selection | Click a photo |
| Multi-selection | `Ctrl` + click |
| Range selection | `Shift` + click |
| Select all | `Ctrl + A` |
| Marquee selection | Drag over empty grid space |
| Clear selection | Click empty space or press `Esc` |

Use the bottom action bar or the context menu after selecting photos. Before delete, move-to-trash, or batch rename actions, confirm the selection count.

### Photo detail panel

Press `I` or use the detail action to open the right panel. It can show:

- Filename, path, dimensions, size, and capture time
- Camera, lens, focal length, aperture, shutter, ISO, and GPS EXIF
- Tag management and AI tag suggestions
- People relationships and related status

The panel can be resized. Long paths and filenames are truncated with the full value available on hover or focus.

### Quick preview

Select a photo and press `Space`:

- `←` / `→` moves between photos
- See filename, dimensions, and date
- Drag the photo to another application
- Copy the image or reveal it in File Explorer
- Press `Enter` to open the lightbox

### Lightbox

Double-click a photo, or press `Enter` from quick preview:

- `Space` plays or pauses the slideshow. You can set the playback interval.
- Scroll to zoom, drag the photo to pan, or double-click to switch between fit and actual pixels. In the **Zoom** menu, enable **Lock zoom and position** to keep your view while switching photos.
- `R` rotates clockwise; `Shift + R` rotates counter-clockwise
- `0` fits the window; `1` shows actual pixels
- `T` toggles the thumbnail navigator
- `I` toggles the information panel
- Choose **Fullscreen** in the toolbar for immersive viewing. Move the pointer to show the controls again. Press `Esc` to close any open menu or panel, then exit fullscreen.

The lightbox keeps your viewing position while zooming or loading a sharper image. If a cached HEIC preview is available, you can start browsing while the full image loads.

Lightbox actions affect the viewing session and do not rewrite the original file. Rotation and slideshow state are not automatically written to photo metadata.

---

## Search

Combined queries and filters use stable pagination. Library and tag changes refresh affected results, while obsolete requests are cancelled to keep delayed responses from replacing the current search.

The home search bar supports several modes. Date, tag, and EXIF constraints can be combined with a search.

### 1. Semantic search

Enter a natural-language description, for example:

- `落日海滩`
- `秋天的红叶`
- `猫咪特写`
- `sunset by the beach`

The local AI converts the text into a query vector and returns photos ranked by visual-semantic relevance.

Semantic search requires the image and text indexes. If AI is still processing, the model is unavailable, or the vector database is being repaired, the app shows the current state. Filename, tag, people, and metadata search remain available.

### 2. Image search

Drop a reference image into the search bar, or click its image button and choose a file. The app computes visual features for the reference and searches photos with existing vectors.

The reference image does not need to be imported first. Clear the reference image to return to normal search.

### 3. EXIF and precise filters

Click the filter button to combine:

- Capture date range
- Camera and lens model
- Minimum and maximum ISO
- Minimum and maximum aperture
- Minimum and maximum focal length
- Available format, tag, and favorite filters

Active conditions appear as filter chips and can be removed individually or cleared at once. Click empty toolbar space to close the EXIF filter panel.

Use `YYYY-MM-DD` for dates. Photos without the relevant EXIF are not assigned an invented capture date; interpret results together with metadata coverage.

### 4. Filename wildcards

Useful for camera originals, export batches, and naming templates:

| Example | Meaning |
| --- | --- |
| `IMG_*.jpg` | JPG files beginning with `IMG_` |
| `*2025*` | Filenames containing `2025` |
| `DSC_00??.ARW` | ARW files with two characters after `DSC_00` |

### 5. Global search

Press `Ctrl + K` to search across:

- Photos, folders, and filenames
- Tags and albums
- People
- Settings and feature destinations

Global search is for fast navigation and is separate from the full semantic search on the home page.

### Search history

Focus the search field to see recent text queries and reference images. Select an entry to search again, delete one or clear all. Image history depends on the original reference file; choose it again if it moved or is offline. History stays on this device and is excluded from diagnostic bundles.

Settings let you hide history and stop recording or using it for recommendations and retain 5, 10, 20, 50 or 100 entries (default: 5). Disabling recording does not clear existing entries. Reducing the limit requires confirmation before older entries are trimmed.

### Search presets and gallery exploration

Save text queries and filters as presets, then rename, delete or apply them again. The preset bar supports horizontal scrolling. Returning to the gallery restores search and browsing position; tag edits and background refreshes preserve the browsing anchor.

Gallery exploration offers themed recommendations that you can open or refresh. Local AI semantic and image search may return biased or incomplete results. Check originals and precise filters; relevance scores are not factual judgments.

---

## Folder navigation

The sidebar folder tree follows the real directory hierarchy of indexed folders. Parent folders aggregate photo counts from their children.

### Folder appearance

Folder appearance is an in-app setting and does not modify directories on disk:

1. Right-click a folder in the sidebar.
2. Select **Folder Appearance**.
3. Choose a color and icon badge.
4. Save.

If a source moves, goes offline, or loses a file, the library updates the source status and retains its photo records and organization. Use [Library sources and recovery](#library-sources-and-recovery) to check a source, relink a file, or review the impact before removing a confirmed missing record.

---

## AI Smart Index

### What AI indexing does

AI indexing uses local vision models to create image vectors for semantic search, image search, visual duplicate detection, and some AI tag features. Computation runs on your computer by default.

### Index states

| State | Meaning |
| --- | --- |
| Not started | Start AI Indexing is available |
| Running | Progress is shown; pause or cancel is available |
| Paused | Completed results are kept and processing can resume |
| Complete | New photos can be indexed incrementally |
| Needs repair | The vector database or model state needs a retry or rebuild |

Import and AI indexing are separate. After adding a new folder, prefer incremental indexing instead of reprocessing completed photos.

### Index upgrades and rebuilding

v2.2.9 migrates the database at startup and can continue using the existing AI index. The app refreshes individual photos when their content changes and respects your AI pause setting. To regenerate older AI results on demand, use **Settings → AI Index → Rebuild AI Index**.

If the app reports an incompatible older AI index, open **Settings → AI Index → Rebuild AI Index**. Semantic search and image search are unavailable while the existing index is incompatible; filename, tag and person searches remain available. Rebuilding preserves original images, manual tags and favorites, and does not require importing your photos again. Processing time depends on your library and hardware.

### GPU acceleration

DirectML can be used for image embedding and face recognition:

1. Detect the GPU in step 2 of onboarding, or open **Settings → Acceleration**.
2. Click **Detect GPU**.
3. Enable the setting if DirectML is available.
4. Restart the indexing task for the change to apply.

If probing fails, the GPU is unsupported, or runtime execution fails, the app falls back to CPU. The speedup depends on the GPU, driver, image set, and concurrency; a result from one device is not a universal guarantee.

### Bundled models

The release includes the following local models. Their responsibilities are separate: standard semantic and visual retrieval is provided by SigLIP (with OPUS-MT translating Chinese queries when needed), while the people-recognition pipeline uses YuNet + SFace.

| Model | Capabilities | Used for | Does not do |
| --- | --- | --- | --- |
| **SigLIP Base Patch16-224** | Image and text embeddings in one 768-dimensional, L2-normalized vector space | Chinese/English text-to-image search, image-to-image search, AI tag suggestions, visual duplicate detection, and similar-photo candidate groups | Image generation, photo editing, OCR, or face recognition |
| **OPUS-MT Chinese to English** | Local Chinese-to-English query translation | Converts Chinese search terms before they enter SigLIP text embeddings for Chinese semantic search | Image generation, image/face feature extraction, or general-purpose translation |
| **YuNet** | Face detection and five-point facial-landmark localization; outputs face boxes and locations | Finds faces and supplies locations/landmarks to the people workflow | Identity recognition, general image embeddings, or semantic search |
| **SFace** | 128-dimensional face embeddings | Face similarity, people clustering, and people management | Face detection, general image embeddings, or text-to-image search |

See [THIRD_PARTY_MODEL_NOTICES.md](THIRD_PARTY_MODEL_NOTICES.md) for sources, versions, purposes, and licenses.

### Current standard model capabilities

The current standard embedding adapter is `siglip-v1-base-patch16-224` (SigLIP Base Patch16-224). It provides:

- Image and text embeddings in one 768-dimensional, L2-normalized vector space.
- Text-to-image search for Chinese and English natural-language queries.
- Image-to-image search based on visual similarity.
- Image/label similarity for AI tag suggestions.
- Visual duplicate detection and visually similar candidate groups.

The standard model uses updated image preprocessing and index fingerprints. Semantic retrieval policies have dedicated regression coverage; tag and visual duplicate thresholds remain under further validation, so the new vector space is not considered fully recalibrated. Chinese queries may be translated to English locally by OPUS-MT before entering the text-to-image flow; people-related capabilities are handled separately by YuNet (detection and landmarks) and SFace (face features). Model results support retrieval and assisted organization and should still be reviewed against the actual photo content.

### Custom AI models

The current release uses **SigLIP v1** as its standard embedding model. External model import, model switching, and user-facing model downloads are not available.

The project keeps a pluggable model-adapter layer for future extensions. A future adapter can connect an external model without changing the database schema, changing search business logic, or increasing the default installer size, provided the model is properly adapted and calibrated.

A custom model must provide:

- Image and text embedding
- Fixed vector dimensions and normalization rules
- A model artifact manifest with SHA-256 values
- Image preprocessing and output configuration
- A stable model fingerprint
- An independent threshold profile
- A vector index isolated from the active model

After changing models, the old vector store cannot be reused directly. A new vector index must be built and matched to the model fingerprint. An uncalibrated custom model is not used for automatic tag acceptance or duplicate-photo confirmation.

This release exposes the extension foundation only. It does not provide a custom-model UI, model download flow, or bundled support in the installer. Custom model integration is a developer capability; placing model files in the `models` directory does not enable them.

---

## Tag management

### Add tags

Use any of these methods:

1. Drag photos onto a tag in the sidebar.
2. Search for or create a tag in the detail panel.
3. Use AI tag suggestions or the batch generation action.

Tags are stored as application organization data and are not automatically written into the original image files.

### Tag hierarchy

Right-click a tag and choose **Create Child Tag**. For example:

```text
Travel
├─ Japan
├─ Seaside
└─ Autumn
```

### AI tag suggestions

In the photo detail panel, click **Analyze Suggested Tags**:

1. Wait for the local model to analyze the image.
2. Review the suggestions and confidence values.
3. Click a suggestion to confirm it, or close the panel without applying it.

Suggestions remain available after analysis so you do not need to re-run it immediately.

---

## People management

People recognition uses local face detection and feature clustering. It is an organization aid; review before merging people or applying batch actions.

### Start face detection

1. Open **People** from the sidebar.
2. Click **Start Face Detection**.
3. Wait for detection, feature extraction, and clustering to finish.

Progress is shown during the scan. DirectML is optional, with automatic CPU fallback.

### Manage people

| Action | Method |
| --- | --- |
| Name | Edit the name on a people card and press Enter |
| View photos | Click a people card |
| Merge | Select multiple people and choose **Merge People** |
| Hide | Use the more-actions menu on a people card |
| Remove from person | Select photos in the person detail and remove the relationship |
| Reclustering | Run clustering again without scanning every photo |
| Rescan | Clear the current face results and detect again |

Lighting, angle, occlusion, face size, and image quality affect grouping. Correct mistakes with merge, split, removal, or reclustering.

---

## Albums and Smart Albums

### Regular albums

On **Albums**, click **New Album** and enter a name and optional description. Add photos by:

- Selecting photos on the home page → bottom action bar → **Add to Album**
- Right-clicking photos → **Add to Album**
- Dragging photos to an album in the sidebar

Albums store application relationships and do not copy original files.

### Smart Albums

Smart Albums match photos using rules instead of a manually maintained member list. Available rules include dates, camera, lens, tags, focal length, aperture, ISO, and format.

To create one:

1. Click **New Smart Album**.
2. Enter a name and description.
3. Add one or more matching conditions.
4. Review the live match count.
5. Save.

Common presets include the last 7 days, last 30 days, this year, and this day last year. Photos missing a field required by a rule do not match that rule.

---

## Sequence management

Sequences organize burst and timelapse photos and reduce repetitive browsing.

### Detect sequences

1. Open **Settings → Sequence Detection**.
2. Choose Strict, Balanced, Relaxed, or Custom.
3. Return to the photo or sequence view and click **Detect Sequences**.
4. Wait while the app groups candidates using capture rhythm and visual similarity.

Strict favors fewer false positives. Relaxed favors recall. Balanced is the default.

### Photo and sequence views

Switch between **Photos** and **Sequences** on the home page to browse individual photos or sequence cards. Returning from sequence details restores the list position and highlights the recently viewed sequence. Folder changes, photo-attribute refreshes and favorite changes keep sequence relationships and selections synchronized.

### Continuation suggestions

Open **Continuation suggestions** in the home sequence view to review segments that may belong to the same timelapse. Suggestions use camera and lens information, capture rhythm and boundary images. Preview both segments and their gap before confirming a merge.

The scope is all photos or the current folder and its subfolders; search, tag and favorite filters do not narrow the merge. Every photo in both segments is included. The result is manually locked and preserved during automatic detection. Suggestions that become stale or are handled in another window are refreshed.

### Review and adjust

Open a sequence to:

- Expand all frames
- Play the sequence
- Select or accept a recommended representative photo
- Reorder frames
- Split the sequence from a selected frame
- Return to the normal photo view

Sequence detection creates in-app relationships only. It does not delete photos or modify files in the source folder.

---

## Wander

Wander helps rediscover the library when you are not running a specific search.

### Start manually

Open **Settings → Wander** and click **Start Now**. Wander requires at least two available photos.

### Automatic idle Wander

Enable **Wander when idle**, then choose:

- Idle time: 10, 15, or 30 minutes
- Presentation: parallax photo wall or slideshow, with a preview in settings
- Parallax flow speed: slow, normal, or fast; slideshow interval: 3, 5, or 10 seconds
- Content mode: automatic rotation, time capsule, theme, rediscovery, or hamster wheel

Automatic Wander starts only while the app is visible, no dialog is open, and no background task is running.

### Save a round

Pause or exit at any time. Choose **Save Round as Album** to store the current selection as a regular album. Photos are organized, not copied.

---

## Dashboard

Open **Dashboard** for library statistics and shooting insights. Choose all time, this year, the last 12 months, or a custom date range.

| Area | Contents |
| --- | --- |
| Overview | Photo count, selected range, date coverage, and library health |
| Gear | Brand, camera, and lens distributions |
| Exposure | Focal length, aperture, ISO, shutter, and exposure mode |
| Technique | Focus, metering, white balance, drive mode, and other available EXIF |
| Time | Year, month, date, and time-of-day patterns |
| Places and color | GPS map, color coverage, hue, and saturation |

Click a chart category, bar, or color to drill down to matching photos on the home page. Missing EXIF or advanced metadata lowers chart coverage but does not affect normal browsing.

---

## Photo culling

Culling is useful for travel, events, burst sets, and pre-edit selection. Open **Culling** from the sidebar and click **New Cull**.

### Create a session

Choose:

- A session name, such as “Hokkaido selection”
- A source folder or photos selected on the home page
- **PK / Duel** or **Curate** mode
- Quick, Standard, or Fine PK strategy
- Sort by time or similarity

### PK / Duel mode

Compare two photos side by side:

- `←` record a win for the left photo
- `→` record a win for the right photo
- `Space` or `↓` skip
- `D` mark a draw
- `Ctrl + Z` undo
- `+` / `-` zoom
- `0` fit to screen
- Scroll to zoom, drag to pan, double-click to toggle actual pixels

Compatible photos can link zoom and pan. Enable **Keep view when switching** to reuse the same position on compatible pairs. Hold Shift while using the mouse to adjust one side. The quality badge shows whether the displayed resource is a preview or the original. Comparisons produce an Elo ranking. If a library photo becomes temporarily unavailable, retry or view the current results while the round remains active. After a round ends automatically, use **Undo last PK decision** in results to reopen it.

### Curate mode

Review one photo at a time:

- `→` keep
- `←`, `↓`, or `Space` reject
- `S` skip similar photos
- `Ctrl + Z` undo

Zoom, pan, EXIF review, and actual-pixel inspection work the same way as in PK mode.

### Process results

The result view supports:

- Sorting by rating, status, or date
- Select at least two ranked photos for **Free comparison**. Use the arrows to switch candidates. **Set as reference** advances to the next unseen candidate when one remains and swaps sides when comparing two photos. Use the top toolbar to adjust the view. In a narrow window, open **View settings** for the switches. Press `?` for shortcuts. **Keep this photo** records the selection.
- Entering a count and marking Top-N as kept
- Batch keep, reject, album, and export actions
- Moving rejected photos to the 30-day trash
- Duplicating or deleting a culling session; deleting a session does not delete photos

Earlier culling decisions remain in the session history. If a library culling result flags photos whose content changed, click **Review again** to start a separate curation session for photos whose sources are available and whose refresh is complete. Photos that are still pending are skipped, and the earlier session and decisions remain intact.

---

## Import-free culling

Use **Import-free culling** in the sidebar or culling page, or drop a folder onto the culling list. Select a local folder, memory card or external drive. No library import or AI indexing is required. Existing watchers and AI settings still apply if the source is already managed by the library.

### Choose a workflow and review results

Choose **Curate**, **Direct PK**, or **Curate then PK**. The default uses the folder name and Curate. Start after the first usable photo is discovered while scanning and previews continue in the background. PK workflows remember the quick, standard or fine comparison strategy. Projects save decisions and comparison progress automatically.

**Direct PK** shows the PK and Results pages. New culling tasks and PK rounds skip GIF files.

The combined workflow compares only keepers; unreviewed photos are excluded when Curate ends early. With fewer than two keepers, go directly to results. Results show final selections and individual PK rounds. Start a new round from a selected subset if needed. Comparisons alone do not change the final keep list. Explicitly applying the top N changes only that round's candidates and supports undo; photos outside the round stay unchanged. Non-participants have no rank for that round.

### Offline previews and source recovery

Wait until all offline previews are ready before disconnecting the source. Cached previews and decisions remain available after reopening; unprepared photos show placeholders. Original detail inspection and copying require the source. RAW uses embedded previews and displays their actual resolution rather than full RAW decoding.

If the drive letter or root folder changes, use **Relink source**, inspect verification results and confirm. Matching full hashes establish identity; lightweight matches require explicit confirmation. Missing, changed or insufficiently verified files keep their records and decisions. **Check for new photos** discovers additions without resetting decisions.

### Copy originals, retry and add to the library

Choose **Copy kept originals**, or copy selected photos from results. Review the destination, original, XMP and ACR counts, total size, and unavailable files. For `IMG.NEF`, the app looks for `IMG.NEF.xmp`, `IMG.xmp` and `IMG.acr` in the same folder. If both `IMG.NEF` and `IMG.JPG` are selected, each shared sidecar is copied once. If only one is selected, choose whether to include or skip each group. The task manifest lists sidecars skipped by choice. Save edits stored only in an editing catalog to sidecars before copying. Other names and formats, such as numbered darktable edits and `.pp3` files, require separate handoff.

The output keeps relative paths, filenames and original bytes. Review the updated preview if the source, files or destination change before copying starts. SHA-256 verification checks each copied source and destination file.

The destination cannot be inside the source folder. The file list is fixed when the task starts. Cancellation keeps completed files. Retry the original task after insufficient space, permission errors, source loss or interruption; completed files are checked and conflicting or modified targets are not overwritten. Relinking does not rewrite old copy task source paths; create a new task for a new source. If the destination is already watched by the library, confirm that its existing import behavior remains active.

If some source folders are offline during inspection, you can still copy from the available folders. After reconnecting, create a new task to include any XMP or ACR files that could not be discovered earlier.

**Add to library** is separate. Choose verified output or available originals and confirm the exact list. Only those files are imported, with folder entries for navigation; this does not add automatic scanning or watching. AI processing then follows the existing library settings.

### Archive, restore and clean up

Folder projects and library sessions share the culling list. Archive either from its card or inside the task and use the notification to undo. Completion does not automatically archive tasks. In **Settings → Archived culling**, search, open or restore tasks. Opening an archived task does not restore it; explicit restoration returns it to the regular list.

**Clear archives** confirms the total across all archived tasks, including those hidden by search. It permanently removes culling records, comparison progress and project previews while retaining originals, copied output and library photos. Tasks restored or re-archived after confirmation are skipped. Failed items remain for retry.

The project menu also offers renaming, preview cleanup and deletion. Preview cleanup preserves decisions and allows later preparation. Deleting a project removes records and managed previews while retaining source files, output and photos already added to the library.

---

## Duplicate detection

### Scan

Open **Duplicate Photos** and start a scan. Exact duplicates can be reviewed without AI indexing; visually identical and visually similar groups require the relevant perceptual or AI analysis.

### Match types

| Type | Meaning |
| --- | --- |
| Exact duplicate | File contents are identical |
| Visually identical | The visual model considers them the same image, though files may differ |
| Visually similar | Could be a burst, crop, edit, or alternate export |

Visual similarity is not permission to delete. Review size, EXIF, sharpness, and intended use before choosing a keeper.

### Cleanup workflow

1. Open a duplicate group.
2. Keep at least one photo.
3. Remove false positives or ignore the group.
4. Click **Clean Up** and verify the count and estimated space.
5. Confirm; selected files move to the app trash instead of being immediately destroyed.

---

## Batch operations

After selecting multiple photos, the bottom action bar provides:

| Action | Shortcut | Description |
| --- | --- | --- |
| Favorite | `F` | Toggle favorite state |
| Add to album | — | Add to an existing or new album |
| Export | `Ctrl + Shift + E` | Package originals or JPEG copies in a ZIP |
| Batch rename | `F2` | Generate names from a template |
| Convert | `Ctrl + Shift + C` | Convert to JPG, PNG, WebP, or AVIF |
| Delete | `Delete` | Move to the app trash |

Batch tag editing adds or removes tags from selected photos. Check the selection scope and count before applying changes. The success notification offers undo; partial failures or conflicts with later edits are reported. Batch soft deletion also offers immediate undo, and photos can still be restored from Trash.

The album picker remembers the recent destination. Export remembers format, quality, maximum width and the option to open the output folder on completion; check settings before each export.

### Batch rename tokens

- `{yyyy}`, `{mm}`, `{dd}`: capture date
- `{camera}`: camera model
- `{iso}`, `{focal}`: ISO and focal length
- `{index}`, `{index:N}`: sequence number and optional width
- `{orig}`: original filename
- `{ext}`: extension

Presets include `Date_Camera_Index`, `Date_Index`, `Original_Date`, and `Date_Original`. Batch rename changes filenames on disk; review the preview and conflict warnings before applying it.

---

## Export, sharing, and watermarks

### ZIP export

Press `Ctrl + Shift + E` or use the bottom action bar:

- **Original** packages the source files byte for byte, retaining embedded metadata such as GPS.
- **JPEG copies** lets you set quality, keep the original dimensions or limit the width, and apply a saved watermark. The JPEG files omit embedded capture metadata and GPS from the sources.

JPEG copies of RAW photos use the resolution of their embedded previews. Choose Original to deliver the full sensor data.

JPEG copies use sequential filenames by default. The gallery omits capture details and tags by default. You can include original filenames, capture dates and camera settings, and tags you added or personally confirmed. If a photo fails to export, the dialog identifies the photo and preserves any ZIP already at the destination.

### HTML share page

The share action creates a single-file HTML page with JPEG previews and publishes it to a configured WebDAV/S3 provider. The page uses numbered filenames and omits capture details and tags by default. The share dialog previews which details will be included.

Each page can hold up to 64 MiB of encoded previews and selected details. Split larger selections across multiple pages.

Access control and retention after cloud publication are controlled by the provider. Review location, people, and client metadata before publishing a page to an untrusted space.

### Watermarks

Open **Settings → Watermark** to:

- Choose a text or image watermark
- Use nine anchors or drag the preview to position it
- Adjust margin, opacity, font size, or image scale
- Enable the watermark to apply it by default to JPEG copies. You can change the selection for each export.

---

## Cloud storage

### Providers

- **WebDAV**: compatible with Nutstore and other WebDAV services.
- **Amazon S3 / S3-compatible storage**: supports custom endpoints, buckets, and access credentials.

### Configure a provider

1. Open **Settings → Cloud Sync**.
2. Click **Add Configuration**.
3. Choose WebDAV or S3.
4. Enter the URL, bucket, account, credentials, and related fields.
5. Click **Test**, then save.

### Upload and share

After configuration, use a photo selection, context menu, or share dialog to start an upload. Saving cloud settings does not upload the library automatically.

Provider permissions, encryption, access controls, costs, and privacy policies are controlled by the provider. Never expose access keys, secret keys, or WebDAV passwords in an Issue, log, or screenshot.

---

## Trash

Deleting a photo in the app first moves its record to the app trash for 30 days by default. After that, the app attempts to move verified originals to the Windows Recycle Bin.

| Action | Description |
| --- | --- |
| Restore | Restore the photo record to the library. If the source is offline, reconnect it to continue. |
| Move to system recycle bin | End the app retention period early and let Windows manage the file after the app verifies its identity. |
| Empty | Process the app trash in bulk. If the original is confirmed missing, only the trash record is cleared. Items stay pending if the photo changed, its identity cannot be verified, or its source is offline or inaccessible. |

---

## Settings

### Appearance and interaction

- Dark, Light, or Follow System theme
- Chinese / English; Japanese is available after installing the official language pack
- Accent color, UI scale, and reduced motion
- Search sensitivity
- Default sidebar state
- Close behavior: quit, minimize to tray, or ask
- Remember window position and size

### Plugins

Chinese and English are built in. For Japanese, download the matching official `.aim-plugin`, import it under **Settings → Plugins**, confirm installation and select **日本語**. Installing the pack does not automatically change the current language.

Use **Settings → Plugins** to install and manage theme plugins and official signed language packs. Plugins are currently imported from local `.aim-plugin` files; there is no online plugin marketplace yet.

With the built-in **ASCII Ocean** theme and background interaction enabled, move the pointer over exposed ocean background in the main content area to create ripples, or click to make a wider splash. Reduced motion shows a still frame.

#### Install, preview, and enable

1. Click **Install Plugin** and choose a plugin package.
2. Review its name, author, version, compatibility, and requested capabilities before confirming.
3. A newly installed plugin is not enabled automatically and does not replace the current theme.
4. Select a plugin and click **Preview** to try it temporarily; enable it only after you are satisfied.

The settings panel is generated from the plugin's declared controls, such as switches, sliders, colors, select options, and image/video resources. Changes are saved automatically, and you can reset one setting, one group, or all settings.

#### Developer mode

If you are building a plugin, enable **Developer mode** and use **Load Plugin Directory** to load a local source directory. After editing files, click reload manually; the current release does not provide hot reload. Use **Remove Developer Plugin** to remove a directory plugin instead of treating it as a regular package installation.

#### Updates and uninstall

When a plugin is updated, the app preserves its settings, enabled state, and user-selected media resources. If the new version fails to activate, the app rolls back to the last known-good version.

When uninstalling, the confirmation defaults to deleting the plugin settings and app-managed image/video resources as well. Clear the data option to remove only the package and keep the data for a future reinstall.

#### Security

Public plugins provide only approved declarative themes, signed language resources and local media resources. They cannot execute third-party code, read your library, or initiate network access. Images and videos selected by the user are managed by the app; plugins do not receive the original file paths.

If you want to create a plugin, read the [Plugin development guide](docs/plugin-development.en.md) for the directory layout, manifest, resource limits, CLI validation, and packaging rules.

### Storage and indexing

Use **Settings → Storage → Data Directory → Manage library** to create an empty library, open an existing one, or migrate the current library to an empty folder and switch to it. Migration copies library data such as the database, thumbnails, vector index, and models. Original photos stay where they are, and the old library directory is kept by default.

- View the active data directory
- View thumbnail cache size and location
- Clear the thumbnail cache
- View the database location and library source status
- Open [Library sources](#library-sources-and-recovery) to check a source, relink a location, or review the impact before removing a confirmed missing record

### GPU acceleration

Use **Settings → Acceleration** to detect, enable, or disable DirectML. GPU acceleration applies mainly to image embedding and face recognition; restart the indexing task after changing it. Probe or runtime failures fall back to CPU.

### Sequence detection

Use **Settings → Sequence Detection** to choose Strict, Balanced, Relaxed, or Custom. Custom settings include minimum timelapse frames, rhythm tolerance, and visual-distance threshold. Stricter values reduce false grouping; relaxed values may improve recall but require more review.

### Wander

Use **Settings → Wander** to configure idle time, photo interval, automatic activation, and content mode. Automatic Wander runs only while the app is visible, no dialog is open, and no background task is active.

### Software updates

The header update control shows task status, download progress and recovery actions across pages. Interrupted downloads can resume, and update tasks can recover after restarting the app. Follow the prompts for insufficient disk space or damaged caches, then retry. Once downloaded, choose to install and restart.

Software Update shows the time of the last check attempt and the last successful check. If GitHub rate-limits its API, the app tries to fetch the update manifest from GitHub's download endpoint. If the manifest for the selected version asks you to wait, you can retry that version when the countdown ends.

Under **Settings → Software Update**, you can:

- Enable or disable automatic updates
- Enable or disable update reminders
- Check manually
- View download progress
- Restart to install a downloaded update
- Open Releases for a manual download

Update checks and downloads contact GitHub using the Windows system proxy. If a network error occurs, check that the system proxy can reach the GitHub API, Releases, and asset download hosts, then retry or download from the Release page.

### About

About shows the version, license, author, and open-source dependencies. Third-party model licenses are listed in [THIRD_PARTY_MODEL_NOTICES.md](THIRD_PARTY_MODEL_NOTICES.md).

---

## Privacy, network, and diagnostics

### Local processing boundary

Photo scanning, thumbnail generation, EXIF, AI vectors, face features, and search processing run locally by default. The app does not automatically upload photo content.

### When network access may occur

- Automatic updates or a manual update check
- Model recovery after a missing or failed verification
- A user-initiated upload or share to WebDAV/S3
- A user opening GitHub feedback and attaching a diagnostic bundle

### Create a diagnostic bundle

When something goes wrong, open **Settings → Help & Diagnostics**:

1. Describe the last action before the problem and what happened.
2. Choose how often it occurs.
3. Review the collection and privacy explanation.
4. Generate the redacted bundle; select a native crash dump only when it is necessary.
5. Export the ZIP, inspect it, and decide whether to attach it to a GitHub Issue.

A diagnostic bundle may include the app version, Windows/hardware summary, feature state, and redacted recent logs. It does not automatically include photos, databases, EXIF, face/vector data, search terms, or cloud credentials. It leaves the device only when the user exports or submits it.

---

## Keyboard shortcuts

Press `?` to open the in-app shortcut help panel.

### Browsing

| Shortcut | Action |
| --- | --- |
| `Space` | Quick preview selected photo |
| `←` / `→` | Navigate in preview or lightbox |
| `↑` / `↓` | Navigate in the detail panel |
| `Esc` | Close preview, lightbox, or panel |
| Double-click | Open lightbox |

### Selection and actions

| Shortcut | Action |
| --- | --- |
| Click | Select a photo |
| `Ctrl` + click | Toggle multi-selection |
| `Shift` + click | Range select |
| `Ctrl + A` | Select all |
| `F` | Toggle favorite |
| `Delete` | Delete selected photos |
| `F2` | Batch rename |
| `Ctrl + Shift + E` | Export |
| `Ctrl + Shift + C` | Convert format |

### Interface

| Shortcut | Action |
| --- | --- |
| `I` | Toggle the detail panel |
| `[` | Collapse or expand the sidebar |
| `Ctrl + K` | Global search |
| `?` | Shortcut help |

### Culling

| Shortcut | PK / Duel | Curate |
| --- | --- | --- |
| `←` | Pick left | Reject |
| `→` | Pick right | Keep |
| `Space` / `↓` | Skip | Reject |
| `D` | Draw | — |
| `S` | — | Skip similar |
| `Ctrl + Z` | Undo | Undo |
| `+` / `-` | Zoom in/out | Zoom in/out |
| `0` | Fit to screen | Fit to screen |

### Lightbox

| Shortcut | Action |
| --- | --- |
| `Space` | Play/pause slideshow |
| `Esc` | Close a menu or panel, exit fullscreen, or close the lightbox |
| `I` | Toggle details |
| `F` | Toggle favorite |
| `T` | Toggle thumbnails |
| `R` | Rotate 90° clockwise |
| `Shift + R` | Rotate 90° counter-clockwise |
| `0` / `1` | Fit window / actual pixels |

---

## FAQ

### Why are there no search results?

Check the search mode and active filters. Semantic and image search require AI indexing; wait while the sidebar shows processing or continue indexing. Use filename, tag, people, and EXIF filters to verify that the library itself was imported.

### Do I need to download the AI models?

The normal release package includes the models required by the current version. A missing, corrupted, or failed-verification model may trigger a recovery download, which requires network access. If it continues to fail, reinstall and check security-software quarantine logs.

### What happens if a photo is moved?

The app retains the original photo identity and organisation when a source disappears. Open **Settings → Library sources** to check the source and relink the photo or folder. Ambiguous moves require confirmation. Preview the relationship impact before explicitly removing a confirmed missing record.

### Where are the database and thumbnails?

Open **Settings → Storage/Data Directory**. Confirm free space before migration and do not close the app during migration.

### What if people grouping is inaccurate?

Name, merge, hide, or remove incorrect photos from the People page, then use **Recluster** if needed. Lighting, angle, occlusion, face size, and image quality affect results; recognition should be reviewed by a person.

### How can I speed up face recognition or AI indexing?

Detect and enable DirectML in Settings, then restart the indexing task. GPU acceleration depends on supported hardware and task type, and falls back to CPU on failure. SSD storage and additional memory help with large libraries; avoid running several heavy tasks at once.

### Why did duplicate detection find nothing?

Run the basic scan for exact duplicates. Visual-identical and visually-similar groups require perceptual or AI processing. Confirm the selected folder range and wait for AI indexing where necessary.

### Can I delete visually similar photos automatically?

Do not treat visual similarity as proof. Review the group, compare EXIF, sharpness, and intended use, choose a keeper, and then move only confirmed items to trash.

### How long do photos stay in trash?

The app trash keeps photos for 30 days by default. When the retention period ends or you empty the trash, the app moves an original to the Windows Recycle Bin only after verifying its identity. Items stay in the app trash if the original changed, its identity cannot be verified, or its source is offline or inaccessible. Recovery after a move depends on the state of the Windows Recycle Bin and any later actions.

### Why does the app connect to the network?

Typical causes are automatic updates, manual update checks, model recovery, user-initiated WebDAV/S3 uploads, or user-initiated diagnostic submission. Photo indexing and AI inference run locally by default.

### What should I do if an AI Worker cannot process photos?

1. Open **Settings → Help & Diagnostics** and create a redacted bundle.
2. Confirm that Visual C++ 2015–2022 x64 Redistributable is installed.
3. Check whether antivirus software quarantined `.dll`, `.node`, or ONNX files.
4. Re-detect the GPU and retry with GPU acceleration disabled if needed.
5. If using the portable build, try a short path without special characters.
6. Reinstall the latest stable release from GitHub Releases and inspect the diagnostic bundle before filing an Issue.

### How do I report a problem?

Use **Settings → Help & Diagnostics**, inspect the redacted bundle, and submit it through [GitHub Issues](https://github.com/Uyoung666/ai-image-manager/issues). Do not publish cloud passwords, access keys, private photos, or GPS data in Issues, screenshots, or logs.

---

## Links

- [Project](https://github.com/Uyoung666/ai-image-manager)
- [Releases and downloads](https://github.com/Uyoung666/ai-image-manager/releases)
- [中文使用指南](GUIDE.md)
- [Plugin development guide](docs/plugin-development.en.md)
- [Third-party model notices](THIRD_PARTY_MODEL_NOTICES.md)
- [License](LICENSE)
