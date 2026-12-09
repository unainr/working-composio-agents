import { Hono } from "hono";
import { requireUser } from "../middleware/auth";

import { zValidator } from "@hono/zod-validator";
import { z } from "zod";

import { createComposio } from "../lib/composio";
import type { CloudflareBindings } from "../types";

const DisconnectBodySchema = z.object({
  // "ca_abc123" — comes from the toolkits list responseo
  connectedAccountId: z.string().min(1),
});

// salons post api
const app = new Hono<{ Bindings: CloudflareBindings }>()
    .use("*", requireUser)
.post(
  "/",
  zValidator("json", DisconnectBodySchema),
  async (c) => {
    const userId = c.get("userId");
      const composio = createComposio(c.env);
    const { connectedAccountId } = c.req.valid("json");
	// ownership: only accounts that belong to THIS user can be deleted
		const { items } = await composio.connectedAccounts.list({
			userIds: [userId],
			limit: 100,
		});
		if (!items.some((a) => a.id === connectedAccountId)) {
			return c.json({ error: "Connection not found" }, 404);
		}
    await composio.connectedAccounts.delete(connectedAccountId);

    return c.json({ success: true },200);
  }
);


export default app;
