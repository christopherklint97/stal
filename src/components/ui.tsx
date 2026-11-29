// Small UI kit: big touch targets (≥ 48px for anything used mid-set), one-handed reach.
import type { ComponentProps, ReactNode } from "react";
import { Drawer } from "vaul";
import { cn } from "#/lib/utils.ts";

type ButtonProps = ComponentProps<"button"> & {
	variant?: "primary" | "secondary" | "ghost" | "danger";
	size?: "sm" | "md" | "lg";
};

export function buttonClass(
	variant: ButtonProps["variant"] = "secondary",
	size: ButtonProps["size"] = "md",
	className?: string,
) {
	return cn(
		"inline-flex select-none items-center justify-center gap-2 rounded-xl font-semibold transition-[background,transform] active:scale-[0.98] disabled:pointer-events-none disabled:opacity-50",
		size === "sm" && "min-h-10 px-3 text-sm",
		size === "md" && "min-h-12 px-4 text-base",
		size === "lg" && "min-h-14 px-5 text-lg",
		variant === "primary" && "bg-primary text-primary-foreground",
		variant === "secondary" && "bg-muted text-foreground",
		variant === "ghost" && "text-foreground hover:bg-muted",
		variant === "danger" && "bg-muted text-destructive",
		className,
	);
}

export function Button({
	variant,
	size,
	className,
	type = "button",
	...props
}: ButtonProps) {
	return (
		<button
			type={type}
			className={buttonClass(variant, size, className)}
			{...props}
		/>
	);
}

export function Card({ className, ...props }: ComponentProps<"div">) {
	return (
		<div
			className={cn("rounded-2xl border bg-card p-4", className)}
			{...props}
		/>
	);
}

export function PageHeader({
	title,
	subtitle,
	action,
}: {
	title: ReactNode;
	subtitle?: ReactNode;
	action?: ReactNode;
}) {
	return (
		<header className="flex items-end justify-between gap-3 px-4 pt-4 pb-3">
			<div className="min-w-0">
				<h1 className="line-clamp-2 break-words font-bold text-2xl tracking-tight">
					{title}
				</h1>
				{subtitle && (
					<p className="mt-0.5 text-muted-foreground text-sm">{subtitle}</p>
				)}
			</div>
			{action}
		</header>
	);
}

export function Sheet({
	open,
	onOpenChange,
	title,
	description,
	children,
}: {
	open: boolean;
	onOpenChange: (open: boolean) => void;
	title: string;
	description?: string;
	children: ReactNode;
}) {
	return (
		<Drawer.Root
			open={open}
			onOpenChange={onOpenChange}
			repositionInputs={false}
		>
			<Drawer.Portal>
				<Drawer.Overlay className="fixed inset-0 z-40 bg-black/60" />
				<Drawer.Content className="fixed inset-x-0 bottom-0 z-50 mx-auto flex max-h-[92dvh] max-w-lg flex-col rounded-t-3xl border-t bg-card outline-none">
					<div
						className="mx-auto mt-2.5 h-1.5 w-10 shrink-0 rounded-full bg-muted"
						aria-hidden
					/>
					<div className="px-5 pt-3 pb-2">
						<Drawer.Title className="font-bold text-lg">{title}</Drawer.Title>
						{description ? (
							<Drawer.Description className="mt-0.5 text-muted-foreground text-sm">
								{description}
							</Drawer.Description>
						) : (
							<Drawer.Description className="sr-only">
								{title}
							</Drawer.Description>
						)}
					</div>
					<div className="pb-safe min-h-0 overflow-y-auto px-5 pb-5">
						{children}
					</div>
				</Drawer.Content>
			</Drawer.Portal>
		</Drawer.Root>
	);
}

