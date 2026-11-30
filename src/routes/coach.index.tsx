import { createFileRoute, Link } from "@tanstack/react-router";
import {
	AlertTriangle,
	ChevronRight,
	History,
	KeyRound,
	MessageSquarePlus,
	SendHorizontal,
	Sparkles,
} from "lucide-react";
import { type FormEvent, useEffect, useRef, useState } from "react";
import { DraftCard, type DraftView } from "#/components/drafts.tsx";
import {
	Button,
	Card,
	EmptyState,
	PageHeader,
	Sheet,
} from "#/components/ui.tsx";
import { fmt, format, useT } from "#/i18n/index.ts";
import { ApiError, api } from "#/lib/api.ts";
import type { CoachStatus } from "#/lib/api-types.ts";
import { refresh, useApp } from "#/lib/app-store.ts";
import { useFetch } from "#/lib/hooks.ts";
import type { ConversationDto, MessageDto } from "#/server/coach/agent.ts";

export const Route = createFileRoute("/coach/")({ component: CoachPage });

function CoachPage() {
	const t = useT();
	const status = useFetch<CoachStatus>("/api/coach");
	const pending = useFetch<DraftView[]>("/api/drafts?status=pending");
	const s = status.data;
	// The weekly review is about lifting numbers; health users don't get it.
	const health = useApp((st) => st.boot?.goal === "health");

	return (
		<>
			<PageHeader
				title={t.coach.title}
				subtitle={t.coach.subtitle}
				action={
					!health && (
						<Link
							to="/coach/review"
							className="flex min-h-10 items-center gap-1.5 rounded-xl bg-muted px-3 font-semibold text-sm"
						>
							<Sparkles className="size-4 text-primary-ink" aria-hidden />
							{t.coach.review}
						</Link>
					)
				}
			/>
			<div className="space-y-4 px-4">
				{(pending.data?.length ?? 0) > 0 && (
					<Card className="py-2">
						<h2 className="pt-1 font-semibold text-muted-foreground text-sm">
							{t.draft.pendingList}
						</h2>
						<ul className="divide-y">
							{pending.data?.map((d) => (
								<li key={d.id}>
									<Link
										to="/coach/drafts/$id"
										params={{ id: d.id }}
										className="flex min-h-12 items-center gap-2 py-2"
									>
										<span className="flex-1 truncate font-medium">
											{t.draft.kind[d.kind]}
											{d.rationale && (
												<span className="block truncate font-normal text-muted-foreground text-xs">
													{d.rationale}
												</span>
											)}
										</span>
										<ChevronRight className="size-4" aria-hidden />
									</Link>
								</li>
							))}
						</ul>
					</Card>
				)}
				{status.error && !s && (
					<EmptyState
						icon={<AlertTriangle className="size-8" />}
						title={t.common.offlineTitle}
						body={t.common.needsConnection}
					>
						<Button onClick={status.reload}>{t.common.retry}</Button>
					</EmptyState>
				)}
				{s && !s.enabled && (
					<Card className="p-0">
						<EmptyState
							icon={<KeyRound className="size-8" />}
							title={t.coach.keyMissingTitle}
							body={t.coach.keyMissingBody}
						>
							{!health && (
								<Link to="/coach/review" className={cnButton}>
									{t.review.title}
								</Link>
							)}
						</EmptyState>
					</Card>
				)}
				{s?.enabled && (
					<Chat
						status={s}
						onChange={() => {
							status.reload();
							pending.reload();
							void refresh();
						}}
					/>
				)}
			</div>
		</>
	);
}

const cnButton =
	"inline-flex min-h-12 items-center justify-center rounded-xl bg-muted px-4 font-semibold";

