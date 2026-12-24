// The whole web app with the real sync server, in separate browsers. Only Envi Auth is a stand-in. All values are made up.
import { readFileSync } from "node:fs";
import { expect, test } from "@playwright/test";

const PASSWORD = "correct horse battery staple zebra";
const PHRASE = "legal winner thank year wave sausage worth useful legal winner thank yellow";
let people = 0;
/** Someone nobody else in these tests is. */
const someone = () => `p${process.pid}${Date.now().toString(36)}${people++}`.replace(/\d/g, (d) => "abcdefghij"[d]);

/** A browser of its own, with this person signed in to Envi. */
async function device(browser, person, options = {}) {
  const context = await browser.newContext({ permissions: ["clipboard-read", "clipboard-write"], ...options });
  await context.addCookies([{ name: "person", value: person, url: "http://127.0.0.1:8893" }]);
  const page = await context.newPage();
  page.problems = [];
  page.on("console", (m) => m.type() === "error" && !/40[1349]|ERR_INTERNET|ERR_FAILED/.test(m.text()) && page.problems.push(m.text()));
  page.on("pageerror", (e) => page.problems.push(String(e)));
  await page.goto("/");
  await page.getByRole("button", { name: "Sign in with Envi" }).click();
  await expect(page.getByRole("heading", { name: /Choose a master|Add this device/ })).toBeVisible();
  return page;
}
const field = (page, name) => page.getByRole("textbox", { name, exact: true }).or(page.getByRole("searchbox", { name, exact: true }));
const master = (page) => field(page, "Master password");
async function setUp(page) {
  await master(page).fill(PASSWORD);
  await field(page, "Type it again").fill(PASSWORD);
  await expect(page.getByText(/^(Very s|S)trong$/)).toBeVisible();
  await page.getByRole("button", { name: "Continue" }).click();
  const key = await page.locator(".long-code").textContent();
  await page.getByLabel("I saved my recovery key").check();
  await page.getByRole("button", { name: "Open my Vault" }).click();
  await expect(page.getByRole("heading", { name: "Your Vault is empty" })).toBeVisible();
  return key;
}
const fresh = async (browser, options) => {
  const page = await device(browser, someone(), options);
  await setUp(page);
  return page;
};
async function back(page) {
  await expect(page.locator(".vault")).toBeVisible();
  const list = page.getByLabel("Add an item");
  // The screen may go home by itself just before the click.
  while (await page.getByLabel("Back").isVisible() || !(await list.isVisible())) await page.getByLabel("Back").click({ timeout: 1500 }).catch(() => {});
}
async function addLogin(page, name, password, site = "") {
  await back(page);
  await page.getByLabel("Add an item").click();
  await field(page, "Name").fill(name);
  await field(page, "Website").fill(site);
  await field(page, "Username or email").fill("ada@example.com");
  await field(page, "Password").fill(password);
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await expect(page.getByRole("heading", { name, exact: true })).toBeVisible();
}
async function addPhrase(page) {
  await back(page);
  await page.getByLabel("Add an item").click();
  await page.getByRole("button", { name: "Secret phrase" }).click();
  await field(page, "Wallet").fill("Savings");
  await field(page, "Words").fill(PHRASE);
  await expect(page.getByText("The words fit together")).toBeVisible();
  await master(page).fill(PASSWORD);
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Savings" })).toBeVisible();
}
const names = (page) => page.locator(".side .names b");
const unlock = async (page, password = PASSWORD) => {
  await master(page).fill(password);
  await page.getByRole("button", { name: "Unlock", exact: true }).click();
};
const part = async (page, name) => {
  await back(page);
  await page.getByLabel("Settings").click();
  await page.getByRole("button", { name }).click();
};
const wake = (page) => page.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));

