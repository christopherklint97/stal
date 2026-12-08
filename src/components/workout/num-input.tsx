import { useEffect, useState } from "react";
import { cn } from "#/lib/utils.ts";

/**
 * A number field for the gym: big, decimal keypad, shows the ghost value as its placeholder,
 * and hands every valid edit up at once (so nothing typed is lost if the app is closed).
 */
export function NumInput({
	value,
	ghost,
	onChange,
	label,
	decimals = true,
	className,
	done,
	empty = "–",
}: {
	value: number | null;
	ghost: number | null;
	onChange: (v: number | null) => void;
	label: string;
	decimals?: boolean;
	className?: string;
	done?: boolean;
	/** Placeholder with no ghost value ("BW" for bodyweight work). */
	empty?: string;
}) {
	const [draft, setDraft] = useState(value == null ? "" : String(value));
	useEffect(() => {
		setDraft((d) => {
			const parsed = d === "" ? null : Number(d.replace(",", "."));
			return parsed === value ? d : value == null ? "" : String(value);
		});
	}, [value]);
	return (
		<input
			aria-label={label}
			inputMode={decimals ? "decimal" : "numeric"}
			enterKeyHint="done"
			autoComplete="off"
			className={cn(
				"tabular h-12 w-full min-w-0 rounded-xl border bg-background text-center font-semibold text-lg outline-none placeholder:font-normal placeholder:text-muted-foreground/70 focus:border-primary",
				done && "border-transparent bg-transparent",
				className,
			)}
			placeholder={ghost == null ? empty : String(ghost)}
			value={draft}
			onFocus={(e) => e.currentTarget.select()}
			onChange={(e) => {
				const raw = e.target.value.replace(",", ".");
				if (
					raw !== "" &&
					!(decimals ? /^\d{0,4}(\.\d{0,2})?$/ : /^\d{0,4}$/).test(raw)
				)
					return;
				setDraft(raw);
				if (raw === "") onChange(null);
				else if (!raw.endsWith(".")) onChange(Number(raw));
			}}
		/>
	);
}
