import {
  activeProfile,
  createProfile,
  loadProfiles,
  saveProfiles,
  setActiveProfile,
} from "./client-profiles";

/**
 * The template user: a one-click way to see the app do its whole job without
 * handing over any personal account.
 *
 * The main screen's empty state offers this when no profile is active: it adds
 * the same kind of browser-local profile the Profiles screen creates — but for
 * chess.com's MagnusCarlsen, whose public games then import and queue for
 * engine analysis exactly like anyone else's. Games are filed by *account*, so
 * nothing about this profile is special server-side, and deleting the profile
 * from the browser leaves the games and their analysis behind as usual.
 */

export const TEMPLATE_USER = {
  name: "Magnus Carlsen",
  chesscom: "MagnusCarlsen",
} as const;

/**
 * Games to import, per account. Matches the Games tab's own default, so the
 * template behaves like any profile that imported without touching the selector.
 */
export const TEMPLATE_IMPORT_MAX = 100;

export interface TemplateUserResult {
  /** The active profile id after the call. */
  profileId: string;
  /** False when this browser already had a MagnusCarlsen profile — it was reused. */
  created: boolean;
  imported: number;
  analysisQueued: number;
  alreadyKnown: number;
}

/**
 * Create (or reuse) the template profile, make it active, link any games the
 * deployment already holds for the account, and import recent ones.
 *
 * Runs entirely in the browser: the profile list lives in localStorage, the
 * active one rides the `cd_profile` cookie, and the server is told nothing
 * beyond the two requests the Profiles screen itself makes.
 */
export async function addTemplateUser(): Promise<TemplateUserResult> {
  const existing = loadProfiles().find(
    (p) => p.chesscom.trim().toLowerCase() === TEMPLATE_USER.chesscom.toLowerCase()
  );

  let profile = existing;
  let created = false;
  if (!profile) {
    profile = createProfile(TEMPLATE_USER.name, "", TEMPLATE_USER.chesscom, "");
    saveProfiles([...loadProfiles(), profile]);
    created = true;
  }

  // Making it active is what scopes every later request to this account.
  setActiveProfile(profile);

  // Link first: any game already stored for MagnusCarlsen attaches without
  // being fetched again — the same call the Profiles screen makes on activate.
  const linkRes = await fetch("/api/settings", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ sync: true }),
  });
  if (!linkRes.ok) {
    throw new Error(`Could not link the account (${linkRes.status}).`);
  }

  // Then import. No token: the account's public games need none.
  const importRes = await fetch("/api/import", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ lichessToken: "", max: TEMPLATE_IMPORT_MAX }),
  });
  const body = (await importRes.json().catch(() => null)) as
    | { error?: string; imported?: number; analysisQueued?: number; accounts?: Array<{ alreadyKnown?: number }> }
    | null;
  if (!importRes.ok) {
    throw new Error(body?.error ?? `Import failed (${importRes.status}).`);
  }

  const active = activeProfile();
  return {
    profileId: active?.id ?? profile.id,
    created,
    imported: Number(body?.imported ?? 0),
    analysisQueued: Number(body?.analysisQueued ?? 0),
    alreadyKnown: Number(body?.accounts?.[0]?.alreadyKnown ?? 0),
  };
}
