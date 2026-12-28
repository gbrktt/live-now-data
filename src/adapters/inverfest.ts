// Lote Ingesta-XX (2026-12-23): adaptador WordPress REST API para Inverfest (Edición 2027).
// Valido: `npm test` (Definición de Done, .clinerules/30-validation.md).

import type { EventSourceAdapter, IngestScope, RawEventBatch } from "../types.ts";
import type { SourceCode } from "../types.ts";

interface InverfestAdapterOptions {
  dataUrl?: string;
  cityFilter?: string;
  fetchFn?: typeof fetch;
  cacheTtlSeconds?: number;
}

export class InverfestAdapter implements EventSourceAdapter {
  readonly source: SourceCode = "inverfest";
  private dataUrl: string;
  private cityFilter?: string;
  private fetchFn: typeof fetch;

  constructor(opts: InverfestAdapterOptions = {}) {
    this.dataUrl = opts.dataUrl ?? "https://inverfest.com/wp-json/wp/v2/concierto?_embed=1&per_page=100&edicion=3";
    this.cityFilter = opts.cityFilter;
    this.fetchFn = opts.fetchFn ?? globalThis.fetch;
  }

  async fetchScopeBatch(
    _scope: IngestScope,
    page: number,
    _size: number = 100
  ): Promise<RawEventBatch> {
    if (page > 0) {
      return { events: [], pageNumber: page, totalPages: 0, totalElements: 0 };
    }
    if (!this.dataUrl) {
      return { events: [], pageNumber: 0, totalPages: 1, totalElements: 0 };
    }

    let allItems: unknown[] = [];
    let currentPage = 1;
    let totalPages = 1;
    let totalElements = 0;

    while (currentPage <= totalPages) {
      const separator = this.dataUrl.includes("?") ? "&" : "?";
      const url = `${this.dataUrl}${separator}page=${currentPage}`;
      const res = await this.fetchFn(url);
      if (!res.ok) {
        if (currentPage === 1) {
          throw new Error(`Inverfest WP API HTTP error: ${res.status} ${res.statusText}`);
        }
        break;
      }

      const totalPagesHeader = res.headers.get("x-wp-totalpages");
      if (totalPagesHeader) totalPages = Number(totalPagesHeader);

      const totalElementsHeader = res.headers.get("x-wp-total");
      if (totalElementsHeader) totalElements = Number(totalElementsHeader);

      const items = (await res.json()) as unknown[];
      if (!Array.isArray(items) || items.length === 0) break;

      allItems.push(...items);
      currentPage++;
    }

    let filtered = allItems;
    if (this.cityFilter) {
      filtered = allItems.filter((item) => {
        const embedded = (item as Record<string, unknown>)["_embedded"];
        const termsGroup = Array.isArray((embedded as Record<string, unknown>)?.["wp:term"])
          ? ((embedded as Record<string, unknown>)["wp:term"] as unknown[][])
          : [];
        const ciudadTerms = Array.isArray(termsGroup[0]) ? (termsGroup[0] as Array<Record<string, unknown>>) : [];
        const cityName = String(ciudadTerms[0]?.["name"] ?? "Madrid");
        return cityName.toLowerCase() === this.cityFilter!.toLowerCase();
      });
    }

    return {
      events: filtered,
      pageNumber: 0,
      totalPages: Math.max(1, totalPages),
      totalElements: totalElements || filtered.length,
    };
  }
}
