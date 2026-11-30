import { describe, expect, test } from "bun:test";
import { asUser, createTestUser, headersFor, ORIGIN } from "#/test/users.ts";
// The client i18n module is loaded on the server too (via the router); it must not take over
// the server's per-user language.
import "#/i18n/index.ts";
import { checkRedFlags } from "#/engine/red-flags.ts";
import { handleApi } from "./api.ts";

describe("server language", () => {
	test("text follows the signed-in user's language, even with the client i18n loaded", () => {
		const sv = createTestUser(undefined, "member", "sv");
		const en = createTestUser(undefined, "member", "en");
		const crisis = "I don't want to live anymore";
		expect(asUser(sv, () => checkRedFlags(crisis)?.message)).toContain(
			"Självmordslinjen",
		);
		expect(asUser(sv, () => checkRedFlags(crisis)?.message)).toContain(
			"Det låter",
		);
		expect(asUser(en, () => checkRedFlags(crisis)?.message)).toContain(
			"That sounds",
		);
	});

	test("the stored language is the user's own", async () => {
		const sv = createTestUser(undefined, "member", "sv");
		const res = await handleApi(
			new Request(`${ORIGIN}/api/me`, { headers: headersFor(sv) }),
		);
		expect((await res.json()).locale).toBe("sv");
	});
});
