import { describe, expect, it } from "vitest";
import { compareVersions, fromGithub } from "../lib/release";

describe("versions publiées", () => {
  it("compare les versions SemVer numériquement", () => {
    expect(compareVersions("0.10.0", "0.9.3")).toBeGreaterThan(0);
    expect(compareVersions("v0.6.0", "0.6.0")).toBe(0);
    expect(compareVersions("0.5.1", "0.6.0")).toBeLessThan(0);
  });
  it("repère l'APK Android de la release", () => {
    const r = fromGithub({ tag_name: "v0.6.0", assets: [{ name: "latest.json", browser_download_url: "a", size: 1 }, { name: "MyIPTV_0.6.0_android.apk", browser_download_url: "b", size: 2 }] });
    expect(r.version).toBe("0.6.0");
    expect(r.apk?.url).toBe("b");
  });
});
