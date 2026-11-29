/**
 * e84: Eine Zählung für „was liegt bei mir“ – Start („Zu erledigen“) und Meine Arbeit („Zu tun“) rechnen mit derselben
 * Funktion und zeigen dieselbe Aufschlüsselung. Der Wochenplan zeigt davon nur, was einen Termin hat; die Glocke zählt
 * ungelesene Benachrichtigungen und gehört nicht dazu.
 */
export type WorkloadInput = {
  renewalCards: { forMe: boolean; mode: string }[];
  openIncoming: number;
  supportAsked: number;
  supportAccepted: number;
  reviewItems: number;
  assigned: number;
  checkins: number;
  actions: number;
  /** e86: davon nur vorgeschlagen (noch nicht angenommen) – zählt nicht als eigene Arbeit, sondern steht daneben */
  suggested?: number;
  /** e86: Personen mit fälligem Check-in – Kunde und Freelancer derselben Person sind ein Gespräch */
  checkinPeople?: number;
};
export type Workload = { decide: number; checkins: number; tasks: number; renewals: number; total: number; parts: { label: string; n: number; href: string; extra?: boolean }[]; suggested: number };

export function countWorkload(i: WorkloadInput): Workload {
  const decide = i.renewalCards.filter((c) => c.forMe && c.mode === "ENTSCHEIDEN").length + i.openIncoming + i.supportAsked + i.reviewItems;
  const renewals = i.renewalCards.filter((c) => c.forMe && c.mode === "ANSTOSSEN").length;
  const suggested = Math.min(i.suggested ?? 0, i.actions);
  const checkins = i.checkinPeople ?? i.checkins;
  const tasks = i.assigned + i.actions - suggested + i.supportAccepted;
  const parts = [
    { label: "zu entscheiden", n: decide, href: "/meine-arbeit#entscheidungen" },
    { label: i.checkinPeople != null && i.checkinPeople !== i.checkins ? "Personen mit Check-in" : "Check-ins", n: checkins, href: "/meine-arbeit#checkins" },
    { label: "Aufgaben", n: tasks, href: "/meine-arbeit#aktionen" },
    { label: "Verlängerungen anzustoßen", n: renewals, href: "/meine-arbeit#entscheidungen" },
    { label: "vorgeschlagene Aufgaben", n: suggested, href: "/meine-arbeit#aktionen", extra: true },
  ];
  return { decide, checkins, tasks, renewals, total: decide + checkins + tasks + renewals, parts, suggested };
}
