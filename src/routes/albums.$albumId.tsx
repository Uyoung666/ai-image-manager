import { createFileRoute, useNavigate } from "@tanstack/react-router";
import { ArrowLeft, Trash2, Zap } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { toast } from "sonner";
import {
  photoFavoriteActions,
  withPhotoFavorite,
} from "@/actions/photo-favorites";
import { photoOperationActions } from "@/actions/photo-operations";
import { AddToAlbumDialog } from "@/components/AddToAlbumDialog";
import { BatchRenameDialog } from "@/components/BatchRenameDialog";
import { CloudUploadDialog } from "@/components/CloudUploadDialog";
import { ConfirmDeleteDialog } from "@/components/ConfirmDeleteDialog";
import { ConfirmDialog } from "@/components/ConfirmDialog";
import { CullStartDialog } from "@/components/CullStartDialog";
import { ExportDialog } from "@/components/ExportDialog";
import { FormatConvertDialog } from "@/components/FormatConvertDialog";
import type { MenuState } from "@/components/PhotoContextMenu";
import { PhotoContextMenu } from "@/components/PhotoContextMenu";
import { PhotoDetailPanel } from "@/components/PhotoDetailPanel";
import type { SortField, SortOrder } from "@/components/PhotoGrid";
import { PhotoGrid } from "@/components/PhotoGrid";
import { PhotoLightbox } from "@/components/PhotoLightbox";
import { QuickPreview } from "@/components/QuickPreview";
import { RouteError } from "@/components/RouteError";
import { SelectionActionBar } from "@/components/SelectionActionBar";
import { SequenceDetailPanel } from "@/components/SequenceDetailPanel";
import { ShareDialog } from "@/components/ShareDialog";
import { SmoothInput } from "@/components/ui/smooth-input";
import { useScrollPosition } from "@/contexts/ScrollPositionContext";
import { useMediaQuery } from "@/hooks/use-media-query";
import { useModalFocusTrap } from "@/hooks/use-modal-focus-trap";
import { usePhotoActionScope } from "@/hooks/use-photo-action-scope";
import { usePhotoDeleteUndo } from "@/hooks/use-photo-delete-undo";
import { useAlbumDetail } from "@/hooks/useAlbumDetail";
import {
  getSequenceMemberIds,
  useCollectionSequences,
} from "@/hooks/useCollectionSequences";
import { useGalleryReturn } from "@/hooks/useGalleryReturn";
import { usePhotoDetailPanel } from "@/hooks/usePhotoDetailPanel";
import { usePhotoSelection } from "@/hooks/usePhotoSelection";
import { useSequenceClickFocusRequest } from "@/hooks/useSequenceClickFocusRequest";
import { ipc } from "@/ipc/manager";
import { queryClient } from "@/providers/QueryProvider";
import type { PhotoSequenceDetail } from "@/types/photo-sequence";
import { requiresStaticFrameWarning } from "@/utils/media-capabilities";

const GRID_SORT_FIELD_KEY = "album_grid_sort_field";
const GRID_SORT_ORDER_KEY = "album_grid_sort_order";

function loadSortField(): SortField {
  try {
    const raw = localStorage.getItem(GRID_SORT_FIELD_KEY);
    if (raw === "date" || raw === "name" || raw === "size") {
      return raw;
    }
  } catch {
    /* ignore */
  }
  return "date";
}

function loadSortOrder(): SortOrder {
  try {
    const raw = localStorage.getItem(GRID_SORT_ORDER_KEY);
    if (raw === "asc" || raw === "desc") {
      return raw;
    }
  } catch {
    /* ignore */
  }
  return "desc";
}

