import fs from "node:fs";
import path from "node:path";
import { eq } from "drizzle-orm";
import PQueue from "p-queue";
import type { getDatabase } from "@/db";
import { folders, photos } from "@/db/schema";
import { invalidateFoldersCache } from "@/utils/folder-paths";
import { importPathKey } from "@/utils/import-path";
import { containsLibraryPath } from "@/utils/library-roots";
import { FULL_FILE_HASH_VERSION } from "./file-hash";
import { reloadFolderMatcher } from "./folder-matcher";
import { hashLibraryFile } from "./library-moves";
import {
  getLibraryRootPaths,
  inspectLibraryRoot,
  libraryPathCondition,
  librarySourceIsPaused,
} from "./library-source";
import { preserveRelinkThumbnail } from "./thumbnailer";

type Db = ReturnType<typeof getDatabase>;
type Folder = typeof folders.$inferSelect;
type Photo = typeof photos.$inferSelect;
interface Options {
  current: () => boolean;
  include: (file: string) => boolean;
  scanRoot?: string;
  skipDirectory: (dir: string) => boolean;
}
interface FileMove {
  photo: Photo;
  stat: fs.Stats;
  target: string;
}
interface DirectoryMove {
  files: FileMove[];
  identity: string | null;
  root: Folder;
  subtree: Folder[];
  target: string;
}

const queue = new PQueue({ concurrency: 1 });

async function directoryIdentity(directory: string): Promise<string | null> {
  try {
    const stat = await fs.promises.lstat(directory, { bigint: true });
    return stat.isDirectory() && stat.dev !== 0n && stat.ino !== 0n
      ? `${stat.dev}:${stat.ino}`
      : null;
  } catch {
    return null;
  }
}

export async function rememberLibraryDirectory(
  db: Db,
  directory: string,
  current: () => boolean
) {
  const identity = await directoryIdentity(directory);
  if (identity && current()) {
    db.update(folders)
      .set({ sourceDirectoryIdentity: identity })
      .where(eq(folders.path, directory))
      .run();
  }
}

export function libraryFolderParent(db: Db, target: string): number | null {
  const parent = db
    .select()
    .from(folders)
    .all()
    .filter(
      (folder) =>
        !folder.explicitOnly &&
        importPathKey(target) !== importPathKey(folder.path) &&
        containsLibraryPath(folder.path, target)
    )
    .sort((a, b) => b.path.length - a.path.length)[0];
  if (!parent) {
    return null;
  }
  let id = parent.id;
  let directory = parent.path;
  const relative = path.relative(directory, path.dirname(target));
  for (const segment of relative.split(path.sep).filter(Boolean)) {
    directory = path.join(directory, segment);
    const known = db
      .select({ id: folders.id })
      .from(folders)
      .where(eq(folders.path, directory))
      .get();
    id =
      known?.id ??
      db
        .insert(folders)
        .values({ path: directory, displayName: segment, parentId: id })
        .returning({ id: folders.id })
        .get().id;
  }
  return id;
}

async function disappeared(directory: string): Promise<boolean> {
  // A missing path with an accessible parent is distinguishable from loss of
  // the source device. A symlink at the old path counts as occupied.
  try {
    await fs.promises.lstat(directory);
    return false;
  } catch (error) {
    return (
      (error as NodeJS.ErrnoException).code === "ENOENT" &&
      (await inspectLibraryRoot(path.dirname(directory))).status === "available"
    );
  }
}

function targetFromFile(relative: string, file: string): string | undefined {
  const parts = relative.split(path.sep);
  let target = file;
  for (const name of parts.reverse()) {
    if (importPathKey(path.basename(target)) !== importPathKey(name)) {
      return undefined;
    }
    target = path.dirname(target);
  }
  return target;
}

async function collectFiles(roots: string[], options: Options) {
  const files: string[] = [];
  const pending = [...roots];
  while (pending.length && options.current()) {
    const directory = pending.pop() as string;
    if (librarySourceIsPaused(directory)) {
      return null;
    }
    try {
      for (const entry of await fs.promises.readdir(directory, {
        withFileTypes: true,
      })) {
        const child = path.join(directory, entry.name);
        if (entry.isDirectory() && !options.skipDirectory(child)) {
          pending.push(child);
        } else if (entry.isFile() && options.include(child)) {
          files.push(child);
        }
      }
    } catch {
      return null;
    }
  }
  return options.current() ? files : null;
}

function sameFile(a: fs.Stats, b: fs.Stats) {
  return (
    b.isFile() &&
    a.dev === b.dev &&
    a.ino === b.ino &&
    a.size === b.size &&
    a.mtimeMs === b.mtimeMs &&
    a.ctimeMs === b.ctimeMs
  );
}

