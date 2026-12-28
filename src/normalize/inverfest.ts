// Lote Ingesta-XX (2026-12-23): normalizador Inverfest para WordPress REST API (`concierto`).
// Valido: `npm test` (Definición de Done, .clinerules/30-validation.md).

import { mapGenre } from "../genre.ts";
import { zonedLocalToUtc } from "./tz.ts";
import type {
  CanonicalEvent,
  CanonicalOccurrence,
  CanonicalVenue,
  Normalizer,
} from "../types.ts";

const DEFAULT_DURATION_HOURS = 3;
const MAX_DESCRIPTION_LENGTH = 600;
const TIMEZONE = "Europe/Madrid";
const CITY = "Madrid";

type JsonRecord = Record<string, unknown>;

function asRecord(v: unknown): JsonRecord | null {
  return typeof v === "object" && v !== null ? (v as JsonRecord) : null;
}

function asString(v: unknown): string | null {
  return typeof v === "string" && v.trim().length > 0 ? v.trim() : null;
}

function asNumber(v: unknown): number | null {
  if (v === null || v === undefined || v === "") return null;
  const n = typeof v === "number" ? v : Number(v);
  return Number.isFinite(n) ? n : null;
}

function parseDateFromSlug(slug: string): { dateStr: string; timeStr: string } {
  const match = slug.match(/(\d{4})-(\d{2})-(\d{2})/);
  if (match) {
    return {
      dateStr: `${match[1]}-${match[2]}-${match[3]}`,
      timeStr: "20:00",
    };
  }
  return { dateStr: "", timeStr: "20:00" };
}

export class InverfestNormalizer implements Normalizer<unknown> {
  toCanonical(value: unknown): CanonicalEvent | null {
    const raw = asRecord(value);
    if (!raw) return null;

    const id = asNumber(raw["id"]) !== null ? String(raw["id"]) : asString(raw["id"]);
    const titleObj = asRecord(raw["title"]);
    const title = asString(titleObj?.["rendered"]) ?? asString(raw["title"]);
    if (!id || !title) return null;

    const slug = asString(raw["slug"]) ?? "";
    const { dateStr, timeStr } = parseDateFromSlug(slug);
    if (!dateStr) return null;

    const startsAt = zonedLocalToUtc(dateStr, timeStr, TIMEZONE);
    if (!startsAt) return null;

    const endsAt = (() => {
      const d = new Date(startsAt);
      d.setHours(d.getHours() + DEFAULT_DURATION_HOURS);
      return d.toISOString();
    })();

    const embedded = asRecord(raw["_embedded"]);
    const termsGroup = Array.isArray(embedded?.["wp:term"]) ? (embedded["wp:term"] as unknown[][]) : [];
    const ciudadTerms = Array.isArray(termsGroup[0]) ? (termsGroup[0] as JsonRecord[]) : [];
    const sedeTerms = Array.isArray(termsGroup[1]) ? (termsGroup[1] as JsonRecord[]) : [];
    const generoTerms = Array.isArray(termsGroup[2]) ? (termsGroup[2] as JsonRecord[]) : [];

    const cityName = asString(ciudadTerms[0]?.["name"]) ?? CITY;
    const venueName = asString(sedeTerms[0]?.["name"]) ?? "Sala Inverfest";

    let lat = 40.4168;
    let lng = -3.7038;
    const vLower = venueName.toLowerCase();
    if (vLower.includes("price")) { lat = 40.4102; lng = -3.7011; }
    else if (vLower.includes("riviera")) { lat = 40.4116; lng = -3.7196; }
    else if (vLower.includes("sol")) { lat = 40.4170; lng = -3.7026; }
    else if (vLower.includes("eslava")) { lat = 40.4165; lng = -3.7067; }
    else if (vLower.includes("wizink") || vLower.includes("movistar")) { lat = 40.4262; lng = -3.6708; }
    else if (vLower.includes("auditorio")) { lat = 41.6488; lng = -0.8891; }

    const sourceVenueId = `inverfest:venue:${venueName}`;
    const venue: CanonicalVenue = {
      source: "inverfest",
      sourceVenueId,
      name: venueName,
      lat,
      lng,
      address: null,
      city: cityName,
      noiseLevel: null,
      timezone: TIMEZONE,
      externalUrl: null,
    };

    const occurrence: CanonicalOccurrence = {
      sourceInstanceId: id,
      startsAt,
      endsAt,
    };

    const providerGenres = generoTerms.map(t => asString(t["name"])).filter(Boolean) as string[];
    const genre = mapGenre(providerGenres[0] ?? null, providerGenres[1] ?? null) ?? null;

    const contentObj = asRecord(raw["content"]);
    const rawContent = asString(contentObj?.["rendered"]);
    const description = rawContent
      ? rawContent.replace(/<[^>]*>?/gm, "").replace(/\s+/g, " ").trim().slice(0, MAX_DESCRIPTION_LENGTH)
      : null;

    const externalUrl = asString(raw["link"]);

    const mediaList = Array.isArray(embedded?.["wp:featuredmedia"]) ? (embedded["wp:featuredmedia"] as JsonRecord[]) : [];
    const imageUrl = asString(mediaList[0]?.["source_url"]);
    const images = imageUrl ? [imageUrl] : [];

    const status = asString(raw["status"]);
    const isActive = status === "publish" || status === "active" || !status;

    return {
      source: "inverfest",
      sourceEventId: id,
      title,
      genre,
      priceFrom: null,
      priceTo: null,
      description,
      externalUrl,
      images,
      isActive,
      metadata: {
        providerName: "Inverfest (WordPress API)",
        providerGenres,
        sourceFestival: "inverfest",
      },
      venue,
      occurrences: [occurrence],
      sourceReliability: 80,
    };
  }
}
