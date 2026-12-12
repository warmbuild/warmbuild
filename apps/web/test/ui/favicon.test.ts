import { expect, it } from "vitest";
import { flameFaviconSvg } from "../../ui/content/flame-mark.ts";
import favicon from "../../ui/public/favicon.svg?raw";

it("matches the flame mark (regenerate public/favicon.svg from flameFaviconSvg)", () => {
  expect(favicon).toBe(flameFaviconSvg());
});
