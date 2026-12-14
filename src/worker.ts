import type { Config } from "./config.ts";
import { log } from "./log.ts";
import type { Analyzer, Finding } from "./model.ts";
import { localAnalyzer } from "./rules.ts";
import type { Storage } from "./storage.ts";

export async function processBatch(
  storage: Storage,
  config: Config,
  analyzer?: Analyzer,
  signal?: AbortSignal,
  clock = Date.now,
) {
  signal?.throwIfAborted();
  const claim = storage.claim(clock(), config.BATCH_SIZE, config.CONTEXT_SIZE);
  if (!claim) return "idle";
  let local: Finding[] = [];
  try {
    local = await localAnalyzer.analyze(claim);
    const contextual = analyzer ? await analyzer.analyze(claim, signal) : [];
    signal?.throwIfAborted();
    storage.finish(claim, [...local, ...contextual], clock());
    return "processed";
  } catch {
    if (signal?.aborted) {
      storage.release(claim);
      return "idle";
    }
    storage.fail(claim, clock(), local);
    log("analysis_retry", { count: claim.targets.length });
    return "retry";
  }
}
