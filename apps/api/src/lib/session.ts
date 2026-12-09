
import { eq } from "drizzle-orm";
import { getDb } from "../db";
import { composioSessions } from "../db/schema";
import { createComposio } from "./composio";
import type { CloudflareBindings } from "../types";

const sessionConfig = {
  manageConnections: true,
};

export async function getOrCreateSession(
  userId: string,
  env: CloudflareBindings,
) {
  const db = getDb(env);
  const composio = createComposio(env);

  const [existing] = await db
    .select()
    .from(composioSessions)
    .where(eq(composioSessions.userId, userId));

  // Reuse the existing Composio session.
  if (existing) {
    try {
      return await composio.use(existing.sessionId);
    } catch (err) {
      // The stored session may have been deleted or become invalid.
      console.error(
        "[session] Stored session unusable, attempting recreation:",
        err,
      );
    }
  }

  // Create a new session.
  const session = await composio.sessions.create(userId, sessionConfig);

  const insert = db
    .insert(composioSessions)
    .values({
      userId,
      sessionId: session.sessionId,
    });

  // If replacing a broken session, only update the row
  // if it still contains the session ID we originally found.
  // If creating for the first time, don't overwrite another request's session.
  const [saved] = existing
    ? await insert
        .onConflictDoUpdate({
          target: composioSessions.userId,
          set: {
            sessionId: session.sessionId,
          },
          setWhere: eq(
            composioSessions.sessionId,
            existing.sessionId,
          ),
        })
        .returning({
          sessionId: composioSessions.sessionId,
        })
    : await insert
        .onConflictDoNothing()
        .returning({
          sessionId: composioSessions.sessionId,
        });

  // This request successfully saved its session.
  if (saved) {
    return session;
  }

  // Another request won the race.
  // Delete the unused session created by this request.
  await session.delete().catch((err) => {
    console.error("[session] Failed to delete unused session:", err);
  });

  // Retrieve and reuse the winning session.
  const [winner] = await db
    .select()
    .from(composioSessions)
    .where(eq(composioSessions.userId, userId));

  if (!winner) {
    throw new Error(
      "Failed to retrieve the user's Composio session after creation race.",
    );
  }

  return composio.use(winner.sessionId);
}