// biome-ignore lint/complexity/noExcessiveCognitiveComplexity: this route coordinates the existing album interactions
function AlbumDetailPage() {
  const { t } = useTranslation();
  const compactDetailOverlay = useMediaQuery("(max-width: 1023px)");
  const { sequenceFocusRequest, requestSequenceFocus, clearSequenceFocus } =
    useSequenceClickFocusRequest();
  const detailOverlayRef = useRef<HTMLDivElement>(null);
  const { albumId } = Route.useParams() as { albumId: string };
  const navigate = useNavigate();
  const albumNumber = Number(albumId);
  const [sortField, setSortField] = useState<SortField>(loadSortField);
  const [sortOrder, setSortOrder] = useState<SortOrder>(loadSortOrder);
  const sortLocale = useMemo(
    () => new Intl.Collator().resolvedOptions().locale,
    []
  );
  const { album, setAlbum, loading, loadAlbum } = useAlbumDetail(albumNumber, {
    sort: sortField,
    order: sortOrder,
    locale: sortLocale,
  });
  const { markRouteDirty } = useScrollPosition();
  const routeKey = `album-${albumId}`;
  const activeAlbum = album?.id === albumNumber ? album : null;
  const pageLoading = loading || !activeAlbum;
  const canEditAlbum = Boolean(activeAlbum && !activeAlbum.isSmart);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [lightboxIndex, setLightboxIndex] = useState(-1);
  const [editingName, setEditingName] = useState(false);
  const [nameInput, setNameInput] = useState("");
  const composingRef = useRef(false);
  const [quickPreviewIndex, setQuickPreviewIndex] = useState(-1);
  const [ctxMenu, setCtxMenu] = useState<MenuState>({
    open: false,
    x: 0,
    y: 0,
    photoId: null,
    photoPath: null,
    isBatch: false,
    selectionCount: 0,
  });
  const [sequenceReturnTarget, setSequenceReturnTarget] =
    useState<PhotoSequenceDetail | null>(null);
  const [renameDialogOpen, setRenameDialogOpen] = useState(false);
  const [convertIds, setConvertIds] = useState<number[]>([]);
  const [addToAlbumOpen, setAddToAlbumOpen] = useState(false);
  const [addToAlbumIds, setAddToAlbumIds] = useState<number[]>([]);
  const [exportDialogOpen, setExportDialogOpen] = useState(false);
  const [exportIds, setExportIds] = useState<number[]>([]);
  const [cloudUploadOpen, setCloudUploadOpen] = useState(false);
  const [cloudUploadIds, setCloudUploadIds] = useState<number[]>([]);
  const [shareDialogOpen, setShareDialogOpen] = useState(false);
  const [shareIds, setShareIds] = useState<number[]>([]);
  const [deleteConfirmOpen, setDeleteConfirmOpen] = useState(false);
  const [cullPhotoIds, setCullPhotoIds] = useState<number[]>([]);
  const [pendingDeleteIds, setPendingDeleteIds] = useState<number[]>([]);
  const [pendingDeleteSequenceGroup, setPendingDeleteSequenceGroup] =
    useState(false);

  // biome-ignore lint/correctness/useExhaustiveDependencies: album navigation resets route-local editing controls.
  useEffect(() => {
    setConfirmDelete(false);
    setEditingName(false);
  }, [albumId]);

  const photos = useMemo(() => {
    const raw = activeAlbum?.photos || [];
    if (activeAlbum?.galleryOrder) {
      return raw;
    }
    const sorted = [...raw];
    sorted.sort((a, b) => {
      let cmp = 0;
      if (sortField === "name") {
        cmp = a.filename.localeCompare(b.filename);
      } else if (sortField === "size") {
        cmp = a.fileSize - b.fileSize;
      }
      if (cmp === 0) {
        cmp = (a.id || 0) - (b.id || 0);
      }
      return sortOrder === "asc" ? cmp : -cmp;
    });
    return sorted;
  }, [activeAlbum?.photos, sortField, sortOrder, activeAlbum?.galleryOrder]);

  const photosRef = useRef(photos);
  photosRef.current = photos;

  const selectionActionsRef = useRef<{
    clearSelection: () => void;
    removeFromSelection: (ids: number[]) => void;
  }>({
    clearSelection: () => undefined,
    removeFromSelection: () => undefined,
  });
  const sequenceView = useCollectionSequences({
    albumId: albumNumber,
    onClearSelection: () => selectionActionsRef.current.clearSelection(),
    onRemoveSelection: (ids) =>
      selectionActionsRef.current.removeFromSelection(ids),
    photos,
    storageKey: "album_sequence_view_mode",
  });
  const sequenceMemberIdSet = useMemo(
    () => new Set(getSequenceMemberIds(sequenceView.sequences)),
    [sequenceView.sequences]
  );
  const selectionPhotos = useMemo(
    () =>
      photos.filter((photo) =>
        sequenceView.mode === "sequences"
          ? sequenceMemberIdSet.has(photo.id)
          : !sequenceMemberIdSet.has(photo.id)
      ),
    [photos, sequenceMemberIdSet, sequenceView.mode]
  );
  // 共享 Hooks：选中状态、详情面板
  const {
    selectedIds,
    handleSelect,
    handleSelectMany,
    addToSelection,
    handleKeyboardSelect,
    handleMarqueeSelect,
    clearSelection,
    removeFromSelection,
    selectAllIds,
  } = usePhotoSelection(routeKey, selectionPhotos, {
    ready: !sequenceView.sequencesLoading,
  });
  const { scope: photoActions, runPhotoAction } =
    usePhotoActionScope(selectedIds);
  selectionActionsRef.current = { clearSelection, removeFromSelection };
  const visibleSelectionIds = useMemo(
    () =>
      sequenceView.sequencesLoading
        ? []
        : selectionPhotos.map((photo) => photo.id),
    [selectionPhotos, sequenceView.sequencesLoading]
  );
  const selectAllVisible = useCallback(() => {
    selectAllIds(visibleSelectionIds);
  }, [selectAllIds, visibleSelectionIds]);
  useEffect(() => {
    if (sequenceView.sequencesLoading) {
      return;
    }
    const allowed = new Set(visibleSelectionIds);
    const hidden = [...selectedIds].filter((id) => !allowed.has(id));
    if (hidden.length > 0) {
      removeFromSelection(hidden);
    }
  }, [
    removeFromSelection,
    selectedIds,
    sequenceView.sequencesLoading,
    visibleSelectionIds,
  ]);
  const handleSequenceSelect = useCallback(
    (memberIds: number[], event: React.MouseEvent) => {
      if (event.ctrlKey || event.metaKey) {
        sequenceView.setSelectedSequence(null);
      }
      handleSelectMany(memberIds, event);
    },
    [handleSelectMany, sequenceView.setSelectedSequence]
  );
  const handleSelectSequenceMembers = useCallback(
    (memberIds: number[], selectAll: boolean) => {
      if (selectAll) {
        addToSelection(memberIds);
      } else {
        removeFromSelection(memberIds);
      }
    },
    [addToSelection, removeFromSelection]
  );
  const recentlyViewedContextKey = [
    routeKey,
    sortField,
    sortOrder,
    sequenceView.mode,
  ].join("|");
  const returnDetails = useMemo(
    () => [
      sequenceView.expandedSequence,
      sequenceView.expandedSequenceComplete,
      sequenceView.selectedSequence,
      sequenceView.openSequence,
      sequenceReturnTarget,
    ],
    [
      sequenceView.expandedSequence,
      sequenceView.expandedSequenceComplete,
      sequenceView.selectedSequence,
      sequenceView.openSequence,
      sequenceReturnTarget,
    ]
  );
  const {
    recentlyViewedTarget,
    recentlyViewedPhotoId,
    recentlyViewedPulseActive,
    recentlyViewedPulseKey,
    recentlyViewedReturnRequest,
    clearRecentlyViewed,
    markRecentlyViewed,
    markSequence,
    beginSequence,
    rememberPhoto,
    settleReturn,
    stopPulse,
  } = useGalleryReturn({
    contextKey: recentlyViewedContextKey,
    photos,
    sequences: sequenceView.sequences,
    details: returnDetails,
    ready: !(
      pageLoading ||
      sequenceView.sequencesLoading ||
      sequenceView.sequencesRefreshing
    ),
  });
  const backToTopSequenceIdRef = useRef<number | null>(null);
  const sequenceDetailIdRef = useRef<number | null>(null);
  const dismissSequenceDetail = useCallback(() => {
    if (sequenceView.selectedSequence) {
      markSequence(sequenceView.selectedSequence.id, {
        restorePosition:
          backToTopSequenceIdRef.current !== sequenceView.selectedSequence.id,
      });
    }
    backToTopSequenceIdRef.current = null;
    sequenceDetailIdRef.current = null;
    clearSequenceFocus();
    sequenceView.setSelectedSequence(null);
    setSequenceReturnTarget(null);
  }, [
    sequenceView.selectedSequence,
    sequenceView.setSelectedSequence,
    markSequence,
    clearSequenceFocus,
  ]);
  const backToTopDetailIdRef = useRef<number | null>(null);
  const handleKeyboardPhotoSelect = useCallback(
    (id: number) => {
      backToTopDetailIdRef.current = null;
      backToTopSequenceIdRef.current = null;
      sequenceDetailIdRef.current = null;
      clearSequenceFocus();
      clearRecentlyViewed(id);
      handleKeyboardSelect(id);
    },
    [clearRecentlyViewed, clearSequenceFocus, handleKeyboardSelect]
  );
  const {
    detailDismissed,
    detailPhoto,
    dismissDetail,
    navigateDetail,
    showPhoto,
  } = usePhotoDetailPanel(
    selectedIds,
    selectionPhotos,
    routeKey,
    handleKeyboardPhotoSelect
  );
  const dismissPhotoDetail = useCallback(() => {
    if (detailPhoto) {
      markRecentlyViewed(detailPhoto.id, undefined, {
        restorePosition: backToTopDetailIdRef.current !== detailPhoto.id,
      });
    }
    backToTopDetailIdRef.current = null;
    backToTopSequenceIdRef.current = null;
    sequenceDetailIdRef.current = null;
    clearSequenceFocus();
    dismissDetail();
  }, [detailPhoto, dismissDetail, markRecentlyViewed, clearSequenceFocus]);
  const handleGalleryBackToTop = useCallback(() => {
    backToTopDetailIdRef.current = detailPhoto?.id ?? null;
    backToTopSequenceIdRef.current =
      sequenceDetailIdRef.current ??
      sequenceView.selectedSequence?.id ??
      sequenceReturnTarget?.id ??
      null;
    clearSequenceFocus();
  }, [
    detailPhoto,
    sequenceView.selectedSequence,
    sequenceReturnTarget,
    clearSequenceFocus,
  ]);
  const handleClearSelection = useCallback(() => {
    if (sequenceView.selectedSequence) {
      dismissSequenceDetail();
      dismissDetail();
    } else if (detailPhoto) {
      dismissPhotoDetail();
    } else if (!detailDismissed && selectedIds.size === 1) {
      const selectedPhotoId = selectedIds.values().next().value;
      if (
        selectedPhotoId !== undefined &&
        photos.some((photo) => photo.id === selectedPhotoId)
      ) {
        markRecentlyViewed(selectedPhotoId);
      } else {
        clearRecentlyViewed();
      }
    }
    clearSelection();
    setSequenceReturnTarget(null);
  }, [
    sequenceView.selectedSequence,
    dismissSequenceDetail,
    dismissDetail,
    clearRecentlyViewed,
    clearSelection,
    detailDismissed,
    detailPhoto,
    dismissPhotoDetail,
    markRecentlyViewed,
    photos,
    selectedIds,
  ]);
  useEffect(() => {
    if (
      lightboxIndex >= 0 ||
      quickPreviewIndex >= 0 ||
      sequenceView.openSequence ||
      sequenceView.selectedSequence
    ) {
      clearRecentlyViewed();
    }
  }, [
    clearRecentlyViewed,
    lightboxIndex,
    quickPreviewIndex,
    sequenceView.openSequence,
    sequenceView.selectedSequence,
  ]);
  const handlePhotoSelect = useCallback(
    (id: number, event: React.MouseEvent) => {
      backToTopDetailIdRef.current = null;
      backToTopSequenceIdRef.current = null;
      sequenceDetailIdRef.current = null;
      clearSequenceFocus();
      clearRecentlyViewed(id);
      handleSelect(id, event);
    },
    [clearRecentlyViewed, clearSequenceFocus, handleSelect]
  );

  // handleSelect, handleKeyboardSelect, handleMarqueeSelect 由 usePhotoSelection hook 提供
  const marqueeJustCompleted = useRef(false);
  const wrappedMarqueeSelect = useCallback(
    (ids: Set<number>) => {
      handleMarqueeSelect(ids);
      if (ids.size > 0) {
        marqueeJustCompleted.current = true;
      }
    },
    [handleMarqueeSelect]
  );

  const [allFavorite, setAllFavorite] = useState(false);
  const [confirmDeleteIds, setConfirmDeleteIds] = useState<number[]>([]);

  async function _handleFavoriteSelected() {
    const ids = Array.from(selectedIds);
    const nextFav = !allFavorite;
    try {
      await photoFavoriteActions.set({ ids, favorite: nextFav });
    } catch (err) {
      console.error("[handleFavoriteSelected] failed:", err);
    }
    setAllFavorite(nextFav);
    for (const favId of ids) {
      sequenceView.updateMemberFavorite(favId, nextFav);
    }
    queryClient.invalidateQueries({
      queryKey: ["photos"],
      refetchType: "active",
    });
  }

  const handleToggleFavorite = useCallback(
    async (id: number, requestedValue?: boolean) => {
      const photo = photosRef.current.find((p) => p.id === id);
      if (!photo) {
        return;
      }
      const prevVal = !!photo.isFavorite;
      const newVal = requestedValue ?? !prevVal;
      await photoFavoriteActions.set({ ids: [id], favorite: newVal });
      setAlbum((prev) => {
        if (!prev) {
          return prev;
        }
        return {
          ...prev,
          photos: prev.photos.map((p) =>
            p.id === id ? withPhotoFavorite(p, newVal) : p
          ),
        };
      });
      sequenceView.updateMemberFavorite(id, newVal);
      queryClient.invalidateQueries({
        queryKey: ["photos"],
        refetchType: "active",
      });
      toast.success(
        newVal ? t("toastFavoriteAdded") : t("toastFavoriteRemoved"),
        {
          action: {
            label: t("toastUndo"),
            onClick: async () => {
              await photoFavoriteActions.set({
                ids: [id],
                favorite: prevVal,
              });
              setAlbum((prev) => {
                if (!prev) {
                  return prev;
                }
                return {
                  ...prev,
                  photos: prev.photos.map((p) =>
                    p.id === id ? withPhotoFavorite(p, prevVal) : p
                  ),
                };
              });
              sequenceView.updateMemberFavorite(id, prevVal);
              queryClient.invalidateQueries({
                queryKey: ["photos"],
                refetchType: "active",
              });
            },
          },
        }
      );
    },
    [t, sequenceView.updateMemberFavorite, setAlbum]
  );

  function handleDeleteSelected() {
    setConfirmDeleteIds(Array.from(selectedIds));
  }

  const notifyDeleted = usePhotoDeleteUndo();

  async function deleteWithUndo(ids: number[]) {
    const result = await photoOperationActions.deletePhotos({ ids });
    const removed = new Set(result.succeededIds);
    markRouteDirty(routeKey);
    removeFromSelection(result.succeededIds);
    setAlbum((prev) =>
      prev
        ? {
            ...prev,
            photos: prev.photos.filter((photo) => !removed.has(photo.id)),
            matchCount: Math.max(
              0,
              (prev.matchCount ?? prev.photos.length) - removed.size
            ),
          }
        : prev
    );
    for (const key of ["photos", "folders", "albums"]) {
      queryClient.invalidateQueries({ queryKey: [key] });
    }
    notifyDeleted(result);
  }

  async function performDelete() {
    try {
      await deleteWithUndo(confirmDeleteIds);
    } catch {
      toast.error(t("deleteFailed"));
    } finally {
      setConfirmDeleteIds([]);
    }
  }

  function handleDeletePhoto(id: number) {
    setPendingDeleteSequenceGroup(false);
    setPendingDeleteIds([id]);
    setDeleteConfirmOpen(true);
  }

  async function executeDelete() {
    const ids = pendingDeleteIds;
    setDeleteConfirmOpen(false);
    setPendingDeleteIds([]);
    setPendingDeleteSequenceGroup(false);
    try {
      await deleteWithUndo(ids);
    } catch {
      toast.error(t("toastDeleteFailed"));
    }
  }

  async function handleRemoveSelected() {
    if (!album) {
      return;
    }
    const ids = Array.from(selectedIds);
    await ipc.client.albums.removePhotosFromAlbum({
      albumId: album.id,
      photoIds: ids,
    });
    setAlbum((prev) =>
      prev
        ? { ...prev, photos: prev.photos.filter((p) => !ids.includes(p.id)) }
        : prev
    );
    queryClient.invalidateQueries({ queryKey: ["albums"] });
    clearSelection();
  }

  async function handleRemoveFromAlbum(id: number) {
    if (!album) {
      return;
    }
    await ipc.client.albums.removePhotosFromAlbum({
      albumId: album.id,
      photoIds: [id],
    });
    setAlbum((prev) =>
      prev ? { ...prev, photos: prev.photos.filter((p) => p.id !== id) } : prev
    );
    queryClient.invalidateQueries({ queryKey: ["albums"] });
    removeFromSelection([id]);
    toast.success(t("toastRemovedFromAlbum"));
  }

  async function handleSetAsAlbumCover(id: number) {
    if (!album) {
      return;
    }
    try {
      await ipc.client.albums.updateAlbum({
        id: album.id,
        coverPhotoId: id,
      });
      setAlbum((prev) => (prev ? { ...prev, coverPhotoId: id } : prev));
      queryClient.invalidateQueries({ queryKey: ["albums"] });
      toast.success(t("setAsAlbumCover"));
    } catch {
      // ignore
    }
  }

  async function handleDeleteAlbum() {
    if (!album) {
      return;
    }
    await ipc.client.albums.deleteAlbum({ id: album.id });
    await queryClient.invalidateQueries({ queryKey: ["albums"] });
    navigate({ to: "/albums" as const });
  }

  async function handleSaveName() {
    if (!(album && nameInput.trim())) {
      return;
    }
    try {
      await ipc.client.albums.updateAlbum({
        id: album.id,
        name: nameInput.trim(),
      });
      setAlbum((prev) => (prev ? { ...prev, name: nameInput.trim() } : prev));
      queryClient.invalidateQueries({ queryKey: ["albums"] });
      setEditingName(false);
    } catch {
      toast.error(t("albumRenameFailed"));
    }
  }

  const handleDoubleClick = useCallback(
    (id: number) => {
      const idx = selectionPhotos.findIndex((p) => p.id === id);
      if (idx >= 0) {
        clearSelection();
        dismissDetail();
        setLightboxIndex(idx);
      }
    },
    [clearSelection, dismissDetail, selectionPhotos]
  );

  const handleContextMenu = useCallback(
    (e: React.MouseEvent) => {
      const card = (e.target as HTMLElement).closest(
        "[data-photo-id]"
      ) as HTMLElement | null;
      if (!card) {
        return;
      }
      const id = Number.parseInt(card.dataset.photoId || "", 10);
      const path = card.dataset.photoPath || null;
      const sequenceId = Number.parseInt(card.dataset.sequenceId || "", 10);
      if (!id) {
        return;
      }
      e.preventDefault();
      const inSelection = selectedIds.has(id);
      const isBatch = selectedIds.size > 1 && inSelection;
      const sequence = sequenceId
        ? sequenceView.sequences.find((item) => item.id === sequenceId)
        : undefined;
      const sequenceMemberIds =
        sequence?.matchedPhotoIds ?? sequence?.memberPhotoIds;
      setCtxMenu({
        open: true,
        x: e.clientX,
        y: e.clientY,
        photoId: id,
        photoPath: path,
        staticFrame: requiresStaticFrameWarning({
          path: path ?? undefined,
          animationFrameCount: Number(card.dataset.animationFrames),
        }),
        video: card.dataset.mediaType === "video",
        isBatch,
        selectionCount: isBatch ? selectedIds.size : 1,
        sequenceMemberIds,
      });
    },
    [selectedIds, sequenceView.sequences]
  );

  async function handleOpenExplorer(filePath: string) {
    await ipc.client.shell.openInExplorer({ path: filePath });
  }

  // handleDetailNavigate 由 usePhotoDetailPanel.navigateDetail 提供

  function handleAddToAlbum(id: number) {
    setAddToAlbumIds([id]);
    setAddToAlbumOpen(true);
  }

  function handleExportPhoto(id: number) {
    setExportIds([id]);
    setExportDialogOpen(true);
  }

  function handleExportSelected() {
    runPhotoAction((ids) => {
      setExportIds(ids);
      setExportDialogOpen(true);
    });
  }

  function handleUploadToCloud(id: number) {
    setCloudUploadIds([id]);
    setCloudUploadOpen(true);
  }

  function handleUploadSelectedToCloud() {
    runPhotoAction((ids) => {
      setCloudUploadIds(ids);
      setCloudUploadOpen(true);
    });
  }

  function handleShare(id: number) {
    setShareIds([id]);
    setShareDialogOpen(true);
  }

  function handleShareSelected() {
    runPhotoAction((ids) => {
      setShareIds(ids);
      setShareDialogOpen(true);
    });
  }

  async function handleRenameSelected(pattern: string) {
    const ids = Array.from(selectedIds);
    try {
      const result = await ipc.client.photos.renamePhotos({ ids, pattern });
      queryClient.invalidateQueries({
        queryKey: ["photos"],
        refetchType: "active",
      });
      const r = result as {
        renamed: number;
        errors: number;
        results: Array<{
          id: number;
          oldName: string;
          newName: string;
          error?: string;
        }>;
      };
      toast.success(
        r.errors > 0
          ? t("toastRenamePartial", { count: r.renamed, errors: r.errors })
          : t("toastRenameCount", { count: r.renamed })
      );
      loadAlbum();
      return r;
    } catch {
      toast.error(t("toastRenameFailed"));
      return { renamed: 0, errors: ids.length, results: [] };
    }
  }

  async function handleConvertSelected(options: {
    format: "jpg" | "png" | "webp" | "avif";
    quality: number;
    maxWidth: number;
    outputDir: string;
  }) {
    try {
      const result = await ipc.client.photos.convertPhotos({
        ids: convertIds,
        format: options.format,
        quality: options.quality,
        maxWidth: options.maxWidth || undefined,
        outputDir: options.outputDir,
      });
      return result;
    } catch {
      toast.error(t("toastConvertFailed"));
      return { converted: 0, outputDir: options.outputDir };
    }
  }

  // Keyboard shortcuts
  // biome-ignore lint/correctness/useExhaustiveDependencies: handler functions are intentionally excluded
  useEffect(() => {
    // biome-ignore lint/complexity/noExcessiveCognitiveComplexity: keyboard shortcuts intentionally share one event boundary
    function handleKeyDown(e: KeyboardEvent) {
      if (
        e
          .composedPath()
          .some(
            (target) =>
              target instanceof HTMLElement &&
              (target.dataset.overlayKind === "dialog" ||
                target.dataset.overlayKind === "alert-dialog")
          )
      ) {
        return;
      }
      const tag = (e.target as HTMLElement)?.tagName;
      if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") {
        return;
      }

      if ((e.ctrlKey || e.metaKey) && e.key === "a") {
        e.preventDefault();
        selectAllVisible();
        return;
      }

      if (e.key === "Delete" && selectedIds.size > 0) {
        e.preventDefault();
        handleDeleteSelected();
        return;
      }

      if (e.key === "F2" && selectedIds.size > 0) {
        e.preventDefault();
        setRenameDialogOpen(true);
        return;
      }

      if ((e.ctrlKey || e.metaKey) && e.shiftKey && e.key === "E") {
        e.preventDefault();
        if (selectedIds.size > 0) {
          handleExportSelected();
        }
        return;
      }

      if ((e.ctrlKey || e.metaKey) && e.shiftKey && e.key === "C") {
        e.preventDefault();
        runPhotoAction(setConvertIds);
        return;
      }

      if (e.key === "Escape") {
        if (quickPreviewIndex >= 0) {
          setQuickPreviewIndex(-1);
          return;
        }
        if (renameDialogOpen) {
          setRenameDialogOpen(false);
          return;
        }
        if (convertIds.length > 0) {
          setConvertIds([]);
          return;
        }
        if (sequenceView.selectedSequence) {
          dismissSequenceDetail();
          return;
        }
        if (detailPhoto || selectedIds.size > 0) {
          handleClearSelection();
          return;
        }
      }

      if (e.key === " " && selectedIds.size > 0 && quickPreviewIndex < 0) {
        e.preventDefault();
        const firstId = selectedIds.values().next().value as number;
        const idx = selectionPhotos.findIndex((p) => p.id === firstId);
        if (idx >= 0) {
          setQuickPreviewIndex(idx);
        }
        return;
      }

      if (e.key === "f" && selectedIds.size > 0 && !e.ctrlKey && !e.metaKey) {
        e.preventDefault();
        const ids = [...selectedIds];
        const allFav = ids.every(
          (id) => selectionPhotos.find((p) => p.id === id)?.isFavorite
        );
        const newVal = !allFav;
        photoFavoriteActions.set({ ids, favorite: newVal }).then(() => {
          setAlbum((prev) => {
            if (!prev) {
              return prev;
            }
            const idSet = new Set(ids);
            return {
              ...prev,
              photos: prev.photos.map((p) =>
                idSet.has(p.id) ? withPhotoFavorite(p, newVal) : p
              ),
            };
          });
          queryClient.invalidateQueries({
            queryKey: ["photos"],
            refetchType: "active",
          });
          toast.success(
            newVal
              ? t("toastFavoriteAddedCount", { count: ids.length })
              : t("toastFavoriteRemoved"),
            {
              action: {
                label: t("toastUndo"),
                onClick: async () => {
                  await photoFavoriteActions.set({
                    ids,
                    favorite: allFav,
                  });
                  queryClient.invalidateQueries({
                    queryKey: ["photos"],
                    refetchType: "active",
                  });
                },
              },
            }
          );
        });
        return;
      }

      if (e.key === "i" && !e.ctrlKey && !e.metaKey) {
        e.preventDefault();
        if (detailPhoto) {
          handleClearSelection();
        } else if (selectedIds.size === 1) {
          const id = selectedIds.values().next().value as number;
          handleKeyboardPhotoSelect(id);
        }
      }
    }
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [
    selectionPhotos,
    selectedIds,
    renameDialogOpen,
    convertIds,
    runPhotoAction,
    quickPreviewIndex,
    detailPhoto,
    handleClearSelection,
    handleKeyboardPhotoSelect,
    sequenceView.selectedSequence,
    dismissSequenceDetail,
  ]);

  // handleKeyboardSelect, handleMarqueeSelect 由 usePhotoSelection hook 提供

  const handleSortChange = useCallback((s: SortField, o: SortOrder) => {
    setSortField(s);
    setSortOrder(o);
    try {
      localStorage.setItem(GRID_SORT_FIELD_KEY, s);
      localStorage.setItem(GRID_SORT_ORDER_KEY, o);
    } catch {
      /* ignore */
    }
  }, []);

  const detailOverlayOpen = Boolean(
    sequenceView.selectedSequence || detailPhoto
  );
  useModalFocusTrap({
    active: compactDetailOverlay && detailOverlayOpen && quickPreviewIndex < 0,
    containerRef: detailOverlayRef,
    onEscape: () => {
      if (detailPhoto) {
        handleClearSelection();
      } else {
        dismissSequenceDetail();
        clearSelection();
      }
    },
  });

  return (
    <div
      className="flex h-full min-w-0 flex-col bg-background"
      data-surface="page"
    >
      <div
        className="flex flex-wrap items-center justify-between gap-3 border-border border-b px-4 py-3 sm:px-6 sm:py-4"
        inert={compactDetailOverlay && detailOverlayOpen}
      >
        <div className="flex min-w-0 flex-1 items-center gap-3">
          <button
            className="flex h-8 w-8 items-center justify-center rounded-[6px] text-muted-foreground transition-colors hover:bg-foreground/5 hover:text-foreground"
            onClick={() => navigate({ to: "/albums" as const })}
            type="button"
          >
            <ArrowLeft className="h-5 w-5" />
          </button>
          <div className="min-w-0">
            <div className="flex min-w-0 flex-wrap items-center gap-2">
              {editingName ? (
                <div className="flex min-w-0 flex-wrap items-center gap-2">
                  <SmoothInput
                    autoFocus
                    className="h-8 min-w-0 max-w-full rounded-[6px] border border-input bg-card px-3 font-semibold text-[16px] text-foreground outline-none focus:border-primary"
                    onChange={(e) => setNameInput(e.target.value)}
                    onCompositionEnd={(e) => {
                      composingRef.current = false;
                      setNameInput((e.target as HTMLInputElement).value);
                    }}
                    onCompositionStart={() => {
                      composingRef.current = true;
                    }}
                    onKeyDown={(e) => {
                      if (composingRef.current) {
                        return;
                      }
                      if (e.key === "Enter") {
                        handleSaveName();
                      }
                      if (e.key === "Escape") {
                        setEditingName(false);
                      }
                    }}
                    value={nameInput}
                    wrapperClassName="w-auto"
                  />
                  <button
                    className="rounded-[4px] px-2 py-0.5 text-[11px] text-primary hover:bg-primary/10"
                    onClick={handleSaveName}
                    type="button"
                  >
                    {t("save")}
                  </button>
                </div>
              ) : (
                <h1 className="min-w-0 truncate font-semibold text-[20px] text-foreground tracking-tight sm:text-[24px]">
                  <button
                    className="min-w-0 max-w-full truncate text-left hover:text-primary"
                    onClick={() => {
                      setNameInput(activeAlbum?.name || "");
                      setEditingName(true);
                    }}
                    type="button"
                  >
                    {activeAlbum?.name || t("loading")}
                  </button>
                </h1>
              )}
              {activeAlbum?.isSmart && (
                <span className="flex items-center gap-1 rounded-[4px] bg-secondary px-1.5 py-0.5 text-[10px] text-muted-foreground">
                  <Zap className="h-2.5 w-2.5" />
                  {t("smartAlbumShort")}
                </span>
              )}
            </div>
            {activeAlbum?.description && (
              <p className="mt-0.5 truncate text-[12px] text-muted-foreground/70">
                {activeAlbum.description}
              </p>
            )}
            <p className="mt-0.5 text-[11px] text-muted-foreground/70">
              {activeAlbum?.isSmart
                ? t("smartMatchedPhotos", {
                    count: activeAlbum?.matchCount ?? photos.length,
                  })
                : t("photosCount", { count: photos.length })}
            </p>
          </div>
        </div>
        <div className="flex max-w-full flex-wrap items-center justify-end gap-2">
          {activeAlbum && selectedIds.size > 0 && !activeAlbum.isSmart && (
            <button
              className="rounded-[6px] bg-destructive px-4 py-1.5 font-medium text-[13px] text-white transition-opacity hover:opacity-90"
              onClick={handleRemoveSelected}
              type="button"
            >
              {t("removePhotosCount", { count: selectedIds.size })}
            </button>
          )}
          {activeAlbum && !confirmDelete && (
            <button
              className="flex items-center gap-1.5 rounded-[6px] border border-destructive/30 px-3 py-1.5 text-[12px] text-destructive transition-colors hover:border-destructive hover:bg-destructive/5"
              onClick={() => setConfirmDelete(true)}
              type="button"
            >
              <Trash2 className="h-3.5 w-3.5" />
              {t("deleteAlbum")}
            </button>
          )}
          {confirmDelete && (
            <div className="flex max-w-full flex-wrap items-center gap-2">
              <span className="break-words text-[12px] text-destructive">
                {t("confirmDeleteQuestion")}
              </span>
              <button
                className="rounded-[6px] bg-destructive px-3 py-1 text-[12px] text-white hover:opacity-90"
                onClick={handleDeleteAlbum}
                type="button"
              >
                {t("confirm")}
              </button>
              <button
                className="rounded-[6px] border border-input px-3 py-1 text-[12px] text-muted-foreground hover:text-foreground"
                onClick={() => setConfirmDelete(false)}
                type="button"
              >
                {t("cancel")}
              </button>
            </div>
          )}
        </div>
      </div>

      <div className="relative flex min-h-0 min-w-0 flex-1 overflow-hidden">
        <div
          className="relative flex min-w-0 flex-1"
          inert={compactDetailOverlay && detailOverlayOpen}
        >
          <PhotoGrid
            disablePhotoDrag
            expandedSequence={sequenceView.expandedSequence}
            expandedSequenceComplete={sequenceView.expandedSequenceComplete}
            expandingSequenceId={sequenceView.expandingSequenceId}
            glassToolbar
            inlineDetailPhotoId={
              compactDetailOverlay ? undefined : (detailPhoto?.id ?? null)
            }
            inlineDetailSequenceId={
              compactDetailOverlay
                ? undefined
                : (sequenceView.selectedSequence?.id ?? null)
            }
            isPlaceholderData={pageLoading}
            loading={
              pageLoading ||
              (sequenceView.mode === "sequences" &&
                sequenceView.sequencesLoading)
            }
            onBackgroundClick={() => {
              if (marqueeJustCompleted.current) {
                marqueeJustCompleted.current = false;
                return;
              }
              handleClearSelection();
            }}
            onBackToTop={handleGalleryBackToTop}
            onContextMenu={handleContextMenu}
            onDoubleClick={handleDoubleClick}
            onKeyboardSelect={handleKeyboardPhotoSelect}
            onMarqueeSelect={wrappedMarqueeSelect}
            onOpenSequence={(id) => {
              clearSequenceFocus();
              beginSequence(id);
              dismissDetail();
              setSequenceReturnTarget(null);
              sequenceView.openPlayback(id);
            }}
            onOpenSequenceDetails={(id, event) => {
              backToTopDetailIdRef.current = null;
              backToTopSequenceIdRef.current = null;
              sequenceDetailIdRef.current = id;
              if (compactDetailOverlay) {
                clearSequenceFocus();
              } else {
                requestSequenceFocus(id, null, event);
              }
              beginSequence(id);
              sequenceView.openDetails(id);
            }}
            onRetrySequences={sequenceView.refreshSequences}
            onReturnLocated={settleReturn}
            onSelect={handlePhotoSelect}
            onSelectSequence={handleSequenceSelect}
            onSelectSequenceMembers={handleSelectSequenceMembers}
            onSequenceFocusHandled={clearSequenceFocus}
            onSequenceModeChange={(mode) => {
              clearSequenceFocus();
              sequenceView.setMode(mode);
            }}
            onSequenceMutationComplete={sequenceView.refreshSequences}
            onSequenceOrderChange={sequenceView.updateSequenceOrder}
            onSortChange={handleSortChange}
            onToggleFavorite={handleToggleFavorite}
            onToggleSequenceExpand={(id) => {
              clearSequenceFocus();
              if (
                recentlyViewedTarget &&
                "sequenceId" in recentlyViewedTarget &&
                recentlyViewedTarget.sequenceId === id
              ) {
                stopPulse();
              } else {
                clearRecentlyViewed();
              }
              sequenceView.toggleExpand(id);
            }}
            photos={photos}
            preserveOnSequenceError={sequenceView.sequencesConfirmed}
            recentlyViewedPhotoId={recentlyViewedPhotoId}
            recentlyViewedPulseActive={recentlyViewedPulseActive}
            recentlyViewedPulseKey={recentlyViewedPulseKey}
            recentlyViewedReturnRequest={recentlyViewedReturnRequest}
            recentlyViewedTarget={recentlyViewedTarget}
            routeKey={routeKey}
            selectedIds={selectedIds}
            sequenceCount={sequenceView.sequences.length}
            sequenceError={
              sequenceView.sequencesError ? t("loadFailedRetry") : null
            }
            sequenceFocusRequest={sequenceFocusRequest}
            sequenceLoading={sequenceView.sequencesLoading}
            sequenceMode={sequenceView.mode}
            sequences={sequenceView.sequences}
            showGroupHeaders={false}
            sort={sortField}
            sortOrder={sortOrder}
          />
          <SelectionActionBar
            allFavorite={
              selectedIds.size > 0 &&
              [...selectedIds].every(
                (id) => selectionPhotos.find((p) => p.id === id)?.isFavorite
              )
            }
            cullEligibleCount={photoActions?.cullIds.length ?? 0}
            onAddToAlbum={() => {
              setAddToAlbumIds(Array.from(selectedIds));
              setAddToAlbumOpen(true);
            }}
            onClearSelection={handleClearSelection}
            onConvert={
              photoActions?.imageIds.length
                ? () => runPhotoAction(setConvertIds)
                : undefined
            }
            onDelete={handleDeleteSelected}
            onExport={
              photoActions?.imageIds.length ? handleExportSelected : undefined
            }
            onRename={() => setRenameDialogOpen(true)}
            onSelectAll={selectAllVisible}
            onShare={
              photoActions?.imageIds.length ? handleShareSelected : undefined
            }
            onStartCull={
              photoActions?.cullIds.length
                ? () => runPhotoAction(setCullPhotoIds, "cullIds")
                : undefined
            }
            onToggleFavorite={() => {
              const ids = [...selectedIds];
              const allFav = ids.every(
                (id) => selectionPhotos.find((p) => p.id === id)?.isFavorite
              );
              const newVal = !allFav;
              photoFavoriteActions.set({ ids, favorite: newVal }).then(() => {
                setAlbum((prev) => {
                  if (!prev) {
                    return prev;
                  }
                  const idSet = new Set(ids);
                  return {
                    ...prev,
                    photos: prev.photos.map((p) =>
                      idSet.has(p.id) ? withPhotoFavorite(p, newVal) : p
                    ),
                  };
                });
                queryClient.invalidateQueries({
                  queryKey: ["photos"],
                  refetchType: "active",
                });
                toast.success(
                  newVal
                    ? t("toastFavoriteAddedCount", { count: ids.length })
                    : t("toastFavoriteRemoved"),
                  {
                    action: {
                      label: t("toastUndo"),
                      onClick: async () => {
                        await photoFavoriteActions.set({
                          ids,
                          favorite: allFav,
                        });
                        queryClient.invalidateQueries({
                          queryKey: ["photos"],
                        });
                      },
                    },
                  }
                );
              });
            }}
            onUploadToCloud={
              photoActions?.imageIds.length
                ? handleUploadSelectedToCloud
                : undefined
            }
            selectedCount={selectedIds.size}
            selectedIds={photoActions?.imageIds}
            selectionScopeLabel={t("selectResultPhotos", {
              count: visibleSelectionIds.length,
            })}
            selectionTotal={visibleSelectionIds.length}
            skippedVideoCount={photoActions?.videoCount}
          />
        </div>
        {(sequenceView.selectedSequence || detailPhoto) && (
          <button
            aria-label={t("close")}
            className="absolute inset-0 z-30 border-0 bg-black/20 lg:hidden"
            data-press-feedback="static"
            onClick={() => {
              if (detailPhoto) {
                handleClearSelection();
              } else {
                dismissSequenceDetail();
                clearSelection();
              }
            }}
            type="button"
          />
        )}
        <div
          className="absolute inset-y-0 right-0 z-40 max-w-[calc(100%-0.5rem)] overflow-hidden shadow-[-16px_0_36px_-24px_rgb(0_0_0/0.55)] lg:static lg:z-auto lg:max-w-none lg:overflow-visible lg:shadow-none"
          ref={detailOverlayRef}
          role={compactDetailOverlay ? "dialog" : "complementary"}
        >
          {sequenceView.selectedSequence ? (
            <SequenceDetailPanel
              onClose={dismissSequenceDetail}
              onOpenPhoto={(photoId, event) => {
                const member = sequenceView.selectedSequence?.members.find(
                  (m) => m.id === photoId
                );
                if (sequenceView.selectedSequence) {
                  rememberPhoto(photoId, sequenceView.selectedSequence.id);
                }
                setSequenceReturnTarget(sequenceView.selectedSequence);
                sequenceView.setSelectedSequence(null);
                handleKeyboardPhotoSelect(photoId);
                if (member) {
                  showPhoto(member);
                }
                if (sequenceView.selectedSequence && !compactDetailOverlay) {
                  requestSequenceFocus(
                    sequenceView.selectedSequence.id,
                    photoId,
                    event
                  );
                }
              }}
              onPlay={() => {
                if (sequenceView.selectedSequence) {
                  sequenceView.setOpenSequence(sequenceView.selectedSequence);
                }
              }}
              onSetRepresentative={(sequenceId, photoId) => {
                ipc.client.photos
                  .setSequenceRepresentative({ id: sequenceId, photoId })
                  .then(() => {
                    sequenceView.setSelectedSequence((current) =>
                      current?.id === sequenceId
                        ? {
                            ...current,
                            representativePhotoId: photoId,
                            source: "manual",
                            userLocked: true,
                          }
                        : current
                    );
                    toast.success(t("sequenceManualRepresentativeSet"));
                  })
                  .catch(() =>
                    toast.error(t("sequenceRepresentativeSetFailed"))
                  );
              }}
              sequence={sequenceView.selectedSequence}
              width={360}
            />
          ) : (
            <PhotoDetailPanel
              onClose={() => {
                handleClearSelection();
              }}
              onNavigate={navigateDetail}
              onOpenExplorer={handleOpenExplorer}
              onResolveSource={(photoId) =>
                navigate({
                  to: "/settings/library",
                  search: { photoId },
                  state: (previous) => ({
                    libraryReturnIndex: previous.__TSR_index,
                  }),
                })
              }
              onReturnToSequence={
                sequenceReturnTarget
                  ? () => {
                      if (detailPhoto) {
                        rememberPhoto(detailPhoto.id, sequenceReturnTarget.id);
                      }
                      dismissDetail();
                      clearSelection();
                      sequenceDetailIdRef.current = sequenceReturnTarget.id;
                      sequenceView.setSelectedSequence(sequenceReturnTarget);
                      setSequenceReturnTarget(null);
                    }
                  : undefined
              }
              photo={detailPhoto}
            />
          )}
        </div>
      </div>

      {lightboxIndex >= 0 && (
        <PhotoLightbox
          initialIndex={lightboxIndex}
          modalOpen={addToAlbumOpen}
          onAddToAlbum={handleAddToAlbum}
          onClose={({ photoId }) => {
            setLightboxIndex(-1);
            markRecentlyViewed(photoId);
          }}
          onToggleFavorite={handleToggleFavorite}
          open={lightboxIndex >= 0}
          photos={selectionPhotos}
        />
      )}
      {sequenceView.openSequence && (
        <PhotoLightbox
          initialIndex={0}
          onClose={({ photoId }) => {
            const sequenceId = sequenceView.openSequence?.id;
            rememberPhoto(photoId, sequenceId);
            sequenceView.setOpenSequence(null);
            if (!(sequenceView.selectedSequence || detailPhoto)) {
              markRecentlyViewed(photoId, sequenceId);
            }
          }}
          onToggleFavorite={handleToggleFavorite}
          open={true}
          photos={sequenceView.openSequence.members}
          sequencePlayback={true}
          showThumbnailsInitially={true}
        />
      )}
      {quickPreviewIndex >= 0 && selectionPhotos[quickPreviewIndex] && (
        <QuickPreview
          index={quickPreviewIndex}
          onClose={() => setQuickPreviewIndex(-1)}
          onNavigate={(dir) => {
            setQuickPreviewIndex((prev) => {
              const next = prev + dir;
              if (next < 0 || next >= selectionPhotos.length) {
                return prev;
              }
              handleKeyboardPhotoSelect(selectionPhotos[next].id);
              return next;
            });
          }}
          onOpenLightbox={() => {
            setLightboxIndex(quickPreviewIndex);
            setQuickPreviewIndex(-1);
          }}
          photo={selectionPhotos[quickPreviewIndex]}
          photos={selectionPhotos}
          total={selectionPhotos.length}
        />
      )}

      <PhotoContextMenu
        menu={
          ctxMenu.isBatch
            ? {
                ...ctxMenu,
                imageCount: photoActions?.imageIds.length ?? 0,
                videoCount: photoActions?.videoCount,
              }
            : ctxMenu
        }
        onAddToAlbum={handleAddToAlbum}
        onBatchAddToAlbum={() => {
          setAddToAlbumIds(Array.from(selectedIds));
          setAddToAlbumOpen(true);
          setCtxMenu((prev) => ({ ...prev, open: false }));
        }}
        onBatchDelete={handleDeleteSelected}
        onBatchExport={handleExportSelected}
        onBatchRemoveFromAlbum={
          canEditAlbum ? () => handleRemoveSelected() : undefined
        }
        onBatchShare={handleShareSelected}
        onBatchToggleFavorite={() => {
          const ids = [...selectedIds];
          const allFav = ids.every(
            (id) => selectionPhotos.find((p) => p.id === id)?.isFavorite
          );
          const newVal = !allFav;
          photoFavoriteActions.set({ ids, favorite: newVal }).then(() => {
            queryClient.invalidateQueries({
              queryKey: ["photos"],
              refetchType: "active",
            });
            toast.success(
              newVal
                ? t("toastFavoriteAddedCount", { count: ids.length })
                : t("toastFavoriteRemoved"),
              {
                action: {
                  label: t("toastUndo"),
                  onClick: async () => {
                    await photoFavoriteActions.set({
                      ids,
                      favorite: allFav,
                    });
                    queryClient.invalidateQueries({
                      queryKey: ["photos"],
                      refetchType: "active",
                    });
                  },
                },
              }
            );
          });
        }}
        onBatchUploadToCloud={handleUploadSelectedToCloud}
        onClose={() => setCtxMenu((prev) => ({ ...prev, open: false }))}
        onDelete={handleDeletePhoto}
        onDeleteSequenceGroup={(ids) => {
          setPendingDeleteSequenceGroup(true);
          setPendingDeleteIds(ids);
          setDeleteConfirmOpen(true);
        }}
        onExport={handleExportPhoto}
        onOpenExplorer={handleOpenExplorer}
        onRemoveFromAlbum={canEditAlbum ? handleRemoveFromAlbum : undefined}
        onSetAsAlbumCover={canEditAlbum ? handleSetAsAlbumCover : undefined}
        onShare={handleShare}
        onToggleFavorite={handleToggleFavorite}
        onUploadToCloud={handleUploadToCloud}
      />

      <AddToAlbumDialog
        elevated={lightboxIndex >= 0}
        onClose={() => {
          setAddToAlbumOpen(false);
          setAddToAlbumIds([]);
        }}
        open={addToAlbumOpen}
        photoIds={addToAlbumIds}
      />

      <ExportDialog
        onClose={() => {
          setExportDialogOpen(false);
          setExportIds([]);
        }}
        open={exportDialogOpen}
        photoIds={exportIds}
        scope={photoActions}
      />

      <BatchRenameDialog
        onClose={() => {
          setRenameDialogOpen(false);
        }}
        onRename={handleRenameSelected}
        open={renameDialogOpen}
        photoCount={selectedIds.size}
        sampleFilename={photos[0]?.filename || ""}
      />

      <FormatConvertDialog
        onClose={() => setConvertIds([])}
        onConvert={handleConvertSelected}
        open={convertIds.length > 0}
        photoCount={convertIds.length}
        photoIds={convertIds}
        scope={photoActions}
      />

      <CloudUploadDialog
        onClose={() => {
          setCloudUploadOpen(false);
          setCloudUploadIds([]);
        }}
        open={cloudUploadOpen}
        photoIds={cloudUploadIds}
      />

      <ShareDialog
        onClose={() => {
          setShareDialogOpen(false);
          setShareIds([]);
        }}
        open={shareDialogOpen}
        photoIds={shareIds}
        scope={photoActions}
      />

      <ConfirmDialog
        confirmText={t("delete")}
        description={t("confirmDeleteDescription", {
          target:
            confirmDeleteIds.length > 1
              ? t("confirmDeleteTargetPhotos", {
                  count: confirmDeleteIds.length,
                })
              : t("confirmDeleteTargetPhoto"),
        })}
        destructive
        onCancel={() => setConfirmDeleteIds([])}
        onConfirm={performDelete}
        open={confirmDeleteIds.length > 0}
        title={t("confirmDeleteTitle")}
      />

      <ConfirmDeleteDialog
        count={pendingDeleteIds.length}
        onCancel={() => {
          setDeleteConfirmOpen(false);
          setPendingDeleteIds([]);
          setPendingDeleteSequenceGroup(false);
        }}
        onConfirm={executeDelete}
        open={deleteConfirmOpen}
        sequenceGroup={pendingDeleteSequenceGroup}
      />
      <CullStartDialog
        onClose={() => setCullPhotoIds([])}
        onCreated={(sessionId) => {
          setCullPhotoIds([]);
          clearSelection();
          navigate({
            to: "/cull/$sessionId",
            params: { sessionId: String(sessionId) },
          });
        }}
        open={cullPhotoIds.length > 0}
        photoIds={cullPhotoIds}
      />
    </div>
  );
}

export const Route = createFileRoute("/albums/$albumId" as const)({
  component: AlbumDetailPage,
  errorComponent: RouteError,
});
