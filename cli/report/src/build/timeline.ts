import type { Category } from "@warmbuild/api/ci-report/ci-report";
import type { Task } from "./tasks.ts";

interface TimelineEvent {
  readonly at: number;
  readonly category: Category;
  readonly delta: 1 | -1;
}

const eventsOf = (tasks: ReadonlyArray<Task>): Array<TimelineEvent> =>
  tasks
    .filter((task) => task.ms > 0)
    .flatMap((task): Array<TimelineEvent> => [
      { at: task.start, category: task.category, delta: 1 },
      { at: task.start + task.ms, category: task.category, delta: -1 },
    ])
    // At the same instant, ends before starts: back-to-back tasks do not overlap.
    .sort((a, b) => a.at - b.at || a.delta - b.delta);

export class Timeline {
  readonly wall = new Map<Category, number>();
  readonly sole = new Map<Category, number>();
  readonly share = new Map<Category, number>();
  idle = 0;
  private readonly active = new Map<Category, number>();
  private last: number;

  constructor(from: number) {
    this.last = from;
  }

  apply(event: TimelineEvent) {
    this.advance(event.at);
    this.active.set(event.category, (this.active.get(event.category) ?? 0) + event.delta);
  }

  advance(until: number) {
    const elapsed = Math.max(0, until - this.last);
    if (elapsed > 0) this.spend(elapsed);
    this.last = Math.max(this.last, until);
  }

  private spend(elapsed: number) {
    const running = [...this.active].filter(([, count]) => count > 0).map(([category]) => category);
    if (running.length === 0) this.idle += elapsed;
    for (const category of running) {
      add(this.wall, category, elapsed);
      add(this.share, category, elapsed / running.length);
    }
    if (running.length === 1) add(this.sole, running[0]!, elapsed);
  }
}

const add = <K>(totals: Map<K, number>, key: K, amount: number) => {
  totals.set(key, (totals.get(key) ?? 0) + amount);
};

export const timelineOf = (tasks: ReadonlyArray<Task>, from: number, to: number) => {
  const timeline = new Timeline(from);
  for (const event of eventsOf(tasks)) timeline.apply(event);
  timeline.advance(to);
  return timeline;
};
