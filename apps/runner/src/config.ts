import { isMainnetEnabled } from "@hilo/chain";
import { z } from "zod";
import { defaultDataDir } from "./data-dir";

/** The only interfaces the runner may listen on. Anything else would expose keys to the network. */
export const LOOPBACK_HOSTS = ["127.0.0.1", "::1"] as const;
export type LoopbackHost = (typeof LOOPBACK_HOSTS)[number];

export const DEFAULT_PORT = 4317;
const DEFAULT_EDITOR_ORIGINS = "http://127.0.0.1:5173,http://localhost:5173";

/** Throws a descriptive error unless `host` is a loopback address. */
export function assertLoopbackHost(host: string): asserts host is LoopbackHost {
  if (!(LOOPBACK_HOSTS as readonly string[]).includes(host)) {
    throw new Error(
      `Refusing to bind the runner to "${host}". Hilo holds wallet keys and only listens on ` +
        `${LOOPBACK_HOSTS.join(" or ")}.`,
    );
  }
}

/** An editor origin on this machine. Anything else could let a remote page drive the runner. */
const LoopbackOrigin = z
  .string()
  .trim()
  .refine(
    (origin) => /^http:\/\/(127\.0\.0\.1|localhost|\[::1\]):\d{1,5}$/.test(origin),
    "Editor origins must look like http://127.0.0.1:5173 (loopback only, no path).",
  );

const EnvSchema = z.object({
  HILO_RUNNER_HOST: z.string().default("127.0.0.1"),
  HILO_RUNNER_PORT: z.coerce.number().int().min(0).max(65_535).default(DEFAULT_PORT),
  HILO_DATA_DIR: z.string().min(1).optional(),
  HILO_AUTO_LOCK_MINUTES: z.coerce.number().int().min(1).max(240).default(15),
  HILO_EDITOR_ORIGINS: z
    .string()
    .default(DEFAULT_EDITOR_ORIGINS)
    .transform((list) => list.split(",").filter((origin) => origin.trim() !== ""))
    .pipe(z.array(LoopbackOrigin)),
});

export interface RunnerConfig {
  readonly host: LoopbackHost;
  readonly port: number;
  readonly mainnetEnabled: boolean;
  readonly dataDir: string;
  readonly autoLockMinutes: number;
  /** Browser origins allowed to call the runner, besides the runner's own. */
  readonly editorOrigins: readonly string[];
}

/** Parses runner settings from environment variables, failing fast with readable messages. */
export function loadConfig(env: NodeJS.ProcessEnv): RunnerConfig {
  const parsed = EnvSchema.safeParse(env);
  if (!parsed.success) {
    const details = parsed.error.issues
      .map((issue) => `${issue.path.join(".")}: ${issue.message}`)
      .join("; ");
    throw new Error(`Invalid runner configuration: ${details}`);
  }
  const data = parsed.data;
  assertLoopbackHost(data.HILO_RUNNER_HOST);
  return {
    host: data.HILO_RUNNER_HOST,
    port: data.HILO_RUNNER_PORT,
    mainnetEnabled: isMainnetEnabled(env),
    dataDir: data.HILO_DATA_DIR ?? defaultDataDir(env),
    autoLockMinutes: data.HILO_AUTO_LOCK_MINUTES,
    editorOrigins: data.HILO_EDITOR_ORIGINS.map((origin) => origin.trim()),
  };
}
