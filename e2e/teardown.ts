import { rmSync } from "node:fs";

/** Removes the run's runner data folder (its throwaway vault included). */
export default function teardown(): void {
  const dir = process.env.HILO_E2E_DATA_DIR;
  if (dir !== undefined && dir !== "") {
    try {
      rmSync(dir, { recursive: true, force: true });
    } catch {
      // Windows: the runner may still hold its database open. The next run removes the folder.
    }
  }
}
