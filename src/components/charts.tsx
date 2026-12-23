// Small SVG charts, single series each (the heading names the series), thin marks, recessive
// grid. Reading a value: tap, drag or arrow keys (useScrub), with the page scrolling as usual,
// and a table for screen readers.
import {
	type KeyboardEvent,
	memo,
	type PointerEvent,
	type ReactNode,
	useId,
	useMemo,
	useState,
} from "react";
import { isoOf } from "#/engine/run/days.ts";
import { cn } from "#/lib/utils.ts";

const W = 340;
const H = 180;
const PAD = { top: 16, right: 12, bottom: 24, left: 36 };

function niceTicks(min: number, max: number, count = 4): number[] {
	if (max <= min) return [min];
	const raw = (max - min) / count;
	const mag = 10 ** Math.floor(Math.log10(raw));
	const step =
		[1, 2, 2.5, 5, 10].map((m) => m * mag).find((s) => s >= raw) ?? raw;
	const out: number[] = [];
	for (let v = Math.floor(min / step) * step; v < max + step - 1e-9; v += step)
		out.push(Math.round(v * 100) / 100);
	return out;
}

/**
 * Pick one of `count` marks by tap, drag or arrow keys: a slider to assistive tech, with the
 * chosen mark's text as its value. `at` maps a position in the box (0–1) to a mark, or null.
 */
function useScrub(input: {
	count: number;
	value: number | null;
	label: string;
	text: string;
	at: (x: number, y: number) => number | null;
	onChange: (i: number) => void;
	/** Step of the up and down keys, when marks lie in rows. */
	row?: number;
}) {
	const { count, value } = input;
	const pick = (e: PointerEvent<HTMLElement>) => {
		const r = e.currentTarget.getBoundingClientRect();
		const i = input.at(
			(e.clientX - r.left) / r.width,
			(e.clientY - r.top) / r.height,
		);
		if (i != null && i !== value) input.onChange(i);
	};
	const step: Record<string, number> = {
		ArrowLeft: -1,
		ArrowRight: 1,
		ArrowUp: -(input.row ?? -1),
		ArrowDown: input.row ?? -1,
	};
	return {
		role: "slider",
		tabIndex: 0,
		"aria-label": input.label,
		"aria-valuemin": 1,
		"aria-valuemax": count,
		"aria-valuenow": (value ?? count - 1) + 1,
		"aria-valuetext": input.text,
		className: "touch-pan-y select-none rounded-lg",
		onPointerDown: pick,
		onPointerMove: pick,
		onKeyDown: (e: KeyboardEvent) => {
			const by = step[e.key];
			if (!by) return;
			e.preventDefault();
			input.onChange(
				Math.min(count - 1, Math.max(0, (value ?? count - 1) + by)),
			);
		},
	} as const;
}

export type LinePoint = {
	x: number;
	y: number;
	xLabel: string;
	yLabel: string;
	/** Under the axis at the two ends, when it is shorter than `xLabel`. */
	tick?: string;
	/** Drawn hollow: counted differently (the page's legend says how). */
	hollow?: boolean;
	/** Marked with a diamond: a record. */
	mark?: boolean;
	/** A word more in the tooltip, for a hollow or marked point. */
	note?: string;
};

/** The dot, hollow dot or diamond of a point; also used in legends. */
export function PointMark({
	cx,
	cy,
	r = 4,
	hollow,
	mark,
}: {
	cx: number;
	cy: number;
	r?: number;
	hollow?: boolean;
	mark?: boolean;
}) {
	const paint = {
		fill: hollow ? "var(--card)" : "var(--chart-line)",
		stroke: hollow ? "var(--chart-line)" : "var(--card)",
		strokeWidth: 2,
	};
	if (!mark)
		return <circle cx={cx} cy={cy} r={hollow ? r - 0.5 : r + 0.5} {...paint} />;
	const d = r + 2.5;
	return (
		<path
			d={`M${cx},${cy - d}L${cx + d},${cy}L${cx},${cy + d}L${cx - d},${cy}Z`}
			{...paint}
		/>
	);
}

/**
 * The least a scale without a zero covers, as a share of its highest value: a wobble of a few
 * per cent then looks as flat as it is, however little else there is to show.
 */
