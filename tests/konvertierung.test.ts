import { describe, expect, it } from "vitest";
import { and, eq } from "drizzle-orm";
import JSZip from "jszip";
import { db, schema } from "@/db/client";
import { resetConfigCacheForTests } from "@/lib/config";
import { ForbiddenError } from "@/lib/errors";
import { createOpportunity } from "@/modules/opportunities/service";
import { quickFill, requireFreelancer } from "@/modules/staffing/service";

import { renderContract, type ContractData } from "@/modules/conversion/contract";

import { getFreelancerProfile, saveFreelancerProfile } from "@/modules/conversion/profile";

import { plusDaysIso, todayIso } from "@/modules/work/calendar";
import { actorFor, ensureSeed } from "./helpers";

function env() {
  process.env.FEATURE_BESETZUNG = "true";
  resetConfigCacheForTests();
}

const base: ContractData = {
  variant: "PERSON", rolle: "Scrum Master", leistungsbereich: "der Software- und Integrationsentwicklung", aufgaben: ["Coaching agiler Teams", "Moderation der Events & Impediments"],
  auftragnehmer_name: "Frieda Frei (fiktiv)", auftragnehmer_strasse: "Musterweg 1", auftragnehmer_plz_ort: "12345 Beispielstadt", steuernummer: "000/000/00000",
  endkunde: "Beispielkonzern AG (fiktiv)", endkunde_ort: "Düsseldorf", beginn: "01.01.2027", ende: "30.06.2027", kontingent_tage: "110", stunden_je_projekttag: "8", bedingung_frist: "15.01.2027",
  einsatzort: "Düsseldorf", stundensatz: "75,00", zahlungsziel_tage: "30", kuendigungsfrist_tage: "14", ort: "Düsseldorf", datum: "10.12.2026",
};

async function docText(buf: Buffer) {
  const zip = await JSZip.loadAsync(buf);
  const x = await zip.file("word/document.xml")!.async("string");
  return { xml: x, text: x.replace(/<\/w:p>/g, "\n").replace(/<[^>]+>/g, "") , files: Object.keys(zip.files) };
}

async function setupCase(label: string) {
  const s = await ensureSeed();
  const david = await actorFor("david");
  const opp = await createOpportunity(david, { setupId: s.setupId, title: `${label} ${Date.now().toString(36)}`, needDescription: "Testbedarf für den Konvertierungsvorgang.", kind: "FREELANCER_EXPERTE" });
  return { s, david, opp };
}

