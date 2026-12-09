import { Hono } from "hono";
import { requireUser } from "../middleware/auth";

import { z } from "zod";

import { getOrCreateSession } from "../lib/session";
import type { CloudflareBindings } from "../types";
import { ALLOWED_TOOLKITS, isToolkitSlug } from "../lib/allow-toolkits";
import { zValidator } from "@hono/zod-validator";

const querySchema = z.object({
	connected: z.enum(["true", "false"]).optional(),
	cursor: z.string().optional(),
});
// toolkits post api
const app = new Hono<{ Bindings: CloudflareBindings }>()
	.use("*", requireUser)
	.get("/", zValidator("query", querySchema), async (c) => {
		const userId = c.get("userId");
		const { connected, cursor } = c.req.valid("query");

		const session = await getOrCreateSession(userId, c.env);

		const result = await session.toolkits({
			limit: 20,
			toolkits: [...ALLOWED_TOOLKITS], // filters server-side
			...(connected === "true" && { isConnected: true }),
			...(cursor && { nextCursor: cursor }),
		});

		const toolkits = result.items.flatMap((toolkit) => {
			if (!isToolkitSlug(toolkit.slug)) return [];
			const active = toolkit.connection?.isActive ?? false;
			return [
				{
					slug: toolkit.slug,
					name: toolkit.name,
					logo: toolkit.logo,
					isConnected: active,
					// only present when connected, used to disconnect
					connectedAccountId: active
						? (toolkit.connection?.connectedAccount?.id ?? null)
						: null,
				},
			];
		});
		return c.json({
			toolkits,
			nextCursor: result.cursor ?? null,
		});
	});

export default app;
