import { ref, update, onDisconnect } from "firebase/database";
import { database as rtdb } from "./firebase";

const MY_USERNAME = "ranker_01";

export interface PublicPresenceCard {
  status: "FOCUSING" | "PAUSED" | "BREAKING" | "OFFLINE";
  subject: string;
  todaySavedFocusMs: number;
  todaySavedFormatted: string;
  lastStartTimestampMs: number;
  lastUpdatedFormatted: string;
  online: boolean;
}

/**
 * PUBLISHES YOUR 100-BYTE BUSINESS CARD TO FRIENDS
 * Executed automatically whenever your local timer mutates state.
 */
export async function publishWebPresenceCard(
  status: PublicPresenceCard["status"],
  subject: string = "General Study",
  todaySavedMs: number = 0,
  startTsMs: number = 0
): Promise<void> {
  const presenceRef = ref(rtdb, `/public_presence/${MY_USERNAME}`);

  // Arm server-side disconnect trap so friends know if your browser closes
  try {
    onDisconnect(ref(rtdb, `/public_presence/${MY_USERNAME}/online`)).set(false);
    onDisconnect(ref(rtdb, `/public_presence/${MY_USERNAME}/status`)).set("OFFLINE");
  } catch (err) {
    console.warn("Disconnect traps failed/not supported in mock:", err);
  }

  const payload: PublicPresenceCard = {
    status,
    subject,
    todaySavedFocusMs: todaySavedMs,
    todaySavedFormatted: formatDuration(todaySavedMs),
    lastStartTimestampMs: status === "FOCUSING" ? startTsMs : 0,
    lastUpdatedFormatted: new Date().toLocaleTimeString(),
    online: true
  };

  await update(presenceRef, payload as any);
  console.log(`Public presence updated: [${status}] studying ${subject}`);
}

function formatDuration(ms: number): string {
  if (ms <= 0) return "00:00:00";
  const sec = Math.floor(ms / 1000);
  return `${String(Math.floor(sec / 3600)).padStart(2, "0")}:${String(Math.floor((sec % 3600) / 60)).padStart(2, "0")}:${String(sec % 60).padStart(2, "0")}`;
}
