import { publicUrl } from "@/lib/public-url";
import { NextResponse } from "next/server";
import { getCurrentActor } from "@/modules/identity/session";
import { readStoredFile } from "@/modules/documents/storage";
import { canonicalMime, extensionOf } from "@/modules/documents/extract";
import { pendingUpload } from "@/modules/timesheets/service";

/** e95c: Datei eines geparkten bzw. noch nicht zugeordneten Timesheets – eigene oder (geparkt) für das Backoffice. */
export async function GET(req: Request, ctx: { params: Promise<{ id: string }> }) {
  const actor = await getCurrentActor();
  if (!actor) return NextResponse.redirect(publicUrl("/anmelden", req));
  const { id } = await ctx.params;
  const p = await pendingUpload(actor, id);
  if (!p) return NextResponse.json({ error: "Nicht gefunden" }, { status: 404 });
  const data = await readStoredFile(p.storagePath);
  const ext = extensionOf(p.fileName) ?? "pdf";
  const safe = p.fileName.replace(/[^\w.\- äöüÄÖÜß,–]/g, "_");
  return new NextResponse(new Uint8Array(data), { headers: { "content-type": canonicalMime(ext as never), "content-disposition": `inline; filename="${safe.replace(/[^\x20-\x7e]/g, "_")}"; filename*=UTF-8''${encodeURIComponent(safe)}`, "cache-control": "private, no-store", "x-content-type-options": "nosniff" } });
}
