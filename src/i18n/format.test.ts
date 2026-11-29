import { expect, test } from "bun:test";
import { fmt, format } from "./index.ts";

test("placeholders and plurals", () => {
	expect(format("Week {week} of {weeks}", { week: 2, weeks: 8 })).toBe(
		"Week 2 of 8",
	);
	expect(format("{n|1 set|# sets}", { n: 1 })).toBe("1 set");
	expect(format("{n|1 set|# sets}", { n: 4 })).toBe("4 sets");
	expect(format("{missing}", {})).toBe("{missing}");
});

test("numbers and clocks", () => {
	expect(fmt.kg(82.5)).toBe("82.5");
	expect(fmt.kg(1.25)).toBe("1.25");
	expect(fmt.kg(null)).toBe("–");
	expect(fmt.clock(95)).toBe("1:35");
	expect(fmt.duration(65 * 60_000)).toBe("1 h 05 min");
});
