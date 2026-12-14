import { expect, test } from "@playwright/test";
import path from "node:path";

const PNG_BYTES = Buffer.concat([
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
  Buffer.alloc(64, 0x30),
]);

const SHOT_DIR = process.env.E2E_SHOT_DIR || "/tmp/reliefmesh_e2e_shots";

async function signInAs(page: import("@playwright/test").Page, email: string, pw: string) {
  await page.getByPlaceholder("name@example.com").fill(email);
  await page.getByPlaceholder("Minimum 8 characters").fill(pw);
  await page.locator("form").getByRole("button", { name: /Sign In/i }).click();
  await expect(page.getByRole("button", { name: /Alerts/i }).first()).toBeVisible();
  await page.getByLabel("Language").selectOption("en");
}

test("two-role e2e: User help -> Admin approve & assign -> User deliver -> confirm -> Admin complete", async ({
  page,
}) => {
  page.on("dialog", (d) => d.accept());

  // 1. User requests help + asks chatbot (375px mobile)
  await page.setViewportSize({ width: 375, height: 812 });
  await page.goto("/");
  await expect(page.getByRole("button", { name: "Admin", exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: "User", exact: true })).toBeVisible();

  await page.getByRole("button", { name: "User", exact: true }).click();
  await page.locator("form").getByRole("button", { name: /Sign In/i }).click();
  await page.getByLabel("Language").selectOption("en");

  const desc = `E2E clean drinking water ${Date.now()}`;
  await page.getByRole("button", { name: /Medical emergency/i }).click();
  await page
    .getByPlaceholder(/Describe what happened/i)
    .fill(desc);
  await page.getByRole("button", { name: /Request Help/i }).click();
  await expect(page.getByText(desc)).toBeVisible();
  await expect(page.getByText(/Medical urgent/i).first()).toBeVisible();
  await page.screenshot({ path: path.join(SHOT_DIR, "user-375.png") });

  await page.getByRole("button", { name: /^Ask$/i }).click();
  await page.getByRole("button", { name: /What is my request status\?/i }).click();
  await expect(page.getByText(/Basic mode/i).first()).toBeVisible();
  await page.getByRole("button", { name: /Close/i }).click();
  await page.getByRole("button", { name: /Sign Out/i }).click();

  // 2. Admin analyses, approves, and assigns Ravi (1440px desktop)
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.getByRole("button", { name: "Admin", exact: true }).click();
  await page.locator("form").getByRole("button", { name: /Sign In/i }).click();
  await page.getByLabel("Language").selectOption("en");

  await page.getByRole("button", { name: /^Requests$/i }).first().click();
  await page.locator("tr", { hasText: /Drinking Water/i }).first().click();
  await page.getByRole("button", { name: /Run analysis/i }).click();
  await expect(page.getByText(/Suggested supplies/i)).toBeVisible();
  await page.screenshot({ path: path.join(SHOT_DIR, "admin-1440.png") });

  await page.getByRole("button", { name: /^Approve$/i }).first().click();
  // Select Ravi Kumar as delivery person so we know who to sign in as
  const driverSelect = page.getByLabel("Delivery person").first();
  await expect(driverSelect).toBeVisible();
  const raviOpt = await driverSelect.locator("option", { hasText: "Ravi Kumar" }).getAttribute("value");
  if (raviOpt) await driverSelect.selectOption(raviOpt);
  await page.getByRole("button", { name: /Assign delivery/i }).first().click();
  await expect(page.getByText(/Task #\d+ assigned/i)).toBeVisible();
  await page.getByRole("button", { name: /Sign Out/i }).click();

  // 3. Assigned User (Ravi) opens Tasks tab (768px tablet), shares consent, delivers with photo
  await page.setViewportSize({ width: 768, height: 1024 });
  await signInAs(page, "ravi@reliefmesh.local", "DemoPass123!");
  await page.getByRole("button", { name: /^Tasks$/i }).first().click();
  await expect(page.getByText(/Share your location/i)).toBeVisible();

  await page.getByRole("button", { name: /Location: OFF/i }).click();
  await page.getByRole("button", { name: /Check-in OK/i }).click();
  await page.getByRole("button", { name: /^Accept$/i }).click();
  await page.getByRole("button", { name: /^On the way$/i }).click();
  await page.getByRole("button", { name: /^Arrived$/i }).click();
  await page.getByPlaceholder("Send delivery update...").fill("Arriving at gate 2");
  await page.getByRole("button", { name: /^Send$/i }).click();
  await expect(page.getByText("Arriving at gate 2")).toBeVisible();
  await page.screenshot({ path: path.join(SHOT_DIR, "tasks-768.png") });

  await page.locator('input[type="file"]').setInputFiles({
    name: "proof.png",
    mimeType: "image/png",
    buffer: PNG_BYTES,
  });
  await expect(page.getByText(/1 uploaded/i)).toBeVisible();
  await page.getByRole("button", { name: /Sign Out/i }).click();

  // 4. Recipient User confirms delivery ("I received it")
  await page.setViewportSize({ width: 1280, height: 800 });
  await signInAs(page, "user@reliefmesh.local", "DemoPass123!");
  await page.getByRole("button", { name: /My Requests/i }).first().click();
  await page.getByRole("button", { name: /I received it/i }).first().click();
  await expect(page.getByText(/Delivery confirmed/i)).toBeVisible();
  await page.getByRole("button", { name: /Sign Out/i }).click();

  // 5. Admin completes delivery & checks Settings -> Chain valid
  await signInAs(page, "admin@reliefmesh.local", "AdminPass123!");
  await page.getByRole("button", { name: /^Deliveries$/i }).first().click();
  await page.getByRole("button", { name: /^Complete$/i }).first().click();
  await expect(page.getByText(/Delivery completed/i)).toBeVisible();

  await page.getByRole("button", { name: /^Settings$/i }).first().click();
  await expect(page.getByText(/Chain valid/i)).toBeVisible();
});

test("all remaining tabs: User Supplies CRUD + Admin Overview/Map/Supplies/Light Theme/Demo Mode", async ({
  page,
}) => {
  page.on("dialog", (d) => d.accept());
  await page.setViewportSize({ width: 1280, height: 850 });
  await page.goto("/");

  // User offers and removes a supply
  await signInAs(page, "user@reliefmesh.local", "DemoPass123!");
  await page.setViewportSize({ width: 1440, height: 900 });
  await expect(page.getByText("My open requests")).toBeVisible();
  await page.waitForTimeout(200);
  await page.screenshot({ path: path.join(SHOT_DIR, "user-dash-desktop.png") });
  await page.getByRole("button", { name: /^Supplies$/i }).first().click();
  await page.getByPlaceholder("Item name").fill("E2E Blankets");
  await page.getByRole("button", { name: /Add Supply/i }).click();
  await expect(page.getByText("E2E Blankets")).toBeVisible();
  await page.getByRole("button", { name: /Remove/i }).first().click();
  await page.getByRole("button", { name: /Sign Out/i }).click();

  // Admin Overview + Recharts + Guardian Scan + Quick Guide + 1s Live Sync + Map Target Alerts + Theme Toggle + Demo Mode
  await signInAs(page, "admin@reliefmesh.local", "AdminPass123!");
  await expect(page.getByText("Open requests", { exact: true })).toBeVisible();
  await expect(page.getByText("Available supplies")).toBeVisible();
  await expect(page.getByText(/1s Live Sync ON/i)).toBeVisible();
  await expect(page.getByText(/Quick Command Guide/i)).toBeVisible();
  await expect(page.getByText(/Weather:/i)).toBeVisible();
  await page.getByRole("button", { name: /Guardian Scan/i }).click();
  await expect(page.getByText(/Guardian scan/i).first()).toBeVisible();
  await page.waitForTimeout(200);
  await page.screenshot({ path: path.join(SHOT_DIR, "admin-overview-desktop.png") });

  await page.getByRole("button", { name: /^Map$/i }).first().click();
  await expect(page.getByPlaceholder("Search map...")).toBeVisible();
  await page.getByRole("button", { name: /^Satellite$/i }).click();
  await page.getByRole("button", { name: /^Terrain$/i }).click();
  await page.getByRole("button", { name: /^Streets$/i }).click();
  const targetBtn = page.getByRole("button", { name: /· #\d+/i }).first();
  if (await targetBtn.isVisible().catch(() => false)) {
    await targetBtn.click();
    await expect(page.getByText(/Nearest depot:/i)).toBeVisible();
    await page.waitForTimeout(350);
  }

  // Dark/Light theme toggle on /admin/map (Light is default)
  await expect(page.locator("html")).toHaveClass(/light/);
  await page.waitForTimeout(200);
  await page.screenshot({ path: path.join(SHOT_DIR, "admin-map-light.png") });
  await page.getByRole("button", { name: /^Dark$/i }).click();
  await expect(page.locator("html")).toHaveClass(/dark/);
  await page.getByRole("button", { name: /^Light$/i }).click();
  await expect(page.locator("html")).toHaveClass(/light/);

  await page.getByRole("button", { name: /^Supplies$/i }).first().click();
  await expect(page.getByText(/Hyderabad Central Depot/i).first()).toBeVisible();

  await page.getByRole("button", { name: /^Deliveries$/i }).first().click();
  await expect(page.getByText(/Completed|Active|Deliver/i).first()).toBeVisible();

  // Demo mode start -> step -> banner -> reset
  await page.getByRole("button", { name: /^Settings$/i }).first().click();
  await expect(page.getByText(/Chain valid|Chain alert/i)).toBeVisible();
  await page.waitForTimeout(250);
  const resetBtn = page.getByRole("button", { name: /^Reset$/i });
  if (await resetBtn.isVisible().catch(() => false)) {
    await resetBtn.click();
    await expect(page.getByRole("button", { name: /Start demo/i })).toBeVisible();
  }
  await page.getByRole("button", { name: /Start demo/i }).click();
  await expect(page.getByText(/DEMO DATA — NOT REAL EMERGENCIES/i)).toBeVisible();
  await page.getByRole("button", { name: /Next step/i }).click();
  await page.getByRole("button", { name: /^Reset$/i }).click();
  await expect(page.getByText(/Start demo/i)).toBeVisible();
});
