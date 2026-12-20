import { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { FIXTURE_FILMS } from "../src/catalog/fixture";
import { openDb } from "../src/server/db";
import { createStore } from "../src/server/store";
import { type Answer, probeLines, type ProbeOptions, type Query, type Remote, replay } from "../scripts/usage-source";

function tempDir(): { path: string; cleanup: () => void } {
  const dir = mkdtempSync(join(tmpdir(), "serendip-usage-"));
  return { path: join(dir, "serendip.db"), cleanup: () => rmSync(dir, { recursive: true, force: true }) };
}

const LIVE = { host: "droplet.invalid", container: "srv-serendip-1", path: "/data/serendip.db" };
type Db = DatabaseSync;

const cleanups: Array<() => void> = [];
afterEach(() => cleanups.splice(0).forEach((c) => c()));

/** A database on disk with one seed film and two opens. */
function seededDb(): string {
  const t = tempDir();
  cleanups.push(t.cleanup);
  const db = openDb(t.path);
  const s = createStore(db);
  s.mark(FIXTURE_FILMS[0]!, "seed", "setup", 5);
  s.event("open");
  s.event("open");
  db.close();
  return t.path;
}

/** Stands in for the ssh hop: runs the batch on a read-only connection to `path`, as the server's runner does. */
function remoteOn(path: string, seen: Query[] = []): Remote {
  return (queries) => {
    seen.push(...queries);
    const db = new DatabaseSync(path, { readOnly: true });
    try {
      return queries.map((q): Answer => {
        try {
          return { rows: db.prepare(q.sql).all(...(q.params as never[])) as Record<string, unknown>[] };
        } catch (e) {
          return { error: String((e as Error).message) };
        }
      });
    } finally {
      db.close();
    }
  };
}

function opts(over: Partial<ProbeOptions<Db>>): ProbeOptions<Db> {
  return {
    localPath: "/nonexistent/serendip.db",
    live: LIVE,
    env: {},
    local: (p) => {
      const db = openDb(p);
      try {
        return createStore(db).usage();
      } finally {
        db.close();
      }
    },
    counters: (db) => createStore(db).usage(),
    ...over,
  };
}
const asMap = (lines: Array<[string, string | number]>) => Object.fromEntries(lines);

describe("usage probe: three branches", () => {
  it("local database: counts it and says so", () => {
    const path = seededDb();
    const m = asMap(probeLines(opts({ localPath: path })));
    expect(m.usage_source).toBe("local");
    expect(m.seeds).toBe(1);
    expect(m.opens).toBe(2);
  });

  it("live store: the same counters as a local read, read-only", () => {
    const path = seededDb();
    const sent: Query[] = [];
    const live = asMap(probeLines(opts({ remote: remoteOn(path, sent) })));
    const local = asMap(probeLines(opts({ localPath: path })));
    expect(live.usage_source).toBe("live");
    expect({ ...live, usage_source: "local" }).toEqual(local);
    expect(sent.length).toBeGreaterThan(3);
    for (const q of sent) expect(q.sql).toMatch(/^\s*(select|with|pragma)\b/i);
  });

  it("unreachable: says so with a reason and prints no counters", () => {
    const lines = probeLines(opts({ remote: () => ({ unreachable: "ssh exit 255: connection timed out" }) }));
    expect(lines).toEqual([
      ["usage_probe", "unreachable"],
      ["usage_probe_reason", "ssh exit 255: connection timed out"],
    ]);
  });

  it("USAGE_LIVE_SSH=off with no local database is unreachable, not zeros", () => {
    const lines = asMap(probeLines(opts({ env: { USAGE_LIVE_SSH: "off" } })));
    expect(lines.usage_probe).toBe("unreachable");
    expect(lines.usage_probe_reason).toMatch(/live read is off/);
    expect(lines).not.toHaveProperty("seeds");
  });
});

describe("live replay never writes", () => {
  it("refuses a write statement and sends nothing for it", () => {
    const sent: Query[] = [];
    const got = replay(
      (db: { prepare: (s: string) => { get: () => unknown } }) => {
        db.prepare("UPDATE events SET type = 'x'").get();
        return 1;
      },
      remoteOn(seededDb(), sent),
    );
    expect("value" in got).toBe(true);
    expect(sent).toEqual([]);
  });
});
