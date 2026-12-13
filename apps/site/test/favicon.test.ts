import { expect, it } from "vitest";
import { flameFaviconSvg } from "@warmbuild/content/flame-mark";
import favicon from "../public/favicon.svg?raw";

it("matches the flame mark (regenerate public/favicon.svg from flameFaviconSvg)", () => {
  expect(favicon).toBe(flameFaviconSvg());
});