const LEAST_SPAN = 0.1;
/** Both ends, moved apart evenly where the values lie closer than `least`. */
function widened(min: number, max: number, least: number): [number, number] {
	const more = Math.max(0, least - (max - min)) / 2;
	const low = Math.max(0, min - more);
	return [low, Math.max(max + more, low + least)];
}

/** Line over time with a crosshair tooltip (tap or drag along it). */
export function LineChart({
	points,
	dots = [],
	steady = false,
	title,
	tableHeaders,
}: {
	points: LinePoint[];
	/** Single values behind the line, drawn faint. */
	dots?: { x: number; y: number }[];
	/** Show at least LEAST_SPAN of the value, so noise stays small. */
	steady?: boolean;
	title: string;
	tableHeaders: [string, string];
}) {
	const [picked, setPicked] = useState<number | null>(null);
	// The points can change under a picked one (another period or measure).
	const hover = picked != null && picked < points.length ? picked : null;
	const id = useId();
	const both = [...points, ...dots];
	const xs = both.map((p) => p.x);
	const ys = both.map((p) => p.y);
	const x0 = Math.min(...xs);
	const x1 = Math.max(...xs);
	const [low, high] = [Math.min(...ys), Math.max(...ys)];
	const pad = Math.max(1, (high - low) * 0.15);
	const ticks = niceTicks(
		// Reps and small weights move in whole steps: at least four of them.
		...widened(
			Math.max(0, Math.floor(low - pad)),
			Math.ceil(high + pad),
			steady ? Math.max(4, high * LEAST_SPAN) : 0,
		),
	);
	const y0 = ticks[0];
	const y1 = ticks.at(-1) ?? y0 + 1;
	const sx = (x: number) =>
		PAD.left +
		(x1 === x0
			? (W - PAD.left - PAD.right) / 2
			: ((x - x0) / (x1 - x0)) * (W - PAD.left - PAD.right));
	const sy = (y: number) =>
		PAD.top + (1 - (y - y0) / (y1 - y0 || 1)) * (H - PAD.top - PAD.bottom);
	const path = points
		.map(
			(p, i) => `${i ? "L" : "M"}${sx(p.x).toFixed(1)},${sy(p.y).toFixed(1)}`,
		)
		.join("");
	const dotPath = dots
		.map((p) => `M${sx(p.x).toFixed(1)},${sy(p.y).toFixed(1)}h0`)
		.join("");
	// Not redrawn while a finger moves along the line.
	const table = useMemo(
		() => (
			<DataTable
				headers={tableHeaders}
				rows={points.map((p) => [
					p.xLabel,
					p.note ? `${p.yLabel} (${p.note})` : p.yLabel,
				])}
			/>
		),
		[points, tableHeaders],
	);
	const h = hover != null ? points[hover] : null;
	const read = h ?? points.at(-1);
	const scrub = useScrub({
		count: points.length,
		value: hover,
		label: title,
		text: read
			? [read.xLabel, read.yLabel, read.note].filter(Boolean).join(", ")
			: "",
		at: (fx) => {
			let best = 0;
			for (let i = 1; i < points.length; i++)
				if (
					Math.abs(sx(points[i].x) - fx * W) <
					Math.abs(sx(points[best].x) - fx * W)
				)
					best = i;
			return best;
		},
		onChange: setPicked,
	});
	if (points.length === 0) return null;
	// Dots mark sparse series; on a dense line only its highest marked point keeps one.
	const dense = points.length > 40;
	const top = dense
		? points.reduce<LinePoint | null>(
				(m, p) => (p.mark && (!m || p.y > m.y) ? p : m),
				null,
			)
		: null;
	return (
		<figure aria-labelledby={id}>
			<figcaption id={id} className="sr-only">
				{title}
			</figcaption>
			<div
				{...scrub}
				className={cn(scrub.className, "relative")}
				onPointerLeave={(e) => e.pointerType === "mouse" && setPicked(null)}
			>
				<svg viewBox={`0 0 ${W} ${H}`} className="w-full" aria-hidden>
					{ticks.map((v) => (
						<g key={v}>
							<line
								x1={PAD.left}
								x2={W - PAD.right}
								y1={sy(v)}
								y2={sy(v)}
								stroke="var(--chart-grid)"
								strokeWidth={1}
							/>
							<text
								x={PAD.left - 6}
								y={sy(v) + 4}
								textAnchor="end"
								className="fill-muted-foreground text-[10px]"
							>
								{v}
							</text>
						</g>
					))}
					<text
						x={PAD.left}
						y={H - 6}
						className="fill-muted-foreground text-[10px]"
					>
						{points[0].tick ?? points[0].xLabel}
					</text>
					{points.length > 1 && (
						<text
							x={W - PAD.right}
							y={H - 6}
							textAnchor="end"
							className="fill-muted-foreground text-[10px]"
						>
							{points.at(-1)?.tick ?? points.at(-1)?.xLabel}
						</text>
					)}
					<path d={dotPath} {...FAINT_DOTS} />
					<path
						d={path}
						fill="none"
						stroke="var(--chart-line)"
						strokeWidth={2}
						strokeLinejoin="round"
						strokeLinecap="round"
					/>
					{!dense &&
						points.map((p) => (
							<PointMark
								key={p.x}
								cx={sx(p.x)}
								cy={sy(p.y)}
								hollow={p.hollow}
								mark={p.mark}
							/>
						))}
					{top && <PointMark cx={sx(top.x)} cy={sy(top.y)} mark />}
					{h && (
						<g>
							<line
								x1={sx(h.x)}
								x2={sx(h.x)}
								y1={PAD.top}
								y2={H - PAD.bottom}
								stroke="var(--muted-foreground)"
								strokeWidth={1}
								strokeDasharray="3 3"
							/>
							<PointMark
								cx={sx(h.x)}
								cy={sy(h.y)}
								r={6}
								hollow={h.hollow}
								mark={h.mark}
							/>
						</g>
					)}
				</svg>
				{h && (
					<div
						className="pointer-events-none absolute top-0 rounded-lg border bg-card px-2 py-1 text-xs shadow-md"
						style={{
							left: `${(sx(h.x) / W) * 100}%`,
							transform: `translateX(${sx(h.x) > W / 2 ? "-105%" : "5%"})`,
						}}
					>
						<div className="font-semibold tabular">{h.yLabel}</div>
						<div className="text-muted-foreground">{h.xLabel}</div>
						{h.note && <div className="text-muted-foreground">{h.note}</div>}
					</div>
				)}
			</div>
			{table}
		</figure>
	);
}

