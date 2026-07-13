import { db } from "./dexie_db";
import { addFocusRecordToDb, startWebSession, pauseWebSession, endWebSession, getUsernameFromEmail, auth } from "./firebase";
import { sqliteHelper } from "./sqlite_helper";

let syncTimer: NodeJS.Timeout | null = null;
let isSyncing = false;

/**
 * Main function to synchronize any pending outbox mutations from Dexie & SQLite simulator to the cloud.
 */
export async function syncPendingOutboxQueue(): Promise<{ successCount: number; failedCount: number }> {
  if (isSyncing) {
    return { successCount: 0, failedCount: 0 };
  }

  // Guard: Must be online to sync
  if (typeof navigator !== "undefined" && !navigator.onLine) {
    return { successCount: 0, failedCount: 0 };
  }

  const currentUser = auth.currentUser;
  if (!currentUser) {
    return { successCount: 0, failedCount: 0 };
  }

  const username = getUsernameFromEmail(currentUser.email);
  if (!username) {
    return { successCount: 0, failedCount: 0 };
  }

  isSyncing = true;
  let successCount = 0;
  let failedCount = 0;

  try {
    const pendingMutations = await db.outboxQueue.where("status").equals("PENDING").toArray();
    
    if (pendingMutations.length > 0) {
      sqliteHelper.log("warn", `[Auto-Sync] Found ${pendingMutations.length} pending local mutations. Initiating cloud sync...`);
    }

    for (const mutation of pendingMutations) {
      try {
        const payload = JSON.parse(mutation.payloadJson);

        if (mutation.routingTarget === "FIRESTORE_DIRECT_VAULT" && mutation.actionType === "ARCHIVE_SESSION") {
          // Map Dexie's LocalHistoryVault format to Firebase's FocusRecord format
          const record = {
            id: payload.recordId,
            taskTitle: payload.taskTitle || "General Focus",
            tag: payload.subject || payload.tag || "Study",
            notes: payload.notes || "",
            durationSeconds: Math.floor((payload.totalFocusMs || 0) / 1000),
            durationMinutes: Math.floor((payload.totalFocusMs || 0) / (60 * 1000)),
            dateString: payload.dateString,
            startTime: payload.startTimeFormatted || "00:00",
            endTime: payload.endTimeFormatted || "00:00",
            timestamp: payload.startTimeMs || Date.now(),
            mode: payload.mode || "POMODORO"
          };

          await addFocusRecordToDb(username, record);
          
          // Mark as synced inside Dexie local history
          await db.localHistoryVault.update(payload.recordId, { isSyncedToFirestore: 1 });
          
          sqliteHelper.log("success", `[Auto-Sync] Successfully archived session '${record.taskTitle}' (${record.tag}) to Firestore Direct Vault.`);
        } else if (mutation.routingTarget === "RTDB_LIVE_SYNC") {
          // Process active session live-sync commands
          switch (mutation.actionType) {
            case "START":
              await startWebSession(username, payload.taskTitle, payload.tag, payload.isStopwatchMode, payload.durationMinutes);
              break;
            case "PAUSE":
              await pauseWebSession(username, payload.isStopwatchMode);
              break;
            case "RESUME":
              await startWebSession(username, payload.taskTitle, payload.tag, payload.isStopwatchMode, payload.durationMinutes);
              break;
            case "SWITCH_SUBJECT":
              await startWebSession(username, payload.taskTitle, payload.tag, payload.isStopwatchMode);
              break;
            case "WIPE":
            case "END":
              await endWebSession(username, payload.isStopwatchMode);
              break;
            default:
              break;
          }
          sqliteHelper.log("success", `[Auto-Sync] Synced Real-Time Session Action: ${mutation.actionType}`);
        }

        // Update Dexie outbox status
        await db.outboxQueue.update(mutation.queueId!, { status: "SYNCED" });

        // Update corresponding SQLite simulator table row for consistency and visual logs
        const sqliteTables = sqliteHelper.getTables();
        const sqliteQueue = sqliteTables["outbox_queue"] || [];
        const matchIndex = sqliteQueue.findIndex((q: any) => q.payload_json.includes(mutation.mutationId) || q.id.includes(mutation.mutationId));
        if (matchIndex !== -1) {
          sqliteQueue[matchIndex].status = "SYNCED";
          sqliteHelper.saveTables(sqliteTables);
        }

        successCount++;
      } catch (err: any) {
        console.error("[Auto-Sync] Failed to process outbox row:", mutation, err);
        const nextRetry = (mutation.retryCount || 0) + 1;
        await db.outboxQueue.update(mutation.queueId!, {
          retryCount: nextRetry,
          status: nextRetry >= 5 ? "FAILED" : "PENDING"
        });
        sqliteHelper.log("warn", `[Auto-Sync] Outbox mutation failed to sync: ${err.message || err}. Retry #${nextRetry}`);
        failedCount++;
      }
    }

    if (successCount > 0) {
      // Dispatch database change event to refresh UI displays
      window.dispatchEvent(new Event("life_os_sqlite_changed"));
    }
  } catch (err: any) {
    console.error("[Auto-Sync] Sync operation failed:", err);
  } finally {
    isSyncing = false;
  }

  return { successCount, failedCount };
}

/**
 * Start automatic background sync manager that listens to connectivity events
 * and triggers periodic queue flushes when online.
 */
export function startAutoSyncManager() {
  if (typeof window === "undefined") return;

  // Bind the global drain function requested by manual log engine
  (window as any).drainWebOutboxQueue = syncPendingOutboxQueue;

  const handleOnlineStatus = () => {
    console.log("[Auto-Sync] Browser went ONLINE. Initiating outbox sync...");
    syncPendingOutboxQueue();
  };

  const handleOfflineStatus = () => {
    console.log("[Auto-Sync] Browser went OFFLINE. Operations will be queued locally.");
    sqliteHelper.log("warn", "[Network] Offline mode active. Your session updates are safely saved to local Dexie.js database.");
  };

  window.addEventListener("online", handleOnlineStatus);
  window.addEventListener("offline", handleOfflineStatus);

  // Trigger sync on boot if online
  if (navigator.onLine) {
    syncPendingOutboxQueue();
  }

  // Periodic interval check every 30 seconds to catch any missed queued items
  syncTimer = setInterval(() => {
    if (navigator.onLine && auth.currentUser) {
      syncPendingOutboxQueue();
    }
  }, 30000);

  return () => {
    window.removeEventListener("online", handleOnlineStatus);
    window.removeEventListener("offline", handleOfflineStatus);
    if (syncTimer) {
      clearInterval(syncTimer);
      syncTimer = null;
    }
  };
}