/** Everything this browser keeps, as text. */
const kept = (page) => page.evaluate(async () => {
  const text = (v) => (v instanceof ArrayBuffer ? text(new Uint8Array(v)) : ArrayBuffer.isView(v) ? new TextDecoder("latin1").decode(v) : v && typeof v === "object" ? Object.entries(v).map(([k, x]) => `${k}:${text(x)}`).join(" ") : String(v));
  const db = await new Promise((done) => { const asked = indexedDB.open("vault"); asked.onsuccess = () => done(asked.result); });
  const all = await new Promise((done) => { const asked = db.transaction("kept").objectStore("kept").getAll(); asked.onsuccess = () => done(asked.result); });
  db.close();
  const cached = await Promise.all((await caches.keys()).map(async (n) => (await (await caches.open(n)).keys()).map((r) => r.url)));
  return [text(all), JSON.stringify({ ...localStorage, ...sessionStorage }), JSON.stringify(history.state), cached.flat().join(" ")].join("\n");
});

test("every kind of item can be added, seen and copied", async ({ browser }) => {
  const page = await fresh(browser);
  await addLogin(page, "GitHub", "gh-Password-91", "github.com/login");
  await expect(page.locator(".value", { hasText: "Website" }).getByRole("link")).toHaveAttribute("href", "https://github.com/login");
  expect(await page.content()).not.toContain("gh-Password-91");
  await page.getByLabel("Show password").click();
  await expect(page.getByText("gh-Password-91")).toBeVisible();
  await page.getByLabel("Copy password").last().click();
  await expect(page.getByLabel("password copied")).toBeVisible();
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe("gh-Password-91");

  await back(page);
  await page.getByLabel("Add an item").click();
  await page.getByRole("button", { name: "Card" }).click();
  await field(page, "Card number").fill("4242 4242 4242 4242");
  await field(page, "Name on card").fill("Ada Lovelace");
  await field(page, "Expires").fill("04/29");
  await field(page, "Security code").fill("123");
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Visa" })).toBeVisible();
  expect(await page.content()).not.toContain("4242 4242");
  await page.getByLabel("Show number").click();
  await expect(page.getByText("4242 4242 4242 4242")).toBeVisible();

  await back(page);
  await page.getByLabel("Add an item").click();
  await page.getByRole("button", { name: "Note", exact: true }).click();
  await field(page, "Title").fill("Boiler");
  await field(page, "Note").fill("Turn it off and on.\nThen wait.");
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await expect(page.getByText("Then wait.")).toBeVisible();

  await back(page);
  await page.getByLabel("Add an item").click();
  await page.getByRole("button", { name: "Contact" }).click();
  await field(page, "Name").fill("Grace Hopper");
  await field(page, "Phone").fill("+1 555 0100");
  await page.getByLabel("Add another phone").click();
  await field(page, "Phone 2").fill("+1 555 0101");
  await field(page, "Email").fill("grace@example.com");
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await expect(page.getByRole("link", { name: "+1 555 0101" })).toBeVisible();

  await addPhrase(page);
  await back(page);
  await expect(names(page)).toHaveText(["Boiler", "GitHub", "Grace Hopper", "Savings", "Visa"]);
  await page.getByRole("button", { name: "Cards" }).click();
  await expect(names(page)).toHaveText(["Visa"]);
  await page.getByRole("button", { name: "All" }).click();
  await field(page, "Search").fill("hub ada@");
  await expect(names(page)).toHaveText(["GitHub"]);
  for (const secret of ["winner", "gh-Password", "4242424242424242", "Then wait"]) {
    await field(page, "Search").fill(secret);
    await expect(page.getByText("Nothing found")).toBeVisible();
  }
  expect(page.problems).toEqual([]);
});

test("words show only with the master password, and go away again", async ({ browser }) => {
  const page = await fresh(browser);
  await addPhrase(page);
  expect(await page.content()).not.toContain("sausage");
  await master(page).fill("not the password at all");
  await page.getByRole("button", { name: "Show words" }).click();
  await expect(page.getByText("That isn't your master password.")).toBeVisible();
  await master(page).fill(PASSWORD);
  await page.getByRole("button", { name: "Show words" }).click();
  await expect(page.locator(".phrase li")).toHaveText(PHRASE.split(" "));
  await page.getByRole("button", { name: "Hide" }).click();
  expect(await page.content()).not.toContain("sausage");

  // A mistake is pointed out, and can still be kept.
  await page.getByLabel("Edit").click();
  await page.getByLabel("Change words").click();
  await field(page, "Words").fill("legal winner tahnk");
  await expect(page.getByText("Word 3 isn't in the list")).toBeVisible();
  await master(page).fill(PASSWORD);
  await page.getByRole("button", { name: "Save anyway" }).click();
  await expect(page.getByText("3 words, locked a second time")).toBeVisible();
});