export type Bar = {
	key: string | number;
	label: string;
	value: number;
	valueLabel: string;
	muted?: boolean;
};

/** Vertical bars; tapping one selects it (the page shows its details). */
export function BarChart({
	bars,
	title,
	selected,
	onSelect,
	tableHeaders,
}: {
	bars: Bar[];
	title: string;
	selected?: string | number | null;
	onSelect?: (key: string | number) => void;
	tableHeaders: [string, string];
}) {
	const max = Math.max(1, ...bars.map((b) => b.value));
	return (
		<figure aria-label={title}>
			<div className="flex h-36 items-end gap-1">
				{bars.map((b) => (
					<button
						key={b.key}
						type="button"
						aria-pressed={selected === b.key}
						aria-label={`${b.label}: ${b.valueLabel}`}
						onClick={() => onSelect?.(b.key)}
						className="flex h-full min-w-0 flex-1 flex-col items-center justify-end gap-1"
					>
						<span
							className={cn(
								"tabular text-[10px]",
								selected === b.key
									? "font-bold text-foreground"
									: "text-muted-foreground",
							)}
						>
							{b.valueLabel}
						</span>
						<span
							className={cn(
								"w-full max-w-8 rounded-t",
								selected === b.key &&
									"outline-2 outline-offset-2 outline-foreground",
							)}
							style={{
								height: `${Math.max(2, (b.value / max) * 100)}px`,
								background: b.muted
									? "var(--muted-foreground)"
									: "var(--chart-line)",
							}}
						/>
						<span
							className={cn(
								"text-[10px]",
								selected === b.key
									? "font-bold text-foreground"
									: "text-muted-foreground",
							)}
						>
							{b.label}
						</span>
					</button>
				))}
			</div>
			<DataTable
				headers={tableHeaders}
				rows={bars.map((b) => [b.label, b.valueLabel])}
			/>
		</figure>
	);
}

