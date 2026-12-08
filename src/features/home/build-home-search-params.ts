import type { PhotoSearchParams } from "@/actions/photo-search";
import type { SearchResultSource } from "@/types/photo";
import type { ExifFilters } from "@/types/search";
import { buildSearchFilterParams } from "@/utils/search-filter-params";
/** Keep initial and continuation filters identical, including local date boundaries. */
export function buildHomeSearchParams(
  query: string,
  filters?: ExifFilters,
  effectiveColorHex?: string | null,
  pagination: {
    cursor?: string;
    offset?: number;
    source?: SearchResultSource;
  } = {}
) {
  const searchParams: PhotoSearchParams = {
    limit: 100,
    ...pagination,
  };
  if (query.trim()) {
    searchParams.query = query.trim();
  }
  if (effectiveColorHex) {
    searchParams.colorHex = effectiveColorHex;
  }
  Object.assign(searchParams, buildSearchFilterParams(filters));
  return searchParams;
}