test("it locks, opens again, and keeps nothing readable", async ({ browser }) => {
  const page = await fresh(browser);
  await addLogin(page, "Secret Bank", "bank-Password-77", "bank.example");
  await addPhrase(page);
  const stored = await kept(page);
  for (const secret of ["Secret Bank", "bank-Password", "bank.example", "sausage", "Savings", PASSWORD, "correct horse"]) expect(stored).not.toContain(secret);

  await back(page);
  await page.getByLabel("Lock", { exact: true }).click();
  await expect(master(page)).toBeVisible();
  expect(await page.content()).not.toContain("Secret Bank");
  await unlock(page, "wrong password here");
  await expect(page.getByText("That isn't your master password.")).toBeVisible();
  await unlock(page);
  await expect(names(page)).toHaveText(["Savings", "Secret Bank"]);

  // A reload locks, and comes back to the same item.
  await names(page).last().click();
  await expect(page.getByRole("heading", { name: "Secret Bank" })).toBeVisible();
  await page.reload();
  await unlock(page);
  await expect(page.getByRole("heading", { name: "Secret Bank" })).toBeVisible();

  // Locking in one tab locks the others.
  const other = await page.context().newPage();
  await other.goto("/");
  await unlock(other);
  await expect(names(other)).toHaveCount(2);
  await other.getByLabel("Lock", { exact: true }).click();
  await expect(master(page)).toBeVisible();
  expect(page.problems).toEqual([]);
});

test("it locks by itself after a while without use", async ({ browser }) => {
  const page = await fresh(browser);
  await page.getByLabel("Settings").click();
  await page.getByLabel("Lock after").selectOption("1");
  await expect(page.getByLabel("Lock after")).toHaveValue("1");
  // The worker has its own clock, so this waits for real.
  test.setTimeout(120_000);
  await expect(master(page)).toBeVisible({ timeout: 80_000 });
});

test("a second device joins with its code, and both stay the same", async ({ browser }) => {
  const person = someone();
  const one = await device(browser, person);
  const recovery = await setUp(one);
  await addLogin(one, "Work", "work-Password-12");
  await addPhrase(one);
  const two = await device(browser, person);
  const code = await two.locator(".long-code").textContent();

  await part(one, "Add a device");
  await field(one, "Code on the other device").fill("AAAA-AAAA-AAAA");
  await master(one).fill(PASSWORD);
  await one.getByRole("button", { name: "Add device" }).click();
  await expect(one.getByText("No device is waiting with that code")).toBeVisible();
  await field(one, "Code on the other device").fill(code.toLowerCase());
  await master(one).fill("wrong password here");
  await one.getByRole("button", { name: "Add device" }).click();
  await expect(one.getByText("That isn't your master password.")).toBeVisible();
  await master(one).fill(PASSWORD);
  await one.getByRole("button", { name: "Add device" }).click();
  await expect(one.getByText("Finish on the other device")).toBeVisible();

  await expect(two.getByRole("heading", { name: "Enter your master password" })).toBeVisible();
  await master(two).fill(PASSWORD);
  await two.getByRole("button", { name: "Open my Vault" }).click();
  await expect(names(two)).toHaveText(["Savings", "Work"]);
  await addLogin(two, "Home", "home-Password-34");
  await back(one);
  await expect.poll(async () => { await wake(one); return names(one).allTextContents(); }).toEqual(["Home", "Savings", "Work"]);

  // A new master password reaches the other device.
  const next = "seven purple umbrellas dancing";
  await part(two, "Change master password");
  await master(two).fill(PASSWORD);
  await field(two, "New master password").fill(next);
  await field(two, "Type it again").fill(next);
  await two.getByRole("button", { name: "Change it" }).click();
  await expect(two.getByText("Master password changed")).toBeVisible();
  await wake(one);
  await expect.poll(async () => { await one.getByLabel("Lock", { exact: true }).click(); await unlock(one, next); await one.waitForTimeout(1500); return one.locator(".vault").isVisible().then(async (open) => { if (!open) { await unlock(one); await one.waitForTimeout(1500); } return open; }); }, { timeout: 30_000 }).toBe(true);

  // Every device lost, and the password forgotten.
  const three = await device(browser, person);
  await three.getByRole("button", { name: "Use your recovery key" }).click();
  await field(three, "Recovery key").fill(recovery.replace(/^./, (c) => (c === "A" ? "B" : "A")));
  await three.getByRole("button", { name: "Continue" }).click();
  await expect(three.getByText("That recovery key doesn't open your Vault")).toBeVisible();
  await field(three, "Recovery key").fill(recovery);
  await three.getByRole("button", { name: "Continue" }).click();
  await three.getByRole("button", { name: "Choose a new one" }).click();
  await field(three, "New master password").fill(PASSWORD);
  await field(three, "Type it again").fill(PASSWORD);
  await three.getByRole("button", { name: "Save and open" }).click();
  await expect(names(three)).toHaveText(["Home", "Savings", "Work"]);
  for (const page of [one, two, three]) expect(page.problems).toEqual([]);
});