/** The numbers behind a chart, for screen readers. */
export function DataTable({
	title,
	headers,
	rows,
}: {
	title?: string;
	headers: string[];
	rows: string[][];
}) {
	return (
		// A table grows past any width set on it, so the box around it is what gets clipped.
		<div className="sr-only">
			<table>
				{title && <caption>{title}</caption>}
				<thead>
					<tr>
						{headers.map((h) => (
							<th key={h}>{h}</th>
						))}
					</tr>
				</thead>
				<tbody>
					{rows.map((r, i) => (
						// biome-ignore lint/suspicious/noArrayIndexKey: labels can repeat (two sessions a day)
						<tr key={`${i}-${r[0]}`}>
							{r.map((cell, c) => (
								<td key={headers[c]}>{cell}</td>
							))}
						</tr>
					))}
				</tbody>
			</table>
		</div>
	);
}

// --- weeks ------------------------------------------------------------------------------------

export type WeekBar = {
	key: number;
	/** Under the bar when there is room. */
	tick: string;
	/** What the bar covers, in full ("7–13 Dec"). */
	label: string;
	value: number;
	valueLabel: string;
	/** Planned lighter: grey. */
	light?: boolean;
	/** The week still going on: outlined. */
	open?: boolean;
	/** A line across the bar: the plan or target. */
	target?: number | null;
	/** Said after the value: "ramp-in", "not finished". */
	note?: string;
};

const WH = 132;
const WPAD = { top: 8, right: 2, bottom: 18 };

const barPaint = (b: Pick<WeekBar, "light" | "open">) => {
	const ink = b.light
		? "color-mix(in oklab, var(--muted-foreground) 70%, var(--card))"
		: "var(--chart-line)";
	return b.open
		? {
				fill: `color-mix(in oklab, ${ink} 25%, transparent)`,
				stroke: ink,
				strokeWidth: 1.5,
			}
		: { fill: ink };
};

/** Rounded at the data end, square on the baseline. */
const barPath = (x: number, y: number, w: number, h: number) => {
	const r = Math.min(4, w / 2, h);
	return `M${x},${y + h}V${y + r}Q${x},${y} ${x + r},${y}H${x + w - r}Q${x + w},${y} ${x + w},${y + r}V${y + h}Z`;
};

