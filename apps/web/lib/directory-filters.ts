import { GENDER, type Gender } from "@careconnect/shared-types";

/** The fee slider's range; its top end means "any fee". */
export const FEE_STEP = 500;
export const FEE_MIN = 500;
export const FEE_ANY = 10_000;

export interface DirectoryFilters {
  city: string;
  q?: string;
  specialty?: string;
  gender?: Gender;
  sehatCard?: "1";
  video?: "1";
  maxFee?: number;
}

type RawParams = Record<string, string | string[] | undefined>;

/** The filters in the address; anything it doesn't know is left out rather than an error. */
export function directoryFiltersFrom(sp: RawParams, defaultCity: string): DirectoryFilters {
  const text = (key: string) => {
    const v = sp[key];
    return typeof v === "string" && v ? v : undefined;
  };
  const fee = Number(text("maxFee"));
  return {
    city: text("city") ?? defaultCity,
    q: text("q"),
    specialty: text("specialty"),
    gender: GENDER.find((g) => g === sp.gender),
    sehatCard: sp.sehatCard === "1" ? "1" : undefined,
    video: sp.video === "1" ? "1" : undefined,
    maxFee: fee >= FEE_MIN && fee < FEE_ANY ? fee : undefined,
  };
}

/** The directory's address with these filters. */
export function directoryHref(filters: DirectoryFilters): string {
  const query = new URLSearchParams();
  for (const [key, value] of Object.entries(filters)) {
    if (value !== undefined) query.set(key, String(value));
  }
  return `/directory?${query}`;
}
