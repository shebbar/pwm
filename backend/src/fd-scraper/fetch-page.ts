import { chromium } from "playwright";
import { convert } from "html-to-text";
import { assertSafeExternalUrl } from "../url-safety.js";

export class FdPageFetchError extends Error {}

export type FetchedFdContent =
  | { kind: "text"; text: string }
  | { kind: "pdf"; data: Buffer };

/** Fingerprint-masking args, authorized by the user specifically for
 *  working around bot-detection on bank sites (HDFC returned a plain 403
 *  to unmasked Playwright, confirmed via curl with a normal User-Agent
 *  that the block was about the automation fingerprint, not content/geo). */
const FINGERPRINT_MASK_ARGS = ["--disable-blink-features=AutomationControlled"];
const REALISTIC_USER_AGENT =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";

async function maskAutomationFingerprint(context: import("playwright").BrowserContext): Promise<void> {
  await context.addInitScript(() => {
    Object.defineProperty(navigator, "webdriver", { get: () => undefined });
  });
}

/** Shared by both Playwright entry points below: launches a masked
 *  browser, navigates to url, and -- if tabLabel is set -- clicks it
 *  before handing back the page. Both the rendered-text fallback and the
 *  review screenshot need this same "land on the Maturity tab" step: a
 *  tab's content is only in the DOM (for innerText) or on screen (for a
 *  screenshot) once it's the active one, unlike plain-fetched raw HTML
 *  where every tab's markup is present regardless of which is CSS-active. */
/** How long to wait after the page's `load` event before reading/clicking
 *  anything -- gives client-side rendering a moment to settle without
 *  depending on the network ever going fully quiet. */
const POST_LOAD_SETTLE_MS = 2_000;

async function gotoAndSelectTab(
  page: import("playwright").Page,
  url: string,
  tabLabel: string | null
): Promise<void> {
  let response;
  try {
    // Deliberately "load", not "networkidle" -- confirmed on Ujjivan SFB's
    // own live site that "networkidle" times out at 30s even though the
    // page itself loads in ~1.2s, almost certainly a chat-widget/analytics
    // script that polls continuously and never lets the network go fully
    // idle. "load" plus a short fixed settle time below is more robust
    // against that whole class of modern site, not just this one bank.
    response = await page.goto(url, { waitUntil: "load", timeout: 30_000 });
    await page.waitForTimeout(POST_LOAD_SETTLE_MS);
  } catch (err) {
    throw new FdPageFetchError(`Could not load ${url}: ${err instanceof Error ? err.message : String(err)}`);
  }
  if (!response || !response.ok()) {
    throw new FdPageFetchError(`${url} returned HTTP ${response ? response.status() : "no response"}.`);
  }

  if (tabLabel) {
    const tab = page.getByText(tabLabel, { exact: false }).first();
    const MAX_CLICK_ATTEMPTS = 3;
    for (let attempt = 1; attempt <= MAX_CLICK_ATTEMPTS; attempt++) {
      try {
        await tab.click({ timeout: 5_000 });
      } catch (err) {
        throw new FdPageFetchError(
          `Could not click the "${tabLabel}" tab on ${url}: ${err instanceof Error ? err.message : String(err)}`
        );
      }
      await page.waitForTimeout(600);
      // Confirmed flaky on Muthoot Capital's own site: the first click on a
      // Radix-style tab sometimes doesn't register at all (data-state stays
      // "inactive"), second attempt usually does -- not something fingerprint
      // masking or a longer wait fixes, genuinely needs a re-click. Only
      // retries when data-state exists and shows the click didn't land; a
      // site with no such attribute gets a single click, trusted as-is,
      // rather than risking a second click toggling an accordion-style
      // element back closed.
      const dataState = await tab.getAttribute("data-state").catch(() => null);
      if (dataState === null || dataState === "active") {
        break;
      }
      if (attempt === MAX_CLICK_ATTEMPTS) {
        throw new FdPageFetchError(
          `Clicked the "${tabLabel}" tab on ${url} ${MAX_CLICK_ATTEMPTS} times but it never became active.`
        );
      }
    }
    await page.waitForTimeout(POST_LOAD_SETTLE_MS);
  }
}