test("it works without a connection, and sends changes later", async ({ browser }) => {
  const person = someone();
  const page = await device(browser, person);
  await setUp(page);
  await page.waitForFunction(() => navigator.serviceWorker.controller);
  await expect.poll(() => page.evaluate(async () => (await caches.keys()).length)).toBe(1);
  await addLogin(page, "One", "one-Password-12");
  await page.context().setOffline(true);
  await page.reload();
  await unlock(page);
  await addLogin(page, "Two", "two-Password-12");
  await back(page);
  await page.getByLabel("Settings").click();
  await expect(page.getByText("Can't reach Envi")).toBeVisible();
  await page.getByRole("button", { name: "Sign out" }).click();
  await expect(page.getByText(/^[12] changes? (is|are) only in this browser/)).toBeVisible();
  await page.context().setOffline(false);
  await back(page);
  await page.getByLabel("Settings").click();
  await expect(page.getByText("Up to date")).toBeVisible();
  expect(page.problems).toEqual([]);
});

test("things come in from another app, and go out in a backup", async ({ browser }) => {
  const page = await fresh(browser);
  await page.getByRole("button", { name: "Import from another app" }).click();
  const file = (name, text) => ({ name, mimeType: "text/plain", buffer: Buffer.from(text) });
  await page.locator('input[type="file"]').setInputFiles(file("photo.txt", "nothing useful"));
  await expect(page.locator(".problem")).not.toBeEmpty();
  await page.locator('input[type="file"]').setInputFiles(file("Chrome Passwords.csv", "name,url,username,password,note\ngithub.com,https://github.com/,ada,same-Password-1,\nexample.com,https://example.com/,ada,same-Password-1,\nweak.example,https://weak.example,ada,password1,\n"));
  await expect(page.getByText("3 passwords")).toBeVisible();
  await page.getByRole("button", { name: "Add them" }).click();
  await expect(page.getByText("3 items added")).toBeVisible();
  await expect(names(page)).toHaveCount(3);

  await part(page, "Weak and shared passwords");
  await expect(page.getByText("2 with the same password")).toBeVisible();
  await expect(page.getByText("Easy to guess")).toBeVisible();
  await addPhrase(page);

  await part(page, "Backup and export");
  await master(page).fill(PASSWORD);
  await field(page, "A password for the file").fill("backup pass phrase number nine");
  let [saved] = await Promise.all([page.waitForEvent("download"), page.getByRole("button", { name: "Save backup" }).click()]);
  const backup = await saved.path();
  expect(saved.suggestedFilename()).toMatch(/\.envivault$/);
  expect(readFileSync(backup, "latin1")).not.toMatch(/github|sausage|same-Password/);
  await page.getByLabel("I'll delete the file").check();
  [saved] = await Promise.all([page.waitForEvent("download"), page.getByRole("button", { name: "isn't locked" }).click()]);
  const plain = readFileSync(await saved.path(), "utf8");
  expect(plain).toContain("same-Password-1");
  expect(plain).not.toContain("sausage");

  const other = await fresh(browser);
  await other.getByRole("button", { name: "Import from another app" }).click();
  await other.locator('input[type="file"]').setInputFiles(backup);
  await field(other, "The backup's password").fill("wrong one");
  await other.getByRole("button", { name: "Open", exact: true }).click();
  await expect(other.locator(".problem")).not.toBeEmpty();
  await field(other, "The backup's password").fill("backup pass phrase number nine");
  await other.getByRole("button", { name: "Open", exact: true }).click();
  await expect(other.getByText("1 secret phrase")).toBeVisible();
  await master(other).fill(PASSWORD);
  await other.getByRole("button", { name: "Add them" }).click();
  await expect(names(other)).toHaveCount(4);
  for (const p of [page, other]) expect(p.problems).toEqual([]);
});