/** Bars per week with the chosen one read out above them (the latest to begin with). */
export function WeekChart({
	bars,
	title,
	headers,
	axis,
	legend,
}: {
	bars: WeekBar[];
	title: string;
	/** Table headers: week, value, and the target when bars have one. */
	headers: string[];
	axis: (v: number) => string;
	legend?: ReactNode;
}) {
	const [picked, setPicked] = useState<number | null>(null);
	const at = picked != null && picked < bars.length ? picked : bars.length - 1;
	const b = bars[at] as WeekBar | undefined;
	const ticks = niceTicks(
		0,
		// Counts stay whole numbers on the axis.
		Math.max(3, ...bars.flatMap((x) => [x.value, x.target ?? 0])),
		3,
	);
	const top = ticks.at(-1) ?? 1;
	// Room for the widest axis label.
	const left = 10 + 5.5 * Math.max(3, ...ticks.map((v) => axis(v).length));
	const slot = (W - left - WPAD.right) / Math.max(1, bars.length);
	const width = Math.min(24, Math.max(2, slot - 2));
	const sy = (v: number) =>
		WPAD.top + (1 - v / top) * (WH - WPAD.top - WPAD.bottom);
	const mid = (i: number) => left + slot * (i + 0.5);
	const scrub = useScrub({
		count: bars.length,
		value: at,
		label: title,
		text: b ? [b.label, b.valueLabel, b.note].filter(Boolean).join(", ") : "",
		at: (fx) =>
			Math.min(
				bars.length - 1,
				Math.max(0, Math.floor((fx * W - left) / slot)),
			),
		onChange: setPicked,
	});
	if (!b) return null;
	// A date fits about every 48 units, counted back from the latest week.
	const every = Math.max(1, Math.ceil(48 / slot));
	return (
		<figure aria-label={title}>
			<p className="mb-1 text-sm" aria-hidden>
				<span className="font-semibold">{b.valueLabel}</span>{" "}
				<span className="text-muted-foreground">
					{b.label}
					{b.note && ` · ${b.note}`}
				</span>
			</p>
			<div {...scrub}>
				<svg viewBox={`0 0 ${W} ${WH}`} className="w-full" aria-hidden>
					{ticks.map((v) => (
						<g key={v}>
							<line
								x1={left}
								x2={W - WPAD.right}
								y1={sy(v)}
								y2={sy(v)}
								stroke="var(--chart-grid)"
								strokeWidth={1}
							/>
							<text
								x={left - 6}
								y={sy(v) + 3.5}
								textAnchor="end"
								className="tabular fill-muted-foreground text-[10px]"
							>
								{axis(v)}
							</text>
						</g>
					))}
					<rect
						x={mid(at) - slot / 2}
						y={WPAD.top}
						width={slot}
						height={WH - WPAD.top - WPAD.bottom}
						fill="var(--muted)"
						opacity={0.7}
						rx={3}
					/>
					{bars.map((x, i) => (
						<g key={x.key}>
							{x.value > 0 && (
								<path
									d={barPath(
										mid(i) - width / 2,
										sy(x.value),
										width,
										Math.max(1.5, sy(0) - sy(x.value)),
									)}
									{...barPaint(x)}
								/>
							)}
							{x.target != null && x.target > 0 && (
								<line
									x1={mid(i) - Math.max(width, slot * 0.8) / 2}
									x2={mid(i) + Math.max(width, slot * 0.8) / 2}
									y1={sy(x.target)}
									y2={sy(x.target)}
									stroke="var(--foreground)"
									strokeWidth={1.5}
								/>
							)}
							{(bars.length - 1 - i) % every === 0 && (
								<text
									x={Math.min(W - 20, Math.max(left + 10, mid(i)))}
									y={WH - 4}
									textAnchor="middle"
									className={cn(
										"text-[10px]",
										i === at
											? "fill-foreground font-semibold"
											: "fill-muted-foreground",
									)}
								>
									{x.tick}
								</text>
							)}
						</g>
					))}
				</svg>
			</div>
			{legend}
			<DataTable
				headers={headers}
				rows={bars.map((x) => [
					x.note ? `${x.label} (${x.note})` : x.label,
					x.valueLabel,
					...(headers.length > 2
						? [x.target != null ? axis(x.target) : "–"]
						: []),
				])}
			/>
		</figure>
	);
}

/** Lines of no length with round ends: hundreds of dots in one element. */
const FAINT_DOTS = {
	fill: "none",
	stroke: "var(--muted-foreground)",
	strokeOpacity: 0.45,
	strokeWidth: 4,
	strokeLinecap: "round",
} as const;
export const faintDotSwatch = <path d="M7,7h0" {...FAINT_DOTS} />;

/** What a kind of mark means: a swatch and its words. */
export function Legend({
	items,
}: {
	items: { key: string; label: string; swatch: ReactNode }[];
}) {
	if (items.length === 0) return null;
	return (
		<ul className="mt-2 flex flex-wrap gap-x-4 gap-y-1 text-muted-foreground text-xs">
			{items.map((i) => (
				<li key={i.key} className="flex items-center gap-1.5">
					<svg viewBox="0 0 14 14" className="size-3.5 shrink-0" aria-hidden>
						{i.swatch}
					</svg>
					{i.label}
				</li>
			))}
		</ul>
	);
}

export const barSwatch = (b: Pick<WeekBar, "light" | "open">) => (
	<rect x={1.5} y={1.5} width={11} height={11} rx={2.5} {...barPaint(b)} />
);
export const targetSwatch = (
	<line
		x1={0}
		x2={14}
		y1={7}
		y2={7}
		stroke="var(--foreground)"
		strokeWidth={1.5}
	/>
);

// --- days -------------------------------------------------------------------------------------

