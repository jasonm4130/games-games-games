export type GoblinMode = "25d" | "3d";

/** The Network Information API: Chromium only, so Safari and Firefox report nothing. */
interface NetworkInformation {
  effectiveType?: string;
  saveData?: boolean;
  type?: string;
}

/** The portrait named by `?goblin=`, which the header switch writes, or null when nobody has chosen. */
export function chosenGoblinMode(win: Window = window): GoblinMode | null {
  const chosen = new URLSearchParams(win.location.search).get("goblin");
  return chosen === "25d" || chosen === "3d" ? chosen : null;
}

/**
 * The portrait to start with. A choice already made wins. Otherwise
 * phones, tablets and slow or metered connections get the light 2.5D one: the 3D goblin is an 8 MB
 * download and heavy on the graphics chip.
 */
export function initialGoblinMode(win: Window = window): GoblinMode {
  const chosen = chosenGoblinMode(win);
  if (chosen) return chosen;

  const network = (win.navigator as Navigator & { connection?: NetworkInformation }).connection;
  const slow =
    network?.saveData === true ||
    network?.type === "cellular" ||
    (network?.effectiveType !== undefined && network.effectiveType !== "4g");
  const touchOnly = win.matchMedia?.("(hover: none) and (pointer: coarse)").matches ?? false;
  return slow || touchOnly ? "25d" : "3d";
}