async function matchFiles(
  root: Folder,
  records: Photo[],
  target: string,
  options: Options
): Promise<FileMove[] | null> {
  const files = await collectFiles([target], options);
  if (files?.length !== records.length) {
    return null;
  }
  const available = new Set(files.map(importPathKey));
  const moves: FileMove[] = [];
  for (const photo of records) {
    const next = path.join(target, path.relative(root.path, photo.path));
    if (!(options.current() && available.has(importPathKey(next)))) {
      return null;
    }
    try {
      const stat = await fs.promises.lstat(next);
      if (
        !stat.isFile() ||
        stat.size !== photo.sourceSize ||
        (await hashLibraryFile(next)) !== photo.sourceHash ||
        !sameFile(stat, await fs.promises.lstat(next))
      ) {
        return null;
      }
      moves.push({ photo, target: next, stat });
    } catch {
      return null;
    }
  }
  return moves;
}

function pathsIn(db: Db, root: string) {
  return db
    .select()
    .from(photos)
    .where(libraryPathCondition(photos.path, root))
    .all();
}

function samePhotos(db: Db, root: string, files: FileMove[]) {
  const expected = new Map(files.map(({ photo }) => [photo.id, photo]));
  const current = pathsIn(db, root);
  return (
    current.length === expected.size &&
    current.every((photo) => {
      const old = expected.get(photo.id);
      return (
        old?.path === photo.path &&
        old.fileRevision === photo.fileRevision &&
        old.folderId === photo.folderId &&
        old.deletedAt === photo.deletedAt
      );
    })
  );
}

async function relocate(db: Db, move: DirectoryMove, options: Options) {
  const { root, target, identity, files, subtree } = move;
  const previews = new Map<number, string>();
  for (const file of files) {
    if (!options.current()) {
      return false;
    }
    const preview = await preserveRelinkThumbnail(
      file.photo.path,
      file.target,
      file.photo
    );
    if (preview) {
      previews.set(file.photo.id, preview);
    }
  }
  if (
    !(await disappeared(root.path)) ||
    identity !== (await directoryIdentity(target))
  ) {
    return false;
  }
  const currentFiles = await collectFiles([target], options);
  if (currentFiles?.length !== files.length || !options.current()) {
    return false;
  }
  // No asynchronous work between final path checks and the transaction.
  try {
    if (
      fs.existsSync(root.path) ||
      files.some((f) => !sameFile(f.stat, fs.lstatSync(f.target)))
    ) {
      return false;
    }
  } catch {
    return false;
  }
  return db.transaction(() => {
    const catalogue = db.select().from(folders).all();
    const oldFolders = catalogue.filter((folder) =>
      containsLibraryPath(root.path, folder.path)
    );
    if (
      !samePhotos(db, root.path, files) ||
      pathsIn(db, target).length ||
      catalogue.some((folder) => containsLibraryPath(target, folder.path)) ||
      oldFolders.length !== subtree.length ||
      !subtree.every((folder) =>
        oldFolders.some(
          (row) => row.id === folder.id && row.path === folder.path
        )
      )
    ) {
      return false;
    }
    const parentId = libraryFolderParent(db, target);
    const now = Date.now();
    for (const folder of subtree) {
      const next = path.join(target, path.relative(root.path, folder.path));
      db.update(folders)
        .set({
          path: next,
          displayName:
            folder.displayName === path.basename(folder.path)
              ? path.basename(next)
              : folder.displayName,
          ...(folder.id === root.id
            ? { parentId, sourceDirectoryIdentity: identity }
            : {}),
          sourceStatus: "available",
          sourceCheckedAt: now,
          isWatching: false,
          watcherStartedAt: null,
          lastScanResult: null,
        })
        .where(eq(folders.id, folder.id))
        .run();
    }
    for (const { photo, target: next, stat } of files) {
      const thumbnail = previews.get(photo.id);
      db.update(photos)
        .set({
          path: next,
          ...(thumbnail ? { thumbnailPath: thumbnail } : {}),
          sourceStatus: "available",
          sourceCheckedAt: now,
          sourceAvailableAt: now,
          sourceMissingAt: null,
          sourceErrorCode: null,
          sourceSize: stat.size,
          sourceMtimeMs: stat.mtimeMs,
          sourceCtimeMs: stat.ctimeMs,
          fileRevision: photo.fileRevision + 1,
          sourceHashFileRevision: photo.fileRevision + 1,
        })
        .where(eq(photos.id, photo.id))
        .run();
    }
    return true;
  });
}

async function reachableFiles(db: Db, options: Options) {
  const roots: string[] = [];
  for (const root of getLibraryRootPaths(db)) {
    // Explicit sources must not expand the scope of enumeration.
    const folder = db
      .select()
      .from(folders)
      .where(eq(folders.path, root))
      .get();
    if (!folder || folder.explicitOnly) {
      continue;
    }
    const probe = await inspectLibraryRoot(root);
    if (probe.status === "inaccessible") {
      return null;
    }
    if (probe.status === "available") {
      roots.push(root);
    }
  }
  if (
    options.scanRoot &&
    !roots.some((root) => containsLibraryPath(root, options.scanRoot as string))
  ) {
    roots.push(options.scanRoot);
  }
  return collectFiles(roots, options);
}

