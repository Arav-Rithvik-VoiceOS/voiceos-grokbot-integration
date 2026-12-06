import { randomBytes } from "node:crypto";
import { IntegrationError } from "./client.ts";

/** "Ask before sending" (VOS-1672): files attached in the notch for a drafted
 * message stay on this computer, in this process's memory, until the user
 * presses Send on the card. The card gets only their ids and names (a card is
 * far too small to carry the files). Each file is tied to the one bot it was
 * drafted for, expires after 10 minutes, and is dropped once it is sent.
 * Nothing is written to disk, and a restart drops them all. */
export const HELD_FILE_TTL_MS = 10 * 60_000;
export const HELD_FILES_MAX = 8;
export const HELD_FILES_GONE = "The attached files are no longer ready. Attach them again, then press send.";

export type HeldFile = { name: string; base64: string };
export type HeldFileInfo = { id: string; name: string; size: number };

export class HeldFiles {
  private files = new Map<string, HeldFile & { bot: string; at: number }>();
  constructor(private now: () => number = Date.now) {}

  /** Hold each file for `bot` and return what the card shows. The oldest
   * files are dropped first when the cap is reached. */
  hold(bot: string, files: HeldFile[]): HeldFileInfo[] {
    this.prune();
    return files.map(({ name, base64 }) => {
      const id = `held_${randomBytes(12).toString("hex")}`;
      this.files.set(id, { bot, name, base64, at: this.now() });
      while (this.files.size > HELD_FILES_MAX) this.files.delete(this.files.keys().next().value!);
      return { id, name, size: Buffer.byteLength(base64, "base64") };
    });
  }

  /** The held files for a send to `bot`. Every id must still be held, and for
   * that same bot; otherwise nothing is sent and the user attaches again. */
  get(bot: string, ids: string[]): HeldFile[] {
    this.prune();
    return ids.map((id) => {
      const file = this.files.get(id);
      if (!file || file.bot !== bot) throw new IntegrationError("not_found", HELD_FILES_GONE);
      return { name: file.name, base64: file.base64 };
    });
  }

  /** The card's new-group pane made its group (VOS-1672): the files held for
   * its exact bots (`from`, a newGroupHoldKey) now belong to that group's id,
   * so the card's send to the group finds them. Only ids still held for
   * `from` move; any other id stays where it is, so it can never reach a
   * target it was not drafted for. A file that expired meanwhile is simply
   * missing, and the send then answers HELD_FILES_GONE. */
  move(ids: string[], from: string, to: string): void {
    this.prune();
    for (const id of ids) {
      const file = this.files.get(id);
      if (file && file.bot === from) file.bot = to;
    }
  }

  /** Drop files that were sent. */
  release(ids: string[]): void {
    for (const id of ids) this.files.delete(id);
  }

  private prune(): void {
    const now = this.now();
    for (const [id, file] of this.files) if (now - file.at > HELD_FILE_TTL_MS) this.files.delete(id);
  }
}

/** Files drafted for a group that does not exist yet are held for its exact
 * bots: a send from the new-group pane with other bots gets HELD_FILES_GONE
 * instead of the files (VOS-1672). */
export function newGroupHoldKey(memberIds: string[]): string {
  return `new:${[...new Set(memberIds)].sort().join(",")}`;
}
