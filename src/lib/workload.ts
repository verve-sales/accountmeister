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
};
export type Workload = { decide: number; checkins: number; tasks: number; renewals: number; total: number; parts: { label: string; n: number; href: string }[] };

export function countWorkload(i: WorkloadInput): Workload {
  const decide = i.renewalCards.filter((c) => c.forMe && c.mode === "ENTSCHEIDEN").length + i.openIncoming + i.supportAsked + i.reviewItems;
  const renewals = i.renewalCards.filter((c) => c.forMe && c.mode === "ANSTOSSEN").length;
  const tasks = i.assigned + i.actions + i.supportAccepted;
  const parts = [
    { label: "zu entscheiden", n: decide, href: "/meine-arbeit#entscheidungen" },
    { label: "Check-ins", n: i.checkins, href: "/meine-arbeit#checkins" },
    { label: "Aufgaben", n: tasks, href: "/meine-arbeit#aktionen" },
    { label: "Verlängerungen anzustoßen", n: renewals, href: "/meine-arbeit#entscheidungen" },
  ];
  return { decide, checkins: i.checkins, tasks, renewals, total: decide + i.checkins + tasks + renewals, parts };
}
