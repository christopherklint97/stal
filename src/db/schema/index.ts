// Each area owns one schema file; re-export it here.
// Later phases add their own tables when they need them; nothing here is created ahead of time.
export * from "./catalogue.ts";
export * from "./coach.ts";
export * from "./health.ts";
export * from "./logging.ts";
export * from "./planning.ts";
export * from "./platform.ts";
export * from "./running.ts";
export * from "./users.ts";
