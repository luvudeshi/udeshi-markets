import type { Page } from "@playwright/test";

/** One finger, moved step by step: on Linux, Chromium's own synthetic scroll gesture (CDP's
 * synthesizeScrollGesture) goes down and up without ever moving. */
export async function touch(page: Page) {
  const session = await page.context().newCDPSession(page);
  const send = (type: "touchStart" | "touchMove" | "touchEnd", x = 0, y = 0) =>
    session.send("Input.dispatchTouchEvent", {
      type,
      touchPoints: type === "touchEnd" ? [] : [{ x, y }],
    });
  return {
    async swipeUp(x: number, y: number, by = 90) {
      await send("touchStart", x, y);
      for (let moved = 10; moved <= by; moved += 10) await send("touchMove", x, y - moved);
      await send("touchEnd");
    },
    async hold(x: number, y: number) {
      await send("touchStart", x, y);
      await page.waitForTimeout(400);
      await send("touchEnd");
    },
  };
}
