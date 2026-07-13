import { db } from "./dexie_db";
import { publishWebPresenceCard } from "./webPresence";

let heartbeatInterval: any = null;

/**
 * THE 60-SECOND HEARTBEAT
 * Absorbs running unsaved delta into saved base time every minute.
 * Must be called inside or driven by the Web Worker to survive tab backgrounding!
 */
export function startWebHeartbeatLoop(): void {
  if (typeof window === "undefined") return;
  if (heartbeatInterval) clearInterval(heartbeatInterval);

  heartbeatInterval = window.setInterval(async () => {
    if (!navigator.onLine) return;

    // Read active session from Dexie IndexedDB
    const session = await db.localActiveSession.toCollection().first();
    if (!session || session.status !== "FOCUSING") return;

    const nowMs = Date.now();
    const elapsedDelta = nowMs - session.lastEventTsMs;

    // If we have accumulated at least 60 seconds of focus, pulse the cloud!
    if (elapsedDelta >= 60000) {
      console.log("Heartbeat pulse: Absorbing 60s unsaved delta into public base time...");
      
      const newSavedTotal = session.baseFocusTimeMs + elapsedDelta;
      
      // 1. Update public card with new base total and reset timestamp anchor to right now
      await publishWebPresenceCard("FOCUSING", session.tag, newSavedTotal, nowMs);

      // 2. Update Dexie scratchpad anchor so local math stays aligned
      await db.localActiveSession.update(session.sessionId, {
        baseFocusTimeMs: newSavedTotal,
        lastEventTsMs: nowMs
      });
    }
  }, 60000);
}
