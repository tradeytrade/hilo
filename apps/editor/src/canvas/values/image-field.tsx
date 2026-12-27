import { useState, type ReactElement } from "react";
import { runnerFetch } from "../../runner/client";

export interface ImageFieldProps {
  readonly label: string;
  /** The file name the runner gave the image, or empty. */
  readonly image: string;
  /** Returns what is wrong, if anything. */
  readonly onCommit: (image: string) => string | undefined;
}

const MAX_BYTES = 2 * 1024 * 1024;

function toBase64(file: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const url = typeof reader.result === "string" ? reader.result : "";
      resolve(url.slice(url.indexOf(",") + 1));
    };
    reader.onerror = () => {
      reject(new Error("The image could not be read."));
    };
    reader.readAsDataURL(file);
  });
}

/** Picks an image and stores it in the local runner, which serves it to wallets on this computer. */
export function ImageField({ label, image, onCommit }: ImageFieldProps): ReactElement {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const choose = async (file: File): Promise<void> => {
    if (file.size > MAX_BYTES) {
      setError("The image is larger than 2 MB. Use a smaller one.");
      return;
    }
    setBusy(true);
    try {
      const stored = await runnerFetch<{ image: string }>("/api/v1/metadata/images", {
        method: "POST",
        body: { data: await toBase64(file) },
      });
      setError(onCommit(stored.image));
    } catch (problem) {
      setError(problem instanceof Error ? problem.message : String(problem));
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="min-w-0">
      <div className="flex items-center gap-2">
        {image !== "" && (
          <img
            src={`/meta/${image}`}
            alt="The token"
            className="size-9 shrink-0 rounded-sm border border-line bg-field object-cover"
          />
        )}
        <label className="cursor-pointer rounded-sm border border-line bg-field px-2 py-0.5 text-ink focus-within:outline-2 focus-within:outline-brand hover:border-muted">
          {busy ? "Saving…" : image === "" ? "Choose…" : "Change…"}
          <input
            type="file"
            aria-label={label}
            accept="image/png,image/jpeg,image/gif,image/webp"
            className="sr-only"
            disabled={busy}
            onChange={(event) => {
              const file = event.target.files?.[0];
              event.target.value = "";
              if (file !== undefined) {
                void choose(file);
              }
            }}
          />
        </label>
        {image !== "" && (
          <button
            type="button"
            className="text-muted hover:text-ink"
            onClick={() => {
              setError(onCommit(""));
            }}
          >
            Remove
          </button>
        )}
      </div>
      {error !== undefined && <p className="text-xs text-danger">{error}</p>}
    </div>
  );
}
