import { expect, test } from "@playwright/test";

import { steppedMarket, latestMarket } from "./api";

test("the terminal connects to the most recent simulation's stream", async ({ page, request }) => {
  await steppedMarket(request);
  await page.goto(latestMarket());
  await expect(page.getByTestId("connection")).toHaveAttribute("data-state", "live");
  await expect(page.getByRole("link", { name: "Terminal" })).toHaveAttribute(
    "aria-current",
    "page",
  );
});

test("the experiments page is one click away", async ({ page, request }) => {
  await steppedMarket(request);
  await page.goto(latestMarket());
  await expect(page).toHaveTitle(/^ACME [\d,.]+ · Udeshi Markets$/); // The live price.
  await page.getByRole("link", { name: "Experiments" }).click();
  await expect(page).toHaveURL(/\/experiments$/);
  await expect(page.getByRole("link", { name: "Experiments" })).toHaveAttribute(
    "aria-current",
    "page",
  );
  await expect(page).toHaveTitle("Experiments · Udeshi Markets");
});
