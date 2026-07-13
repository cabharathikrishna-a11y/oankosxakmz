// webJanitor.ts
import { database } from "./firebase";
import { getActiveUsername, endAndArchiveWebSession } from "./webArchiver";
import { db, LocalHistoryVault } from "./dexie_db";
import { ref, get, set } from "firebase/database";

const SIX_HOURS_MS = 6 * 60 * 60 * 1000;

/**
 * RUNS ON BROWSER TAB LOAD OR WINDOW FOCUS
 */
export async function runWebJanitorOnBoot(): Promise<void> {
  try {
    const username = getActiveUsername();
    const sessionRef = ref(database, `/users/${username}/active_session`);
    const snapshot = await get(sessionRef);
    const serverState = snapshot.val();

    if (!serverState || serverState.status !== "FOCUSING") return;

    const nowMs = Date.now();
    const elapsedMs = nowMs - (serverState.lastEventTimestampMs || serverState.startTimeMs || nowMs);

    // --- INTERCEPT ZOMBIE SESSION (> 6 HOURS) ---
    if (elapsedMs > SIX_HOURS_MS) {
      console.warn("Janitor detected zombie web timer running > 6 hours! Executing rescue protocol...");

      // 1. Force update local Dexie scratchpad with a capped 6-hour duration
      await db.localActiveSession.put({
        sessionId: serverState.sessionId || `sess_${nowMs}`,
        status: "PAUSED", // Freeze clock
        tag: serverState.tag || "Study",
        taskTitle: `${serverState.taskTitle || "Session"} [Auto-Capped by Janitor]`,
        baseFocusTimeMs: SIX_HOURS_MS,
        lastEventTsMs: nowMs,
        baseFocusFormatted: "06:00:00",
        lastEventFormatted: new Date(nowMs).toISOString().slice(11, 23),
        timelineJson: JSON.stringify(serverState.timeline || []),
        isCurrentLeader: 1
      });

      // 2. Execute standard archival pipeline (saves to Dexie & queues Firestore write)
      await endAndArchiveWebSession();

      // 3. Clean wipe RTDB Hot Node
      await set(sessionRef, {
        status: "IDLE",
        baseFocusTimeMs: 0,
        lastEventTimestampMs: nowMs,
        timeline: null
      });

      console.log("Janitor rescue complete: Session capped at exactly 06:00:00 and archived safely.");
    }
  } catch (err) {
    console.warn("Web janitor run encountered an error (likely network or auth missing):", err);
  }
}

/**
 * DELETES LOCAL INDEXEDDB RECORDS OLDER THAN 180 DAYS
 */
export async function executeIndexedDbQuotaPruner(): Promise<void> {
  try {
    const cutoffMs = Date.now() - (180 * 24 * 60 * 60 * 1000); // 180 days ago

    // Filter local history vault records older than cutoff and safely backed up (isSyncedToFirestore === 1 or 0 if we prune local cache forcefully)
    const oldRecords = await db.localHistoryVault
      .where("startTimeMs")
      .below(cutoffMs)
      .toArray();

    if (oldRecords.length === 0) return;

    // Prune entries that have either been synced or if we decide to keep only 180 days regardless
    const recordsToPrune = oldRecords.filter((record: LocalHistoryVault) => record.isSyncedToFirestore === 1);
    if (recordsToPrune.length === 0) return;

    const idsToDelete = recordsToPrune.map((r: LocalHistoryVault) => r.recordId);
    await db.localHistoryVault.bulkDelete(idsToDelete);
    
    console.log(`Quota Janitor safely pruned ${idsToDelete.length} synced historical records from IndexedDB.`);
  } catch (err) {
    console.warn("executeIndexedDbQuotaPruner failed:", err);
  }
}
