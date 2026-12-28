/** What to say when something needs mainnet and it is off. */
export const MAINNET_OFF = "Mainnet is off. Turn it on in Settings.";

/** Whether mainnet is on now. The runner keeps the answer in its own settings (ADR-0028). */
export type MainnetIsOn = () => boolean;

/** For everything that is not told otherwise. */
export const mainnetIsOff: MainnetIsOn = () => false;