test("deleting can be undone, and old passwords are kept", async ({ browser }) => {
  const page = await fresh(browser);
  await addLogin(page, "Mail", "first-Password-1");
  await page.getByLabel("Edit").click();
  await page.getByLabel("Change password").click();
  await page.getByRole("button", { name: "Make a strong password" }).click();
  await expect(page.locator(".made output")).not.toBeEmpty();
  const made = await page.locator(".made output").textContent();
  expect(made).toHaveLength(20);
  await page.getByRole("button", { name: "Use this password" }).click();
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await page.getByText("Old passwords").click();
  await page.locator("details").getByLabel(/^Show/).click();
  await expect(page.getByText("first-Password-1")).toBeVisible();

  await page.getByLabel("Edit").click();
  await page.getByRole("button", { name: "Delete" }).click();
  await expect(page.getByText("Mail moved to Recently deleted")).toBeVisible();
  await page.getByRole("button", { name: "Undo" }).click();
  await expect(names(page)).toHaveText(["Mail"]);
  await names(page).click();
  await page.getByLabel("Edit").click();
  await page.getByRole("button", { name: "Delete" }).click();
  await part(page, "Recently deleted");
  page.on("dialog", (d) => d.accept());
  await page.getByRole("button", { name: "Delete" }).click();
  await expect(page.getByText("Nothing here. Deleted items")).toBeVisible();
  expect(page.problems).toEqual([]);
});

test("a passkey opens Vault, but not secret phrases", async ({ browser }) => {
  const page = await fresh(browser);
  const client = await page.context().newCDPSession(page);
  await client.send("WebAuthn.enable");
  await client.send("WebAuthn.addVirtualAuthenticator", { options: { protocol: "ctap2", ctap2Version: "ctap2_1", transport: "internal", hasResidentKey: true, hasUserVerification: true, hasPrf: true, isUserVerified: true, automaticPresenceSimulation: true } });
  await addPhrase(page);
  await back(page);
  await page.getByLabel("Settings").click();
  await page.getByRole("switch", { name: "Unlock with a passkey" }).click();
  await master(page).fill("wrong password here");
  await page.getByRole("button", { name: "Add a passkey" }).click();
  await expect(page.getByText("That isn't your master password.")).toBeVisible();
  await master(page).fill(PASSWORD);
  await page.getByRole("button", { name: "Add a passkey" }).click();
  await expect(page.getByText("Passkey added")).toBeVisible();
  await back(page);
  await page.getByLabel("Lock", { exact: true }).click();
  await page.getByRole("button", { name: "Unlock with passkey" }).click();
  await names(page).click();
  await expect(page.getByRole("button", { name: "Show words" })).toBeDisabled();
  await master(page).fill(PASSWORD);
  await page.getByRole("button", { name: "Show words" }).click();
  await expect(page.locator(".phrase li")).toHaveCount(12);
  expect(page.problems).toEqual([]);
});

