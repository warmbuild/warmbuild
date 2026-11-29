// The favicon is the logo's first frame, saved as a file so every page can link one URL.
import { expect, it } from "vitest";
import { flameFaviconSvg } from "../ui/content/flame-mark.ts";
import favicon from "../ui/public/favicon.svg?raw";

it("matches the flame mark (regenerate public/favicon.svg from flameFaviconSvg)", () => {
  expect(favicon).toBe(flameFaviconSvg());
});