describe("Etappe 51: Freelancer-Profil und Vertrag aus Vorlage", () => {
  it("K01: Vertrag aus der Vorlage – beide Fassungen gefüllt, Aufgaben wiederholt, keine Platzhalter und keine Unterschriftsbilder übrig; fehlende Angabe wird benannt", async () => {
    const p = await docText(await renderContract(base));
    expect(p.text).toContain("Freiberufliche Projektmitarbeit – Scrum Master");
    expect(p.text).toContain("Frieda Frei (fiktiv)");
    expect(p.text).toContain("Steuernummer: 000/000/00000");
    expect(p.text).toContain("Coaching agiler Teams");
    expect(p.text).toContain("Moderation der Events &amp; Impediments");
    expect(p.xml).toContain("Events &amp; Impediments");
    expect(p.text).toContain("110 Projekttage; ein Projekttag entspricht 8 Stunden");
    expect(p.text).toContain("aufschiebenden Bedingung");
    expect(p.text).toContain("nicht bis zum 15.01.2027");
    expect(p.text).toContain("75,00 EUR pro tatsächlich geleisteter Stunde");
    expect(p.text).not.toMatch(/\{[a-z_#/.]+\}/);
    // nur das Logo und eine leere Fläche – keine Unterschrift in der Vorlage
    expect(p.files.filter((f) => f.startsWith("word/media/")).sort()).toEqual(["word/media/image1.jpeg", "word/media/image2.jpeg"]);
    const g = await docText(await renderContract({ ...base, variant: "GESELLSCHAFT", auftragnehmer_firma: "Beispiel IPM GmbH (fiktiv)", vertreter_name: "Gero Geschäft (fiktiv)", vertreter_funktion: "den Geschäftsführer" }));
    expect(g.text).toContain("Beispiel IPM GmbH (fiktiv)");
    expect(g.text).toContain("vertreten durch den Geschäftsführer Gero Geschäft (fiktiv)");
    expect(g.text).not.toContain("Steuernummer");
    await expect(renderContract({ ...base, auftragnehmer_strasse: "" })).rejects.toThrow(/Straße des Auftragnehmers/);
  });

  it("K02: Freelancer-Profil – Konditionen nur für Berechtigte, Aufruf protokolliert, außerhalb des Profils nie mitgegeben", async () => {
    env();
    const { s, david, opp } = await setupCase("Profil K02");
    const q = await quickFill(david, opp.id, { title: "Tester:in", resourceKind: "FREELANCER", newName: `Paula Profil ${Date.now().toString(36)} (fiktiv)`, ekRate: "640", vkRate: "900", desiredStart: todayIso(), plannedEnd: plusDaysIso(todayIso(), 90) });
    const fid = q.engagement.freelancerId!;
    const f0 = (await db.query.freelancers.findFirst({ where: eq(schema.freelancers.id, fid) }))!;
    const ceo = await actorFor("clemens");
    await saveFreelancerProfile(ceo, fid, { version: f0.version, legalForm: "PERSON", street: "Musterweg 2", postalCity: "12345 Beispielstadt", residence: "Beispielstadt", roles: "Testmanagement", ekRate: "80", ekUnit: "STUNDE", paymentTermDays: "30", taxNumber: "000/111/22222", invoiceNote: "Rechnung per Mail" });
    // BD des Einsatzes: Konditionen ja, Vertragliches nein
    const forBd = await getFreelancerProfile(david, fid);
    expect(forBd.showConditions).toBe(true);
    expect(forBd.freelancer.ekRate).toBe("80.00");
    expect(forBd.showContractual).toBe(false);
    expect(forBd.freelancer.taxNumber).toBeNull();
    expect(forBd.projects.map((p) => p.engagementId)).toContain(q.engagement.id);
    const audits = await db.query.auditEvents.findMany({ where: and(eq(schema.auditEvents.objectId, fid), eq(schema.auditEvents.action, "freelancer.conditions_viewed")) });
    expect(audits.some((a) => a.actorUserId === s.users.david)).toBe(true);
    // Principal ohne Einsatz bei diesem Freelancer: Profil ja, Konditionen nein; Speichern von Konditionen abgewiesen
    const petra = await actorFor("petra");
    const forP = await getFreelancerProfile(petra, fid);
    expect(forP.showConditions).toBe(false);
    expect(forP.freelancer.ekRate).toBeNull();
    expect(forP.rateHistory).toHaveLength(0);
    await expect(saveFreelancerProfile(petra, fid, { version: forP.freelancer.version, ekRate: "10" })).rejects.toBeInstanceOf(ForbiddenError);
    await saveFreelancerProfile(petra, fid, { version: forP.freelancer.version, legalForm: "PERSON", street: "Musterweg 2", postalCity: "12345 Beispielstadt", languages: "Deutsch, Englisch" });
    const after = (await db.query.freelancers.findFirst({ where: eq(schema.freelancers.id, fid) }))!;
    expect(after.ekRate).toBe("80.00"); // unberührt
    expect(after.languages).toBe("Deutsch, Englisch");
    // außerhalb des Profils: geschützte Felder leer
    expect((await requireFreelancer(ceo, fid)).ekRate).toBeNull();
    expect((await requireFreelancer(ceo, fid)).taxNumber).toBeNull();
  });

});
