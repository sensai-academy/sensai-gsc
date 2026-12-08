import { UserError } from "./errors.js";
import type { Site } from "./gsc/api.js";

/** A property selection or permission problem (as distinct from credential failures). */
export class PropertyError extends UserError {}

/** Properties the account can actually read (unverified ones return no data). */
export function usableSites(sites: Site[]): Site[] {
  return sites.filter((s) => s.permissionLevel !== "siteUnverifiedUser");
}

export function selectProperty(sites: Site[], preferred?: string | undefined): Site {
  const usable = usableSites(sites);
  if (!usable.length) {
    throw new PropertyError(
      "the account works, but sees no property",
      "in Search Console: Settings -> Users and permissions -> add the account (Restricted is enough); wait a minute, run again",
    );
  }
  if (preferred) {
    const hit = usable.find((s) => s.siteUrl === preferred);
    if (!hit) {
      throw new PropertyError(
        `property not found: ${preferred}`,
        `use the exact name from the list: ${usable.map((s) => s.siteUrl).join(", ")}`,
      );
    }
    return hit;
  }
  if (usable.length === 1) return usable[0] as Site;
  throw new PropertyError(
    "more than one property",
    `choose one with --property <name> or GSC_PROPERTY=<name>. Available: ${usable.map((s) => s.siteUrl).join(", ")}`,
  );
}
