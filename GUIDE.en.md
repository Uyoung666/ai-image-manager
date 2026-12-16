# AI Image Manager User Guide

[简体中文](GUIDE.md) · **English**　|　[Project home](README.en.md) · [Download](https://github.com/Uyoung666/ai-image-manager/releases/latest) · [Release notes](https://github.com/Uyoung666/ai-image-manager/releases)

This guide covers v2.3.3 for Windows. Choose a starting point.

| Start here | What you'll do |
| --- | --- |
| [First installation](#quick-start) | Install the app, add a small folder and run your first search |
| [Upgrade an existing library](#upgrading-from-an-older-version) | Back up your data, update your installation and [rescan for videos](#import-and-play-videos) |
| [Cull without importing](#import-free-culling) | Review a card or folder and [copy the originals you keep](#copy-originals-retry-and-add-to-the-library) |
| [Troubleshoot a problem](#faq) | Look up a symptom and [create a diagnostic bundle](#create-a-diagnostic-bundle) if needed |

## Contents

| Task | Topics |
| --- | --- |
| Get set up | [Requirements](#supported-systems) · [File formats](#file-formats) · [Media support](#media-capabilities) · [Install](#quick-start) · [Upgrade](#upgrading-from-an-older-version) |
| Browse | [Folders](#folder-navigation) · [Photos](#photo-browsing) · [Lightbox](#lightbox) · [Videos](#import-and-play-videos) · [GIFs](#animated-gifs) |
| Find photos | [Search](#search) · [Match sources](#filter-by-match-source) · [AI Smart Index](#ai-smart-index) · [Custom models](#custom-ai-models) |
| Organize and revisit | [Tags](#tag-management) · [People](#people-management) · [Albums](#albums-and-smart-albums) · [Sequences](#sequence-management) · [Wander](#wander) · [Dashboard](#dashboard) |
| Select and clean up | [Library culling](#photo-culling) · [Free comparison](#free-comparison) · [Import-free culling](#import-free-culling) · [Duplicates](#duplicate-detection) · [Trash](#trash) |
| Process and deliver | [Batch actions](#batch-operations) · [Originals and edits](#copy-originals-retry-and-add-to-the-library) · [Export and share](#export-sharing-and-watermarks) · [Cloud storage](#cloud-storage) |
| Maintain your library | [Relink sources](#library-sources-and-recovery) · [Move or back up data](#storage-and-indexing) · [Settings](#settings) · [Plugins](#plugins) · [Privacy and diagnostics](#privacy-network-and-diagnostics) · [Shortcuts](#keyboard-shortcuts) |

## Quick start

### 0. Choose an installation method

Look under **Assets** on [GitHub Releases](https://github.com/Uyoung666/ai-image-manager/releases/latest). For a first installation on Windows x64, we recommend the file ending in `Setup.exe`.

| File | Installation | Updates |
| --- | --- | --- |
| `*Setup.exe` | Double-click to install for the current Windows user | In the app |
| `.msi` | Choose the installation folder in the wizard. Requires administrator access | In the app by default, manually if you omit the updater |
| `.zip` | Extract the entire archive and launch the app inside | Extract each new version into a new folder |

Choose one installer. The updater uses `.nupkg` and `RELEASES`. Japanese requires a matching [language pack](#plugins).

### 1. First-run onboarding

1. **Data directory.** Choose a location with plenty of space, preferably on an SSD. The database, thumbnails, indexes and models go here. You'll add your photo folders separately.
2. **GPU acceleration.** Check for DirectML support. You can use the CPU if you don't have a compatible GPU.
3. **Language.** Choose English or Chinese and finish setup.

The release package includes the models. A recovery download may require internet access if a model is missing or fails verification.

### 2. Add a photo folder

Click **Add Folder** and choose a small collection you know well, or drop the folder on the home page. The app scans supported files, reads metadata, makes thumbnails and watches for additions and changes.

Importing leaves the originals in place. Check which tasks still need the files before disconnecting a drive. To review a single shoot without adding it to the library, try [import-free culling](#import-free-culling).

### 3. Read import progress

| What you see | What you can do |
| --- | --- |
| Thumbnails appearing during a scan | Browse available photos. Press `Space` for a quick preview. |
| Files imported, AI indexing idle or paused | Search filenames or existing tags. Start or resume **AI Smart Index** in the sidebar. |
| Some photos analyzed | Try semantic or image search. Photos waiting for analysis may still be missing from semantic matches. |

### 4. Recommended first workflow

1. Think of a photo you have, such as a sunset on a beach. Look it up by filename to confirm it has been imported.
2. Once it's indexed, clear the filename and try `sunset by the sea`. Pick a description that fits your own collection.
3. Too many matches? Filter by month or drag a close match into the search bar to find similar shots. No matches? Clear filters and check [index status](#index-states).
4. Once you're happy with browsing, search and disk usage, add more folders.

## Upgrading from an older version

1. Note the data directory under **Settings → Storage**. Quit the app completely and back up the entire directory. Back up your original photo folders separately.
2. Keep your current installation type. For Setup or MSI with the updater enabled, reopen the app and check **Settings → Software Update**. For a manual update, keep the app closed and run the matching installer or extract the ZIP into a fresh folder.
3. Open the same data directory. Let any database migration finish and check your photos, favorites and albums. You can normally reuse your AI index.
4. **Pick up existing videos.** Right-click each existing folder in the sidebar and select **Rescan this folder**, or [choose a folder from Library sources](#import-and-play-videos).

If v2.2.4 or v2.2.5 reports `Redirect was cancelled`, upgrade manually once from [GitHub Releases](https://github.com/Uyoung666/ai-image-manager/releases/latest). To restore in-app updates for an older MSI installation, enable the updater in the new MSI wizard.

Libraries that still need the source tracking changes from v2.2.9 get a database snapshot named `pre-library-reliability-*.db` in `data/backups/` before migration. This snapshot covers only the database. To roll back, quit the app and restore a full pre-upgrade backup compatible with the target version.

Source checks and file fingerprinting continue in the background. Follow [Index upgrades and rebuilding](#index-upgrades-and-rebuilding) if the app reports an incompatible index.

<a id="before-you-start"></a>

## System and format support

### Supported systems

Windows 10 / 11 x64. We recommend at least 8 GB of RAM, or 16 GB for large collections. Allow room for the database, previews, models and index. Try a small folder first to estimate processing time on your hardware and file mix.

### File formats

| Type | Extensions |
| --- | --- |
| Common images | JPG, JPEG, PNG, WebP, AVIF, TIFF, TIF, HEIC, HEIF, GIF, BMP, ICO |
| Camera RAW | CR2, CR3, NEF, NRW, ARW, SRF, SR2, DNG, ORF, RW2, RAF, PEF, RWL, 3FR, RAW |
| Videos | MP4, MOV, M4V, WebM, MKV, AVI |

- **RAW** thumbnails, previews, AI analysis and JPEG copies rely on embedded JPEGs. These can be smaller than the sensor image. Files without a usable preview have limited support.
- **HEIC / HEIF** uses a built-in offline decoder. It handles the primary image, orientation and color, including conversion of 10-bit content for display. Some encoding variants may still fail to decode.
- **Video** import depends on the file extension. In-app playback also depends on the codecs.

### Media capabilities

| Action | Still photos | Single-frame GIFs | Animated GIFs | Videos |
| --- | --- | --- | --- | --- |
| Import and browse | Yes | Yes | Yes | Yes |
| Semantic analysis | Yes | Yes | Multiple frames | No |
| Faces, sequences and visual similarity | Yes | When the source is available | No | No |
| Exact file duplicate detection | Yes | Yes | Yes | No |
| New culls and PK rounds | Yes | Skipped | Skipped | Skipped |
| Export a JPEG copy | Yes | Still image | Representative frame | Skipped |

GIFs with an unknown frame count stay out of face, sequence and visual similarity analysis until identified. For mixed selections, check the **included and skipped counts** before acting. The selection count can be higher than the number of files processed.

## Folder navigation

The sidebar folder tree follows the real directory hierarchy of indexed folders. Parent folders aggregate photo counts from their children.

### Folder appearance

Folder appearance is an in-app setting and does not modify directories on disk:

1. Right-click a folder in the sidebar.
2. Select **Folder Appearance**.
3. Choose a color and icon badge.
4. Save.

If a source moves, goes offline, or loses a file, the library updates the source status and retains its photo records and organization. Use [Library sources and recovery](#library-sources-and-recovery) to check a source, relink a file, or review the impact before removing a confirmed missing record.

## Photo browsing

Select a photo to inspect it. Closing the details panel returns you to the same position in the grid. Selecting a sequence member brings that frame into view.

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

## Import and play videos

New folders include videos by default. If videos from an existing folder are missing after an upgrade, right-click the folder in the sidebar and select **Rescan this folder**. The scan runs in the background and keeps the existing library records.

Alternatively, go to **Settings → Library sources**, enable **Import videos** and click **Choose a folder to rescan for videos**. Turn off video import here if you only want to scan for images.

Look for a duration badge in the grid. Select a video to see its resolution, frame rate, codecs and file location, then open it to play. If the app cannot decode the video, choose **Open in system player**. Technical details depend on what the file provides.

## Animated GIFs

| Task | Action |
| --- | --- |
| Preview an animation | Hover over its card in the library or search suggestions. Move the pointer away to return to the cover. |
| Inspect a frame | Open the GIF, pause it and drag the playhead. |
| Change playback | **Settings → App behavior** has separate controls for **Play GIFs on hover**, **Play GIFs when opened** and **Loop GIF playback**. |
| Search by content | AI examines multiple frames. Describe the scene once indexing finishes. |
| Keep the full animation | Export the **Original**. JPEG copies and static galleries use a representative frame. If the first frame is transparent, the app can pick a visible frame later in the animation. |

If you only see a cover, check the [hover conditions](#why-wont-a-gif-play-on-hover). Two animations with the same first frame can have very different content.

## Search

Start in the search bar on the home page. Choose one clue, then add filters if you get too many matches.

| What you remember | Where to start |
| --- | --- |
| A scene | Try `a fox in the snow` in [semantic search](#1-semantic-search) |
| A similar shot | Drag a reference into the bar for [image search](#2-image-search) |
| Part of a filename | Try a [wildcard](#4-filename-wildcards) such as `IMG_*.jpg` |
| A date or camera | Use [date and EXIF filters](#3-exif-and-precise-filters) |
| A person, album or setting | Press `Ctrl + K` to open [global search](#5-global-search) |

### 1. Semantic search

Enter `sunset by the sea`, `autumn leaves` or `海边的日落`. The app compares the text with indexed images locally. The score reflects how closely a picture matches the description. For an exact period, add a date filter.

Semantic search needs working models and an image index. While indexing continues, you can use filenames, existing tags, people or metadata.

### Filter by match source

After a text search returns results, open the **All** dropdown in the search bar. The available choices depend on your results.

| View | What it shows |
| --- | --- |
| All | Results for your query within the active filters |
| Tag matches | Photos with matching tags. An exact tag can bring back a photo even without a semantic match. |
| Semantic matches | Photos whose visual content matches the description |
| Other | Results from other match sources, when present |

For example, search for `fox` and choose **Tag matches** to review photos tagged “fox”. Switch to **Semantic matches** to find shots you may never have tagged. A photo can appear in both views, so the counts can overlap. `≥` means at least that many results are known so far.

This menu tells you **how a photo matched the query**. To require a particular tag, use the tag filter in the filters panel.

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

Progress counts saved results. When saves are pending, open **Settings → AI Index** to see how many photos have been analyzed and how many are waiting to be saved. The app writes results in batches, so progress can jump by several photos at a time.

When upgrading from v2.3.1 to v2.3.3, you can keep your photos and compatible index without importing or rebuilding them again. If you paused indexing, resume or start it again in **Settings → AI Index**. The app checks any unconfirmed batch from the interrupted run. It maintains the AI and color indexes automatically when the library is idle and there is enough free disk space.

### Index upgrades and rebuilding

After an upgrade you can usually reuse your index. The app refreshes individual photos as their content changes and respects your pause setting.

If the app reports an incompatible older AI index, open **Settings → AI Index → Rebuild AI Index**. Semantic search and image search are unavailable while the existing index is incompatible; filename, tag and person searches remain available. Rebuilding preserves original images, manual tags and favorites, and does not require importing your photos again. Processing time depends on your library and hardware.

### GPU acceleration

DirectML can be used for image embedding and face recognition:

1. Detect your GPU in step 2 of onboarding, or go to **Settings → GPU Acceleration** and click **Detect GPU**.
2. Enable acceleration if DirectML is available.
3. Restart the indexing task for the change to apply.

If probing fails, the GPU is unsupported, or runtime execution fails, the app falls back to CPU. The speedup depends on the GPU, driver, image set, and concurrency; a result from one device is not a universal guarantee.

### Bundled models

| Model | Work done locally |
| --- | --- |
| SigLIP Base Patch16-224 | Represents images and text as comparable vectors for text and image search, tag suggestions and visual similarity checks |
| OPUS-MT Chinese to English | Translates Chinese queries into English for SigLIP when needed |
| YuNet | Locates faces and facial landmarks |
| SFace | Compares facial features to help group people |

See the [third-party model notices](THIRD_PARTY_MODEL_NOTICES.md) for sources and licenses.

### Current standard model capabilities

SigLIP uses normalized 768-dimensional vectors to compare images and text. Two close matches can be separate frames of a burst, crops or edits. Check the originals before confirming people, accepting tags or removing duplicates.

### Custom AI models

Version 2.3.3 uses SigLIP v1. There is no user control to import or switch models. Dropping a file into `models` does not activate it. Each model requires compatible preprocessing, an index and calibrated similarity thresholds.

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
- Play the sequence and press `Space` or click Pause to inspect a frame. The current frame stays visible until the next one is ready. When paused, the preview stays visible while the original loads.
- Select or accept a recommended representative photo
- Reorder frames
- Split the sequence from a selected frame
- Return to the normal photo view

Sequence detection creates in-app relationships only. It does not delete photos or modify files in the source folder.

## Photo culling

| Goal | Start with | How you decide |
| --- | --- | --- |
| Remove blinks or missed focus from a shortlist | Curate | Keep or reject each shot |
| Rank similar compositions | PK / Duel | Pick a winner in each pair |
| Inspect several ranked shots closely | [Free comparison](#free-comparison) | Pin a reference, cycle through candidates and explicitly keep your picks |
| Work directly from a card | [Import-free culling](#import-free-culling) | Open a folder and review or compare the photos |

### Create a session

Open **Photo Culling** and choose **Cull from library**. Name the session and choose a folder or photos selected on the home page. Sort by time or similarity. Choose Curate or Duel mode. PK offers quick, standard and fine strategies. New culls and PK rounds skip videos and all GIFs.

### PK / Duel mode

1. Once both photos load, press `←` or `→` to pick the better shot. Press `D` for a draw, `Space` or `↓` to skip, and `Ctrl + Z` to undo.
2. **Check details.** Enable **Link views**. Scroll to zoom, drag to pan or double-click for actual pixels. Hold `Shift` to adjust only one side. Press `0` to fit the images to the window.
3. **Inspect the same area across pairs.** Turn on **Keep view when switching**. This works with compatible orientations and aspect ratios. The lock pauses if they change or dimensions are unknown. Check the quality badge. A preview at actual pixels can have less detail than the original.
4. Review the Elo ranking in Results and confirm the photos to keep. Marking a photo kept or rejected during an active round does not remove it from later pairs. When a round ends automatically, you can undo its last decision from Results to resume.

The app suggests breaks during long sessions. If originals become unavailable, retry or view the results so far. Saved progress is retained.

### Curate mode

Press `→` to keep, `←`, `↓` or `Space` to reject, and `Ctrl + Z` to undo. Zoom and inspect capture details as in Duel mode.

> **Check the count.** With similar shots available, `S` opens the **Reject similar** confirmation. Confirming marks multiple photos as rejected. You can undo the decision. The files stay in place.

### Free comparison

1. Select at least two visible photos in the grid or list of **PK results** and choose **Free comparison**.
2. Keep the reference on the left. Use `←` / `→`, the previous and next controls or the thumbnail strip to switch candidates on the right. Arrow keys here never score a pair.
3. To compare several shots of a fox jumping, for example, choose **Set as reference** on the pose you like. The next unreviewed candidate appears first when available. With two photos, the images swap sides.
4. Turn on **Link views** and **Keep view when switching** to compare focus. In narrow windows, look under **View settings**.
5. Only **Keep this photo** records a keep decision here. Press `?` for shortcuts or `Esc` to return to the ranking with your selection intact.

### Process results

The result view supports:

- Sorting by rating, status, or date
- Entering a count and marking Top-N as kept
- Batch keep, reject, album, and export actions
- Moving rejected photos to the 30-day trash
- Duplicating or deleting a culling session; deleting a session does not delete photos

Earlier culling decisions remain in the session history. If a library culling result flags photos whose content changed, click **Review again** to start a separate curation session for photos whose sources are available and whose refresh is complete. Photos that are still pending are skipped, and the earlier session and decisions remain intact.

## Import-free culling

Choose **Cull without importing** in the sidebar or on the culling page, or drop a folder onto the culling list. You can start with a local folder, memory card or external drive. Existing library watchers and AI settings still apply if the folder is already managed.

1. Select **Review one by one**, **Compare directly** or **Review, then compare**. In a comparison workflow you can choose a quick, standard or fine strategy.
2. Review the shots and check your picks in Results. Progress is saved automatically. New culls and PK rounds skip videos and GIFs.
3. Choose **Copy kept originals** to deliver the files. Review the destination and sidecars first. **Add to library** is a separate action.

### Choose a workflow and review results

The default uses the folder name and one-by-one review. Start as soon as the first usable photo appears. Scanning and preview generation continue in the background.

**Compare directly** has PK and Results pages. **Review, then compare** compares only keepers. Ending review early excludes unreviewed photos. With fewer than two keepers, go directly to Results.

Each PK round keeps its own ranking and progress. Start a new round from a subset in the results grid. Pair decisions alone do not change the final keep list. **Keep only the top N in this round** affects only that round's candidates and can be undone. Other photos retain their decisions and have no rank in this round.

### Offline previews and source recovery

Wait until all offline previews are ready before disconnecting the source. Cached previews and decisions remain available after reopening; unprepared photos show placeholders. Original detail inspection and copying require the source. RAW uses embedded previews and displays their actual resolution rather than full RAW decoding.

If the drive letter or root folder changes, use **Relink source**, inspect verification results and confirm. Matching full hashes establish identity; lightweight matches require explicit confirmation. Missing, changed or insufficiently verified files keep their records and decisions. **Check for new photos** discovers additions without resetting decisions.

### Copy originals, retry and add to the library

1. Choose **Copy kept originals** or select photos to copy from Results. Choose a destination outside the source. The output preserves relative folders, filenames and original bytes.
2. Review the counts of originals, XMP and ACR files, total size, unavailable files and shared sidecars. If your edits exist only in an editing catalog, save them to sidecars first.
3. Confirm the file list and start copying. The app verifies the SHA-256 hashes of source and destination files. Canceling keeps completed copies.

For example, suppose `IMG.NEF` and `IMG.JPG` share a folder.

| Sidecar | What happens |
| --- | --- |
| `IMG.NEF.xmp` | Travels with the corresponding NEF original |
| `IMG.xmp` and `IMG.acr` | Each shared file is copied once if both photos are selected. With only one selected, choose whether to include or skip each group in the preview. |
| Numbered edits, `.pp3` and other names or formats | Hand these off separately. |

**After an interruption**, fix disk space, permissions or connectivity and retry the original task. It verifies completed files and will not overwrite conflicting or modified targets. After relinking to a different location, create a new task.

**If sidecars are missing**, check the manifest for skipped files. You can skip a locked optional sidecar or copy originals from the folders that are online. After reconnecting a folder, start a new task to discover sidecars missed during inspection.

**Add to library** lets you choose verified copies or available originals. Confirm the list to import just those files and register their folder locations for navigation. This adds no automatic scanning or watching. Existing watchers and AI preferences still apply to folders already in the library.

### Archive, restore and clean up

Folder projects and library sessions share the culling list. Archive either from its card or inside the task and use the notification to undo. Completion does not automatically archive tasks. In **Settings → Archived culling**, search, open or restore tasks. Opening an archived task does not restore it; explicit restoration returns it to the regular list.

**Clear archives** confirms the total across all archived tasks, including those hidden by search. It permanently removes culling records, comparison progress and project previews while retaining originals, copied output and library photos. Tasks restored or re-archived after confirmation are skipped. Failed items remain for retry.

The project menu also offers renaming, preview cleanup and deletion. Preview cleanup preserves decisions and allows later preparation. Deleting a project removes records and managed previews while retaining source files, output and photos already added to the library.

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

**Animated GIFs** are checked for exact file matches only. They skip visual comparisons based on a still frame. If a scan partially fails, review the verified results and run the scan again to finish the remaining checks.

### Cleanup workflow

1. Open a duplicate group.
2. Keep at least one photo.
3. Remove false positives or ignore the group.
4. Click **Clean Up** and verify the count and estimated space.
5. Confirm; selected files move to the app trash instead of being immediately destroyed.

## Trash

Deleting a photo in the app first moves its record to the app trash for 30 days by default. After that, the app attempts to move verified originals to the Windows Recycle Bin.

| Action | Description |
| --- | --- |
| Restore | Restore the photo record to the library. If the source is offline, reconnect it to continue. |
| Move to system recycle bin | End the app retention period early and let Windows manage the file after the app verifies its identity. |
| Empty | Process the app trash in bulk. If the original is confirmed missing, only the trash record is cleared. Items stay pending if the photo changed, its identity cannot be verified, or its source is offline or inaccessible. |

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

## Export, sharing, and watermarks

| Recipient | Choose | Check before delivery |
| --- | --- | --- |
| Photo editor | [Copy kept originals](#copy-originals-retry-and-add-to-the-library) | Shared edits, sidecars and embedded GPS |
| Someone who needs the source files | ZIP of originals | Original names and embedded metadata |
| Someone reviewing finished shots | JPEG copies | Size, quality, watermark and gallery fields |
| Someone viewing in a browser | HTML share page | Published details, access controls and storage location |

### ZIP export

Press `Ctrl + Shift + E` or use the bottom action bar:

- **Original** packages the source files byte for byte, retaining embedded metadata such as GPS.
- **JPEG copies** let you set quality, keep the original dimensions or limit the width, and apply a saved watermark. The JPEG files omit embedded capture metadata and GPS from the sources.

JPEG copies of RAW photos use the resolution of their embedded previews. Choose Original to deliver the full sensor data.

JPEG copies use sequential filenames by default. The gallery omits capture details and tags by default. You can include original filenames, capture dates and camera settings, and tags you added or personally confirmed. If a photo fails to export, the dialog identifies the photo and preserves any ZIP already at the destination.

### HTML share page

The share action creates a single-file HTML page with JPEG previews and publishes it to a configured WebDAV/S3 provider. The page uses numbered filenames and omits capture details and tags by default. The share dialog previews which details will be included.

Each page can hold up to 64 MiB of encoded previews and selected details. Split larger selections across multiple pages.

Access control and retention after cloud publication are controlled by the provider. Review location, people, and client metadata before publishing a page to an untrusted space.

### Watermarks

Open **Settings → Watermark Settings** to adjust these options.

- Choose a text or image watermark
- Use nine anchors or drag the preview to position it
- Adjust margin, opacity, font size, or image scale
- Enable the watermark to apply it by default to JPEG copies. You can change the selection for each export.

## Cloud storage

### Providers

- **WebDAV**: compatible with Nutstore and other WebDAV services.
- **Amazon S3 / S3-compatible storage**: supports custom endpoints, buckets, and access credentials.

### Configure a provider

1. Open **Settings → Cloud Storage & Upload**.
2. Click **Add Configuration**.
3. Choose WebDAV or S3.
4. Enter the server URL and account for WebDAV, or the endpoint, bucket and access credentials for S3.
5. Save the configuration, then click **Test** in the list to check the connection.

### Upload and share

After configuration, use a photo selection, context menu, or share dialog to start an upload. Saving cloud settings does not upload the library automatically.

Provider permissions, encryption, access controls, costs, and privacy policies are controlled by the provider. Never expose access keys, secret keys, or WebDAV passwords in an Issue, log, or screenshot.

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

To check which lens you used most this year, select **This year** and open the gear breakdown. Click a lens to see its photos. Check EXIF coverage in the overview first. Files without lens metadata cannot count toward a specific lens.

## Wander

Wander helps rediscover the library when you are not running a specific search.

### Start manually

Open **Settings → Wander** and click **Start wandering now**. Wander requires at least two available photos.

### Automatic idle Wander

Enable **Wander when idle**, then choose:

- Idle time: 10, 15, or 30 minutes
- Presentation: parallax photo wall or slideshow, with a preview in settings
- Parallax flow speed: slow, normal, or fast; slideshow interval: 3, 5, or 10 seconds
- Content mode: automatic rotation, time capsule, theme, rediscovery, or hamster wheel

Automatic Wander starts only while the app is visible, no dialog is open, and no background task is running.

### Save a round

Pause or exit at any time. Choose **Save Round as Album** to store the current selection as a regular album. Photos are organized, not copied.

## Library sources and recovery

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

## Settings

Open [Library sources](#import-and-play-videos) to rescan for videos or [App behavior](#animated-gifs) to change GIF playback.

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

1. Click **Install plugin** and choose a plugin package.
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

**Before moving library data**, quit the app and back up the data directory. Reopen it, select an empty destination and leave the app running until migration finishes. Keep the old data by default and check albums, tags and previews in the new library before removing anything. If you moved the originals, use [relinking](#library-sources-and-recovery).

<a id="gpu-acceleration-1"></a>

### Acceleration settings

Use **Settings → GPU Acceleration** to detect, enable or disable DirectML. [Restart the indexing task](#gpu-acceleration) after changing this setting.

### Sequence detection

Use **Settings → Sequence Detection** to choose Strict, Balanced, Relaxed, or Custom. Custom settings include minimum timelapse frames, rhythm tolerance, and visual-distance threshold. Stricter values reduce false grouping; relaxed values may improve recall but require more review.

### Wander

Use **Settings → Wander** to configure idle time, photo interval, automatic activation, and content mode. Automatic Wander runs only while the app is visible, no dialog is open, and no background task is active.

### Software updates

Before installing, read the [upgrade and backup steps](#upgrading-from-an-older-version).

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

Under **Settings → About → Fragments of inspiration**, drag left or right, or focus a cover and use the arrow keys. Click the center cover or press `Enter` to open the site in your browser. The guide appears on your first visit. Select **How to explore** to see it again.

Select **Explore more** to browse all 11 sites in the inspiration space and filter by collection or category. Select **Back to About** in the top left or press `Esc` to return.

Hover over either row of **Open Source Dependencies** to pause that row, or click Pause to stop both. Turn on **Reduce motion** for a static list.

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

| Shortcut | PK / Duel | Curate | Free comparison |
| --- | --- | --- | --- |
| `←` | Left wins | Reject | Previous candidate |
| `→` | Right wins | Keep | Next candidate |
| `Space` / `↓` | Skip | Reject | — |
| `D` | Draw | — | — |
| `S` | — | Confirm rejecting similar shots | — |
| `Ctrl + Z` | Undo | Undo | — |
| `+` / `-` | Zoom | Zoom | Zoom |
| `0` | Fit to window | Fit to window | Fit to window |
| `?` | Help | Help | Help |

In [Free comparison](#free-comparison), choose **Keep this photo** to record a decision. Press `Esc` to return to the rankings.

<a id="lightbox-1"></a>

### Lightbox shortcuts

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

## FAQ

| Symptom | Check first |
| --- | --- |
| Installation or download fails | [Your package type](#upgrading-from-an-older-version) and [system proxy](#software-updates) |
| The drive is offline or a folder moved | [Check the source and preview matches](#library-sources-and-recovery) |
| A photo is missing from results | [Search scope](#why-are-there-no-search-results) and [match sources](#filter-by-match-source) |
| AI analysis stopped | [Recover by error message](#what-should-i-do-if-an-ai-worker-cannot-process-photos) |
| Existing videos are missing or won't play | [Rescanning, codecs and the system player](#import-and-play-videos) |
| A GIF stays on its cover | [Hover requirements](#why-wont-a-gif-play-on-hover) |
| Free comparison is unavailable | Select at least two visible photos in the [PK ranking](#free-comparison) |
| A copy stopped or edits are missing | [Check the source, destination and XMP / ACR sidecars](#copy-originals-retry-and-add-to-the-library) |
| You want to omit GPS coordinates | [Export JPEG copies and review included fields](#zip-export) |

### Why won't a GIF play on hover?

Check **Settings → App behavior → Play GIFs on hover**, confirm the original is online and check reduced motion settings. Scrolling, leaving the window or moving the pointer away stops playback.

Hover previews require an identified multi-frame GIF up to 30 MiB. Each frame can be up to 4 million pixels, and the frame size in pixels multiplied by the frame count must be at most 100 million. For larger animations, try opening the GIF in the lightbox.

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

You can still browse and organize the library when analysis stops. Check the message, address the cause and retry manually.

| Message | What to try |
| --- | --- |
| AI components failed to load | Check the installation, the Visual C++ 2015–2022 x64 Redistributable and antivirus quarantine logs. If needed, reinstall from the stable release. |
| Insufficient available memory | Close memory-intensive apps and try again. |
| Analysis process stopped unexpectedly | Retry later. If it recurs, detect the GPU again and retry with GPU acceleration disabled. |
| A few images failed to decode | Check that the originals are readable and RAW files have usable previews. Successful results are retained. |

If the issue persists, [export a diagnostic bundle](#create-a-diagnostic-bundle) under **Settings → Help & Diagnostics**. Follow the [rebuild instructions](#index-upgrades-and-rebuilding) if the app specifically reports an incompatible index.

### How do I report a problem?

Use **Settings → Help & Diagnostics**, inspect the redacted bundle, and submit it through [GitHub Issues](https://github.com/Uyoung666/ai-image-manager/issues). Do not publish cloud passwords, access keys, private photos, or GPS data in Issues, screenshots, or logs.

## Links

- [Back to contents](#contents) · [English README](README.en.md)
- [Project](https://github.com/Uyoung666/ai-image-manager)
- [Releases and downloads](https://github.com/Uyoung666/ai-image-manager/releases)
- [中文使用指南](GUIDE.md)
- [Plugin development guide](docs/plugin-development.en.md)
- [Third-party model notices](THIRD_PARTY_MODEL_NOTICES.md)
- [License](LICENSE)
