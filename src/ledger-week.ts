import type { ProjectWeek, Task } from "./api";
import { estimateName } from "./ledger-cost";
import { h } from "./ui";

// A project's week beside the list narrowed to it: what's left of its weekly target, and which of
// the open tasks fit in that.

/// Names a list gives before "and N more".
const NAMED = 3;

/// Minutes of the week's target still to go. Time tracked counts in whole minutes, rounded down, so
/// the target is never called met early.
const leftMin = (w: ProjectWeek) => Math.max(0, w.targetMin - Math.floor(w.ms / 60_000));

/// "6h of 10h this week · 4h left", "… · target met", or "6h this week" with no target.
export function weekPart(w: ProjectWeek): string {
  const tracked = estimateName(Math.floor(w.ms / 60_000));
  if (!w.targetMin) return `${tracked} this week`;
  const left = leftMin(w);
  return `${tracked} of ${estimateName(w.targetMin)} this week · ${left ? `${estimateName(left)} left` : "target met"}`;
}

/// A task and the minutes it still needs.
export type Needs = { title: string; needMin: number };

/// The open tasks against `left` minutes, taken in the order given, each that still fits in what
/// remains. A task needs its estimate less the focus time spent on it; one that has had its
/// estimate takes none and is in neither list.
export function fitTasks(tasks: Task[], left: number): { fits: Needs[]; over: Needs[]; noEstimate: number } {
  const fits: Needs[] = [];
  const over: Needs[] = [];
  let noEstimate = 0;
  for (const t of tasks) {
    if (t.doneMs !== null) continue;
    if (t.estimateMin === null) {
      noEstimate++;
      continue;
    }
    const needMin = Math.ceil(t.estimateMin - t.focusedMs / 60_000);
    if (needMin <= 0) continue;
    if (needMin <= left) {
      fits.push({ title: t.title, needMin });
      left -= needMin;
    } else over.push({ title: t.title, needMin });
  }
  return { fits, over, noEstimate };
}

function names(list: Needs[]): string {
  const first = list.slice(0, NAMED).map((t) => `${t.title} ~${estimateName(t.needMin)} to go`).join(", ");
  return list.length > NAMED ? `${first}, and ${list.length - NAMED} more` : first;
}

/// The lines under the summary for the tasks the list is narrowed to; none without a target, with
/// it met, or with nothing read.
export function fitLines(shown: Task[], w: ProjectWeek | null): string[] {
  if (!w?.targetMin || !leftMin(w)) return [];
  const left = leftMin(w);
  const { fits, over, noEstimate } = fitTasks(shown, left);
  return [
    fits.length ? `Fits in ${estimateName(left)}: ${names(fits)}` : "",
    over.length ? `Doesn't fit: ${names(over)}` : "",
    noEstimate ? `${noEstimate} with no estimate` : "",
  ].filter(Boolean);
}

/// Shows the lines, a paragraph each; the same ones are left in place.
export function drawFits(root: HTMLElement, lines: string[]): void {
  root.hidden = !lines.length;
  if (lines.length === root.childElementCount && lines.every((line, i) => root.children[i].textContent === line)) return;
  root.replaceChildren(...lines.map((line) => h("p", {}, line)));
}

/// Reads a project's week when asked, keeping the latest answer: one that comes after a newer
/// read's is dropped. `changed` is called when an answer is taken.
export function weekReader(get: (project: string) => Promise<ProjectWeek | null>, changed: () => void) {
  let asked = 0;
  let taken = 0;
  let held: { project: string; week: ProjectWeek | null } | null = null;
  return {
    read(project: string | null): void {
      if (project === null) return;
      const turn = ++asked;
      const take = (week: ProjectWeek | null) => {
        if (turn < taken) return;
        taken = turn;
        held = { project: project.toLowerCase(), week };
        changed();
      };
      void get(project).then(take, () => take(null));
    },
    /// What was last read for this project; null until then, or if that read failed.
    of(project: string | null): ProjectWeek | null {
      return held && project?.toLowerCase() === held.project ? held.week : null;
    },
  };
}
