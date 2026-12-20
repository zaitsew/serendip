// Prints key=value counters for `teyla products`: seeds, seen, picks_shown, opens, saves, dismissals,
// evenings_logged, last_open, and the S2 Detour counters (takeout_videos, detour_fields, detour_picks_shown,
// detour_watches, detour_dismissals, search_calls_today, youtube_connected). Zero is a finding, not an error.
// A local database (SERENDIP_DB, default ./data/serendip.db) wins; with none, the live store on the droplet is
// read over ssh, read-only (scripts/usage-source.ts). With neither: usage_probe=unreachable and a reason,
// never zeros.
import type { DatabaseSync } from "node:sqlite";
import { dbPath, openDb } from "../src/server/db";
import { createStore } from "../src/server/store";
import { printProbe } from "./usage-source";

printProbe<DatabaseSync>({
  localPath: dbPath(),
  live: { host: "deploy@159.89.99.84", container: "srv-serendip-1", path: "/data/serendip.db" },
  local: (path) => {
    const db = openDb(path);
    try {
      return createStore(db).usage();
    } finally {
      db.close();
    }
  },
  counters: (db) => createStore(db).usage(),
});