export type HeatDay = {
	/** Day number. */
	day: number;
	/** 0 nothing, 1–3 light to dark. */
	level: 0 | 1 | 2 | 3;
};

/** One hue in three steps, each clear of the card and of the next on both themes. */
export const heatFill = (level: HeatDay["level"]) =>
	level === 0
		? "var(--muted)"
		: level === 3
			? "var(--chart-line)"
			: `color-mix(in oklab, var(--chart-line) ${level === 1 ? 55 : 78}%, var(--card))`;

const GAP = 2;
const LEFT = 18;
const HEAD = 14;

/**
 * Whole weeks as squares: up to five weeks as a calendar (a week per row), up to half a year as
 * one block with a week per column, a year in two blocks so the days stay big enough to tap.
 */
function heatGrid(count: number) {
	const weeks = Math.ceil(count / 7);
	const calendar = weeks <= 5;
	const perBlock = weeks > 27 ? Math.ceil(weeks / 2) : weeks;
	const blocks = calendar ? 1 : Math.ceil(weeks / perBlock);
	const cell = calendar ? W / 7 : Math.min(26, (W - LEFT) / perBlock);
	const cellH = calendar ? 34 : cell;
	const blockH = HEAD + 7 * cell + 8;
	return {
		calendar,
		blocks,
		blockH,
		cell,
		cellH,
		height: calendar ? HEAD + weeks * cellH : blocks * blockH - 8,
		/** The square of day `i`, inside its gap. */
		rect: (i: number) => {
			const week = Math.floor(i / 7);
			const wd = i % 7;
			return {
				x: GAP / 2 + (calendar ? wd * cell : LEFT + (week % perBlock) * cell),
				y:
					GAP / 2 +
					HEAD +
					(calendar
						? week * cellH
						: Math.floor(week / perBlock) * blockH + wd * cell),
				width: cell - GAP,
				height: cellH - GAP,
				rx: calendar ? 6 : 3,
			};
		},
		/** The day at a point, or null outside. */
		at: (x: number, y: number) => {
			const within = (n: number) => Math.min(6, Math.max(0, Math.floor(n)));
			let i: number;
			if (calendar)
				i = Math.max(0, Math.floor((y - HEAD) / cellH)) * 7 + within(x / cell);
			else {
				const block = Math.min(blocks - 1, Math.floor(y / blockH));
				const col = Math.floor((x - LEFT) / cell);
				if (col < 0 || col >= perBlock) return null;
				i =
					(block * perBlock + col) * 7 +
					within((y - block * blockH - HEAD) / cell);
			}
			return i >= 0 && i < count ? i : null;
		},
	};
}

type HeatLabels = {
	/** Monday = 0. */
	weekdayLabel: (weekday: number) => string;
	monthLabel: (day: number) => string;
};

/** The squares and their labels: hundreds of marks, so not redrawn while a finger moves. */
const HeatSquares = memo(function HeatSquares({
	days,
	weekdayLabel,
	monthLabel,
}: { days: HeatDay[] } & HeatLabels) {
	const g = heatGrid(days.length);
	const small = "fill-muted-foreground text-[10px]";
	const monthDay = (day: number) => Number(isoOf(day).slice(8));
	return (
		<>
			{g.calendar
				? [0, 1, 2, 3, 4, 5, 6].map((wd) => (
						<text
							key={wd}
							x={(wd + 0.5) * g.cell}
							y={10}
							textAnchor="middle"
							className={small}
						>
							{weekdayLabel(wd)}
						</text>
					))
				: Array.from({ length: g.blocks }, (_, b) => b * g.blockH).map((y) => (
						<g key={y}>
							{[0, 2, 4, 6].map((wd) => (
								<text
									key={wd}
									x={0}
									y={y + HEAD + (wd + 0.5) * g.cell + 3.5}
									className={small}
								>
									{weekdayLabel(wd)}
								</text>
							))}
						</g>
					))}
			{days.map((d, i) => {
				const r = g.rect(i);
				// A month's name stands over the first whole week that starts in it, unless the last
				// column has no room for one.
				const month =
					!g.calendar && i % 7 === 0 && monthDay(d.day) <= 7 && r.x < W - 20;
				return (
					<g key={d.day}>
						{month && (
							<text x={r.x} y={r.y - 5} className={small}>
								{monthLabel(d.day)}
							</text>
						)}
						<rect {...r} fill={heatFill(d.level)} />
						{g.calendar && (
							<text
								x={r.x + r.width / 2}
								y={r.y + r.height / 2 + 4}
								textAnchor="middle"
								className={cn(
									"text-[11px]",
									d.level === 0 ? "fill-muted-foreground" : "font-semibold",
								)}
								fill={d.level === 3 ? "var(--chart-on)" : "var(--foreground)"}
							>
								{monthDay(d.day)}
							</text>
						)}
					</g>
				);
			})}
		</>
	);
});