/** Plain HTTP fetch for a bank's FD rates source -- no browser needed for
 *  this on any of the banks tested so far (HDFC/SBI/HSBC are all
 *  server-rendered), and it skips the WAF path entirely since it's just a
 *  normal HTTP request. Branches on Content-Type: a PDF source (e.g.
 *  Utkarsh) is returned as raw bytes for Claude's native document input;
 *  anything else is treated as HTML and converted to text. html-to-text
 *  operates on the raw markup, not computed styles, so it captures every
 *  payout-frequency tab's text regardless of which one is CSS-visible --
 *  the same "includes everything" property as DOM textContent, without
 *  needing a browser at all. */
export async function fetchFdSourceContent(url: string): Promise<FetchedFdContent> {
  await assertSafeExternalUrl(url);
  let response: Response;
  try {
    response = await fetch(url, { headers: { "User-Agent": REALISTIC_USER_AGENT } });
  } catch (err) {
    throw new FdPageFetchError(`Could not fetch ${url}: ${err instanceof Error ? err.message : String(err)}`);
  }
  if (!response.ok) {
    throw new FdPageFetchError(`${url} returned HTTP ${response.status}.`);
  }

  const contentType = response.headers.get("content-type") ?? "";
  if (contentType.includes("application/pdf")) {
    const data = Buffer.from(await response.arrayBuffer());
    return { kind: "pdf", data };
  }

  const html = await response.text();
  const text = convert(html, { wordwrap: false });
  if (text.trim().length === 0) {
    throw new FdPageFetchError(`${url} returned no visible text content.`);
  }
  return { kind: "text", text };
}

/** Fallback for a bank whose FD rates are genuinely rendered client-side,
 *  so plain fetch's raw HTML never contains them at all (confirmed on
 *  Muthoot Capital -- its page ships no table markup whatsoever pre-JS).
 *  Only reached when the plain-fetch extraction fails validation -- not
 *  used as the default path, since it's slower and costs a real browser
 *  launch. Takes the same tabLabel as captureFdPageScreenshot: innerText
 *  only reflects the DOM's current state, so a bank whose rate table only
 *  exists once a tab is clicked (e.g. Muthoot's "Maturity Scheme" tab,
 *  defaulting to "Monthly Income") needs the click here too, not just for
 *  the screenshot. */
export async function fetchFdRatesTextViaBrowser(url: string, tabLabel: string | null): Promise<string> {
  await assertSafeExternalUrl(url);
  const browser = await chromium.launch({ args: FINGERPRINT_MASK_ARGS });
  try {
    const context = await browser.newContext({ userAgent: REALISTIC_USER_AGENT });
    await maskAutomationFingerprint(context);
    const page = await context.newPage();
    await gotoAndSelectTab(page, url, tabLabel);
    const text = await page.evaluate(() => document.body.innerText);
    if (text.trim().length === 0) {
      throw new FdPageFetchError(`${url} loaded but returned no visible text content.`);
    }
    return text;
  } finally {
    await browser.close();
  }
}

/** Captures the review screenshot for a human to confirm a scrape against.
 *  Always goes through Playwright, even when the data read above didn't
 *  need to -- a screenshot can only ever show whatever's currently
 *  rendered, so if the bank's page defaults to a non-maturity
 *  payout-frequency tab, that tab must actually be clicked first or the
 *  screenshot won't contain the numbers being proposed. tabLabel comes
 *  from fd_data_source.maturity_tab_label (per-bank config, not a code
 *  branch); a configured label that fails to click throws rather than
 *  silently capturing the wrong tab. */
export async function captureFdPageScreenshot(url: string, tabLabel: string | null): Promise<string> {
  await assertSafeExternalUrl(url);
  const browser = await chromium.launch({ args: FINGERPRINT_MASK_ARGS });
  try {
    const context = await browser.newContext({ userAgent: REALISTIC_USER_AGENT });
    await maskAutomationFingerprint(context);
    const page = await context.newPage();
    await gotoAndSelectTab(page, url, tabLabel);
    const screenshotBuffer = await page.screenshot({ fullPage: true, type: "png" });
    return `data:image/png;base64,${screenshotBuffer.toString("base64")}`;
  } finally {
    await browser.close();
  }
}
