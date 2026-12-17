import { expect, test } from "bun:test";

import { NextIntlClientProvider } from "next-intl";
import { renderToStaticMarkup } from "react-dom/server";

import bn from "../../../messages/bn.json";
import en from "../../../messages/en.json";
import { ComplaintWorkspace } from "./complaint-workspace";

function render(locale: "en" | "bn") {
  return renderToStaticMarkup(
    <NextIntlClientProvider locale={locale} messages={locale === "en" ? en : bn}>
      <ComplaintWorkspace />
    </NextIntlClientProvider>,
  );
}

test("complaint workspace renders loading and search controls in English", () => {
  const html = render("en");
  expect(html).toContain("Search complaints");
  expect(html).toContain("Loading complaints");
});

test("complaint workspace renders matching Bangla controls", () => {
  const html = render("bn");
  expect(html).toContain("অভিযোগ খুঁজুন");
  expect(html).toContain("অভিযোগ লোড হচ্ছে...");
});