test("someone with only the Envi account gets nothing, and can't wipe it unseen", async ({ browser }) => {
  const person = someone();
  const page = await device(browser, person);
  await setUp(page);
  await addLogin(page, "Mine", "mine-Password-1");
  const thief = await device(browser, person);
  await thief.getByRole("button", { name: "Use your recovery key" }).click();
  await thief.getByRole("button", { name: "Start over" }).click();
  await thief.getByRole("button", { name: "Delete my Vault in 3 days" }).click();
  await expect(thief.getByRole("heading", { name: "Add this device" })).toBeVisible();
  const answers = await thief.evaluate(async () => {
    const { token } = await (await fetch("/session", { method: "POST" })).json();
    const ask = async (method, path, body, more = {}) => (await fetch(`/api${path}`, { method, headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json", ...more }, body: body && JSON.stringify(body) })).json();
    const { name } = await ask("GET", "/account");
    return [await ask("POST", "/items", { name, items: [{ id: "a".repeat(32), base: 0, version: 1, sealed: "AAAA" }] }), await ask("PUT", "/account/recovery", { name, recovery: "AAAA" }), await ask("DELETE", "/account", undefined, { "X-Vault-Proof": "0".repeat(64) })];
  });
  expect(answers).toEqual([{ code: "no_key" }, { code: "no_key" }, { code: "no_key" }]);
  await back(page);
  await wake(page);
  await expect(page.getByRole("alert").filter({ hasText: "asked to delete this Vault" })).toBeVisible();
  await page.getByRole("button", { name: "Keep my Vault" }).click();
  await expect(page.getByText("asked to delete this Vault")).toBeHidden();
  await expect(names(page)).toHaveText(["Mine"]);
});

test("signing out and deleting leave nothing behind", async ({ browser }) => {
  const person = someone();
  const page = await device(browser, person);
  await setUp(page);
  await addLogin(page, "Mine", "mine-Password-1");
  await part(page, "Delete my Vault");
  await master(page).fill(PASSWORD);
  await page.getByLabel("I have a backup").check();
  await page.getByRole("button", { name: "Delete everything for good" }).click();
  await expect(page.getByRole("button", { name: "Sign in with Envi" })).toBeVisible();
  expect(await page.evaluate(() => new Promise((done) => { const asked = indexedDB.open("vault"); asked.onsuccess = () => { const all = asked.result.transaction("kept").objectStore("kept").getAllKeys(); all.onsuccess = () => done(all.result); }; }))).toEqual([]);
  await page.getByRole("button", { name: "Sign in with Envi" }).click();
  await expect(page.getByRole("heading", { name: "Choose a master password" })).toBeVisible();
});

test("the Back button works again after the browser drops a step", async ({ browser }) => {
  const page = await fresh(browser);
  await page.getByLabel("Settings").click();
  await page.evaluate(() => { const real = history.back; history.back = () => { history.back = real; }; });
  await page.getByLabel("Back").click();
  await page.waitForTimeout(600);
  await page.getByLabel("Back").click();
  await expect(page.getByLabel("Add an item")).toBeVisible();
});

test("weak master passwords are refused", async ({ browser }) => {
  const page = await device(browser, someone());
  for (const [password, says] of [["short", "at least 12"], ["password1234", "too easy to guess"], ["aaaaaaaaaaaaaaaa", "too easy to guess"]]) {
    await master(page).fill(password);
    await field(page, "Type it again").fill(password);
    await page.waitForTimeout(200);
    await page.getByRole("button", { name: "Continue" }).click();
    await expect(page.getByText(says)).toBeVisible();
  }
  await master(page).fill(PASSWORD);
  await field(page, "Type it again").fill(`${PASSWORD}x`);
  await page.getByRole("button", { name: "Continue" }).click();
  await expect(page.getByText("aren't the same")).toBeVisible();
});

test("the page may only run our own files", async ({ browser, request }) => {
  const headers = (await request.get("/")).headers();
  const rules = headers["content-security-policy"];
  for (const rule of ["default-src 'none'", "connect-src 'self'", "frame-ancestors 'none'", "require-trusted-types-for 'script'", "form-action 'none'"]) expect(rules).toContain(rule);
  expect(rules).not.toMatch(/unsafe-inline|'unsafe-eval'|https?:/);
  const page = await fresh(browser);
  const asked = [];
  page.on("request", (r) => asked.push(new URL(r.url()).origin));
  await addLogin(page, "<img src=x onerror=alert(1)>", "x-Password-1");
  const blocked = await page.evaluate(async () => {
    // The first step of what Playwright runs is allowed more than the page is.
    await new Promise((done) => setTimeout(done));
    const tries = {
      html: () => { document.createElement("div").innerHTML = "<b>x</b>"; }, code: () => (0, eval)("1"),
      script: () => { document.createElement("script").src = "https://evil.example/x.js"; }, worker: () => new Worker("/other.js"),
    };
    const result = Object.fromEntries(Object.entries(tries).map(([name, run]) => { try { run(); return [name, false]; } catch { return [name, true]; } }));
    result.send = await fetch("https://evil.example/").then(() => false, () => true);
    return result;
  });
  expect(blocked).toEqual({ html: true, code: true, script: true, worker: true, send: true });
  expect(new Set(asked.filter((o) => o !== "https://evil.example"))).toEqual(new Set(["http://localhost:8895"]));
});

for (const [name, viewport] of Object.entries({ "iPhone SE": [320, 568], "iPhone 8": [375, 553], "iPhone 15": [393, 659], "phone on its side": [667, 375], "wide window": [1280, 800] })) {
  test(`nothing is cut off on: ${name}`, async ({ browser }) => {
    const size = { viewport: { width: viewport[0], height: viewport[1] } };
    const phone = await (await browser.newContext({ ...size, userAgent: "Mozilla/5.0 (iPhone; CPU iPhone OS 26_0 like Mac OS X) AppleWebKit/605.1.15 Version/26.0 Safari/604.1", hasTouch: true })).newPage();
    const shot = (p, what) => process.env.PICTURES && p.screenshot({ path: `${process.env.PICTURES}/${name.replaceAll(" ", "-")}-${what}.png` });
    const fits = async (p) => expect(await p.evaluate(() => [...document.querySelectorAll("button, h1, p, input, li")].filter((e) => { const b = e.getBoundingClientRect(); return b.width && !e.closest(".filters, .hidden") && (b.right > innerWidth + 1 || b.left < -1); }).map((e) => e.outerHTML.slice(0, 80)))).toEqual([]);
    await phone.goto("/");
    await expect(phone.getByText("Add to Home Screen")).toBeVisible();
    const [mark, heading] = [await phone.locator(".welcome-mark svg").boundingBox(), await phone.locator("h1").boundingBox()];
    expect(mark.y + mark.height <= heading.y || mark.x >= heading.x + heading.width - 1).toBe(true);
    await fits(phone);
    await shot(phone, "install");

    const page = await device(browser, someone(), size);
    await shot(page, "password");
    await fits(page);
    await setUp(page);
    await shot(page, "empty");
    await fits(page);
    await addLogin(page, "GitHub", "gh-Password-91", "github.com");
    await addLogin(page, "A very long name for one of these things that goes on", "another-Password-91", "a-very-long-address-that-never-ends.example.com/with/a/path");
    await shot(page, "item");
    await fits(page);
    await addPhrase(page);
    await master(page).fill(PASSWORD);
    await page.getByRole("button", { name: "Show words" }).click();
    await expect(page.locator(".phrase li")).toHaveCount(12);
    await shot(page, "phrase");
    await fits(page);
    await back(page);
    await shot(page, "list");
    await fits(page);
    await page.getByLabel("Add an item").click();
    await shot(page, "new");
    await fits(page);
    await page.getByLabel("Back").click();
    await page.getByLabel("Settings").click();
    await expect(page.getByRole("heading", { name: "Settings" })).toBeVisible();
    await shot(page, "settings");
    await fits(page);
    await back(page);
    await page.getByLabel("Lock", { exact: true }).click();
    await expect(master(page)).toBeVisible();
    await shot(page, "locked");
    await fits(page);
  });
}
