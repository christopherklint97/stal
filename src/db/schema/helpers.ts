import { integer, text } from "drizzle-orm/sqlite-core";

/** Epoch milliseconds (UTC). Plain numbers travel unchanged between server, client and IndexedDB. */
export const ms = (name: string) => integer(name);

export const createdAt = () =>
	integer("created_at")
		.notNull()
		.$defaultFn(() => Date.now());

export const updatedAt = () =>
	integer("updated_at")
		.notNull()
		.$defaultFn(() => Date.now());

export const bool = (name: string) => integer(name, { mode: "boolean" });
export const json = <T>(name: string) =>
	text(name, { mode: "json" }).$type<T>();