function Chat({
	status,
	onChange,
}: {
	status: CoachStatus;
	onChange: () => void;
}) {
	const t = useT();
	const [conversationId, setConversationId] = useState<string | null>(
		status.conversations[0]?.id ?? null,
	);
	const [messages, setMessages] = useState<MessageDto[]>([]);
	const [text, setText] = useState("");
	const [sending, setSending] = useState(false);
	const [error, setError] = useState<string | null>(null);
	const [historyOpen, setHistoryOpen] = useState(false);
	const end = useRef<HTMLDivElement>(null);

	useEffect(() => {
		if (!conversationId) {
			setMessages([]);
			return;
		}
		let live = true;
		api<ConversationDto>(`/api/coach/conversations/${conversationId}`)
			.then((c) => live && setMessages(c.messages))
			.catch(() => live && setError(t.common.needsConnection));
		return () => {
			live = false;
		};
	}, [conversationId, t]);

	// biome-ignore lint/correctness/useExhaustiveDependencies: scroll when the list or state changes
	useEffect(() => {
		end.current?.scrollIntoView({ block: "end" });
	}, [messages.length, sending]);

	async function send(body: string) {
		const msg = body.trim();
		if (!msg || sending) return;
		setSending(true);
		setError(null);
		setText("");
		const optimistic: MessageDto = {
			id: `local-${Date.now()}`,
			role: "user",
			content: msg,
			kind: "chat",
			toolName: null,
			draftId: null,
			ungrounded: null,
			createdAt: Date.now(),
		};
		setMessages((m) => [...m, optimistic]);
		try {
			const res = await api<{
				conversationId: string;
				messages: MessageDto[];
			}>("/api/coach/messages", { body: { conversationId, text: msg } });
			setMessages((m) => [
				...m.filter((x) => x.id !== optimistic.id),
				...res.messages,
			]);
			// A new chat gets its id here; the refetch returns the same stored messages.
			setConversationId(res.conversationId);
			if (res.messages.some((m) => m.draftId)) onChange();
		} catch (err) {
			setError(
				err instanceof ApiError && err.status !== 502
					? err.message
					: t.coach.error,
			);
		} finally {
			setSending(false);
		}
	}

	function submit(e: FormEvent) {
		e.preventDefault();
		void send(text);
	}

	const visible = messages.filter(
		(m) =>
			(m.role === "user" && m.content) ||
			(m.role === "assistant" && m.content.trim()) ||
			(m.role === "tool" && m.draftId),
	);

	return (
		<>
			<div className="flex gap-2">
				<Button
					size="sm"
					className="flex-1"
					onClick={() => {
						setConversationId(null);
						setError(null);
					}}
				>
					<MessageSquarePlus className="size-4" aria-hidden />
					{t.coach.newChat}
				</Button>
				{status.conversations.length > 0 && (
					<Button
						size="sm"
						className="flex-1"
						onClick={() => setHistoryOpen(true)}
					>
						<History className="size-4" aria-hidden />
						{t.coach.history}
					</Button>
				)}
			</div>
			<p className="text-muted-foreground text-xs">
				{t.coach.disclaimer}
				{status.fixtures && ` ${t.coach.fixtures}`}
				{status.garminData && ` ${t.run.garmin.coachAttribution}`}
			</p>
			<section aria-live="polite" className="space-y-3">
				{visible.length === 0 && !sending && (
					<div className="space-y-2">
						{t.coach.suggestions.map((q) => (
							<Button
								key={q}
								className="w-full justify-start text-left"
								onClick={() => void send(q)}
							>
								{q}
							</Button>
						))}
					</div>
				)}
				{visible.map((m) => (
					<Message key={m.id} m={m} />
				))}
				{sending && (
					<p className="animate-pulse text-muted-foreground text-sm">
						{t.coach.thinking}
					</p>
				)}
				{error && (
					<p
						role="alert"
						className="rounded-xl bg-muted px-3 py-2 text-destructive text-sm"
					>
						{error}
					</p>
				)}
				<div ref={end} />
			</section>
			<form
				onSubmit={submit}
				className="sticky bottom-[calc(4.5rem+env(safe-area-inset-bottom))] z-10 flex gap-2 rounded-2xl border bg-card p-2 shadow-sm"
			>
				<label htmlFor="coach-input" className="sr-only">
					{t.coach.placeholder}
				</label>
				<textarea
					id="coach-input"
					rows={1}
					value={text}
					maxLength={4000}
					placeholder={t.coach.placeholder}
					onChange={(e) => setText(e.target.value)}
					onKeyDown={(e) => {
						if (e.key === "Enter" && !e.shiftKey) {
							e.preventDefault();
							void send(text);
						}
					}}
					className="max-h-32 min-h-11 flex-1 resize-none rounded-xl bg-transparent px-2 py-2.5 text-base outline-none"
				/>
				<Button
					type="submit"
					variant="primary"
					className="size-11 min-h-11 shrink-0 px-0"
					disabled={sending || !text.trim()}
					aria-label={t.coach.send}
				>
					<SendHorizontal className="size-5" aria-hidden />
				</Button>
			</form>
			<Sheet
				open={historyOpen}
				onOpenChange={setHistoryOpen}
				title={t.coach.history}
			>
				<ul className="divide-y">
					{status.conversations.map((c) => (
						<li key={c.id}>
							<button
								type="button"
								className="flex min-h-12 w-full items-center gap-2 py-2 text-left"
								onClick={() => {
									setConversationId(c.id);
									setHistoryOpen(false);
								}}
							>
								<span className="flex-1 truncate">{c.title}</span>
								<span className="text-muted-foreground text-xs">
									{fmt.date(c.updatedAt, { day: "numeric", month: "short" })}
								</span>
							</button>
						</li>
					))}
				</ul>
			</Sheet>
		</>
	);
}

function Message({ m }: { m: MessageDto }) {
	const t = useT();
	if (m.role === "tool" && m.draftId) return <DraftCard id={m.draftId} />;
	if (m.role === "user")
		return (
			<div className="flex justify-end">
				<p className="max-w-[85%] whitespace-pre-wrap rounded-2xl rounded-br-md bg-primary px-3.5 py-2 text-primary-foreground">
					{m.content}
				</p>
			</div>
		);
	if (m.kind === "red_flag")
		return (
			<div
				role="note"
				className="rounded-2xl border border-destructive bg-card p-3.5"
			>
				<p className="flex items-center gap-2 font-semibold text-destructive">
					<AlertTriangle className="size-5" aria-hidden />
					{t.coach.redFlag}
				</p>
				<p className="mt-1.5 whitespace-pre-wrap text-sm">{m.content}</p>
			</div>
		);
	return (
		<div className="max-w-[92%]">
			<p className="whitespace-pre-wrap rounded-2xl rounded-bl-md border bg-card px-3.5 py-2.5">
				{m.content}
			</p>
			{m.ungrounded && m.ungrounded.length > 0 && (
				<p className="mt-1 flex items-start gap-1 text-muted-foreground text-xs">
					<AlertTriangle className="mt-0.5 size-3 shrink-0" aria-hidden />
					{format(t.coach.unverified, { nums: m.ungrounded.join(", ") })}
				</p>
			)}
		</div>
	);
}
