import assert from "node:assert/strict";
import test from "node:test";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url);
const { compareVersions, resolveLatestRelease } = await jiti.import("./app-control.ts");

const manifest = {
  repository: "oNa2O2o/Pi-Web-Portable",
  assetName: "pi-web-portable-win-x64.zip",
};

test("compareVersions orders dotted versions numerically", () => {
  assert.equal(compareVersions("1.10.0", "1.9.2"), 1);
  assert.equal(compareVersions("1.4.0", "1.4"), 0);
  assert.equal(compareVersions("v1.4.1", "1.5.0"), -1);
});

test("resolveLatestRelease resolves via github.com redirect without calling the rate-limited REST API", async () => {
  const calls = [];
  const fakeFetch = async (url, init) => {
    calls.push({ url, method: init?.method ?? "GET", redirect: init?.redirect });
    if (url === "https://github.com/oNa2O2o/Pi-Web-Portable/releases/latest") {
      return new Response(null, {
        status: 302,
        headers: { location: "https://github.com/oNa2O2o/Pi-Web-Portable/releases/tag/portable-v1.11.1" },
      });
    }
    if (url.startsWith("https://github.com/oNa2O2o/Pi-Web-Portable/releases/download/portable-v1.11.1/")) {
      return new Response(null, { status: 302, headers: { location: "https://objects.githubusercontent.com/asset" } });
    }
    throw new Error(`Unexpected call: ${url}`);
  };

  const release = await resolveLatestRelease(manifest, fakeFetch);
  assert.deepEqual(release, {
    version: "1.11.1",
    url: "https://github.com/oNa2O2o/Pi-Web-Portable/releases/tag/portable-v1.11.1",
  });
  assert.equal(calls.some((c) => c.url.includes("api.github.com")), false);
  assert.equal(calls.every((c) => c.method === "HEAD" && c.redirect === "manual"), true);
});

test("resolveLatestRelease falls back to REST API when latest assets are still uploading (404)", async () => {
  const calls = [];
  const fakeFetch = async (url) => {
    calls.push(url);
    if (url === "https://github.com/oNa2O2o/Pi-Web-Portable/releases/latest") {
      return new Response(null, {
        status: 302,
        headers: { location: "https://github.com/oNa2O2o/Pi-Web-Portable/releases/tag/portable-v1.12.0" },
      });
    }
    if (url.includes("/releases/download/portable-v1.12.0/")) {
      return new Response(null, { status: 404 });
    }
    if (url.includes("api.github.com/repos/oNa2O2o/Pi-Web-Portable/releases")) {
      return new Response(JSON.stringify([
        {
          tag_name: "portable-v1.12.0",
          html_url: "https://github.com/oNa2O2o/Pi-Web-Portable/releases/tag/portable-v1.12.0",
          assets: [],
        },
        {
          tag_name: "portable-v1.11.1",
          html_url: "https://github.com/oNa2O2o/Pi-Web-Portable/releases/tag/portable-v1.11.1",
          assets: [
            { name: "pi-web-portable-win-x64.zip" },
            { name: "pi-web-portable-win-x64.zip.sha256" },
          ],
        },
      ]), { status: 200, headers: { "content-type": "application/json" } });
    }
    throw new Error(`Unexpected call: ${url}`);
  };

  const release = await resolveLatestRelease(manifest, fakeFetch);
  assert.deepEqual(release, {
    version: "1.11.1",
    url: "https://github.com/oNa2O2o/Pi-Web-Portable/releases/tag/portable-v1.11.1",
  });
  assert.equal(calls.some((u) => u.includes("api.github.com")), true);
});

test("resolveLatestRelease falls back to REST API with GITHUB_TOKEN when github.com fails", async () => {
  const saved = { GITHUB_TOKEN: process.env.GITHUB_TOKEN, GH_TOKEN: process.env.GH_TOKEN };
  process.env.GITHUB_TOKEN = "test-token-123";
  delete process.env.GH_TOKEN;
  let seenAuth = null;
  try {
    const fakeFetch = async (url, init) => {
      if (url.startsWith("https://github.com/")) throw new Error("network blip");
      seenAuth = init?.headers?.Authorization ?? null;
      return new Response(JSON.stringify([
        {
          tag_name: "portable-v1.11.1",
          html_url: "https://github.com/oNa2O2o/Pi-Web-Portable/releases/tag/portable-v1.11.1",
          assets: [
            { name: "pi-web-portable-win-x64.zip" },
            { name: "pi-web-portable-win-x64.zip.sha256" },
          ],
        },
      ]), { status: 200, headers: { "content-type": "application/json" } });
    };

    const release = await resolveLatestRelease(manifest, fakeFetch);
    assert.equal(release?.version, "1.11.1");
    assert.equal(seenAuth, "Bearer test-token-123");
  } finally {
    if (saved.GITHUB_TOKEN === undefined) delete process.env.GITHUB_TOKEN;
    else process.env.GITHUB_TOKEN = saved.GITHUB_TOKEN;
    if (saved.GH_TOKEN === undefined) delete process.env.GH_TOKEN;
    else process.env.GH_TOKEN = saved.GH_TOKEN;
  }
});

test("resolveLatestRelease retries transient network failures on github.com before falling back to API", async () => {
  let latestCalls = 0;
  let apiCalls = 0;
  const fakeFetch = async (url) => {
    if (url.includes("api.github.com")) {
      apiCalls++;
      throw new Error("should not hit API");
    }
    if (url === "https://github.com/oNa2O2o/Pi-Web-Portable/releases/latest") {
      latestCalls++;
      if (latestCalls === 1) throw new Error("ECONNRESET");
      return new Response(null, {
        status: 302,
        headers: { location: "https://github.com/oNa2O2o/Pi-Web-Portable/releases/tag/portable-v1.14.0" },
      });
    }
    if (url.startsWith("https://github.com/oNa2O2o/Pi-Web-Portable/releases/download/portable-v1.14.0/")) {
      return new Response(null, { status: 302, headers: { location: "https://objects.githubusercontent.com/asset" } });
    }
    throw new Error(`Unexpected call: ${url}`);
  };

  const release = await resolveLatestRelease(manifest, fakeFetch);
  assert.deepEqual(release, {
    version: "1.14.0",
    url: "https://github.com/oNa2O2o/Pi-Web-Portable/releases/tag/portable-v1.14.0",
  });
  assert.equal(latestCalls, 2);
  assert.equal(apiCalls, 0);
});
