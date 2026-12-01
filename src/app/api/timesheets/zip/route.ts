import { publicUrl } from "@/lib/public-url";
import { NextResponse } from "next/server";
import { DomainError } from "@/lib/errors";
import { getCurrentActor } from "@/modules/identity/session";
import { previousMonth, timesheetZip } from "@/modules/timesheets/service";

/** e112: alle hochgeladenen Timesheets eines Monats (optional Filter bzw. Kunde) als ZIP – nur Backoffice. */
export async function GET(req: Request) {
  const actor = await getCurrentActor();
  if (!actor) return NextResponse.redirect(publicUrl("/anmelden", req));
  const sp = new URL(req.url).searchParams;
  const monat = sp.get("monat") ?? "";
  const month = /^\d{4}-\d{2}$/.test(monat) ? monat : previousMonth();
  try {
    const { data, fileName } = await timesheetZip(actor, month, { filter: sp.get("filter") ?? "alle", accountId: sp.get("kunde") ?? undefined });
    return new NextResponse(new Uint8Array(data), {
      headers: {
        "content-type": "application/zip",
        "content-length": String(data.length),
        "content-disposition": `attachment; filename="${fileName.replace(/[^\x20-\x7e]/g, "_")}"; filename*=UTF-8''${encodeURIComponent(fileName)}`,
        "cache-control": "private, no-store",
        "x-content-type-options": "nosniff",
      },
    });
  } catch (e) {
    const status = e instanceof DomainError ? e.httpStatus : 500;
    return NextResponse.json({ error: e instanceof DomainError ? e.message : "Fehler" }, { status });
  }
}
