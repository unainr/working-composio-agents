"use client";

import { useMemo, useRef, useState } from "react";
import { useChat } from "@ai-sdk/react";
import { DefaultChatTransport } from "ai";
import { ArrowUpIcon, ExternalLink, SquareIcon, WrenchIcon } from "lucide-react";
import { Streamdown } from "streamdown";
import { cn } from "@/lib/utils";

import type { UIMessage } from "ai";
import { useAuth } from "@clerk/nextjs";

import GridLoader from "./loader/grid-load";

import { Bubble, BubbleContent } from "@/components/ui/bubble";
import { CodeBlock, CodeBlockContent } from "@/components/ui/code-block";
import {
	InputGroup,
	InputGroupAddon,
	InputGroupButton,
	InputGroupTextarea,
} from "@/components/ui/input-group";
import { Message, MessageContent } from "@/components/ui/message";
import {
	MessageScroller,
	MessageScrollerButton,
	MessageScrollerContent,
	MessageScrollerItem,
	MessageScrollerProvider,
	MessageScrollerViewport,
} from "@/components/ui/message-scroller";
import {
	Trace,
	TraceCollapsible,
	TraceCollapsibleContent,
	TraceCollapsibleTrigger,
	TraceIcon,
	TraceLine,
	TraceTitle,
} from "@/components/ui/trace";
import { VoiceButton } from "./voice-button";

interface ChatWindowProps {
	agentId: string;
	chatId?: string | null;
	initialMessages?: UIMessage[];
	onChatCreated?: (chatId: string) => void;
	onInsufficientCredits?: () => void;
	onConversationFinished?: () => void;
}

/* ----------------------------- tool part helpers ---------------------------- */

type ToolPart = {
	type: string;
	state?: "input-streaming" | "input-available" | "output-available" | "output-error";
	toolName?: string;
	toolCallId?: string;
	input?: unknown;
	output?: unknown;
	errorText?: string;
};

function asToolPart(part: { type: string }): ToolPart | null {
	if (part.type === "dynamic-tool" || part.type.startsWith("tool-")) {
		return part as unknown as ToolPart;
	}
	return null;
}

