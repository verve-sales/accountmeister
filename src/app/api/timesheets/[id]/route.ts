import { publicUrl } from "@/lib/public-url";
import { NextResponse } from "next/server";
import { DomainError } from "@/lib/errors";
import { getCurrentActor } from "@/modules/identity/session";
import { timesheetFile } from "@/modules/timesheets/service";

/** e92: Original eines Timesheets – nur für den Berater des Einsatzes und das Backoffice. */
export async function GET(req: Request, ctx: { params: Promise<{ id: string }> }) {
  const actor = await getCurrentActor();
  if (!actor) return NextResponse.redirect(publicUrl("/anmelden", req));
  const { id } = await ctx.params;
  try {
    const { data, fileName, mimeType } = await timesheetFile(actor, id);
    const safeName = fileName.replace(/[^\w.\- äöüÄÖÜß,–]/g, "_");
    const inline = mimeType === "application/pdf" && new URL(req.url).searchParams.get("ansehen") === "1";
    return new NextResponse(new Uint8Array(data), {
      headers: {
        "content-type": mimeType,
        "content-length": String(data.length),
        "content-disposition": `${inline ? "inline" : "attachment"}; filename="${safeName.replace(/[^\x20-\x7e]/g, "_")}"; filename*=UTF-8''${encodeURIComponent(safeName)}`,
        "cache-control": "private, no-store",
        "x-content-type-options": "nosniff",
      },
    });
  } catch (e) {
    const status = e instanceof DomainError ? e.httpStatus : 500;
    return NextResponse.json({ error: e instanceof DomainError ? e.message : "Fehler" }, { status });
  }
}
