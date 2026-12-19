import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { installInsomniac } from "../../index.ts";

// Exercise the macOS lifecycle without changing the host's filesystem or Node platform.
export default function simulateMac(pi: ExtensionAPI): void {
  installInsomniac(pi, { platform: "darwin" });
}