type LinkItem = { label: string; url: string };
const URL_RE = /https?:\/\/[^\s"'<>\\)]+/g;

function hostOf(url: string) {
	try {
		return new URL(url).hostname.replace(/^www\./, "");
	} catch {
		return url;
	}
}

function labelFor(key: string, url: string) {
	const k = key
		.replace(/[_-]?(url|link|href)$/i, "")
		.replace(/([a-z])([A-Z])/g, "$1 $2")
		.replace(/[_-]+/g, " ")
		.trim();
	if (!k || /^(text|content|data|result)$/i.test(k)) return hostOf(url);
	return k.charAt(0).toUpperCase() + k.slice(1);
}

function extractLinks(
	value: unknown,
	key = "",
	out: LinkItem[] = [],
	depth = 0,
): LinkItem[] {
	if (depth > 6 || value == null) return out;

	if (typeof value === "string") {
		const s = value.trim();
		if (s.startsWith("{") || s.startsWith("[")) {
			try {
				return extractLinks(JSON.parse(s), key, out, depth + 1);
			} catch {
				/* not json, fall through */
			}
		}
		for (const m of s.match(URL_RE) ?? []) {
			const url = m.replace(/[.,;:!?]+$/, "");
			if (!out.some((l) => l.url === url)) {
				out.push({ label: labelFor(key, url), url });
			}
		}
		return out;
	}

	if (Array.isArray(value)) {
		value.forEach((v) => extractLinks(v, key, out, depth + 1));
	} else if (typeof value === "object") {
		for (const [k, v] of Object.entries(value)) extractLinks(v, k, out, depth + 1);
	}
	return out;
}

const toText = (v: unknown) =>
	typeof v === "string" ? v : JSON.stringify(v, null, 2);

/* --------------------------------- component -------------------------------- */

export function ChatWindow({
	agentId,
	chatId,
	initialMessages,
	onChatCreated,
	onInsufficientCredits,
	onConversationFinished,
}: ChatWindowProps) {
	const { getToken } = useAuth();
	const [stableId] = useState(() => chatId ?? crypto.randomUUID());
	const chatIdRef = useRef<string | null>(chatId ?? null);
	const formRef = useRef<HTMLFormElement>(null);
	const [text, setText] = useState("");

	const { messages, sendMessage, status, error, stop } = useChat({
		id: stableId,
		messages: initialMessages,
		transport: new DefaultChatTransport({
			api: `${process.env.NEXT_PUBLIC_API_URL}/api/chat`,
			headers: async () => {
				const token = await getToken();
				return { Authorization: `Bearer ${token}` };
			},
			body: () => ({ agentId, chatId: chatIdRef.current }),
			fetch: async (input, init) => {
				const response = await fetch(input, init);
				if (response.status === 402) onInsufficientCredits?.();
				const newChatId = response.headers.get("X-Chat-Id");
				if (newChatId && newChatId !== chatIdRef.current) {
					chatIdRef.current = newChatId;
					onChatCreated?.(newChatId);
				}
				return response;
			},
		}),
		onFinish: () => onConversationFinished?.(),
	});

	const isStreaming = status === "submitted" || status === "streaming";
	const lastMessage = messages.at(-1);

	// text OR a tool card counts as "something visible" (so tool cards show while running)
	const hasVisibleContent = (m?: UIMessage) =>
		!!m?.parts?.some(
			(p) => (p.type === "text" && !!p.text?.length) || asToolPart(p) !== null,
		);

	const isThinking =
		status === "submitted" ||
		(status === "streaming" &&
			lastMessage?.role === "assistant" &&
			!hasVisibleContent(lastMessage));

	function handleSend(value: string) {
		const t = value.trim();
		if (!t || isStreaming) return;
		sendMessage({ text: t });
	}

	return (
		<div className="flex h-full min-h-0 min-w-0 flex-col">
			{/* Messages */}
			<MessageScrollerProvider autoScroll>
				<MessageScroller className="min-h-0 flex-1">
					<MessageScrollerViewport className="thin-scrollbar">
						<MessageScrollerContent className="gap-4 px-4 py-6">
							{messages.length === 0 && !isThinking && <EmptyState />}

							{messages.map((message, index) => {
								const isLast = index === messages.length - 1;

								if (
									isLast &&
									message.role === "assistant" &&
									!hasVisibleContent(message) &&
									isThinking
								) {
									return null;
								}

								return (
									<MessageScrollerItem
										key={message.id}
										messageId={message.id}
										scrollAnchor={message.role === "user"}
									>
										<MessageRow
											role={message.role}
											parts={message.parts}
											streaming={isStreaming}
										/>
									</MessageScrollerItem>
								);
							})}

							{isThinking && <ThinkingIndicator />}

							{error && (
								<p className="text-center text-sm text-destructive">
									Something went wrong. Please try again.
								</p>
							)}
						</MessageScrollerContent>
					</MessageScrollerViewport>
					<MessageScrollerButton />
				</MessageScroller>
			</MessageScrollerProvider>

			{/* Input bar */}
			<div className="shrink-0 border-t border-border/50 px-3 py-3">
				<form
					ref={formRef}
					onSubmit={(e) => {
						e.preventDefault();
						handleSend(text);
						setText("");
					}}
				>
					<InputGroup>
						<InputGroupTextarea
							value={text}
							onChange={(e) => setText(e.target.value)}
							onKeyDown={(e) => {
								if (e.key === "Enter" && !e.shiftKey) {
									e.preventDefault();
									formRef.current?.requestSubmit();
								}
							}}
							disabled={isStreaming}
							placeholder="Ask the agent to do something…"
							className="p-3"
						/>
						<InputGroupAddon align="block-end" className="justify-end gap-2">
							 <VoiceButton disabled={isStreaming} value={text} onChange={setText} />
							{isStreaming ? (
								<InputGroupButton
									type="button"
									size="icon-sm"
									variant="default"
									className="rounded-full"
									aria-label="Stop"
									onClick={stop}
								>
									<SquareIcon />
								</InputGroupButton>
							) : (
								<InputGroupButton
									type="submit"
									size="icon-sm"
									variant="default"
									className="rounded-full"
									aria-label="Send"
									disabled={!text.trim()}
								>
									<ArrowUpIcon />
								</InputGroupButton>
							)}
						</InputGroupAddon>
					</InputGroup>
				</form>
				<p className="mt-1.5 text-center text-[11px] text-muted-foreground/40">
					Enter to send · Shift+Enter for new line
				</p>
			</div>
		</div>
	);
}

/* ------------------------------ message rendering ---------------------------- */

function MessageRow({
	role,
	parts,
	streaming,
}: {
	role: "user" | "assistant" | "system";
	parts: UIMessage["parts"];
	streaming: boolean;
}) {
	// keep the original order: text, tool card, text...
	const visible = parts.filter(
		(p) => (p.type === "text" && !!p.text?.length) || asToolPart(p) !== null,
	);

	if (role === "user") {
		return (
			<Message align="end" className="min-w-0">
				<MessageContent className="min-w-0">
					{visible.map((part, i) =>
						part.type === "text" ? (
							<Bubble key={i} align="end" variant="muted">
								<BubbleContent className="wrap-anywhere whitespace-pre-wrap">
									{part.text}
								</BubbleContent>
							</Bubble>
						) : null,
					)}
				</MessageContent>
			</Message>
		);
	}

	return (
		<Message className="min-w-0">
			<MessageContent className="min-w-0 gap-2 wrap-anywhere">
				{visible.map((part, i) => {
					const tool = asToolPart(part);

					if (tool) {
						return (
							<ToolBlock
								key={tool.toolCallId ?? `${tool.type}-${i}`}
								part={tool}
								streaming={streaming}
							/>
						);
					}

					if (part.type === "text") {
						return (
							<Streamdown key={i} className="wrap-anywhere">
								{part.text}
							</Streamdown>
						);
					}
					return null;
				})}
			</MessageContent>
		</Message>
	);
}

/* --------------------------------- tool card --------------------------------- */

function ToolBlock({ part, streaming }: { part: ToolPart; streaming: boolean }) {
	const done = part.state === "output-available";
	const failed = part.state === "output-error";

	const links = useMemo(
		() => (done ? extractLinks(part.output) : []),
		[done, part.output],
	);

	const name = (
		part.type === "dynamic-tool"
			? (part.toolName ?? "tool")
			: part.type.replace(/^tool-/, "")
	).replace(/[_-]+/g, " ");

	const line = (
		<TraceLine
			status={
				failed
					? "error"
					: done
						? undefined
						: streaming
							? "running"
							: "error"
			}
		>
			<TraceIcon>
				<WrenchIcon />
			</TraceIcon>
			<TraceTitle>
				{done ? "Ran" : failed || !streaming ? "Failed to run" : "Running"} {name}
			</TraceTitle>
		</TraceLine>
	);

	return (
		<div className="w-full min-w-0 space-y-2">
			<Trace>
				{done || failed ? (
					<TraceCollapsible>
						<TraceCollapsibleTrigger>{line}</TraceCollapsibleTrigger>
						<TraceCollapsibleContent className="space-y-2">
							{part.input !== undefined && (
								<CodeBlock size="sm">
									<CodeBlockContent wrap className="max-h-64">
										{toText(part.input)}
									</CodeBlockContent>
								</CodeBlock>
							)}
							<CodeBlock size="sm">
								<CodeBlockContent wrap className="max-h-64">
									{failed ? (part.errorText ?? "Error") : toText(part.output)}
								</CodeBlockContent>
							</CodeBlock>
						</TraceCollapsibleContent>
					</TraceCollapsible>
				) : (
					line
				)}
			</Trace>

			{/* link buttons stay visible even when the tool card is collapsed */}
			{links.length > 0 && (
				<div className="flex flex-wrap gap-2">
					{links.map((l) => (
						<a
							key={l.url}
							href={l.url}
							target="_blank"
							rel="noopener noreferrer"
							className={cn(
								"inline-flex max-w-full items-center gap-1.5 rounded-lg border border-border/60",
								"bg-background px-2.5 py-1.5 text-xs font-medium transition-colors hover:bg-accent",
							)}
						>
							<ExternalLink className="h-3 w-3 shrink-0" />
							<span className="truncate">{l.label}</span>
							<span className="hidden truncate text-muted-foreground sm:inline">
								{hostOf(l.url)}
							</span>
						</a>
					))}
				</div>
			)}
		</div>
	);
}

/* ---------------------------------- misc ui ---------------------------------- */

function ThinkingIndicator() {
	return (
		<div className="flex items-center gap-2.5 rounded-full px-4 py-2">
			<GridLoader
				blur={1}
				color="white"
				gap={1}
				mode="stagger"
				pattern="frame"
				size="sm"
			/>
			<span className="text-sm font-medium">Thinking</span>
		</div>
	);
}

function EmptyState() {
	return (
		<div className="mt-24 flex h-full flex-col items-center justify-center gap-2 text-center text-muted-foreground">
			<p className="text-base font-medium text-foreground">AI Agent ready</p>
			<p className="max-w-xs text-sm">
				Ask this agent to send emails, create GitHub issues, post to Slack, and
				more.
			</p>
		</div>
	);
}