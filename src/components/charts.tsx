// Two small SVG charts, single series each: no legend (the heading names the series), thin
// marks, recessive grid, a tooltip on touch/hover and a table for screen readers.
import { type PointerEvent, useId, useState } from "react";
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

export type LinePoint = {
	x: number;
	y: number;
	xLabel: string;
	yLabel: string;
};

/** Line over time with a crosshair tooltip (tap or drag along it). */
export function LineChart({
	points,
	title,
	tableHeaders,
}: {
	points: LinePoint[];
	title: string;
	tableHeaders: [string, string];
}) {
	const [hover, setHover] = useState<number | null>(null);
	const id = useId();
	if (points.length === 0) return null;
	const xs = points.map((p) => p.x);
	const ys = points.map((p) => p.y);
	const x0 = Math.min(...xs);
	const x1 = Math.max(...xs);
	const pad = Math.max(1, (Math.max(...ys) - Math.min(...ys)) * 0.15);
	const ticks = niceTicks(
		Math.floor(Math.min(...ys) - pad),
		Math.ceil(Math.max(...ys) + pad),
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
	const pick = (e: PointerEvent<SVGSVGElement>) => {
		const r = e.currentTarget.getBoundingClientRect();
		const vx = ((e.clientX - r.left) / r.width) * W;
		let best = 0;
		for (let i = 1; i < points.length; i++)
			if (Math.abs(sx(points[i].x) - vx) < Math.abs(sx(points[best].x) - vx))
				best = i;
		setHover(best);
	};
	const h = hover != null ? points[hover] : null;
	return (
		<figure aria-labelledby={id}>
			<figcaption id={id} className="sr-only">
				{title}
			</figcaption>
			<div className="relative">
				<svg
					viewBox={`0 0 ${W} ${H}`}
					className="w-full touch-pan-y select-none"
					role="img"
					aria-label={title}
					onPointerDown={pick}
					onPointerMove={pick}
					onPointerLeave={(e) => e.pointerType === "mouse" && setHover(null)}
				>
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
						{points[0].xLabel}
					</text>
					{points.length > 1 && (
						<text
							x={W - PAD.right}
							y={H - 6}
							textAnchor="end"
							className="fill-muted-foreground text-[10px]"
						>
							{points.at(-1)?.xLabel}
						</text>
					)}
					<path
						d={path}
						fill="none"
						stroke="var(--chart-line)"
						strokeWidth={2}
						strokeLinejoin="round"
						strokeLinecap="round"
					/>
					{/* Dots mark sparse series (one per session); on a dense run trace they hide the line. */}
					{points.length <= 40 &&
						points.map((p) => (
							<circle
								key={p.x}
								cx={sx(p.x)}
								cy={sy(p.y)}
								r={4}
								fill="var(--chart-line)"
								stroke="var(--card)"
								strokeWidth={2}
							/>
						))}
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
							<circle
								cx={sx(h.x)}
								cy={sy(h.y)}
								r={6}
								fill="var(--chart-line)"
								stroke="var(--card)"
								strokeWidth={2}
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
					</div>
				)}
			</div>
			<DataTable
				headers={tableHeaders}
				rows={points.map((p) => [p.xLabel, p.yLabel])}
			/>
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

function DataTable({
	headers,
	rows,
}: {
	headers: [string, string];
	rows: string[][];
}) {
	return (
		<table className="sr-only">
			<thead>
				<tr>
					<th>{headers[0]}</th>
					<th>{headers[1]}</th>
				</tr>
			</thead>
			<tbody>
				{rows.map((r, i) => (
					// biome-ignore lint/suspicious/noArrayIndexKey: labels can repeat (two sessions a day)
					<tr key={`${i}-${r[0]}`}>
						<td>{r[0]}</td>
						<td>{r[1]}</td>
					</tr>
				))}
			</tbody>
		</table>
	);
}
