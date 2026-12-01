// Production keeps this module in assets/ so URLs also work on another host page.
const base = new URL(
  import.meta.env?.DEV ? "../../.." : "../",
  import.meta.url,
);
export const assetUrl = (path: string) => new URL(path, base).href;
