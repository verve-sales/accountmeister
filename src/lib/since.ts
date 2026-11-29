/** e84: Einheitliche Schreibweise für „in Stufe seit“: „seit heute“, „seit 1 Tag“, „seit 12 Tagen“. Ohne Datenbankzugriff, auch im Browser nutzbar. */
export function sinceLabel(days: number): string {
  return days === 0 ? "seit heute" : `seit ${days} ${days === 1 ? "Tag" : "Tagen"}`;
}