export function Field({
	label,
	hint,
	children,
	className,
}: {
	label: string;
	hint?: ReactNode;
	children: ReactNode;
	className?: string;
}) {
	return (
		// biome-ignore lint/a11y/noLabelWithoutControl: the control is passed as children
		<label className={cn("block", className)}>
			<span className="mb-1.5 block font-medium text-sm">{label}</span>
			{children}
			{hint && (
				<span className="mt-1 block text-muted-foreground text-xs">{hint}</span>
			)}
		</label>
	);
}

export const inputClass =
	"h-12 w-full rounded-xl border border-input bg-background px-3 text-base outline-none focus:border-primary";

export function Segmented<T extends string | number>({
	value,
	options,
	onChange,
	label,
}: {
	value: T;
	options: { value: T; label: string }[];
	onChange: (v: T) => void;
	label: string;
}) {
	return (
		<div
			role="radiogroup"
			aria-label={label}
			className="flex gap-1 rounded-xl bg-muted p-1"
		>
			{options.map((o) => (
				// biome-ignore lint/a11y/useSemanticElements: a segmented control: a row of buttons acting as radios
				<button
					key={String(o.value)}
					type="button"
					role="radio"
					aria-checked={o.value === value}
					onClick={() => onChange(o.value)}
					className={cn(
						"min-h-11 flex-1 rounded-lg px-2 font-semibold text-sm",
						o.value === value
							? "bg-primary text-primary-foreground shadow-sm"
							: "text-muted-foreground",
					)}
				>
					{o.label}
				</button>
			))}
		</div>
	);
}

export function Chip({
	active,
	className,
	...props
}: ComponentProps<"button"> & { active?: boolean }) {
	return (
		<button
			type="button"
			aria-pressed={active}
			className={cn(
				"min-h-11 rounded-full border px-3.5 font-semibold text-sm",
				active
					? "border-primary bg-primary text-primary-foreground"
					: "bg-card text-foreground",
				className,
			)}
			{...props}
		/>
	);
}

export function EmptyState({
	icon,
	title,
	body,
	children,
}: {
	icon: ReactNode;
	title: string;
	body: string;
	children?: ReactNode;
}) {
	return (
		<div className="flex flex-col items-center px-6 py-10 text-center">
			<div className="mb-4 flex size-16 items-center justify-center rounded-2xl bg-muted text-primary-ink">
				{icon}
			</div>
			<h2 className="font-bold text-lg">{title}</h2>
			<p className="mt-1 max-w-xs text-muted-foreground text-sm">{body}</p>
			{children && (
				<div className="mt-5 flex w-full max-w-xs flex-col gap-2">
					{children}
				</div>
			)}
		</div>
	);
}

/** A number box with − / + for one-handed adjustments. */
export function Stepper({
	value,
	onChange,
	step,
	min = 0,
	max = 1000,
	label,
	suffix,
	decimals = 2,
}: {
	value: number;
	onChange: (v: number) => void;
	step: number;
	min?: number;
	max?: number;
	label: string;
	suffix?: string;
	decimals?: number;
}) {
	const clamp = (v: number) =>
		Math.min(
			max,
			Math.max(min, Math.round(v * 10 ** decimals) / 10 ** decimals),
		);
	return (
		<div className="flex items-center gap-2">
			<Button
				aria-label={`${label} −`}
				className="size-12 px-0 text-xl"
				onClick={() => onChange(clamp(value - step))}
			>
				−
			</Button>
			<div className="flex h-12 min-w-0 flex-1 items-center justify-center rounded-xl border border-input bg-background">
				<input
					aria-label={label}
					inputMode="decimal"
					className="tabular w-full bg-transparent text-center font-semibold text-lg outline-none"
					value={String(value)}
					onChange={(e) => {
						const n = Number(e.target.value.replace(",", "."));
						if (Number.isFinite(n)) onChange(clamp(n));
					}}
				/>
				{suffix && (
					<span className="pr-3 text-muted-foreground text-sm">{suffix}</span>
				)}
			</div>
			<Button
				aria-label={`${label} +`}
				className="size-12 px-0 text-xl"
				onClick={() => onChange(clamp(value + step))}
			>
				+
			</Button>
		</div>
	);
}