function unregisteredDirectories(
  catalogue: Folder[],
  observed: readonly string[]
) {
  const known = new Set(catalogue.map((folder) => importPathKey(folder.path)));
  const fresh = new Set<string>();
  for (const file of observed) {
    for (
      let dir = path.dirname(file);
      !known.has(importPathKey(dir));
      dir = path.dirname(dir)
    ) {
      fresh.add(importPathKey(dir));
      if (dir === path.dirname(dir)) {
        break;
      }
    }
  }
  return fresh;
}

function blockMatches(
  matches: DirectoryMove[],
  fresh: Set<string>,
  blocked: Set<string>
) {
  for (const entry of matches) {
    if (fresh.has(importPathKey(entry.target))) {
      for (const file of entry.files) {
        blocked.add(importPathKey(file.target));
      }
    }
  }
}

function chooseDirectoryMove(root: Folder, matches: DirectoryMove[]) {
  const byIdentity = matches.filter(
    (move) => move.identity && move.identity === root.sourceDirectoryIdentity
  );
  if (byIdentity.length === 1) {
    return byIdentity[0];
  }
  return matches.length === 1 ? matches[0] : undefined;
}

function trustedFingerprints(records: Photo[]) {
  return (
    records.length > 0 &&
    records.every(
      (photo) =>
        photo.deletedAt === null &&
        photo.sourceHash &&
        photo.sourceHashVersion === FULL_FILE_HASH_VERSION &&
        photo.sourceHashFileRevision === photo.fileRevision
    )
  );
}

function couldMoveToObserved(
  root: Folder,
  records: Photo[],
  observedByName: Map<string, string[]>,
  fresh: Set<string>
) {
  return records.some((photo) => {
    const relative = path.relative(root.path, photo.path);
    return observedByName
      .get(importPathKey(path.basename(relative)))
      ?.some((file) => {
        const target = targetFromFile(relative, file);
        return target && fresh.has(importPathKey(target));
      });
  });
}

async function findMatchingDirectories(
  root: Folder,
  records: Photo[],
  reachable: readonly string[],
  catalogue: Folder[],
  options: Options
) {
  const anchor = path.relative(root.path, records[0].path);
  const targets = new Map<string, string>();
  for (const file of reachable) {
    const target = targetFromFile(anchor, file);
    if (
      target &&
      !containsLibraryPath(root.path, target) &&
      !containsLibraryPath(target, root.path)
    ) {
      targets.set(importPathKey(target), target);
    }
  }
  const matches: DirectoryMove[] = [];
  for (const target of targets.values()) {
    const files = await matchFiles(root, records, target, options);
    if (files) {
      matches.push({
        root,
        target,
        files,
        identity: await directoryIdentity(target),
        subtree: catalogue.filter((folder) =>
          containsLibraryPath(root.path, folder.path)
        ),
      });
    }
  }
  return matches;
}

async function findMoves(
  db: Db,
  observed: readonly string[],
  options: Options
) {
  const catalogue = db.select().from(folders).all();
  const fresh = unregisteredDirectories(catalogue, observed);
  const candidates: DirectoryMove[] = [];
  const blocked = new Set<string>();
  if (!fresh.size) {
    return { candidates, blocked };
  }
  const byName = new Map<string, string[]>();
  for (const file of observed) {
    const key = importPathKey(path.basename(file));
    const paths = byName.get(key) ?? [];
    paths.push(file);
    byName.set(key, paths);
  }
  let reachable: string[] | null | undefined;
  for (const root of catalogue) {
    if (!options.current()) {
      break;
    }
    if (
      root.explicitOnly ||
      librarySourceIsPaused(root.path) ||
      !(await disappeared(root.path))
    ) {
      continue;
    }
    const records = pathsIn(db, root.path);
    if (
      !(
        trustedFingerprints(records) &&
        couldMoveToObserved(root, records, byName, fresh)
      )
    ) {
      continue;
    }
    if (reachable === undefined) {
      reachable = await reachableFiles(db, options);
    }
    const matches = await findMatchingDirectories(
      root,
      records,
      reachable ?? observed,
      catalogue,
      options
    );
    const match = chooseDirectoryMove(root, matches);
    if (reachable && match && fresh.has(importPathKey(match.target))) {
      candidates.push(match);
      continue;
    }
    blockMatches(matches, fresh, blocked);
  }
  return { candidates, blocked };
}

export function reconcileMovedLibraryFolders(
  db: Db,
  observed: readonly string[],
  options: Options
) {
  return queue.add(async () => {
    const moved: DirectoryMove[] = [];
    const { candidates, blocked } = await findMoves(db, observed, options);
    for (const move of candidates) {
      if (
        candidates.some(
          (other) =>
            other !== move &&
            (containsLibraryPath(move.target, other.target) ||
              containsLibraryPath(other.target, move.target))
        )
      ) {
        for (const file of move.files) {
          blocked.add(importPathKey(file.target));
        }
      } else if (await relocate(db, move, options)) {
        moved.push(move);
      } else {
        for (const file of move.files) {
          blocked.add(importPathKey(file.target));
        }
      }
    }
    if (moved.length) {
      invalidateFoldersCache();
      reloadFolderMatcher();
    }
    return { moved, blocked };
  });
}
