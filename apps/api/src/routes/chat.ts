import { Hono } from "hono";
import { zValidator } from "@hono/zod-validator";
import { z } from "zod";
import { google } from "@ai-sdk/google";
import {
	convertToModelMessages,
	stepCountIs,
	streamText,
	type UIMessage,
} from "ai";
import { and, desc, eq } from "drizzle-orm";

import { requireUser } from "../middleware/auth";
import { getOrCreateSession } from "../lib/session";
import { getDb } from "../db";
import { agents, chatMessages, chats } from "../db/schema";
import {
	buildSystemPrompt,
	calculateCreditsForUsage,
	CREDIT_CONVERSION,
} from "../lib/utils";
import { deductCreditsClamped, hasMinimumCredits } from "../lib/billing";
import type { CloudflareBindings } from "../types";

const MAX_STEPS = 8; // search -> connect -> execute needs more than 5 on real tasks

const chatBody = z.object({
	chatId: z.uuid().nullish(),
	agentId: z.uuid().nullish(),
	messages: z.custom<UIMessage[]>((v) => Array.isArray(v) && v.length > 0),
});

const chatIdParam = z.object({ chatId: z.uuid() });

const app = new Hono<{ Bindings: CloudflareBindings }>()
	.use("*", requireUser)

	.post("/", zValidator("json", chatBody), async (c) => {
		const db = getDb(c.env);
		const userId = c.get("userId");
		const {
			chatId: bodyChatId,
			agentId,
			messages: uiMessages,
		} = c.req.valid("json");

		// 1. ownership (cheap DB checks first)
		let agentContext = { name: "AI Agent", description: null as string | null };
		if (agentId) {
			const [agent] = await db
				.select({ name: agents.name, description: agents.description })
				.from(agents)
				.where(and(eq(agents.id, agentId), eq(agents.userId, userId)));
			if (!agent) return c.json({ error: "Agent not found" }, 404);
			agentContext = agent;
		}

		if (bodyChatId) {
			const [owned] = await db
				.select({ id: chats.id })
				.from(chats)
				.where(and(eq(chats.id, bodyChatId), eq(chats.userId, userId)));
			if (!owned) return c.json({ error: "Chat not found" }, 404);
		}

		// 2. credits BEFORE any paid/slow work (session creation is a network call)
		const canAfford = await hasMinimumCredits(
			c.env,
			userId,
			CREDIT_CONVERSION.minCreditsPerConversation,
		);
		if (!canAfford) {
			return c.json(
				{
					error: "insufficient_credits",
					required: CREDIT_CONVERSION.minCreditsPerConversation,
				},
				402,
			);
		}

		// 3. session
		let session;
		try {
			session = await getOrCreateSession(userId, c.env);
		} catch (err) {
			console.error("[chat] failed to get/create Composio session:", err);
			return c.json(
				{ error: "Could not connect to session store. Try again shortly." },
				503,
			);
		}

		// 4. chat + latest user message
		let chatId = bodyChatId;
		if (!chatId) {
			const [newChat] = await db
				.insert(chats)
				.values({ userId, agentId })
				.returning({ id: chats.id });
			chatId = newChat.id;
		}
		const activeChatId = chatId;

		const latest = uiMessages.at(-1);
		if (latest?.role === "user") {
			await db.insert(chatMessages).values({
				chatId: activeChatId,
				role: "user",
				parts: latest.parts,
			});
		}

		// 5. agent run
		const tools = await session.tools();

		const result = streamText({
			model: google("gemini-2.5-flash"),
			maxOutputTokens: 8000,
			system: buildSystemPrompt(agentContext),
			tools,
			messages: await convertToModelMessages(uiMessages),
			stopWhen: stepCountIs(MAX_STEPS),
			onError: (error) => console.error("[chat] streamText error:", error),
			// credits: charged from real usage, even if the client left
			onFinish: async ({ usage }) => {
				try {
					await deductCreditsClamped(
						c.env,
						userId,
						calculateCreditsForUsage(usage),
					);
				} catch (err) {
					console.error("[chat] failed to deduct credits:", err);
				}
			},
		});

		// keep running to completion even if the browser disconnects mid-stream
		c.executionCtx.waitUntil(Promise.resolve(result.consumeStream()));

		return result.toUIMessageStreamResponse({
			originalMessages: uiMessages,
			headers: { "X-Chat-Id": activeChatId },
			// persist the finished message in UIMessage format (tool parts included)
			onEnd: async ({ responseMessage }) => {
				try {
					if (responseMessage.parts.length > 0) {
						await db.insert(chatMessages).values({
							chatId: activeChatId,
							role: "assistant",
							parts: responseMessage.parts,
						});
					}
					await db
						.update(chats)
						.set({ updatedAt: new Date() })
						.where(and(eq(chats.id, activeChatId), eq(chats.userId, userId)));
				} catch (err) {
					console.error("[chat] failed to persist assistant message:", err);
				}
			},
		});
	})

	.get("/", async (c) => {
		const userId = c.get("userId");
		const agentId = c.req.query("agentId");
		const db = getDb(c.env);

		const conditions = [eq(chats.userId, userId)];
		if (agentId) conditions.push(eq(chats.agentId, agentId));

		const userChats = await db
			.select({
				id: chats.id,
				agentId: chats.agentId,
				updatedAt: chats.updatedAt,
				createdAt: chats.createdAt,
			})
			.from(chats)
			.where(and(...conditions))
			.orderBy(desc(chats.updatedAt))
			.limit(100);

		return c.json({ chats: userChats });
	})

	.get("/:chatId/messages", zValidator("param", chatIdParam), async (c) => {
		const userId = c.get("userId");
		const { chatId } = c.req.valid("param");
		const db = getDb(c.env);

		const [chat] = await db
			.select({ id: chats.id })
			.from(chats)
			.where(and(eq(chats.id, chatId), eq(chats.userId, userId)));
		if (!chat) return c.json({ error: "Chat not found" }, 404);

		const rows = await db
			.select()
			.from(chatMessages)
			.where(eq(chatMessages.chatId, chatId))
			.orderBy(chatMessages.createdAt);

		return c.json({
			chatId,
			messages: rows.map((m) => ({
				id: m.id,
				role: m.role as "user" | "assistant",
				parts: m.parts as UIMessage["parts"],
			})),
		});
	})

	.delete("/:chatId", zValidator("param", chatIdParam), async (c) => {
		const userId = c.get("userId");
		const { chatId } = c.req.valid("param");
		const db = getDb(c.env);

		const [chat] = await db
			.select({ id: chats.id })
			.from(chats)
			.where(and(eq(chats.id, chatId), eq(chats.userId, userId)));
		if (!chat) return c.json({ error: "Chat not found" }, 404);

		await db
			.delete(chats)
			.where(and(eq(chats.id, chatId), eq(chats.userId, userId)));
		return c.json({ success: true }, 200);
	});

export default app;
