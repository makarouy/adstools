/**
 * Which connected platforms the web app shows. Facebook only for now (owner's
 * decision); other platforms' code and data are kept — add them back here.
 */
export const VISIBLE_PROVIDERS: readonly string[] = ["FACEBOOK"];
export const isVisibleProvider = (provider: string) => VISIBLE_PROVIDERS.includes(provider);
