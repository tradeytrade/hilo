/**
 * How the editor should show a setting, kept beside its schema with zod's `.meta(hint({…}))`.
 * Purely presentational: nothing here changes what is valid.
 */
export interface SettingHint {
  readonly title?: string;
  /** Labels of a choice's values. */
  readonly labels?: Readonly<Record<string, string>>;
  /** Show it only while other settings have one of these values. */
  readonly when?: Readonly<Record<string, readonly string[]>>;
  /** A special control: an image kept by the runner. */
  readonly control?: "image";
  /** Kept by Hilo, never shown. It describes this other setting, so editing that one drops it. */
  readonly describes?: string;
}

export function hint(value: SettingHint): Readonly<Record<string, unknown>> {
  const { title, ...rest } = value;
  return { ...(title === undefined ? {} : { title }), hint: rest };
}
