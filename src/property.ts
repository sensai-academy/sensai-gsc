import { UserError } from "./errors.js";
import { z } from "zod";
import type { GscClient, Site } from "./gsc/api.js";

/** A property selection or permission problem (as distinct from credential failures). */
export const httpUrl = z.url({ protocol: /^https?$/ }).refine((value) => /^https?:\/\//i.test(value), "Use a full HTTP or HTTPS URL");
export const languageCodeField = z.string().regex(/^[A-Za-z]{2,8}(?:-[A-Za-z0-9]{1,8})*$/, "Use a BCP 47 language code, e.g. en-US").optional();

export class PropertyError extends UserError {
  constructor(message: string, fix: string, readonly mcpFix = fix) {
    super(message, fix);
  }
}

export const PLATFORM_PROPERTY_PREFIX = "sc-creator-profile:";

/** Unknown identifier formats are left to Google to validate. */
export function propertyContainsUrl(property: string, url: URL): boolean | undefined {
  if (property.startsWith(PLATFORM_PROPERTY_PREFIX)) return false;
  if (property.startsWith("sc-domain:")) {
    const domain = property.slice("sc-domain:".length).toLowerCase();
    const host = url.hostname.replace(/\.$/, "");
    return host === domain || host.endsWith(`.${domain}`);
  }
  if (/^https?:\/\//i.test(property)) {
    try {
      return url.href.startsWith(new URL(property).href);
    } catch { /* Let Google report a malformed property ID. */ }
  }
  return undefined;
}

export async function inspectPropertyUrl(g: GscClient, property: string, inspectionUrl: string, languageCode?: string) {
  if (property.startsWith(PLATFORM_PROPERTY_PREFIX)) {
    throw new UserError("URL Inspection is not applicable to platform properties", "Use a readable domain or URL-prefix property that covers the URL.");
  }
  const url = new URL(inspectionUrl);
  if (propertyContainsUrl(property, url) === false) {
    // A failed property lookup shouldn't mask the URL mismatch.
    const sites = usableSites(await g.listSites().catch(() => []));
    const match = sites.find((site) => propertyContainsUrl(site.siteUrl, url));
    throw new UserError(`URL ${inspectionUrl} is outside property ${property}.`, match
      ? `Use the matching property ${match.siteUrl}, or inspect a URL under ${property}.`
      : `Select a readable property that covers ${url.hostname}, or inspect a URL under ${property}.`);
  }
  return g.inspectUrl(property, inspectionUrl, languageCode);
}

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
  const available = `Available: ${usable.map((s) => s.siteUrl).join(", ")}`;
  throw new PropertyError("more than one property", `choose one with --property <name> or GSC_PROPERTY=<name>. ${available}`, available);
}
