import { ref, onValue } from "firebase/database";
import { database as rtdb } from "./firebase";
import { PublicPresenceCard } from "./webPresence";

export interface LeaderboardPeer extends PublicPresenceCard {
  username: string;
  liveTotalMs: number;
  liveDisplayFormatted: string;
  rank: number;
}

let friendsMap: Record<string, PublicPresenceCard> = {};

/**
 * 1. LISTEN TO PUBLIC PRESENCE NODES (Low Bandwidth)
 */
export function subscribeToFriendsPresence(
  friendsList: string[],
  onLeaderboardUpdate: (rankedPeers: LeaderboardPeer[]) => void
): () => void {
  const unsubscribers: Array<() => void> = [];

  friendsList.forEach(username => {
    const friendRef = ref(rtdb, `/public_presence/${username}`);
    const unsubscribe = onValue(friendRef, (snapshot) => {
      const data = snapshot.val();
      if (data) {
        friendsMap[username] = data;
      } else {
        delete friendsMap[username];
      }
    });
    unsubscribers.push(unsubscribe);
  });

  // 2. Start high-frequency local calculation loop (0ms network cost)
  const uiLoop = window.setInterval(() => {
    const ranked = computeLiveLeaderboard(friendsMap);
    onLeaderboardUpdate(ranked);
  }, 1000); // Re-calculate ranks locally every second

  // Return cleanup function
  return () => {
    unsubscribers.forEach(unsub => unsub());
    clearInterval(uiLoop);
  };
}

/**
 * 2. DYNAMIC LEADERBOARD SORTING ENGINE
 */
export function computeLiveLeaderboard(map: Record<string, PublicPresenceCard>): LeaderboardPeer[] {
  const nowMs = Date.now();
  const peers: Omit<LeaderboardPeer, "rank">[] = [];

  for (const [username, card] of Object.entries(map)) {
    let liveTotalMs = card.todaySavedFocusMs || 0;

    // Add running unsaved delta if they are actively focusing and online
    if (card.status === "FOCUSING" && card.lastStartTimestampMs > 0 && card.online) {
      liveTotalMs += (nowMs - card.lastStartTimestampMs);
    }

    peers.push({
      ...card,
      username,
      liveTotalMs,
      liveDisplayFormatted: formatDuration(liveTotalMs)
    });
  }

  // Sort descending by live total study time
  peers.sort((a, b) => b.liveTotalMs - a.liveTotalMs);

  // Assign competitive ranks
  return peers.map((peer, index) => ({
    ...peer,
    rank: index + 1
  }));
}

function formatDuration(ms: number): string {
  if (ms <= 0) return "00:00:00";
  const sec = Math.floor(ms / 1000);
  return `${String(Math.floor(sec / 3600)).padStart(2, "0")}:${String(Math.floor((sec % 3600) / 60)).padStart(2, "0")}:${String(sec % 60).padStart(2, "0")}`;
}
