import type { OrcaLink } from "../orca/link";

/** Saves a blob as a file through a temporary link, the way a browser offers a download. */
export function downloadAs(name: string, blob: Blob): void {
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = name;
  link.click();
  setTimeout(() => { URL.revokeObjectURL(url); }, 0);
}

/**
 * Saves a file where the person can find it: a download in a browser, or, in OrcaSlicer's Photo tab
 * (which cannot download), through the plugin into the Pictures folder. Resolves with where it went.
 */
export async function saveFile(orca: OrcaLink | null, name: string, blob: Blob): Promise<string> {
  if (orca !== null) return await orca.save(name, blob);
  downloadAs(name, blob);
  return `your downloads as ${name}`;
}
