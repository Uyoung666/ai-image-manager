import { readFile } from "node:fs/promises";
import sharp from "sharp";
import {
  assertLibraryFileReady,
  assertUnchangedSource,
} from "@/services/library-file-guard";
import { openDeliveryImage } from "@/services/photo-delivery-jpeg";
import { getThumbnailDir, hasCurrentGifPoster } from "@/services/thumbnailer";
import { DEFAULT_DELIVERY_DISCLOSURE } from "@/types/photo-delivery";
import { requiresStaticFrameWarning } from "@/utils/media-capabilities";
import { resolveSafePath } from "@/utils/path-security";
import {
  type DeliveryPhoto,
  deliveryLocale,
  deliveryMetadata,
  deliveryPhotos,
  deliverySequence,
  serializeDeliveryData,
} from "./photo-delivery";

export interface SharePhoto {
  aperture: string;
  camera: string;
  dateTaken: string;
  filename: string;
  focalLength: string;
  height: number;
  iso: string;
  lens: string;
  shutter: string;
  tags: string[];
  thumbnailBase64: string;
  width: number;
}

function escapeHtml(value: string): string {
  return value.replace(
    /[&<>"']/g,
    (character) =>
      ({
        "&": "&amp;",
        "<": "&lt;",
        ">": "&gt;",
        '"': "&quot;",
        "'": "&#39;",
      })[character] ?? character
  );
}

function serializeSharePhoto(p: SharePhoto): string {
  return serializeDeliveryData({
    fn: p.filename,
    dt: p.dateTaken || undefined,
    exif: {
      c: p.camera || undefined,
      l: p.lens || undefined,
      f: p.focalLength || undefined,
      a: p.aperture || undefined,
      s: p.shutter || undefined,
      i: p.iso || undefined,
    },
    tags: p.tags.length ? p.tags : undefined,
    w: p.width,
    h: p.height,
    thumb: p.thumbnailBase64,
  });
}

export function buildSharePageHtml(
  items: SharePhoto[],
  locale = "zh-CN"
): string {
  return renderSharePageHtml(
    items.map(serializeSharePhoto),
    deliveryLocale(locale)
  );
}

function renderSharePageHtml(
  items: string[],
  normalizedLocale: string
): string {
  const itemsJson = `[${items.join(",")}]`;

  const css = `*,*::before,*::after{box-sizing:border-box;margin:0;padding:0}
:root{--bg:#08090a;--surface:#1c1e22;--surface-hover:#25272d;--fg:#f7f8f8;--fg2:#a1a1aa;--fg3:#6b6b75;--accent:#5e6ad2;--accent-hover:#7c7fe0;--border:rgba(255,255,255,0.06);--radius:8px}
body{font-family:'Inter Variable',system-ui,-apple-system,sans-serif;background:var(--bg);color:var(--fg);min-height:100vh;line-height:1.5}
header{position:sticky;top:0;z-index:10;background:rgba(8,9,10,0.88);backdrop-filter:blur(16px);-webkit-backdrop-filter:blur(16px);border-bottom:1px solid var(--border);padding:16px 32px;display:flex;align-items:center;justify-content:space-between;gap:16px;flex-wrap:wrap}
header h1{font-size:18px;font-weight:590;letter-spacing:-0.01em}
header .count{font-size:12px;color:var(--fg3);font-weight:510}
#search{height:32px;width:260px;border-radius:6px;border:1px solid var(--border);background:var(--surface);color:var(--fg);padding:0 12px;font-size:13px;outline:none;transition:border-color .15s}
#search:focus{border-color:var(--accent)}
#search::placeholder{color:var(--fg3)}
.grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(280px,1fr));gap:8px;padding:8px;max-width:1600px;margin:0 auto}
.card{position:relative;overflow:hidden;border-radius:6px;background:var(--surface);cursor:pointer;transition:background .2s}
.card:hover{background:var(--surface-hover)}
.card img{width:100%;display:block;object-fit:cover;aspect-ratio:4/3}
.card .meta{padding:10px 14px 12px}
.card .meta .date{font-size:12px;font-weight:510;color:var(--fg)}
.card .meta .gear{font-size:11px;color:var(--fg2);margin-top:2px}
.card .meta .tags-row{display:flex;gap:4px;flex-wrap:wrap;margin-top:6px}
.card .meta .tags-row span{padding:1px 6px;border-radius:4px;background:rgba(94,106,210,0.15);color:var(--accent-hover);font-size:10px;font-weight:510}
.lightbox{position:fixed;inset:0;z-index:200;background:rgba(0,0,0,0.94);display:none;align-items:center;justify-content:center;flex-direction:column;gap:16px;cursor:default}
.lightbox.open{display:flex}
.lightbox img{max-width:94vw;max-height:78vh;object-fit:contain;border-radius:4px}
.lightbox .lb-meta{color:var(--fg2);font-size:13px;text-align:center;max-width:600px;padding:0 20px}
.lightbox .lb-meta .lb-tags{display:flex;gap:4px;justify-content:center;flex-wrap:wrap;margin-top:6px}
.lightbox .lb-meta .lb-tags span{padding:2px 8px;border-radius:4px;background:var(--accent);color:#fff;font-size:11px}
.lightbox .close{position:absolute;top:20px;right:24px;width:40px;height:40px;border-radius:50%;border:none;background:rgba(255,255,255,0.08);color:var(--fg);font-size:20px;cursor:pointer;display:flex;align-items:center;justify-content:center;transition:background .15s}
.lightbox .close:hover{background:rgba(255,255,255,0.16)}
.lightbox .nav{position:absolute;top:50%;transform:translateY(-50%);width:44px;height:44px;border-radius:50%;border:none;background:rgba(255,255,255,0.08);color:var(--fg);font-size:20px;cursor:pointer;display:flex;align-items:center;justify-content:center;transition:background .15s}
.lightbox .nav:hover{background:rgba(255,255,255,0.16)}
.lightbox .nav.prev{left:20px}
.lightbox .nav.next{right:20px}
footer{text-align:center;padding:24px 16px;font-size:11px;color:var(--fg3);border-top:1px solid var(--border);margin-top:16px}
footer a{color:var(--accent);text-decoration:none}
.empty-state{display:flex;flex-direction:column;align-items:center;justify-content:center;height:50vh;color:var(--fg3);gap:8px}
@media(max-width:640px){.grid{grid-template-columns:repeat(auto-fill,minmax(160px,1fr));gap:4px;padding:4px}
header{padding:12px 16px}header h1{font-size:14px}#search{width:100%;order:3;flex-basis:100%}}`;

  const script = `(function(){
var data=${itemsJson};
var h=function(s){return String(s).replace(/&/g,"&amp;").replace(/</g,"&lt;").replace(/>/g,"&gt;").replace(/"/g,"&quot;");};
var grid=document.getElementById("grid");
var search=document.getElementById("search");
var lb=document.getElementById("lightbox");
var lbImg=document.getElementById("lb-img");
var lbMeta=document.getElementById("lb-meta");
var currentIdx=-1;
var filteredData=data.slice();

function render(items){
  grid.innerHTML="";
  if(items.length===0){
    grid.innerHTML='<div class="empty-state"><svg fill="none" stroke="currentColor" width="48" height="48" viewBox="0 0 24 24"><rect x="3" y="3" width="18" height="18" rx="2"/><circle cx="8.5" cy="8.5" r="1.5"/><path d="m21 15-5-5L5 21"/></svg><span>No matching photos</span></div>';
    return;
  }
  items.forEach(function(p,i){
    var card=document.createElement("div");
    card.className="card";
    var gear=[];
    if(p.exif.c) gear.push(p.exif.c);
    if(p.exif.l) gear.push(p.exif.l);
    var tagsHtml="";
    if(p.tags) tagsHtml='<div class="tags-row">'+p.tags.map(function(t){return '<span>'+h(t)+'</span>';}).join("")+'</div>';
    card.innerHTML='<img src="'+h(p.thumb)+'" alt="'+h(p.fn)+'" loading="lazy"><div class="meta"><div class="date">'+h(p.fn)+'</div><div class="gear">'+h([p.dt].concat(gear).filter(Boolean).join(" · "))+'</div>'+tagsHtml+'</div>';
    card.addEventListener("click",function(){openLightbox(i);});
    grid.appendChild(card);
  });
  document.getElementById("count").textContent=items.length+" photos";
}

function openLightbox(idx){
  currentIdx=idx;
  var p=filteredData[idx];
  lbImg.src=h(p.thumb);
  var parts=[];
  if(p.dt) parts.push(h(p.dt));
  if(p.exif.c) parts.push(h(p.exif.c));
  if(p.exif.l) parts.push(h(p.exif.l));
  if(p.exif.f) parts.push(h(p.exif.f+"mm"));
  if(p.exif.a) parts.push(h("f/"+p.exif.a));
  if(p.exif.s) parts.push(h(p.exif.s+"s"));
  if(p.exif.i) parts.push(h("ISO "+p.exif.i));
  var meta=parts.join(" · ");
  if(p.tags) meta+='<div class="lb-tags">'+p.tags.map(function(t){return '<span>'+h(t)+'</span>';}).join("")+'</div>';
  lbMeta.innerHTML=meta;
  lb.classList.add("open");
}

function closeLightbox(){lb.classList.remove("open");}
function navLightbox(dir){
  var n=currentIdx+dir;
  if(n>=0&&n<filteredData.length) openLightbox(n);
}

document.getElementById("lb-close").addEventListener("click",function(e){e.stopPropagation();closeLightbox();});
document.getElementById("lb-prev").addEventListener("click",function(e){e.stopPropagation();navLightbox(-1);});
document.getElementById("lb-next").addEventListener("click",function(e){e.stopPropagation();navLightbox(1);});
lb.addEventListener("click",function(e){if(e.target===lb)closeLightbox();});
document.addEventListener("keydown",function(e){
  if(!lb.classList.contains("open")) return;
  if(e.key==="Escape") closeLightbox();
  if(e.key==="ArrowLeft") navLightbox(-1);
  if(e.key==="ArrowRight") navLightbox(1);
});
search.addEventListener("input",function(){
  var q=search.value.toLowerCase().trim();
  if(!q){filteredData=data.slice();}
  else{
    filteredData=data.filter(function(p){
      var text=[p.fn,p.dt,...(p.tags||[]),...Object.values(p.exif)].filter(Boolean).join(" ").toLowerCase();
      return text.indexOf(q)>-1;
    });
  }
  render(filteredData);
  currentIdx=-1;
});

render(filteredData);
})();`;

  const title = escapeHtml(
    `AI Image Manager — ${new Date().toLocaleDateString(normalizedLocale)}`
  );
  const safeLocale = escapeHtml(normalizedLocale);
  return `<!DOCTYPE html>
<html lang="${safeLocale}">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width,initial-scale=1.0">
<title>${title}</title>
<style>${css}</style>
</head>
<body>
<header>
  <h1>Photo Share</h1>
  <span class="count" id="count">${items.length} photos</span>
  <input id="search" type="text" placeholder="搜索标签或 EXIF 信息...">
</header>
<div class="grid" id="grid"></div>
<div class="lightbox" id="lightbox">
  <button class="close" id="lb-close">&times;</button>
  <button class="nav prev" id="lb-prev">&larr;</button>
  <button class="nav next" id="lb-next">&rarr;</button>
  <img id="lb-img" src="" alt="">
  <div class="lb-meta" id="lb-meta"></div>
</div>
<footer>
  Generated by <a href="https://github.com/Uyoung666/ai-image-manager" target="_blank" rel="noopener">AI Image Manager</a>
</footer>
<script>${script}</script>
</body>
</html>`;
}

export async function generateSharePage(
  photoIds: number[],
  locale = "zh-CN",
  disclosure = DEFAULT_DELIVERY_DISCLOSURE,
  maxDataBytes = 64 * 1024 * 1024
): Promise<string> {
  const normalizedLocale = deliveryLocale(locale);
  const sharePhotos: string[] = [];
  let dataBytes = 2;
  for (const photo of deliveryPhotos(photoIds)) {
    const preview = await renderSharePreview(photo);
    const { exif, tags } = deliveryMetadata(
      photo,
      disclosure,
      normalizedLocale
    );
    const item = serializeSharePhoto({
      filename: disclosure.filenames
        ? photo.filename
        : deliverySequence(sharePhotos.length),
      dateTaken: exif?.dateTaken ?? "",
      camera: exif?.camera ?? "",
      lens: exif?.lens ?? "",
      focalLength: exif?.focalLength ?? "",
      aperture: exif?.aperture ?? "",
      shutter: exif?.shutter ?? "",
      iso: exif?.iso?.toString() ?? "",
      tags,
      width: preview.info.width,
      height: preview.info.height,
      thumbnailBase64: `data:image/jpeg;base64,${preview.data.toString("base64")}`,
    });
    // The upload API holds the entire HTML buffer in memory. Bound the payload
    // before joining the records and allocating the final string and buffer.
    dataBytes += Buffer.byteLength(item) + (sharePhotos.length ? 1 : 0);
    if (dataBytes > maxDataBytes) {
      throw new Error("SHARE_PAGE_TOO_LARGE");
    }
    sharePhotos.push(item);
  }
  return renderSharePageHtml(sharePhotos, normalizedLocale);
}

function encodeSharePreview(pipeline: sharp.Sharp) {
  return pipeline
    .resize(600, 450, { fit: "inside", withoutEnlargement: true })
    .jpeg({ quality: 80 })
    .toBuffer({ resolveWithObject: true });
}

async function renderSharePreview(photo: DeliveryPhoto) {
  const cacheRoot = getThumbnailDir();
  const thumbPath =
    cacheRoot &&
    photo.thumbnailPath &&
    photo.metadataRevision === photo.contentRevision
      ? resolveSafePath(photo.thumbnailPath, [cacheRoot])
      : null;
  if (
    thumbPath?.toLowerCase().endsWith(".webp") &&
    (!requiresStaticFrameWarning(photo) || hasCurrentGifPoster(photo))
  ) {
    try {
      return await encodeSharePreview(
        sharp(await readFile(thumbPath)).autoOrient()
      );
    } catch {
      // A missing or unreadable cache can be regenerated from the current source.
    }
  }
  try {
    const before = assertLibraryFileReady(photo);
    const { pipeline } = await openDeliveryImage(photo.path);
    const preview = await encodeSharePreview(pipeline);
    assertUnchangedSource(photo, before);
    return preview;
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    throw new Error(`${photo.filename}: ${reason}`, { cause: error });
  }
}
