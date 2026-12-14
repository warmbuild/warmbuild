import { Tool } from "effect/ai";

// Closed world: the tool reads Warmbuild's own reports. Open world: it reads outside services.
type World = "closed" | "open";

export const readOnly = <T extends Tool.Any>(tool: T, world: World = "closed"): T =>
  tool
    .annotate(Tool.Readonly, true)
    .annotate(Tool.Destructive, false)
    .annotate(Tool.Idempotent, true)
    .annotate(Tool.OpenWorld, world === "open") as T;