export function HeatMap({
	days,
	selected,
	onSelect,
	title,
	text,
	...labels
}: {
	/** Every day from a Monday on, in order. */
	days: HeatDay[];
	selected: number;
	onSelect: (index: number) => void;
	title: string;
	/** The chosen day in words. */
	text: string;
} & HeatLabels) {
	const g = heatGrid(days.length);
	const scrub = useScrub({
		count: days.length,
		value: selected,
		label: title,
		text,
		row: 7,
		at: (fx, fy) => g.at(fx * W, fy * g.height),
		onChange: onSelect,
	});
	return (
		<div {...scrub}>
			<svg viewBox={`0 0 ${W} ${g.height}`} className="w-full" aria-hidden>
				<HeatSquares days={days} {...labels} />
				<rect
					{...g.rect(selected)}
					fill="none"
					stroke="var(--foreground)"
					strokeWidth={1.5}
				/>
			</svg>
		</div>
	);
}

// --- small multiples and lists ------------------------------------------------------------------

/** A line without axes for a small card; the card says the numbers. */
export function Sparkline({
	points,
}: {
	points: { x: number; y: number; hollow?: boolean }[];
}) {
	const w = 150;
	const h = 44;
	const pad = 6;
	const xs = points.map((p) => p.x);
	const ys = points.map((p) => p.y);
	const [x0, x1] = [Math.min(...xs), Math.max(...xs)];
	const [low, high] = [Math.min(...ys), Math.max(...ys)];
	const [y0, y1] = widened(low, high, high * LEAST_SPAN);
	const sx = (x: number) =>
		x1 === x0 ? w / 2 : pad + ((x - x0) / (x1 - x0)) * (w - 2 * pad);
	const sy = (y: number) =>
		pad + (1 - (y - y0) / (y1 - y0 || 1)) * (h - 2 * pad);
	const shown = points.length <= 16 ? points : points.slice(-1);
	return (
		<svg viewBox={`0 0 ${w} ${h}`} className="w-full" aria-hidden>
			<path
				d={points
					.map(
						(p, i) =>
							`${i ? "L" : "M"}${sx(p.x).toFixed(1)},${sy(p.y).toFixed(1)}`,
					)
					.join("")}
				fill="none"
				stroke="var(--chart-line)"
				strokeWidth={2}
				strokeLinejoin="round"
				strokeLinecap="round"
			/>
			{shown.map((p) => (
				<PointMark
					key={p.x}
					cx={sx(p.x)}
					cy={sy(p.y)}
					r={4.5}
					hollow={p.hollow}
				/>
			))}
		</svg>
	);
}

/** Lying bars with their name and value written out; no axis needed. */
export function BarList({
	rows,
}: {
	rows: { key: string; label: ReactNode; value: number; valueLabel: string }[];
}) {
	const max = Math.max(1, ...rows.map((r) => r.value));
	return (
		<ul className="space-y-2">
			{rows.map((r) => (
				<li key={r.key}>
					<div className="flex items-end justify-between gap-3 text-sm">
						<span className="min-w-0">{r.label}</span>
						<span className="tabular shrink-0 text-muted-foreground">
							{r.valueLabel}
						</span>
					</div>
					<div
						className="mt-1 h-1.5 rounded-r-full"
						style={{
							width: `${Math.max(1, (r.value / max) * 100)}%`,
							background: "var(--chart-line)",
						}}
						aria-hidden
					/>
				</li>
			))}
		</ul>
	);
}
