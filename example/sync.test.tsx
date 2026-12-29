import { expect, open, test } from "nsh/test";

// A zoom puts another sample under a pointer that did not move. The chart moved its own cursor to it and did not tell
// the charts it is synced with: their cursor stayed where the drag had ended until the mouse moved again.
test("a synced chart's cursor follows a drag zoom, with no mouse move after it", async () => {
  const app = await open("./SyncCharts.tsx", { width: 800, height: 700, platform: "macos" });
  await app.waitFor("id:second-plot");
  await app.wait(100);
  await app.drag("id:first-plot", { x: 200, y: 0 });
  await app.wait(200);
  const [first, second] = app.texts().filter((t) => t === "none" || /^\d{13}$/.test(t));
  expect(first).toMatch(/^\d{13}$/);
  expect(second).toBe(first);
});
